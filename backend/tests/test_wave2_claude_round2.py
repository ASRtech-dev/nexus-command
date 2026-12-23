from __future__ import annotations

import json
import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.automation import _resolve_workflows_dir
from app.core.config import Settings
from app.core.exceptions import PIIEgressViolationError
from app.db.models.crm import BusinessProcess, Client
from app.db.models.intelligence import TelemetryEvent
from app.infrastructure.llm import (
    AsyncTokenBucketRateLimiter,
    GeminiGenerationRequest,
    SafeGeminiClient,
)
from app.privacy.egress_guard import EgressGuard
from app.privacy.vault import ReversibleVaultService
from app.services.circuit_breakers import evaluate_seven_circuit_breakers
from app.services.methodologies_engine import evaluate_17_methodologies
from tests.conftest import FakeGeminiTransport


class _SingleLanguageStubPiiEngine:
    """Simulates a deployment where ONLY English spaCy loaded while Spanish is missing."""

    def __init__(self, loaded: list[str]) -> None:
        self._loaded = list(loaded)

    @property
    def loaded_models(self) -> list[str]:
        return list(self._loaded)

    def preload(self) -> list[str]:
        return list(self._loaded)


async def test_wave2_spacy_fail_closed_per_required_language(
    db_session: AsyncSession,
    test_settings: Settings,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """SafeGeminiClient MUST fail closed when a required language model (es) is missing."""
    stub_engine = _SingleLanguageStubPiiEngine(loaded=["en"])
    safe_client = SafeGeminiClient(
        settings=test_settings,
        pii_engine=stub_engine,  # type: ignore[arg-type]
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(),
    )

    with pytest.raises(PIIEgressViolationError, match=r"es"):
        await safe_client.generate_text(
            db_session,
            GeminiGenerationRequest(
                prompt="El cliente Carlos Mendoza solicita revisar la factura mensual.",
                language="es",
                operation="spacy_lang_test",
            ),
        )


async def test_wave2_circuit_breakers_degraded_state_and_client_scoping(
    db_session: AsyncSession,
) -> None:
    """CB-2 moderate overload triggers 'degraded' (warning) and scopes cleanly by client_id."""
    c_healthy = Client(
        id=uuid.uuid4(),
        name="Healthy Client",
        industry="Services",
        country="ES",
        lifecycle_stage="active",
        hourly_rate_baseline=40.0,
        monthly_retainer=1000.0,
    )
    c_degraded = Client(
        id=uuid.uuid4(),
        name="Degraded Client",
        industry="Logistics",
        country="ES",
        lifecycle_stage="active",
        hourly_rate_baseline=40.0,
        monthly_retainer=1000.0,
    )
    db_session.add_all([c_healthy, c_degraded])
    await db_session.flush()

    db_session.add(
        BusinessProcess(
            id=uuid.uuid4(),
            client_id=c_healthy.id,
            name="Clean Flow",
            department="Ops",
            status="as_is",
            volume_per_month=100,
            avg_process_time_min=10.0,
            avg_wait_time_min=5.0,
            error_rate_pct=4.0,
            hourly_rate=40.0,
            graph_nodes=[],
            graph_edges=[],
        )
    )
    db_session.add(
        BusinessProcess(
            id=uuid.uuid4(),
            client_id=c_degraded.id,
            name="Moderate Error Flow",
            department="Ops",
            status="as_is",
            volume_per_month=100,
            avg_process_time_min=10.0,
            avg_wait_time_min=5.0,
            error_rate_pct=25.0,
            hourly_rate=40.0,
            graph_nodes=[],
            graph_edges=[],
        )
    )
    # Record a live heartbeat so CB-4 blind_flight stays clear
    db_session.add(
        TelemetryEvent(
            workflow_id="WF-B1",
            source="n8n",
            event_type="heartbeat",
            status="ok",
            latency_ms=10.0,
            payload={},
        )
    )
    await db_session.commit()

    res_degraded = await evaluate_seven_circuit_breakers(db_session, client_id=c_degraded.id)
    assert res_degraded["overall_status"] == "degraded"
    cb2 = {b["id"]: b for b in res_degraded["breakers"]}["risk_overload"]
    assert cb2["triggered"] is True
    assert cb2["severity"] == "warning"

    res_healthy = await evaluate_seven_circuit_breakers(db_session, client_id=c_healthy.id)
    assert res_healthy["overall_status"] == "healthy"


def test_wave2_n8n_workflows_hmac_scrub_and_optin_invariants(test_settings: Settings) -> None:
    """Verify webhook HMAC, watchdog PII scrubbing and explicit input scope."""
    wf_dir = _resolve_workflows_dir(test_settings)
    files = {p.name.split("_")[0].upper(): p for p in sorted(wf_dir.glob("*.json"))}

    for wh_key in ("WF-C1", "WF-D1", "WF-E1", "WF-F1", "WF-H1"):
        raw = files[wh_key].read_text(encoding="utf-8")
        json.loads(raw)  # valid JSON
        assert "createHmac('sha256'" in raw, f"{wh_key} missing HMAC-SHA256 verification"
        assert "x-nexus-signature" in raw, f"{wh_key} missing x-nexus-signature check"

    a1_raw = files["WF-A1"].read_text(encoding="utf-8")
    json.loads(a1_raw)
    assert "WF_A1_USE_LLM === 'true'" in a1_raw
    assert "use_llm: true" not in a1_raw

    for alert_key in ("WF-B1", "WF-G1"):
        txt = files[alert_key].read_text(encoding="utf-8")
        json.loads(txt)
        assert "scrubPii" in txt, f"{alert_key} missing PII scrubber before direct War-Room alert"

    d1_raw = files["WF-D1"].read_text(encoding="utf-8")
    assert "DEFAULT_CHAT_CLIENT_ID" not in d1_raw
    assert "authenticated user" in d1_raw


def test_wave2_process_mining_lite_uses_live_telemetry_when_present() -> None:
    """Process Mining Lite switches to empirical p50/p90 with >=3 samples and stays honest below."""
    nodes = [
        {"id": "s1", "name": "Intake", "type": "service", "role_lane": "Ops", "duration_min": 5, "wait_min": 5},
        {"id": "s2", "name": "Sync", "type": "service", "role_lane": "Ops", "duration_min": 5, "wait_min": 5},
    ]
    edges = [{"source": "s1", "target": "s2", "edge_type": "data_flow"}]

    est = evaluate_17_methodologies(
        process_name="Auto Flow",
        department="Ops",
        status="automated",
        volume_per_month=200,
        avg_process_time_min=10.0,
        avg_wait_time_min=10.0,
        error_rate_pct=2.0,
        hourly_rate=35.0,
        nodes=nodes,
        edges=edges,
        telemetry_latencies_ms=[],
    )
    assert est["methodologies"]["process_mining_lite"]["telemetry_mode"] == "interview_estimate"

    live = evaluate_17_methodologies(
        process_name="Auto Flow",
        department="Ops",
        status="automated",
        volume_per_month=200,
        avg_process_time_min=10.0,
        avg_wait_time_min=10.0,
        error_rate_pct=2.0,
        hourly_rate=35.0,
        nodes=nodes,
        edges=edges,
        telemetry_latencies_ms=[100.0, 250.0, 400.0, 900.0],
    )
    pm = live["methodologies"]["process_mining_lite"]
    assert pm["telemetry_mode"] == "live_api_telemetry"
    assert pm["telemetry_samples_count"] == 4
    assert pm["empirical_p50_ms"] == 250.0
    assert pm["empirical_p90_ms"] == 400.0
