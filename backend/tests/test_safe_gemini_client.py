from __future__ import annotations

import ast
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import (
    ExternalEgressBlockedError,
    PIIEgressViolationError,
    RateLimitExceededError,
)
from app.db.models.llm_audit import LLMEgressAuditLog
from app.infrastructure.llm import (
    AsyncTokenBucketRateLimiter,
    GeminiGenerationRequest,
    SafeGeminiClient,
)
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.types import RedactionResult
from app.privacy.vault import ReversibleVaultService
from tests.conftest import FakeGeminiTransport


def test_no_direct_genai_imports_outside_firewall() -> None:
    """AST architectural guard: ONLY app/infrastructure/llm/gemini_client.py may import google.genai."""
    app_root = Path(__file__).resolve().parents[1] / "app"
    allowed_file = (app_root / "infrastructure" / "llm" / "gemini_client.py").resolve()
    violations: list[str] = []

    for py_file in app_root.rglob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if "google.generativeai" in alias.name:
                        violations.append(f"{py_file}: deprecated import {alias.name}")
                    if "google.genai" in alias.name and py_file.resolve() != allowed_file:
                        violations.append(f"{py_file}: direct import {alias.name}")
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                names = [a.name for a in node.names]
                if "google.generativeai" in mod or (mod == "google" and "generativeai" in names):
                    violations.append(f"{py_file}: deprecated from-import {mod}")
                is_genai = "google.genai" in mod or (mod == "google" and "genai" in names)
                if is_genai and py_file.resolve() != allowed_file:
                    violations.append(f"{py_file}: direct from-import {mod}")

    assert violations == []


async def test_hybrid_mode_redacts_before_egress_rehydrates_and_audits_zero_pii(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    transport = FakeGeminiTransport(
        response_template="Plan for [CLIENT_TERM_1]: automate invoicing owned by [PERSON_1]."
    )
    client = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=100),
        transport=transport,
    )

    raw_prompt = (
        "Carlos Mendoza (carlos@acmelogistica.example, CIF B12345678, "
        "IBAN ES91 2100 0418 4502 0005 1332) en Acme Logística pierde 4 horas diarias."
    )
    result = await client.generate_text(
        db_session,
        GeminiGenerationRequest(
            prompt=raw_prompt,
            system_instruction="Analyze process bottleneck.",
            operation="privacy_test",
            language="es",
            client_blocklist=("Acme Logística",),
            rehydrate_response=True,
        ),
    )

    # Verify outbound payload to Gemini transport has ZERO raw PII
    assert transport.call_count == 1
    sent_prompt = transport.calls[0]["prompt"] or ""
    for secret in ("Carlos Mendoza", "carlos@acmelogistica.example", "B12345678", "ES91 2100 0418", "Acme Logística"):
        assert secret not in sent_prompt

    # Verify local rehydration restores original business names for consultant UI
    assert "Acme Logística" in result.rehydrated_response
    assert "Carlos Mendoza" in result.rehydrated_response
    assert "[CLIENT_TERM_1]" in result.raw_response

    # Verify DB audit log contains ZERO raw PII anywhere
    audit_row = (
        await db_session.execute(
            select(LLMEgressAuditLog).where(LLMEgressAuditLog.id == result.audit_log_id)
        )
    ).scalar_one()
    assert audit_row.status == "success"
    assert audit_row.total_tokens == 70
    serialized_audit = repr(audit_row.__dict__)
    for secret in ("Carlos Mendoza", "carlos@acmelogistica.example", "B12345678", "Acme Logística"):
        assert secret not in serialized_audit


async def test_egress_guard_blocks_leaked_pii_before_transport(
    db_session: AsyncSession,
    test_settings: Settings,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    class BrokenPassThroughEngine(PIIAnonymizerEngine):
        async def redact(self, text: str, **kwargs: object) -> RedactionResult:
            del kwargs
            return RedactionResult(redacted_text=text, entity_counts={}, detections=[])

    transport = FakeGeminiTransport()
    client = SafeGeminiClient(
        settings=test_settings,
        pii_engine=BrokenPassThroughEngine(),
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=100),
        transport=transport,
    )

    with pytest.raises(PIIEgressViolationError):
        await client.generate_text(
            db_session,
            GeminiGenerationRequest(
                prompt="Leaked email leak@company.es and IBAN DE89 3704 0044 0532 0130 00",
                operation="privacy_test",
            ),
        )

    assert transport.call_count == 0
    logs = (await db_session.execute(select(LLMEgressAuditLog))).scalars().all()
    assert len(logs) == 1
    assert logs[0].status == "blocked_pii_leak"
    assert "leak@company.es" not in repr(logs[0].__dict__)


async def test_local_only_mode_blocks_all_outbound_calls(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    local_settings = test_settings.model_copy(update={"privacy_mode": "local_only"})
    transport = FakeGeminiTransport()
    client = SafeGeminiClient(
        settings=local_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=100),
        transport=transport,
    )

    with pytest.raises(ExternalEgressBlockedError):
        await client.generate_text(
            db_session,
            GeminiGenerationRequest(prompt="Simple process description"),
        )

    assert transport.call_count == 0


async def test_rate_limiter_enforces_rpm_cap(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    transport = FakeGeminiTransport()
    client = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=1, max_rpd=100),
        transport=transport,
    )

    await client.generate_text(db_session, GeminiGenerationRequest(prompt="First call"))
    with pytest.raises(RateLimitExceededError):
        await client.generate_text(db_session, GeminiGenerationRequest(prompt="Second call"))
    assert transport.call_count == 1


async def test_transient_503_falls_back_to_secondary_model_and_audits_actual_model(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    from app.core.exceptions import GeminiProviderError
    from app.infrastructure.llm.gemini_client import GeminiTransportResponse

    class _FallbackProbeTransport:
        def __init__(self) -> None:
            self.models_called: list[str] = []

        async def generate(self, *, model: str, **_kwargs: object) -> GeminiTransportResponse:
            self.models_called.append(model)
            if model == "gemini-3.5-flash-lite":
                raise GeminiProviderError(
                    "Upstream Gemini model temporarily overloaded (HTTP 503).",
                    status_code=503,
                    error_code="gemini_upstream_unavailable",
                )
            return GeminiTransportResponse(
                text="Fallback model succeeded cleanly.",
                prompt_tokens=10,
                completion_tokens=8,
                total_tokens=18,
                model_used=model,
            )

        async def embed(self, **_kwargs: object) -> list[list[float]]:
            return []

    cfg = test_settings.model_copy(
        update={
            "gemini_default_model": "gemini-3.5-flash-lite",
            "gemini_fallback_model": "gemini-2.5-flash",
        }
    )
    transport = _FallbackProbeTransport()
    client = SafeGeminiClient(
        settings=cfg,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=100),
        transport=transport,
    )

    res = await client.generate_text(
        db_session,
        GeminiGenerationRequest(prompt="Invoice approval workflow takes 28 minutes."),
    )
    assert transport.models_called == ["gemini-3.5-flash-lite", "gemini-2.5-flash"]
    assert res.model == "gemini-2.5-flash"
    assert res.raw_response == "Fallback model succeeded cleanly."

    audit_row = (
        await db_session.execute(
            select(LLMEgressAuditLog).where(LLMEgressAuditLog.id == res.audit_log_id)
        )
    ).scalar_one()
    assert audit_row.status == "success"
    assert audit_row.model == "gemini-2.5-flash"


async def test_503_provider_error_records_specific_error_code_and_audit_id_for_synthesizer(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    from app.core.exceptions import GeminiProviderError
    from app.db.models.crm import BusinessProcess, Client
    from app.db.models.intelligence import DiscoveryDocument, ProcessEvidence
    from app.services.as_is_synthesizer import synthesize_as_is_from_evidence

    class _Always503Transport:
        async def generate(self, **_kwargs: object) -> object:
            raise GeminiProviderError(
                "Upstream Gemini model temporarily overloaded (HTTP 503).",
                status_code=503,
                error_code="gemini_upstream_unavailable",
            )

        async def embed(self, **_kwargs: object) -> list[list[float]]:
            return []

    cfg = test_settings.model_copy(
        update={
            "gemini_api_key": "test-key",
            "gemini_default_model": "gemini-2.5-flash",
            "gemini_fallback_model": "gemini-2.5-flash",
        }
    )
    safe = SafeGeminiClient(
        settings=cfg,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=100),
        transport=_Always503Transport(),
    )

    client_row = Client(name="ProbeCo", industry="Industrial", country="IE")
    db_session.add(client_row)
    await db_session.flush()
    proc = BusinessProcess(
        client_id=client_row.id,
        name="Supplier Invoice Matching",
        department="Finance",
    )
    doc = DiscoveryDocument(
        client_id=client_row.id,
        source_type="text",
        filename="interview.txt",
        sha256_hash="a" * 64,
        privacy_mode="hybrid_pii_redacted",
        transcript_raw="",
        transcript_redacted="Step 1 takes 3 minutes then waits 6 hours. Step 2 takes 9 minutes.",
        pii_entity_counts={},
        extracted_profile={},
        status="completed",
        created_by="tester",
    )
    db_session.add_all([proc, doc])
    await db_session.flush()
    db_session.add(
        ProcessEvidence(client_id=client_row.id, process_id=proc.id, document_id=doc.id)
    )
    await db_session.commit()

    res = await synthesize_as_is_from_evidence(
        db_session,
        process=proc,
        client=client_row,
        use_llm=True,
        safe_gemini=safe,
        settings=cfg,
    )
    assert res["mode"] == "deterministic_fallback"
    assert res["llm_audit_log_id"] is not None
    assert any("HTTP 503" in w for w in res["validation"]["warnings"])

    audit_row = (
        await db_session.execute(
            select(LLMEgressAuditLog).where(
                LLMEgressAuditLog.status == "provider_error",
                LLMEgressAuditLog.operation == "as_is_synthesis",
            )
        )
    ).scalar_one()
    assert audit_row.error_code == "gemini_upstream_unavailable"


async def test_google_transport_retries_transient_503_before_succeeding() -> None:
    from types import SimpleNamespace

    from app.infrastructure.llm.gemini_client import GoogleGenAITransport

    class _ServerError(Exception):
        pass

    attempts = 0

    async def _fake_generate_content(**_kwargs: object) -> object:
        nonlocal attempts
        attempts += 1
        if attempts < 2:
            raise _ServerError("503 UNAVAILABLE. This model is currently experiencing high demand.")
        return SimpleNamespace(
            text="Recovered after retry",
            usage_metadata=SimpleNamespace(
                prompt_token_count=5,
                candidates_token_count=4,
                total_token_count=9,
            ),
        )

    transport = GoogleGenAITransport("fake-key", timeout_seconds=10, max_retries=2, retry_base_delay=0.0)
    transport._client = SimpleNamespace(
        aio=SimpleNamespace(models=SimpleNamespace(generate_content=_fake_generate_content))
    )
    res = await transport.generate(
        model="gemini-3.5-flash-lite",
        prompt="Test prompt",
        system_instruction=None,
    )
    assert attempts == 2
    assert res.text == "Recovered after retry"
    assert res.model_used == "gemini-3.5-flash-lite"


async def test_duplicate_document_with_previous_503_fallback_retries_gemini_on_reupload(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    import json

    from app.core.exceptions import GeminiProviderError
    from app.db.models.crm import Client
    from app.infrastructure.llm.gemini_client import GeminiTransportResponse
    from app.services.ingestion_service import ingest_discovery_document

    class _FailThenSucceedTransport:
        def __init__(self) -> None:
            self.calls = 0

        async def generate(self, *, model: str, **_kwargs: object) -> GeminiTransportResponse:
            self.calls += 1
            if self.calls == 1:
                raise GeminiProviderError(
                    "Upstream Gemini model temporarily overloaded (HTTP 503).",
                    status_code=503,
                    error_code="gemini_upstream_unavailable",
                )
            payload = {
                "summary": "Invoice mismatch email resolution.",
                "detected_systems": ["Email", "ERP"],
                "pain_points": [],
                "suggested_process_name": "Invoice Mismatch Resolution",
                "volume_per_month": 640,
                "graph_nodes": [
                    {"id": "s1", "name": "Receive alert", "type": "external", "role_lane": "AP", "duration_min": 3, "wait_min": 60, "critical": False},
                    {"id": "s2", "name": "Verify warehouse", "type": "service", "role_lane": "WH", "duration_min": 5, "wait_min": 120, "critical": True},
                    {"id": "s3", "name": "Approve revised", "type": "database", "role_lane": "Fin", "duration_min": 2, "wait_min": 60, "critical": False},
                ],
                "graph_edges": [
                    {"source": "s1", "target": "s2", "edge_type": "data_flow"},
                    {"source": "s2", "target": "s3", "edge_type": "data_flow"},
                ],
            }
            return GeminiTransportResponse(text=json.dumps(payload), model_used=model)

        async def embed(self, **_kwargs: object) -> list[list[float]]:
            return []

    cfg = test_settings.model_copy(
        update={
            "gemini_api_key": "test-key",
            "gemini_default_model": "gemini-2.5-flash",
            "gemini_fallback_model": "gemini-2.5-flash",
        }
    )
    transport = _FailThenSucceedTransport()
    safe = SafeGeminiClient(
        settings=cfg,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=100),
        transport=transport,
    )
    client_row = Client(name="NorthlineTest", industry="Industrial", country="IE")
    db_session.add(client_row)
    await db_session.commit()

    body = b"Invoice INV-24871 quantity mismatch resolved with credit note in ERP."
    doc1, dup1, _ = await ingest_discovery_document(
        db_session,
        client=client_row,
        filename="thread.eml",
        raw_bytes=body,
        raw_text=None,
        content_type="message/rfc822",
        program_id=None,
        actor="tester",
        pii_engine=pii_engine,
        safe_gemini=safe,
        settings=cfg,
        use_llm=True,
    )
    assert dup1 is False
    assert doc1.extracted_profile["extraction_mode"] == "deterministic_local"
    assert doc1.extracted_profile["llm_fallback_reason"] == "gemini_upstream_unavailable"

    # Re-uploading the exact same file retries Gemini enrichment without duplicating the row
    doc2, dup2, chunks2 = await ingest_discovery_document(
        db_session,
        client=client_row,
        filename="thread.eml",
        raw_bytes=body,
        raw_text=None,
        content_type="message/rfc822",
        program_id=None,
        actor="tester",
        pii_engine=pii_engine,
        safe_gemini=safe,
        settings=cfg,
        use_llm=True,
    )
    assert dup2 is True
    assert chunks2 == 0
    assert doc2.id == doc1.id
    assert doc2.extracted_profile["extraction_mode"] == "gemini_pii_redacted"
    assert "llm_fallback_reason" not in doc2.extracted_profile
