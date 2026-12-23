from __future__ import annotations

import json
import math

import httpx
import pytest
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal
from app.api.v1.endpoints.ingestion import search_client_rag
from app.core.config import Settings
from app.core.exceptions import (
    ExternalEgressBlockedError,
    GeminiConfigurationError,
    GeminiProviderError,
)
from app.db.models.crm import Client
from app.db.models.intelligence import DiscoveryDocument, KnowledgeChunk
from app.db.models.llm_audit import LLMEgressAuditLog
from app.db.models.user import User
from app.db.seed import DEMO_USER_EMAIL, seed_initial_data
from app.infrastructure.llm import (
    AsyncTokenBucketRateLimiter,
    GeminiGenerationRequest,
    GoogleGenAITransport,
    OpenAICompatibleTransport,
    SafeGeminiClient,
    build_transport,
)
from app.infrastructure.llm.openai_compatible import fit_dimensions
from app.services.embeddings import search_knowledge_chunks

BASE = "http://model.test/v1"


class Answer(BaseModel):
    total: int


def _transport(handler, **kwargs) -> OpenAICompatibleTransport:
    return OpenAICompatibleTransport(
        BASE, "secret-key", retry_base_delay=0, http_transport=httpx.MockTransport(handler), **kwargs
    )


def _chat(content: str) -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "choices": [{"message": {"content": content}}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
        },
    )


@pytest.fixture
def own_model_settings(test_settings: Settings) -> Settings:
    return test_settings.model_copy(
        update={
            "gemini_api_key": "",
            "llm_provider": "openai_compatible",
            "llm_base_url": BASE,
            "llm_model": "llama3.1",
            "llm_embedding_model": "nomic-embed-text",
        }
    )


def test_provider_selection(test_settings: Settings, own_model_settings: Settings) -> None:
    assert isinstance(build_transport(test_settings), GoogleGenAITransport)
    assert isinstance(build_transport(own_model_settings), OpenAICompatibleTransport)
    assert own_model_settings.llm_configured
    assert own_model_settings.active_llm_model == "llama3.1"
    assert not own_model_settings.model_copy(update={"llm_model": ""}).llm_configured
    # A leftover Gemini key must not make an unfinished own-model setup look ready.
    assert not own_model_settings.model_copy(
        update={"llm_base_url": "", "gemini_api_key": "x"}
    ).llm_configured


async def test_structured_answer_strips_reasoning_and_fences() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == f"{BASE}/chat/completions"
        assert request.headers["authorization"] == "Bearer secret-key"
        seen.append(json.loads(request.content))
        return _chat('<think>hmm {"total": 1}</think>\n```json\n{"total": 7}\n```')

    res = await _transport(handler).generate(
        model="m", prompt="p", system_instruction="s", response_schema=Answer
    )
    assert Answer.model_validate_json(res.text).total == 7
    assert res.total_tokens == 5
    assert seen[0]["response_format"] == {"type": "json_object"}
    assert "JSON Schema" in seen[0]["messages"][0]["content"]


async def test_retries_without_response_format_when_unsupported() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        return httpx.Response(400) if "response_format" in body else _chat('{"total": 1}')

    res = await _transport(handler).generate(
        model="m", prompt="p", system_instruction=None, response_mime_type="application/json"
    )
    assert res.text == '{"total": 1}'


@pytest.mark.parametrize(
    ("status", "code", "calls"),
    [
        (401, "llm_auth_failed", 1),
        (404, "llm_model_not_found", 1),
        (429, "gemini_upstream_rate_limit", 1),
        (503, "gemini_upstream_unavailable", 3),
    ],
)
async def test_http_errors_are_mapped(status: int, code: str, calls: int) -> None:
    count = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal count
        count += 1
        return httpx.Response(status, text="secret-key echoed by server")

    with pytest.raises(GeminiProviderError) as err:
        await _transport(handler).generate(model="m", prompt="p", system_instruction=None)
    assert err.value.error_code == code
    assert "secret-key" not in err.value.message
    assert count == calls


async def test_missing_base_url_is_a_configuration_error() -> None:
    with pytest.raises(GeminiConfigurationError):
        await OpenAICompatibleTransport("").generate(
            model="m", prompt="p", system_instruction=None
        )


async def test_embeddings_are_ordered_and_fitted() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "data": [
                    {"index": 1, "embedding": [0.0, 2.0]},
                    {"index": 0, "embedding": [3.0, 0.0]},
                ]
            },
        )

    vecs = await _transport(handler).embed(
        model="e", texts=["a", "b"], task_type="X", output_dimensionality=4
    )
    assert vecs == [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0]]


def test_projection_keeps_similar_vectors_close() -> None:
    a = [math.sin(i) for i in range(768)]
    near = [v + 0.05 * math.cos(3 * i) for i, v in enumerate(a)]
    far = [math.cos(i * 1.7) for i in range(768)]
    pa, pn, pf = (fit_dimensions(v, 256) for v in (a, near, far))
    assert len(pa) == 256
    assert sum(x * y for x, y in zip(pa, pn, strict=True)) > 0.95
    assert abs(sum(x * y for x, y in zip(pa, pf, strict=True))) < 0.35


async def test_own_model_stays_behind_the_pii_firewall(
    db_session: AsyncSession,
    own_model_settings: Settings,
    pii_engine,
    vault_service,
    egress_guard,
) -> None:
    sent: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request.content.decode())
        return _chat("ok [EMAIL_1]")

    def client(settings: Settings) -> SafeGeminiClient:
        return SafeGeminiClient(
            settings=settings,
            pii_engine=pii_engine,
            vault_service=vault_service,
            egress_guard=egress_guard,
            rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=5, max_rpd=50),
            transport=_transport(handler),
        )

    req = GeminiGenerationRequest(prompt="Escribe a carlos@acmelogistica.example hoy.")
    res = await client(own_model_settings).generate_text(db_session, req)
    assert "carlos@acmelogistica.example" not in sent[0]
    assert "carlos@acmelogistica.example" in res.rehydrated_response
    log = (await db_session.execute(select(LLMEgressAuditLog))).scalars().one()
    assert (log.provider, log.model) == ("openai_compatible", "llama3.1")

    with pytest.raises(ExternalEgressBlockedError):
        await client(
            own_model_settings.model_copy(update={"privacy_mode": "local_only"})
        ).generate_text(db_session, req)
    assert len(sent) == 1


async def test_first_boot_uses_the_wizard_account_and_company(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    own = test_settings.model_copy(
        update={
            "nexus_admin_email": "Owner@Example.test",
            "nexus_admin_password": "a-long-password",
            "nexus_company_name": "Acme",
            "seed_demo_data": False,
        }
    )
    await seed_initial_data(db_session, settings=own)
    await seed_initial_data(db_session, settings=own)
    users = (await db_session.execute(select(User))).scalars().all()
    assert [(u.email, u.role) for u in users] == [("owner@example.test", "admin")]
    assert (await db_session.execute(select(Client.name))).scalars().all() == ["Acme"]


async def test_first_boot_defaults_to_the_demo(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    await seed_initial_data(db_session, settings=test_settings)
    assert (await db_session.execute(select(User.email))).scalars().all() == [DEMO_USER_EMAIL]
    assert len((await db_session.execute(select(Client.id))).scalars().all()) == 3


async def test_search_still_works_when_the_indexing_model_is_gone(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    company, other = Client(name="Acme"), Client(name="Other")
    db_session.add_all([company, other])
    await db_session.flush()
    for owner in (company, other):
        doc = DiscoveryDocument(client_id=owner.id, filename="a.txt", sha256_hash="0" * 64, created_by="t")
        db_session.add(doc)
        await db_session.flush()
        db_session.add(
            KnowledgeChunk(
                document_id=doc.id,
                client_id=owner.id,
                chunk_index=0,
                content="Invoice approval waits for the warehouse",
                embedding=[1.0] + [0.0] * 255,
                chunk_metadata={"embedding_space": "retired-model@256"},
            )
        )
    await db_session.commit()
    hits = await search_knowledge_chunks(
        db_session, query="invoice approval", client_id=company.id, settings=test_settings
    )
    assert [h["client_id"] for h in hits] == [str(company.id)]
    assert not await search_knowledge_chunks(
        db_session, query="zebra", client_id=company.id, settings=test_settings
    )


async def test_search_endpoint_queries_the_provider_index(
    db_session: AsyncSession, test_settings: Settings, monkeypatch
) -> None:
    """Regression: /ingestion/search ignored the provider space, so those documents had no hits."""
    seen: dict = {}

    async def fake_search(_db, **kwargs):
        seen.update(kwargs)
        return []

    monkeypatch.setattr("app.api.v1.endpoints.ingestion.search_knowledge_chunks", fake_search)
    client = object()
    await search_client_rag(
        q="stock",
        db=db_session,
        principal=AuthPrincipal(actor_name="t", user_id=None, role="admin"),
        safe_gemini=client,
        settings=test_settings,
    )
    assert seen["safe_gemini"] is client
    assert seen["settings"] is test_settings
