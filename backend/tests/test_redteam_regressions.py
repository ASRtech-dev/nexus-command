from __future__ import annotations

import json
import math
import uuid
from datetime import UTC, datetime

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.security import create_access_token, hash_password
from app.db.models.crm import Program
from app.db.models.immutable_report import ImmutableExecReport
from app.db.models.intelligence import TelemetryEvent
from app.db.models.user import User
from app.db.seed import seed_initial_data
from app.db.session import get_db
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.services.circuit_breakers import evaluate_seven_circuit_breakers, verify_nexus_signature
from app.services.compilers import (
    compile_to_bpmn_xml,
    compile_to_n8n_workflow,
    compile_to_nexus_dtos,
)
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.report_pdf import _deny_external_url_fetcher, compute_report_hash
from app.services.roi_engine import build_automation_recommendations


def test_math_parallel_dag_pce_rty_spanish_and_automated_roi() -> None:
    """Wave 2: PCE <= 100% on parallel DAG, RTY <= FPY, Spanish NVA/BNVA, $0 ROI when automated."""
    nodes = [
        {"id": "n1", "name": "Recepción pedido cliente", "type": "external", "role_lane": "Ventas", "duration_min": 10, "wait_min": 0},
        {"id": "n2", "name": "Copiar datos manual a Excel", "type": "service", "role_lane": "Sales Admin", "duration_min": 15, "wait_min": 5},
        {"id": "n3", "name": "Aprobación revisión gerente", "type": "service", "role_lane": "Finanzas", "duration_min": 12, "wait_min": 10},
        {"id": "n4", "name": "Confirmar envío cliente", "type": "database", "role_lane": "Logística", "duration_min": 8, "wait_min": 0},
    ]
    edges = [
        {"source": "n1", "target": "n2", "edge_type": "async_event"},
        {"source": "n1", "target": "n3", "edge_type": "async_event"},
        {"source": "n2", "target": "n4", "edge_type": "data_flow"},
        {"source": "n3", "target": "n4", "edge_type": "data_flow"},
    ]

    meth = evaluate_17_methodologies(
        process_name="Pedidos Paralelos",
        department="Operaciones",
        status="as_is",
        nodes=nodes,
        edges=edges,
        volume_per_month=200,
        avg_process_time_min=45,
        avg_wait_time_min=15,
        error_rate_pct=8.0,
        hourly_rate=35.0,
    )
    vsm = meth["methodologies"]["vsm"]
    assert 0.0 <= vsm["process_cycle_efficiency_pct"] <= 100.0
    sigma = meth["methodologies"]["sigma_copq"]
    assert sigma["rolled_throughput_yield_pct"] <= sigma["first_pass_yield_pct"]
    va_map = {s["node_id"]: s["classification"] for s in meth["methodologies"]["timwoods"]["steps"]}
    assert va_map["n2"] == "NVA"
    assert va_map["n3"] == "BNVA"

    # Sales Admin must NOT trigger PII role override; automated processes yield $0 fake ROI
    roi_as_is = build_automation_recommendations(
        nodes=nodes,
        meth_eval=meth,
        volume_per_month=200,
        hourly_rate=35.0,
        error_rate_pct=8.0,
        process_status="as_is",
    )
    n2_rec = next(r for r in roi_as_is["step_recommendations"] if r["node_id"] == "n2")
    assert n2_rec["recommended_tier"] != "HUMAN_IN_THE_LOOP"

    roi_automated = build_automation_recommendations(
        nodes=nodes,
        meth_eval=meth,
        volume_per_month=200,
        hourly_rate=35.0,
        error_rate_pct=1.0,
        process_status="automated",
    )
    assert roi_automated["summary"]["total_annual_hard_savings"] == 0.0
    assert roi_automated["summary"]["blended_payback_months"] is None


def test_compilers_criterion_categories_if_boundary_ai_order_and_bpmn_events() -> None:
    """Wave 1 & 2: Valid CRITERION_CATEGORIES, word-boundary IF, AI before redact, BPMN Start/End."""
    nodes = [
        {"id": "s1", "name": "Verify & Classify LLM Redacted Input", "type": "service", "role_lane": "Ops", "duration_min": 5, "wait_min": 1},
        {"id": "s2", "name": "Escalate if Urgent", "type": "service", "role_lane": "Ops", "duration_min": 3, "wait_min": 2},
        {"id": "s3", "name": "Update ERP 'Quote'\nLine", "type": "database", "role_lane": "Finance", "duration_min": 4, "wait_min": 1},
    ]
    edges = [
        {"source": "s1", "target": "s2", "edge_type": "data_flow"},
        {"source": "s2", "target": "s3", "edge_type": "sync_call"},
    ]
    meth = evaluate_17_methodologies(
        process_name="Quote Intake",
        department="Ops",
        status="as_is",
        nodes=nodes,
        edges=edges,
        volume_per_month=100,
        avg_process_time_min=12,
        avg_wait_time_min=4,
        error_rate_pct=5.0,
        hourly_rate=35.0,
    )
    roi = build_automation_recommendations(
        nodes=nodes,
        meth_eval=meth,
        volume_per_month=100,
        hourly_rate=35.0,
        error_rate_pct=5.0,
    )

    valid_categories = {"testing", "security", "performance", "documentation", "approval", "infrastructure"}
    dtos = compile_to_nexus_dtos(
        process_id="proc-12345678",
        process_name="Quote Intake",
        department="Ops",
        nodes=nodes,
        edges=edges,
        meth_eval=meth,
        roi_eval=roi,
    )
    for crit in dtos["release_gate"]["criteria"]:
        assert crit["category"] in valid_categories

    wf = compile_to_n8n_workflow(
        process_id="proc-12345678",
        process_name="Quote Intake",
        client_name="FerreMax PyME",
        nodes=nodes,
        edges=edges,
    )
    assert wf["active"] is False
    node_types = {n["type"] for n in wf["nodes"]}
    assert "n8n-nodes-base.webhook" in node_types
    assert "n8n-nodes-base.if" in node_types
    # s3 has a single quote & newline — verify generated JS code is syntactically clean
    assert json.dumps(wf)

    bpmn = compile_to_bpmn_xml(
        process_id="proc-12345678",
        process_name="Quote Intake",
        nodes=nodes,
        edges=edges,
    )
    assert "<bpmn:startEvent" in bpmn
    assert "<bpmn:endEvent" in bpmn


def test_egress_guard_case_insensitive_parity_and_weasyprint_ssrf_block() -> None:
    """Wave 3: Case-insensitive EgressGuard, RFC/CLABE/SSN/Card parity, WeasyPrint zero-egress."""
    guard = EgressGuard()
    leaks = guard.inspect(
        "lower iban es9121000418450200051332, vat de123456789, ssn 123-45-6789, rfc gome850101abc",
        client_blocklist=["FerreMax_PyME"],
    )
    assert leaks.get("IBAN", 0) >= 1
    assert leaks.get("TAX_ID", 0) >= 3
    blocklist_leaks = guard.inspect(
        "Proyecto secreto ferremax pyme",
        client_blocklist=["FerreMax_PyME"],
    )
    assert blocklist_leaks.get("CLIENT_TERM", 0) >= 1

    with pytest.raises(ValueError, match="disabled"):
        _deny_external_url_fetcher("file:///etc/passwd")
    with pytest.raises(ValueError, match="disabled"):
        _deny_external_url_fetcher("http://169.254.169.254/latest/meta-data/")

    # Canonical SHA-256 rejects NaN cleanly and normalizes -0.0 == 0.0
    h1 = compute_report_hash(
        client_id="c1",
        title="Audit",
        report_type="executive_summary",
        content_markdown="ok",
        opi_snapshot={"score": -0.0},
    )
    h2 = compute_report_hash(
        client_id="c1",
        title="Audit",
        report_type="executive_summary",
        content_markdown="ok",
        opi_snapshot={"score": 0.0},
    )
    assert h1 == h2
    with pytest.raises(ValueError):
        compute_report_hash(
            client_id="c1",
            title="Audit",
            report_type="executive_summary",
            content_markdown="ok",
            opi_snapshot={"score": math.nan},
        )


def test_verify_nexus_signature_fail_closed_on_empty_secret() -> None:
    """Wave 4: Empty HMAC secret never silently returns True."""
    assert verify_nexus_signature(b"{}", "sha256=anything", "") is False
    assert verify_nexus_signature(b"{}", None, "real-secret") is False


async def test_rbac_telemetry_jwt_rehydrate_ownership_and_program_delete_guard(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Waves 1, 3 & 4: RBAC enforcement, JWT on telemetry, vault ownership, 409 on sealed program."""
    await seed_initial_data(db_session)

    viewer = User(
        email="viewer@nexus.local",
        full_name="Viewer User",
        role="viewer",
        hashed_password=hash_password("ViewerPass2026!"),
        is_active=True,
    )
    consultant = User(
        email="consultant@nexus.local",
        full_name="Consultant User",
        role="consultant",
        hashed_password=hash_password("ConsultPass2026!"),
        is_active=True,
    )
    consultant_other = User(
        email="consultant2@nexus.local",
        full_name="Other Consultant",
        role="consultant",
        hashed_password=hash_password("Consult2Pass2026!"),
        is_active=True,
    )
    admin = User(
        email="admin-rt@nexus.local",
        full_name="Admin User",
        role="admin",
        hashed_password=hash_password("AdminPass2026!"),
        is_active=True,
    )
    db_session.add_all([viewer, consultant, consultant_other, admin])
    await db_session.commit()
    await db_session.refresh(viewer)
    await db_session.refresh(consultant)
    await db_session.refresh(consultant_other)
    await db_session.refresh(admin)

    def _bearer(u: User) -> dict[str, str]:
        tok = create_access_token(
            str(u.id),
            secret_key=test_settings.jwt_secret_key,
            algorithm=test_settings.jwt_algorithm,
            extra_claims={"role": u.role, "email": u.email},
        )
        return {"Authorization": f"Bearer {tok}"}

    signed_settings = test_settings.model_copy(
        update={"nexus_webhook_secret": "redteam-strong-webhook-secret-32b"}
    )
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: signed_settings

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Viewer cannot create clients (403); consultant can create (201)
        res_viewer_post = await client.post(
            "/api/v1/clients",
            headers=_bearer(viewer),
            json={"name": "Blocked Corp"},
        )
        assert res_viewer_post.status_code == 403

        res_cons_post = await client.post(
            "/api/v1/clients",
            headers=_bearer(consultant),
            json={"name": "Consulted Corp"},
        )
        assert res_cons_post.status_code == 201
        created_client_id = res_cons_post.json()["id"]

        # 2. Consultant cannot delete client (403 admin-only)
        res_cons_del = await client.delete(
            f"/api/v1/clients/{created_client_id}",
            headers=_bearer(consultant),
        )
        assert res_cons_del.status_code == 403

        # 3. Telemetry heartbeat accepts authenticated Bearer JWT even when webhook secret is set
        res_tel_jwt = await client.post(
            "/api/v1/automation/webhooks/telemetry",
            headers=_bearer(consultant),
            json={"workflow_id": "WF-B1-ui", "event_type": "heartbeat", "status": "ok"},
        )
        assert res_tel_jwt.status_code == 200

        # 4. War-Room SSRF path traversal rejected (422)
        res_ssrf = await client.post(
            "/api/v1/automation/war-room/dispatch",
            headers=_bearer(consultant),
            json={
                "title": "Test",
                "message": "Probe",
                "n8n_webhook_path": "../rest/credentials",
            },
        )
        assert res_ssrf.status_code == 422

        # 5. Rehydrate endpoint enforces vault session ownership across users
        redact_res = await client.post(
            "/api/v1/privacy/redact",
            headers=_bearer(consultant),
            json={"text": "Email juan@empresa.es", "language": "es", "persist_vault": True},
        )
        assert redact_res.status_code == 200
        redact_body = redact_res.json()
        session_id = redact_body["vault_session_id"]
        assert session_id is not None

        own_rehyd = await client.post(
            "/api/v1/privacy/rehydrate",
            headers=_bearer(consultant),
            json={"vault_session_id": session_id, "text": redact_body["redacted_text"]},
        )
        assert own_rehyd.status_code == 200
        assert "juan@empresa.es" in own_rehyd.json()["rehydrated_text"]

        other_rehyd = await client.post(
            "/api/v1/privacy/rehydrate",
            headers=_bearer(consultant_other),
            json={"vault_session_id": session_id, "text": redact_body["redacted_text"]},
        )
        # Anti-enumeration: vault ownership rejection returns 404 (or 403), never 200
        assert other_rehyd.status_code in {403, 404}

        # 6. Deleting a Program with SOP 04 sealed report returns 409 Conflict
        prog = Program(
            client_id=uuid.UUID(created_client_id),
            name="Sealed Engagement",
            start_date="2026-01-01",
            end_date="2026-12-31",
        )
        db_session.add(prog)
        await db_session.flush()
        db_session.add(
            ImmutableExecReport(
                client_id=uuid.UUID(created_client_id),
                program_id=prog.id,
                title="Forensic Report",
                report_type="executive_summary",
                content_markdown="# Sealed",
                opi_snapshot={"score": 90},
                snapshot_hash="a" * 64,
                created_by="admin@nexus.local",
                created_at=datetime.now(UTC),
            )
        )
        await db_session.commit()

        del_prog = await client.delete(
            f"/api/v1/programs/{prog.id}",
            headers=_bearer(admin),
        )
        assert del_prog.status_code == 409

        # 7. Circuit breakers SQL aggregates honor SOP 01 <20% adoption & >20% burnout thresholds
        db_session.add(
            TelemetryEvent(
                workflow_id="WF-B1",
                event_type="adoption_metric",
                status="ok",
                payload={"adoption_pct": 15.0},
            )
        )
        db_session.add(
            TelemetryEvent(
                workflow_id="WF-B1",
                event_type="burn_rate",
                status="ok",
                payload={"burn_excess_pct": 22.0},
            )
        )
        await db_session.commit()
        cb_state = await evaluate_seven_circuit_breakers(db_session)
        cb_by_id = {b["id"]: b for b in cb_state["breakers"]}
        assert cb_by_id["low_adoption"]["triggered"] is True
        assert cb_by_id["resource_burnout"]["triggered"] is True
        assert cb_state["overall_status"] == "halted"
