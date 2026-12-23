from __future__ import annotations

import json
import uuid

import httpx
from httpx import ASGITransport
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_safe_gemini_client
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import TelemetryEvent
from app.db.models.release_gate import ReleaseGate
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


async def test_phase2_codesign_patch_simulates_without_persisting_and_applies_hitl(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """Co-Designer simulates DAG & OPI-P in memory (zero DB write), then persists only on HITL."""
    await seed_initial_data(db_session)
    proc = (await db_session.execute(select(BusinessProcess).limit(1))).scalar_one()
    nodes = list(proc.graph_nodes or [])
    assert len(nodes) >= 3
    first_id = str(nodes[0]["id"])
    second_id = str(nodes[1]["id"])
    before_count = (await db_session.execute(select(func.count(BusinessProcess.id)))).scalar_one()

    llm_patch = json.dumps(
        {
            "rationale": "Automate bottleneck step and insert local 4-Layer PII Firewall gate.",
            "eliminate_node_ids": [],
            "automate_node_ids": [second_id, "nonexistent_hallucinated_id"],
            "add_controls": [
                {
                    "id": "ctrl_pii_gate",
                    "name": "Local PII Firewall Gate",
                    "type": "service",
                    "role_lane": "Privacy / Automation",
                    "duration_min": 0.5,
                    "wait_min": 0.0,
                    "insert_after_node_id": first_id,
                    "n8n_node_type": "http",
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
        transport=FakeGeminiTransport(response_template=llm_patch),
    )
    app = _make_app(db_session, test_settings, safe_gemini)

    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        sim = await client.post(
            f"/api/v1/processes/{proc.id}/co-design-patch",
            json={"use_llm": True, "consultant_hourly_cost": 65.0},
        )
        assert sim.status_code == 200, sim.text
        body = sim.json()
        assert body["verification_mode"] == "gemini_patch_verified"
        assert body["dag_valid"] is True
        assert "nonexistent_hallucinated_id" not in body["automated_node_ids"]
        assert "ctrl_pii_gate" in body["added_control_ids"]

        # Verify ZERO persistence happened during simulation
        mid_count = (await db_session.execute(select(func.count(BusinessProcess.id)))).scalar_one()
        assert mid_count == before_count

        # Verify cyclic graph is rejected cleanly on HITL apply (HTTP 400)
        bad_apply = await client.post(
            f"/api/v1/processes/{proc.id}/apply-co-design-patch",
            json={
                "patched_nodes": [
                    {"id": "a", "name": "Step A", "type": "service", "duration_min": 5},
                    {"id": "b", "name": "Step B", "type": "service", "duration_min": 5},
                ],
                "patched_edges": [
                    {"source": "a", "target": "b", "edge_type": "data_flow"},
                    {"source": "b", "target": "a", "edge_type": "data_flow"},
                ],
                "rationale": "Cyclic test",
            },
        )
        assert bad_apply.status_code == 400

        # Explicit HITL Apply persists a new To-Be process with lineage & AuditEvent
        applied = await client.post(
            f"/api/v1/processes/{proc.id}/apply-co-design-patch",
            json={
                "patched_nodes": body["patched_nodes"],
                "patched_edges": body["patched_edges"],
                "rationale": body["rationale"],
            },
        )
        assert applied.status_code == 201, applied.text
        applied_body = applied.json()
        assert applied_body["status"] == "to_be_designed"

        new_proc = (
            await db_session.execute(
                select(BusinessProcess).where(
                    BusinessProcess.id == uuid.UUID(applied_body["to_be_process_id"])
                )
            )
        ).scalar_one()
        assert new_proc.last_analysis["lineage"]["source_process_id"] == str(proc.id)
        # Durable lineage column (survives later last_analysis recomputes)
        assert new_proc.source_process_id == proc.id
        assert new_proc.graph_revision == 1

        aud = (
            await db_session.execute(
                select(AuditEvent).where(
                    AuditEvent.entity_id == str(new_proc.id),
                    AuditEvent.action == "applied_co_design_patch",
                )
            )
        ).scalar_one_or_none()
        assert aud is not None


async def test_phase2_pfmea_advisor_computes_rpn_in_python_and_deduplicates(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """PFMEA Advisor computes RPN = P*I*D strictly in Python and deduplicates existing titles."""
    llm_resp = json.dumps(
        {
            "suggestions": [
                {
                    "title": "Existing Risk Already Tracked",
                    "description": "Should be skipped because it already exists in the program.",
                    "category": "operational",
                    "probability": 5,
                    "impact": 5,
                    "detectability": 5,
                    "stack_component": "Odoo",
                    "mitigations": ["Skip me"],
                },
                {
                    "title": "WhatsApp Media Webhook Timeout",
                    "description": "Large PDF invoices sent over WhatsApp time out before OCR.",
                    "category": "integration",
                    "probability": 4,
                    "impact": 5,
                    "detectability": 3,
                    "stack_component": "WhatsApp",
                    "mitigations": [
                        "Offload attachment fetch to async n8n worker with retryOnFail",
                        "Alert supervisor via WF-G1 on repeated timeout",
                    ],
                },
            ]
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

    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/intelligence/pfmea-advisor",
            json={
                "industry": "B2B Logistics",
                "tech_stack": ["WhatsApp", "Odoo", "n8n"],
                "process_name": "Order Intake",
                "existing_risk_titles": ["Existing Risk Already Tracked"],
                "use_llm": True,
            },
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["verification_mode"] == "gemini_rpn_verified"
        titles = [s["title"] for s in body["suggestions"]]
        assert "Existing Risk Already Tracked" not in titles
        assert "WhatsApp Media Webhook Timeout" in titles
        for item in body["suggestions"]:
            assert item["rpn"] == item["probability"] * item["impact"] * item["detectability"]
            assert 1 <= item["probability"] <= 5
            assert 1 <= item["impact"] <= 5
            assert 1 <= item["detectability"] <= 5


async def test_phase2_pre_release_auditor_collects_real_evidence_and_never_auto_approves(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    """Pre-Release Auditor reads real telemetry, flags NO_GO, and NEVER auto-approves gates."""
    await seed_initial_data(db_session)
    client_row = (await db_session.execute(select(Client).limit(1))).scalar_one()

    te = TelemetryEvent(
        id=uuid.uuid4(),
        client_id=client_row.id,
        workflow_id="WF-B1-heartbeat",
        source="n8n",
        event_type="heartbeat",
        status="ok",
        latency_ms=12.5,
        payload={"ok": True},
    )
    gate = ReleaseGate(
        id=uuid.uuid4(),
        client_id=client_row.id,
        process_id=None,
        name="Production Go-Live v2.0",
        version="2.0.0",
        is_mandatory=True,
        status="planning",
        go_no_go_result="NO_GO",
        criteria_json=[
            {
                "name": "Zero-PII Penetration Sign-Off",
                "category": "security",
                "required": True,
                "result": "fail",
            },
            {
                "name": "Runbook Documentation",
                "category": "documentation",
                "required": True,
                "result": "pass",
            },
        ],
        updated_by="consultant",
    )
    db_session.add(te)
    db_session.add(gate)
    await db_session.commit()

    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=FakeGeminiTransport(
            response_template="- Complete Zero-PII Penetration Sign-Off before human release."
        ),
    )
    app = _make_app(db_session, test_settings, safe_gemini)

    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/v1/intelligence/pre-release-audit",
            json={"gate_id": str(gate.id), "gate_name": gate.name, "criteria": [], "use_llm": True},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["computed_verdict"] == "NO_GO"
        assert body["can_auto_approve"] is False
        assert any("Zero-PII Penetration Sign-Off" in b for b in body["blocking_criteria"])
        assert any(
            ev["check"] == "Live n8n / Backend Heartbeat" and "WF-B1-heartbeat" in ev["detail"]
            for ev in body["evidence"]
        )

    # Confirm ReleaseGate in PostgreSQL was NEVER mutated
    refreshed = (
        await db_session.execute(select(ReleaseGate).where(ReleaseGate.id == gate.id))
    ).scalar_one()
    assert refreshed.go_no_go_result == "NO_GO"
    assert refreshed.status == "planning"
