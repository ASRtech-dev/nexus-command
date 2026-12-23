"""AI quality track: Gemini embeddings, hybrid RAG grounding, As-Is synthesis, LLM To-Be redesign."""

from __future__ import annotations

import json
import math

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_safe_gemini_client
from app.core.config import Settings, get_settings
from app.core.exceptions import ExternalEgressBlockedError
from app.db.models.crm import BusinessProcess, Client
from app.db.models.intelligence import KnowledgeChunk, ProcessEvidence
from app.db.models.llm_audit import LLMEgressAuditLog
from app.db.seed import seed_initial_data
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from app.services.as_is_synthesizer import synthesize_as_is_from_evidence
from app.services.embeddings import (
    LOCAL_EMBEDDING_SPACE,
    hybrid_rerank,
    search_knowledge_chunks,
)
from app.services.ingestion_service import ingest_discovery_document, reindex_client_chunks
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.process_generator import (
    _validate_grounding,
    optimize_existing_process,
    run_copilot_query,
)
from app.services.roi_engine import build_automation_recommendations
from tests.conftest import FakeGeminiTransport

GEMINI_SPACE = "gemini-embedding-001@256"
INTERVIEW = (
    "The order desk receives every purchase order by email and re-keys it manually into "
    "the Excel tracker. That manual re-key takes about 18 minutes per order. "
    "Afterwards the warehouse checks stock in the ERP and the finance team reconciles "
    "payments against the bank statement at the end of each week."
)


class FailingTransport(FakeGeminiTransport):
    async def generate(self, **kwargs: object):  # type: ignore[override]
        raise RuntimeError("synthetic provider outage")

    async def embed(self, **kwargs: object):  # type: ignore[override]
        raise RuntimeError("synthetic embedding outage")


def _safe(
    settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
    transport: FakeGeminiTransport,
) -> SafeGeminiClient:
    return SafeGeminiClient(
        settings=settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=100, max_rpd=1000),
        transport=transport,
    )


async def _as_is_process(db: AsyncSession) -> tuple[BusinessProcess, Client]:
    await seed_initial_data(db)
    for proc in (await db.execute(select(BusinessProcess))).scalars():
        if any(n.get("id") == "manual_excel" for n in proc.graph_nodes or []):
            client = await db.get(Client, proc.client_id)
            assert client is not None
            return proc, client
    raise AssertionError("seed process with manual_excel not found")


# ==================== 1. GEMINI EMBEDDINGS THROUGH THE FIREWALL ====================


async def test_embed_texts_pseudonymizes_audits_and_normalizes(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    transport = FakeGeminiTransport()
    safe = _safe(test_settings, pii_engine, vault_service, egress_guard, transport)
    res = await safe.embed_texts(
        db_session,
        ["Write to leak.person@example.com about the invoice backlog.", "Stock check in ERP."],
        task_type="RETRIEVAL_DOCUMENT",
    )
    assert len(res.vectors) == 2
    for vec in res.vectors:
        assert len(vec) == 256
        assert math.isclose(math.sqrt(sum(v * v for v in vec)), 1.0, rel_tol=1e-6)
    sent = " ".join(transport.embed_calls[0]["texts"])  # type: ignore[arg-type]
    assert "leak.person@example.com" not in sent
    rows = (await db_session.execute(select(LLMEgressAuditLog))).scalars().all()
    assert [r.status for r in rows] == ["success"]
    assert rows[0].operation == "rag_embedding"
    assert "leak.person" not in repr(rows[0].__dict__)


async def test_embed_texts_blocked_in_local_only(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    settings = test_settings.model_copy(update={"privacy_mode": "local_only"})
    transport = FakeGeminiTransport()
    safe = _safe(settings, pii_engine, vault_service, egress_guard, transport)
    with pytest.raises(ExternalEgressBlockedError):
        await safe.embed_texts(db_session, ["anything"], task_type="RETRIEVAL_QUERY")
    assert transport.embed_calls == []


async def test_ingestion_uses_gemini_space_and_falls_back_to_local(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    _, client = await _as_is_process(db_session)
    settings = test_settings.model_copy(update={"rag_embedding_provider": "gemini"})
    transport = FakeGeminiTransport()
    safe = _safe(settings, pii_engine, vault_service, egress_guard, transport)
    doc, _, chunks = await ingest_discovery_document(
        db_session,
        client=client,
        filename="order-desk.txt",
        raw_bytes=None,
        raw_text=INTERVIEW,
        content_type="text/plain",
        program_id=None,
        actor="test",
        pii_engine=pii_engine,
        safe_gemini=safe,
        settings=settings,
    )
    assert chunks >= 1
    rows = (
        await db_session.execute(select(KnowledgeChunk).where(KnowledgeChunk.document_id == doc.id))
    ).scalars().all()
    assert {r.chunk_metadata["embedding_space"] for r in rows} == {GEMINI_SPACE}

    hits = await search_knowledge_chunks(
        db_session,
        query="manual re-key of purchase orders",
        client_id=client.id,
        top_k=3,
        settings=settings,
        safe_gemini=safe,
    )
    assert hits and hits[0]["embedding_space"] == GEMINI_SPACE
    assert {"lexical_score", "hybrid_score"} <= set(hits[0])

    # Provider outage during reindex: chunks fall back to the local space (still searchable)
    failing = _safe(settings, pii_engine, vault_service, egress_guard, FailingTransport())
    res = await reindex_client_chunks(
        db_session, client=client, actor="test", safe_gemini=failing, settings=settings
    )
    assert res["embedding_space"] == LOCAL_EMBEDDING_SPACE
    local_hits = await search_knowledge_chunks(
        db_session, query="manual re-key of purchase orders", client_id=client.id, top_k=3
    )
    assert local_hits and local_hits[0]["embedding_space"] == LOCAL_EMBEDDING_SPACE


# ==================== 2. HYBRID RERANK + GROUNDING ====================


def test_hybrid_rerank_is_deterministic_and_lexical_aware() -> None:
    cands = [
        {"chunk_id": "b", "content": "Weekly team lunch schedule", "similarity": 0.5},
        {"chunk_id": "a", "content": "Invoice approval waits for finance", "similarity": 0.5},
        {"chunk_id": "c", "content": "Weekly team lunch schedule", "similarity": 0.5},
    ]
    first = hybrid_rerank("invoice approval delay", cands, top_k=3)
    second = hybrid_rerank("invoice approval delay", list(reversed(cands)), top_k=3)
    assert [h["chunk_id"] for h in first] == [h["chunk_id"] for h in second] == ["a", "b", "c"]
    assert first[0]["lexical_score"] > 0 and first[1]["lexical_score"] == 0
    assert first[0]["hybrid_score"] == round(0.65 * 0.5 + 0.35 * first[0]["lexical_score"], 4)


def test_validate_grounding_strips_unknown_markers() -> None:
    cleaned, grounding = _validate_grounding("Orders re-keyed [S2]. Invented [S9]. Also [S1][S2].", 2)
    assert "[S9]" not in cleaned
    assert grounding["cited_source_ids"] == ["S1", "S2"]
    assert grounding["invalid_markers_removed"] == 1
    assert grounding["uncited"] is False
    _, none = _validate_grounding("No evidence here.", 3)
    assert none["uncited"] is True


async def test_copilot_returns_labelled_sources_and_grounding(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    _, client = await _as_is_process(db_session)
    await ingest_discovery_document(
        db_session,
        client=client,
        filename="order-desk.txt",
        raw_bytes=None,
        raw_text=INTERVIEW,
        content_type="text/plain",
        program_id=None,
        actor="test",
        pii_engine=pii_engine,
        safe_gemini=None,
        settings=test_settings,
    )
    transport = FakeGeminiTransport(
        response_template="Orders are re-keyed manually into Excel [SRC_1]. Unsupported claim [SRC_7]."
    )
    safe = _safe(test_settings, pii_engine, vault_service, egress_guard, transport)
    res = await run_copilot_query(
        db_session,
        query="How are purchase orders entered?",
        client_id=client.id,
        safe_gemini=safe,
        settings=test_settings,
    )
    assert res["mode"] == "gemini_pii_redacted"
    assert "[S7]" not in res["answer_markdown"]
    assert res["grounding"]["cited_source_ids"] == ["S1"]
    cit = res["citations"][0]
    assert cit["source_id"] == "S1" and cit["chunk_id"] and cit["document_id"]
    prompt = transport.calls[0]["prompt"] or ""
    assert "[SRC_1]" in prompt and "evidence_sources" in prompt


# ==================== 3. AS-IS SYNTHESIS FROM ALL EVIDENCE ====================


async def _linked_evidence(
    db: AsyncSession, settings: Settings, pii_engine: PIIAnonymizerEngine
) -> tuple[BusinessProcess, Client, str]:
    proc, client = await _as_is_process(db)
    doc, _, _ = await ingest_discovery_document(
        db,
        client=client,
        filename="order-desk.txt",
        raw_bytes=None,
        raw_text=INTERVIEW,
        content_type="text/plain",
        program_id=None,
        actor="test",
        pii_engine=pii_engine,
        safe_gemini=None,
        settings=settings,
    )
    db.add(ProcessEvidence(process_id=proc.id, document_id=doc.id, client_id=client.id))
    await db.commit()
    return proc, client, doc.transcript_redacted


def _synthesis_json(quote_a: str, quote_b: str) -> str:
    return json.dumps(
        {
            "process_name": "Order intake (As-Is)",
            "steps": [
                {
                    "id": "receive",
                    "name": "Receive order email",
                    "role_lane": "Order Desk",
                    "system": "Email",
                    "duration_min": 3,
                    "wait_min": 30,
                    "pain_points": [],
                    "evidence": [{"doc_ref": "D1", "quote": quote_a}],
                },
                {
                    "id": "rekey",
                    "name": "Re-key into Excel",
                    "role_lane": "Order Desk",
                    "system": "Excel",
                    "duration_min": 18,
                    "wait_min": 60,
                    "pain_points": [
                        {"description": "Manual re-key", "severity": 4, "quote": quote_b}
                    ],
                    "evidence": [{"doc_ref": "D1", "quote": quote_b}],
                },
                {
                    "id": "stock",
                    "name": "Check stock in ERP",
                    "role_lane": "Warehouse",
                    "system": "ERP",
                    "duration_min": 9999,
                    "wait_min": 10,
                    "pain_points": [],
                    "evidence": [],
                },
            ],
            "edges": [
                {"source": "receive", "target": "rekey"},
                {"source": "rekey", "target": "stock"},
                {"source": "stock", "target": "receive"},
                {"source": "rekey", "target": "ghost"},
            ],
            "volume_per_month": 600,
            "error_rate_pct": 8.5,
            "detected_systems": ["Email", "Excel", "ERP"],
        }
    )


async def test_as_is_synthesis_anchors_quotes_and_writes_nothing(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    proc, client, transcript = await _linked_evidence(db_session, test_settings, pii_engine)
    assert "receives every purchase order by email" in transcript
    before_nodes = list(proc.graph_nodes)
    before_count = (await db_session.execute(select(func.count(BusinessProcess.id)))).scalar_one()
    transport = FakeGeminiTransport(
        response_template=_synthesis_json(
            "receives every purchase order by email",
            "re-keys it manually into the Excel tracker",
        )
    )
    # schema bounds reject 9999 min: the whole LLM draft is discarded -> deterministic fallback
    safe = _safe(test_settings, pii_engine, vault_service, egress_guard, transport)
    res = await synthesize_as_is_from_evidence(
        db_session, process=proc, client=client, use_llm=True, safe_gemini=safe,
        settings=test_settings,
    )
    assert res["mode"] == "deterministic_fallback"

    transport._response_template = _synthesis_json(
        "receives every purchase order by email",
        "re-keys it manually into the Excel tracker",
    ).replace("9999", "12")
    res = await synthesize_as_is_from_evidence(
        db_session, process=proc, client=client, use_llm=True, safe_gemini=safe,
        settings=test_settings,
    )
    assert res["mode"] == "gemini_evidence_verified"
    assert res["validation"]["anchored_ratio"] == 1.0
    steps = {s["id"]: s for s in res["draft"]["steps"]}
    assert steps["receive"]["evidence_status"] == "verified"
    assert steps["stock"]["evidence_status"] == "unverified"
    assert any("cycle" in w for w in res["validation"]["warnings"])
    edge_pairs = {(e["source"], e["target"]) for e in res["draft"]["graph_edges"]}
    assert ("stock", "receive") not in edge_pairs
    assert res["source_documents"][0]["doc_ref"] == "D1"
    sent = transport.calls[-1]["prompt"] or ""
    assert "[DOC_1] order-desk.txt" in sent

    await db_session.refresh(proc)
    assert proc.graph_nodes == before_nodes
    after_count = (await db_session.execute(select(func.count(BusinessProcess.id)))).scalar_one()
    assert after_count == before_count


async def test_as_is_synthesis_unanchored_quotes_fall_back(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    proc, client, _ = await _linked_evidence(db_session, test_settings, pii_engine)
    transport = FakeGeminiTransport(
        response_template=_synthesis_json(
            "the CEO personally approves every single order", "orders are faxed twice a day"
        ).replace("9999", "12")
    )
    safe = _safe(test_settings, pii_engine, vault_service, egress_guard, transport)
    res = await synthesize_as_is_from_evidence(
        db_session, process=proc, client=client, use_llm=True, safe_gemini=safe,
        settings=test_settings,
    )
    assert res["mode"] == "deterministic_fallback"
    assert res["validation"]["anchored_ratio"] == 0.0
    assert res["validation"]["dropped"] >= 3
    assert len(res["draft"]["graph_nodes"]) >= 3


async def test_as_is_draft_endpoint_writes_nothing(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    proc, _, _ = await _linked_evidence(db_session, test_settings, pii_engine)
    before_nodes = list(proc.graph_nodes)
    safe = _safe(
        test_settings,
        pii_engine,
        vault_service,
        egress_guard,
        FakeGeminiTransport(
            response_template=_synthesis_json(
                "receives every purchase order by email",
                "re-keys it manually into the Excel tracker",
            ).replace("9999", "12")
        ),
    )
    app = create_app()

    async def _db():
        yield db_session

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_safe_gemini_client] = lambda: safe
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api:
        resp = await api.post(f"/api/v1/processes/{proc.id}/as-is-draft", json={"use_llm": True})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["mode"] == "gemini_evidence_verified"
        assert body["llm_audit_log_id"]
    await db_session.refresh(proc)
    assert proc.graph_nodes == before_nodes


# ==================== 4. LLM TO-BE REDESIGN (MONEY STAYS DETERMINISTIC) ====================


def _redesign_json(nodes: list[dict]) -> str:
    steps = []
    for n in nodes:
        empathy = 5 if n["id"] == "manual_excel" else 1
        steps.append(
            {
                "node_id": n["id"],
                "proposed_action": "KEEP_MANUAL" if empathy == 5 else "AUTOMATE_DETERMINISTIC",
                "rubrics": {
                    "D1": 5, "D2": 5, "D3": 4, "D4": 4, "D5": 2,
                    "D6": 3 if empathy == 5 else 2, "D7": empathy,
                },
                "rationale": "Synthetic redesign rationale.",
            }
        )
    steps.append(
        {
            "node_id": "hallucinated_step",
            "proposed_action": "ELIMINATE",
            "rubrics": {"D1": 1, "D2": 1, "D3": 1, "D4": 1, "D5": 1, "D6": 1, "D7": 1},
            "rationale": "Does not exist.",
        }
    )
    return json.dumps({"steps": steps})


async def test_optimizer_llm_rubrics_change_tier_but_money_is_deterministic(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    proc, client = await _as_is_process(db_session)
    nodes = [dict(n) for n in proc.graph_nodes]
    transport = FakeGeminiTransport(response_template=_redesign_json(nodes))
    safe = _safe(test_settings, pii_engine, vault_service, egress_guard, transport)

    deterministic = await optimize_existing_process(
        db_session, as_is=proc, client=client, actor="test"
    )
    llm = await optimize_existing_process(
        db_session, as_is=proc, client=client, actor="test", use_llm=True,
        safe_gemini=safe, settings=test_settings,
    )
    assert deterministic["mode"] == "deterministic" and deterministic["step_redesign"] == []
    assert llm["mode"] == "gemini_rubrics_verified"
    ids = {s["node_id"] for s in llm["step_redesign"]}
    assert "hallucinated_step" not in ids and ids == {n["id"] for n in nodes}
    rekey = next(s for s in llm["step_redesign"] if s["node_id"] == "manual_excel")
    assert rekey["final_tier"] == "KEEP_MANUAL" and rekey["agreed"] is True

    # Money equals the deterministic engine fed the same (clamped) rubric overrides
    rubric_nodes = [
        {**n, "rubrics": next(
            json.loads(_redesign_json(nodes))["steps"][i]["rubrics"] for i, m in enumerate(nodes)
            if m["id"] == n["id"]
        )}
        for n in nodes
    ]
    meth = evaluate_17_methodologies(
        process_name=proc.name, department=proc.department, status=proc.status,
        volume_per_month=proc.volume_per_month, avg_process_time_min=proc.avg_process_time_min,
        avg_wait_time_min=proc.avg_wait_time_min, error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate, nodes=list(proc.graph_nodes), edges=list(proc.graph_edges),
    )
    expected = build_automation_recommendations(
        volume_per_month=proc.volume_per_month, error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate, nodes=rubric_nodes, meth_eval=meth,
        process_status=proc.status,
    )["summary"]
    assert llm["projected_annual_hard_savings"] == expected["projection"]["annual_hard_savings"]
    assert llm["modeled_annual_hard_savings"] == expected["total_annual_hard_savings"]
    assert llm["projected_monthly_hours_saved"] == round(
        expected["total_monthly_hours_saved"] * 0.5, 2
    )

    to_be: BusinessProcess = llm["to_be_process"]
    node = next(n for n in to_be.graph_nodes if n["id"] == "manual_excel")
    assert node["llm_proposed_action"] == "KEEP_MANUAL" and node["final_tier"] == "KEEP_MANUAL"
    assert node["guardrail_agreement"] is True and node["ai_rationale"]
    assert to_be.last_analysis["lineage"]["source_process_id"] == str(proc.id)


async def test_optimizer_llm_failure_is_identical_to_deterministic(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    proc, client = await _as_is_process(db_session)
    safe = _safe(test_settings, pii_engine, vault_service, egress_guard, FailingTransport())
    base = await optimize_existing_process(db_session, as_is=proc, client=client, actor="t")
    failed = await optimize_existing_process(
        db_session, as_is=proc, client=client, actor="t", use_llm=True,
        safe_gemini=safe, settings=test_settings,
    )
    assert failed["mode"] == "deterministic" and failed["step_redesign"] == []
    for key in (
        "eliminated_steps",
        "before_opi_p",
        "after_opi_p",
        "lead_time_reduction_pct",
        "projected_annual_hard_savings",
        "projected_monthly_hours_saved",
    ):
        assert failed[key] == base[key]
    assert failed["to_be_process"].graph_nodes == base["to_be_process"].graph_nodes
