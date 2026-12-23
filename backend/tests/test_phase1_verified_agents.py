from __future__ import annotations

import json

import httpx
from httpx import ASGITransport
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_safe_gemini_client
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess
from app.db.models.immutable_report import AuditEvent
from app.db.seed import seed_initial_data
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from tests.conftest import FakeGeminiTransport


def _make_app(db_session: AsyncSession, settings: Settings, safe_gemini: SafeGeminiClient):
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_safe_gemini_client] = lambda: safe_gemini
    return app


async def test_phase1_latest_run_persists_evaluation(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """GET /processes/{id}/latest-run returns null before eval and exact persisted run afterward."""
    await seed_initial_data(db_session)
    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(),
    )
    app = _make_app(db_session, test_settings, safe_gemini)
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        proc = (await db_session.execute(select(BusinessProcess).limit(1))).scalar_one()

        empty_resp = await client.get(f"/api/v1/processes/{proc.id}/latest-run")
        assert empty_resp.status_code == 200
        assert empty_resp.json() is None

        eval_resp = await client.post(f"/api/v1/processes/{proc.id}/evaluate-methodologies")
        assert eval_resp.status_code == 200
        eval_body = eval_resp.json()

        latest_resp = await client.get(f"/api/v1/processes/{proc.id}/latest-run")
        assert latest_resp.status_code == 200
        latest = latest_resp.json()
        assert latest["run_id"] == eval_body["run_id"]
        assert latest["opi_p"]["score"] == eval_body["opi_p"]["score"]


async def test_phase1_executive_storyteller_multi_audience_and_numeric_lock(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """Executive Storyteller validates placeholders, supports CEO/CFO/Ops, and rejects hallucinated figures."""
    await seed_initial_data(db_session)
    proc = (await db_session.execute(select(BusinessProcess).limit(1))).scalar_one()

    # 1. Valid locked-placeholder LLM prose -> passes numeric lock!
    ok_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(
            response_template=(
                "## CEO Strategic Thesis\n"
                "Executing this roadmap captures {{ANNUAL_SAVINGS}} and {{NPV_3YR}} "
                "with payback in {{PAYBACK}} while lifting OPI-P from {{OPI_P}}."
            )
        ),
    )
    app_ok = _make_app(db_session, test_settings, ok_gemini)
    async with httpx.AsyncClient(transport=ASGITransport(app=app_ok), base_url="http://test") as client:
        for aud in ("ceo", "cfo", "operations"):
            resp = await client.post(
                "/api/v1/intelligence/executive-story",
                json={"process_id": str(proc.id), "audience": aud, "use_llm": True},
            )
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert body["audience"] == aud
            assert body["verification_mode"] == "gemini_numeric_verified"
            assert body["numeric_lock_passed"] is True
            assert "{{ANNUAL_SAVINGS}}" not in body["content_markdown"]

    # 2. Hallucinated currency figure -> rejected & AuditEvent(action='llm_rejected') logged!
    bad_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(
            response_template="## CFO Note\nWe guarantee 777,999 EUR in instant profit and 94% savings."
        ),
    )
    app_bad = _make_app(db_session, test_settings, bad_gemini)
    async with httpx.AsyncClient(transport=ASGITransport(app=app_bad), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/intelligence/executive-story",
            json={"process_id": str(proc.id), "audience": "cfo", "use_llm": True},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["llm_rejected"] is True
        assert body["verification_mode"] == "deterministic_local"
        assert "777,999" not in body["content_markdown"]

    rejected_logs = (
        await db_session.execute(
            select(AuditEvent).where(
                AuditEvent.entity_type == "executive_story",
                AuditEvent.action == "llm_rejected",
            )
        )
    ).scalars().all()
    assert len(rejected_logs) >= 1


async def test_phase1_discovery_gap_hunter_contradictions_and_quote_match(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """Gap Hunter abstains on 0 docs, detects cross-doc contradictions, and discards unanchored quotes."""
    await seed_initial_data(db_session)

    # LLM returns 1 REAL verbatim quote + 1 HALLUCINATED quote -> verifier must keep real & discard fake
    llm_payload = json.dumps(
        {
            "contradictions": [
                {
                    "topic": "Fabricated SLA clash",
                    "detail": "Invented discrepancy",
                    "quote_a": "This sentence never existed anywhere in the transcript corpus",
                    "quote_b": "Another totally invented quote from nowhere",
                },
                {
                    "topic": "Manual Excel bottlenecks",
                    "detail": "Transcripts emphasize heavy manual copy-paste into Excel",
                    "quote_a": "tardamos 45 minutos copiando facturas en Excel manualmente",
                    "quote_b": "",
                },
            ],
            "missing_data_gaps": ["Missing ERP webhook authentication documentation"],
            "followup_questions": [
                {
                    "target_role": "IT Owner",
                    "question": "Does the ERP support idempotent REST webhooks for invoice creation?",
                    "why_it_matters": "Determines n8n connector tier",
                    "supporting_quote": "completely hallucinated citation text that does not exist",
                }
            ],
        }
    )
    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(response_template=llm_payload),
    )
    app = _make_app(db_session, test_settings, safe_gemini)

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        clients = (await client.get("/api/v1/clients")).json()
        cid = clients[0]["id"]

        # 0 documents -> insufficient_evidence abstention rule!
        empty = await client.post("/api/v1/ingestion/gap-hunter", json={"client_id": cid, "use_llm": True})
        assert empty.status_code == 200
        assert empty.json()["status"] == "insufficient_evidence"

        # Upload 2 interviews with conflicting monthly volume (100 vs 400) & touch time
        r1 = await client.post(
            "/api/v1/ingestion/upload",
            data={
                "client_id": cid,
                "filename_override": "interview_sales.txt",
                "text_content": "Recibimos 100 pedidos al mes y tardamos 45 minutos copiando facturas en Excel manualmente.",
                "use_llm": "false",
            },
        )
        assert r1.status_code == 201
        r2 = await client.post(
            "/api/v1/ingestion/upload",
            data={
                "client_id": cid,
                "filename_override": "interview_finance.txt",
                "text_content": "Procesamos 400 pedidos al mes y tardamos 15 minutos validando cada orden en el ERP.",
                "use_llm": "false",
            },
        )
        assert r2.status_code == 201

        gh = await client.post("/api/v1/ingestion/gap-hunter", json={"client_id": cid, "use_llm": True})
        assert gh.status_code == 200, gh.text
        body = gh.json()
        assert body["status"] == "ok"
        assert body["documents_analyzed"] == 2
        assert body["discarded_unanchored_quotes"] >= 2
        topics = [c["topic"] for c in body["contradictions"]]
        assert "Monthly Volume Discrepancy" in topics
        assert "Manual Excel bottlenecks" in topics
        assert "Fabricated SLA clash" not in topics


async def test_phase1_adr_devils_advocate_strict_id_grounding(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """ADR Critic strictly strips hallucinated node/risk/ADR IDs while preserving real grounded IDs."""
    llm_resp = json.dumps(
        {
            "verdict_summary": "High blast-radius change requiring phased rollout behind feature flag.",
            "pre_mortem_scenarios": [
                {
                    "failure_mode": "ERP sync timeout during peak billing",
                    "trigger": "Synchronous call blocks worker pool",
                    "mitigation": "Use async queue with dead-letter retry",
                }
            ],
            "alternatives": [
                {
                    "option": "Async Event Bus via n8n Queue",
                    "pros": ["Decouples ERP downtime"],
                    "cons": ["Eventual consistency"],
                }
            ],
            "blind_spots": ["Missing idempotency key specification"],
            "referenced_node_ids": ["node_real_1", "node_hallucinated_999"],
            "referenced_risk_ids": ["risk_real_1", "risk_fake_888"],
            "referenced_adr_ids": ["adr_real_1", "adr_phantom_777"],
        }
    )
    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(response_template=llm_resp),
    )
    app = _make_app(db_session, test_settings, safe_gemini)

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/intelligence/adr-critic",
            json={
                "title": "Switch ERP Posting to Async Webhook",
                "context": "Synchronous ERP calls time out on Fridays.",
                "decision": "Queue postings through local n8n webhook.",
                "consequences": "Needs idempotency keys.",
                "tags": ["erp", "n8n"],
                "nodes": [
                    {"id": "node_real_1", "name": "ERP Connector", "type": "service", "critical": True}
                ],
                "risks": [
                    {"id": "risk_real_1", "title": "Duplicate invoice posting", "rpn": 60, "status": "open"}
                ],
                "existing_adrs": [
                    {"id": "adr_real_1", "title": "Local PII Firewall Policy", "status": "accepted"}
                ],
                "use_llm": True,
            },
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["verification_mode"] == "gemini_id_grounded"
        assert [n["id"] for n in data["referenced_nodes"]] == ["node_real_1"]
        assert data["referenced_risk_ids"] == ["risk_real_1"]
        assert data["referenced_adr_ids"] == ["adr_real_1"]
        assert set(data["stripped_invalid_ids"]) == {
            "node:node_hallucinated_999",
            "risk:risk_fake_888",
            "adr:adr_phantom_777",
        }


async def test_gap_hunter_scoped_to_process_ignores_other_processes_evidence(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """A selected process only compares its own linked evidence, never unrelated volumes."""
    import uuid

    from app.db.models.intelligence import ProcessEvidence

    await seed_initial_data(db_session)
    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(response_template="{}"),
    )
    app = _make_app(db_session, test_settings, safe_gemini)

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        cid = (await client.get("/api/v1/clients")).json()[0]["id"]

        async def upload(name: str, text: str) -> str:
            resp = await client.post(
                "/api/v1/ingestion/upload",
                data={
                    "client_id": cid,
                    "filename_override": name,
                    "text_content": text,
                    "use_llm": "false",
                },
            )
            assert resp.status_code == 201, resp.text
            return resp.json()["id"]

        doc_interview = await upload(
            "invoice_interview.txt", "We receive 640 invoices per month and re-key each one manually."
        )
        doc_notes = await upload(
            "invoice_meeting_notes.md", "Monthly volume reviewed: 900 invoices. Rework remains high."
        )
        await upload("shipping_interview.txt", "We handle 95 tickets per month by email.")

        process = BusinessProcess(client_id=uuid.UUID(cid), name="Supplier Invoice & PO Matching")
        db_session.add(process)
        await db_session.flush()
        for doc_id in (doc_interview, doc_notes):
            db_session.add(
                ProcessEvidence(
                    process_id=process.id,
                    document_id=uuid.UUID(doc_id),
                    client_id=uuid.UUID(cid),
                )
            )
        await db_session.commit()

        scoped = await client.post(
            "/api/v1/ingestion/gap-hunter",
            json={"client_id": cid, "use_llm": False, "process_id": str(process.id)},
        )
        assert scoped.status_code == 200, scoped.text
        body = scoped.json()
        assert body["process_id"] == str(process.id)
        assert body["documents_analyzed"] == 2
        volume = [c for c in body["contradictions"] if c["topic"] == "Monthly Volume Discrepancy"]
        assert len(volume) == 1
        assert "640" in volume[0]["detail"] and "900" in volume[0]["detail"]
        assert "shipping_interview.txt" not in json.dumps(body)

        company = await client.post(
            "/api/v1/ingestion/gap-hunter", json={"client_id": cid, "use_llm": False}
        )
        assert company.json()["documents_analyzed"] == 3
        assert company.json()["process_id"] is None

        empty = BusinessProcess(client_id=uuid.UUID(cid), name="Returns Authorization")
        db_session.add(empty)
        await db_session.commit()
        none_linked = await client.post(
            "/api/v1/ingestion/gap-hunter",
            json={"client_id": cid, "use_llm": False, "process_id": str(empty.id)},
        )
        assert none_linked.json()["status"] == "insufficient_evidence"

        missing = await client.post(
            "/api/v1/ingestion/gap-hunter",
            json={"client_id": cid, "use_llm": False, "process_id": str(uuid.uuid4())},
        )
        assert missing.status_code == 404
