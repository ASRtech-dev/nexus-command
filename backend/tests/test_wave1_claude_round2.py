from __future__ import annotations

import uuid

import httpx
from httpx import ASGITransport
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_safe_gemini_client
from app.api.v1.endpoints.releases import compute_server_go_no_go
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client
from app.db.models.immutable_report import ImmutableExecReport
from app.db.models.release_gate import ReleaseGate
from app.db.seed import DEMO_CLIENT_NAMES, seed_initial_data
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.phase2_agents import run_pre_release_go_no_go_audit
from app.services.roi_engine import build_automation_recommendations
from tests.conftest import FakeGeminiTransport


def _make_app(db_session: AsyncSession, settings: Settings, safe_gemini: SafeGeminiClient):
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_safe_gemini_client] = lambda: safe_gemini
    return app


async def test_wave1_reset_demo_preserves_real_clients_and_restores_demo(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """POST /clients/reset-demo NEVER deletes real non-demo clients and restores demo ones."""
    await seed_initial_data(db_session)
    real_client = Client(
        id=uuid.uuid4(),
        name="SolerPack Real Client S.L.",
        industry="Packaging",
        country="ES",
        lifecycle_stage="active",
        hourly_rate_baseline=40.0,
        monthly_retainer=1500.0,
    )
    db_session.add(real_client)
    await db_session.commit()

    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(),
    )
    app = _make_app(db_session, test_settings, safe_gemini)
    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post("/api/v1/clients/reset-demo")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["preserved_real_clients"] == 1

    names = set((await db_session.execute(select(Client.name))).scalars().all())
    assert "SolerPack Real Client S.L." in names
    assert DEMO_CLIENT_NAMES.issubset(names)


async def test_wave1_copilot_deploy_enforces_go_no_go_and_reports_not_deployed(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """Copilot deploy_n8n_draft enforces mandatory NO_GO gate (409) and honest not_deployed."""
    await seed_initial_data(db_session)
    proc = (await db_session.execute(select(BusinessProcess).limit(1))).scalar_one()

    # Mandatory gate with required criterion in 'partial' MUST evaluate to NO_GO!
    partial_criteria = [
        {"name": "Security Audit", "category": "security", "required": True, "result": "partial"}
    ]
    assert compute_server_go_no_go(partial_criteria) == "NO_GO"

    audit_res = await run_pre_release_go_no_go_audit(
        db_session,
        gate_id=None,
        gate_name="Partial Gate Test",
        criteria=partial_criteria,
        use_llm=False,
        user_id=None,
        safe_gemini=None,
        settings=test_settings,
    )
    assert audit_res["computed_verdict"] == "NO_GO"

    gate = ReleaseGate(
        id=uuid.uuid4(),
        client_id=proc.client_id,
        process_id=proc.id,
        name="Blocking Copilot Gate",
        version="1.0.0",
        is_mandatory=True,
        status="planning",
        go_no_go_result="NO_GO",
        criteria_json=partial_criteria,
        updated_by="consultant",
    )
    db_session.add(gate)
    await db_session.commit()

    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(),
    )
    no_key_settings = test_settings.model_copy(update={"n8n_api_key": ""})
    app = _make_app(db_session, no_key_settings, safe_gemini)

    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        blocked = await client.post(
            "/api/v1/copilot/execute-action",
            json={"tool": "deploy_n8n_draft", "params": {"process_id": str(proc.id)}},
        )
        assert blocked.status_code == 409

        # Once gate passes, missing N8N_API_KEY must return status='not_deployed' (NOT 'executed')
        gate.go_no_go_result = "GO"
        await db_session.commit()
        res = await client.post(
            "/api/v1/copilot/execute-action",
            json={"tool": "deploy_n8n_draft", "params": {"process_id": str(proc.id)}},
        )
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "not_deployed"


def test_wave1_classifier_opip_inflation_and_retainer_roi() -> None:
    """Fix 'descifrar'->cif false positive, Holded->BNVA, zero OPI-P inflation, and retainer ROI."""
    nodes = [
        {
            "id": "n1",
            "name": "Descifrar archivo JSON entrante",
            "type": "service",
            "role_lane": "Operations",
            "duration_min": 5,
            "wait_min": 10,
        },
        {
            "id": "n2",
            "name": "Copiar pedidos a mano en Holded",
            "type": "frontend",
            "role_lane": "Operations",
            "duration_min": 15,
            "wait_min": 180,
        },
    ]
    edges = [{"source": "n1", "target": "n2", "edge_type": "data_flow"}]

    as_is = evaluate_17_methodologies(
        process_name="Pedidos Holded",
        department="Operations",
        status="as_is",
        volume_per_month=300,
        avg_process_time_min=20.0,
        avg_wait_time_min=190.0,
        error_rate_pct=10.0,
        hourly_rate=35.0,
        nodes=nodes,
        edges=edges,
    )
    to_be_same_nodes = evaluate_17_methodologies(
        process_name="Pedidos Holded",
        department="Operations",
        status="to_be_designed",
        volume_per_month=300,
        avg_process_time_min=20.0,
        avg_wait_time_min=190.0,
        error_rate_pct=10.0,
        hourly_rate=35.0,
        nodes=nodes,
        edges=edges,
    )
    # Zero artificial OPI-P inflation from status label alone!
    assert to_be_same_nodes["opi_p"]["score"] == as_is["opi_p"]["score"]

    roi = build_automation_recommendations(
        volume_per_month=300,
        error_rate_pct=10.0,
        hourly_rate=35.0,
        nodes=nodes,
        meth_eval=as_is,
        monthly_retainer=1500.0,
    )
    by_id = {r["node_id"]: r for r in roi["step_recommendations"]}
    # 'Descifrar' MUST NOT trigger 'cif' PII D6=4 -> HUMAN_IN_THE_LOOP
    assert by_id["n1"]["rubrics"]["D6_legal_pii_sensitivity"] == 2
    assert by_id["n1"]["recommended_tier"] != "HUMAN_IN_THE_LOOP"
    # 'Copiar pedidos a mano en Holded' targets a system of record -> BNVA, NOT ELIMINATE
    assert by_id["n2"]["va_classification"] == "BNVA"
    assert by_id["n2"]["recommended_tier"] != "ELIMINATE"

    # Retainer & wait exposure are explicitly computed
    summary = roi["summary"]
    assert summary["annual_retainer_cost"] == 18000.0
    assert summary["client_net_annual_savings"] == round(
        summary["net_annual_savings"] - 18000.0, 2
    )
    assert summary["monthly_wait_hours_exposed"] == 950.0


async def test_wave1_sow_wording_and_manual_override_audit(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """SOW replaces 'Privacy Guarantee' and audits manual numeric edits in opi_snapshot."""
    await seed_initial_data(db_session)
    proc = (await db_session.execute(select(BusinessProcess).limit(1))).scalar_one()
    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(),
    )
    app = _make_app(db_session, test_settings, safe_gemini)

    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        prev = await client.post(
            "/api/v1/automation/sow/preview",
            json={"process_id": str(proc.id), "use_n8n_workflow": False},
        )
        assert prev.status_code == 200, prev.text
        md = prev.json()["content_markdown"]
        assert "Privacy Guarantee" not in md
        assert "Privacy Architecture & Controls" in md

        edited = md + "\n\nCustom manual commercial adjustment: 999,888 EUR."
        sealed = await client.post(
            "/api/v1/automation/sow/dispatch",
            json={
                "process_id": str(proc.id),
                "use_n8n_workflow": False,
                "approved_markdown": edited,
            },
        )
        assert sealed.status_code == 200, sealed.text
        rep_id = uuid.UUID(sealed.json()["report_id"])

    row = (
        await db_session.execute(select(ImmutableExecReport).where(ImmutableExecReport.id == rep_id))
    ).scalar_one()
    assert row.opi_snapshot.get("human_reviewed") is True
    assert "999,888" in " ".join(row.opi_snapshot.get("manual_numeric_overrides", []))
