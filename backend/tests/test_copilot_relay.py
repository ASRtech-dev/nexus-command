import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import get_safe_gemini_client
from app.core.config import Settings, get_settings
from app.core.security import create_access_token
from app.db.models import Client, CompanyAccess, TelemetryEvent, User
from app.db.models.intelligence import DiscoveryDocument, KnowledgeChunk
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from app.services.circuit_breakers import encode_webhook_body, sign_nexus_payload
from app.services.ingestion_service import ingest_discovery_document
from tests.conftest import FakeGeminiTransport


async def test_workflow_copilot_is_scoped_and_system_status_requires_admin(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    settings = test_settings.model_copy(update={"nexus_webhook_secret": "synthetic-relay-secret"})
    company = Client(name="Synthetic First Company")
    other_company = Client(name="Synthetic Second Company")
    employee = User(
        email="employee@example.test", full_name="Test employee", role="consultant",
        hashed_password="unused",
    )
    admin = User(
        email="admin@example.test", full_name="Test admin", role="admin", hashed_password="unused"
    )
    db_session.add_all([company, other_company, employee, admin])
    await db_session.flush()
    db_session.add_all([
        CompanyAccess(user_id=employee.id, client_id=company.id),
        TelemetryEvent(workflow_id="WF-B1", event_type="heartbeat", status="ok"),
        TelemetryEvent(workflow_id="WF-E1", event_type="execution_error", status="error",
                       client_id=company.id, payload={"hidden": "diagnostic internal detail"}),
        TelemetryEvent(workflow_id="Other Company", event_type="execution_error", status="error",
                       client_id=other_company.id),
    ])
    await db_session.commit()
    for org, filename in [(company, "own-evidence.txt"), (other_company, "other-evidence.txt")]:
        await ingest_discovery_document(
            db_session, client=org, filename=filename, raw_bytes=None,
            raw_text="The order desk receives and checks the purchase order.",
            content_type="text/plain", program_id=None, actor="tests", pii_engine=pii_engine,
            safe_gemini=None, settings=settings,
        )
    own_chunk = await db_session.scalar(
        select(KnowledgeChunk).where(KnowledgeChunk.client_id == company.id)
    )
    assert own_chunk is not None
    db_session.add_all([
        KnowledgeChunk(
            document_id=own_chunk.document_id, client_id=company.id, chunk_index=1,
            content="The order desk also verifies the quantities.",
            citation="Test fragment", embedding=own_chunk.embedding,
        ),
        DiscoveryDocument(
            client_id=company.id, filename="pending.txt", sha256_hash="a" * 64, created_by="tests"
        ),
    ])
    await db_session.commit()
    transport = FakeGeminiTransport(response_template="The order desk receives orders [SRC_1].")
    gemini = SafeGeminiClient(
        settings=settings, pii_engine=pii_engine, vault_service=vault_service,
        egress_guard=egress_guard, rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=transport,
    )
    app = create_app()
    session_factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def provide_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_safe_gemini_client] = lambda: gemini

    def bearer(user: User) -> dict[str, str]:
        token = create_access_token(
            str(user.id), secret_key=settings.jwt_secret_key,
            extra_claims={"company_id": str(company.id)},
        )
        return {"Authorization": f"Bearer {token}"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        relay = "/api/v1/privacy/copilot-relay"

        async def submit(
            org: Client, *, signed: bool = True, question: str = "Where are purchase orders received?"
        ):
            body = encode_webhook_body({
                "query": question, "client_id": str(org.id),
                "user_id": str(employee.id),
            })
            headers = {
                "Content-Type": "application/json",
                "X-Nexus-Webhook-Secret": settings.nexus_webhook_secret,
            }
            if signed:
                headers["X-Nexus-Signature"] = sign_nexus_payload(body, settings.nexus_webhook_secret)
            return await api.post(relay, content=body, headers=headers)

        assert (await submit(company, signed=False)).status_code == 401
        assert (await submit(other_company)).status_code == 403
        reply = await submit(company)
        assert reply.status_code == 200 and "[S1]" in reply.json()["answer_markdown"]
        assert {item["filename"] for item in reply.json()["citations"]} == {"own-evidence.txt"}
        assert reply.json()["proposed_actions"] == []
        assert '"documents_indexed": 1' in transport.calls[0]["prompt"]

        count = "Hola. Cuantas documentos tiene el RAG (Knowledge base)?"
        assert (await submit(other_company, question=count)).status_code == 403
        inventory = (await submit(company, question=count)).json()
        assert inventory["mode"] == "rag_inventory"
        assert "**1 documento indexado**" in inventory["answer_markdown"]
        assert "**2 fragmentos**" in inventory["answer_markdown"]
        assert inventory["grounding"]["knowledge_inventory"] == {
            "documents_registered": 2, "documents_indexed": 1, "fragments": 2,
        }
        assert inventory["citations"] == inventory["proposed_actions"] == []

        settings.privacy_mode = "local_only"
        assert (await submit(company)).status_code == 403
        direct = await api.post(
            "/api/v1/copilot/query", headers=bearer(employee),
            json={"query": "How many documents are in the knowledge base?", "use_n8n_agent": True},
        )
        assert direct.status_code == 200 and "**1 indexed document**" in direct.json()["answer_markdown"]
        assert transport.call_count == 1

        status = "/api/v1/automation/system-status"
        assert (await api.get(status, headers=bearer(employee))).status_code == 403
        admin_status = await api.get(status, headers=bearer(admin))
        assert admin_status.status_code == 200 and admin_status.json()["last_heartbeat"]
        assert {event["workflow"] for event in admin_status.json()["recent_errors"]} == {"WF-E1"}
        assert "diagnostic internal detail" not in admin_status.text
