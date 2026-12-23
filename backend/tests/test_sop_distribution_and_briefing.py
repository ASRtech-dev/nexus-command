"""End-to-end tests for WF-K1 (SOP rollout -> CB-6 adoption) and WF-J1 (Executive Briefing)."""

from __future__ import annotations

import json
import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import get_safe_gemini_client
from app.api.v1.endpoints import briefing as briefing_module
from app.api.v1.endpoints import sop_distribution as sop_dist_module
from app.api.v1.endpoints.automation import _resolve_workflows_dir
from app.core.config import Settings, get_settings
from app.core.security import hash_password
from app.db.models import BusinessProcess, Client, CompanyAccess, Contact, User
from app.db.models.immutable_report import AuditEvent
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from app.services.circuit_breakers import (
    encode_webhook_body,
    evaluate_seven_circuit_breakers,
    sign_nexus_payload,
)
from app.services.process_documents import SOP, process_signature
from app.services.to_be_revisions import (
    GRAPH_APPROVAL_ACTION,
    conservative_projection,
    to_be_graph_sha256,
)
from tests.conftest import FakeGeminiTransport

VALID_SOP_MD = """## Purpose and scope

Standardize order intake validation for operations staff.

## Roles and prerequisites

Order Desk Lead reviews flagged exceptions before ERP posting.

## Procedure

1. Open incoming PDF purchase order.
2. Confirm SKU and price match quoted order.

## Controls and exceptions

Escalate mismatches over 5% to Finance Manager.

## Records and references

ERP Order Log and Nexus audit trail.
"""


def test_wf_j1_and_wf_k1_workflow_json_invariants(test_settings: Settings) -> None:
    """Verify WF-J1 and WF-K1 respect every n8n security & hardening invariant."""
    wf_dir = _resolve_workflows_dir(test_settings)
    files = {p.name.split("_")[0].upper(): p for p in sorted(wf_dir.glob("*.json"))}
    assert {"WF-J1", "WF-K1"}.issubset(files.keys())

    for key in ("WF-J1", "WF-K1"):
        raw = files[key].read_text(encoding="utf-8")
        data = json.loads(raw)
        assert data.get("active") is False, f"{key} must ship inactive"
        assert "lmChatGoogleGemini" not in raw, f"{key} must never use direct Gemini nodes"
        assert "n8n_api_key" not in raw and "X-N8N-API-Key" not in raw
        assert "createHmac('sha256'" in raw
        assert "x-nexus-signature" in raw
        assert "timingSafeEqualStr" in raw
        assert "fail-closed" in raw
        for node in data["nodes"]:
            if node["type"] == "n8n-nodes-base.httpRequest":
                assert node.get("retryOnFail") is True, f"{key}/{node['name']} missing retryOnFail"


async def test_wf_k1_sop_distribution_public_ack_updates_cb6_adoption(
    db_session: AsyncSession,
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    password = "Synthetic-sop-password"
    consultant = User(
        email="sop-lead@example.test",
        full_name="Elena Ops",
        hashed_password=hash_password(password),
        role="consultant",
    )
    company = Client(name="Northline Industrial")
    other_company = Client(name="Other Corp")
    other_user = User(
        email="other@example.test",
        full_name="Other User",
        hashed_password=hash_password(password),
        role="consultant",
    )
    db_session.add_all([consultant, other_user, company, other_company])
    await db_session.flush()
    db_session.add_all(
        [
            CompanyAccess(user_id=consultant.id, client_id=company.id),
            CompanyAccess(user_id=other_user.id, client_id=other_company.id),
        ]
    )

    proc = BusinessProcess(
        id=uuid.uuid4(),
        client_id=company.id,
        name="Customer Order Intake (To-Be)",
        department="Operations",
        status="to_be_designed",
        graph_revision=2,
        graph_nodes=[
            {"id": "s1", "name": "Validate PO", "role_lane": "Operations", "lean_action": "automate"}
        ],
        graph_edges=[],
    )
    db_session.add(proc)
    await db_session.flush()

    # Add draft SOP v1 (not yet approved)
    db_session.add(
        AuditEvent(
            workspace_id=company.id,
            entity_type=SOP,
            entity_id=str(proc.id),
            action="sop_generated",
            actor="Elena Ops",
            payload={
                "version": 1,
                "markdown": VALID_SOP_MD,
                "change_note": "Initial draft",
                "process_name": proc.name,
                "department": proc.department,
                "source_signature": process_signature(proc),
                "source_revision": 2,
                "llm_audit_log_id": None,
            },
        )
    )
    await db_session.commit()

    webhook_secret = "sop-dist-test-webhook-secret"
    settings = test_settings.model_copy(
        update={
            "app_env": "rehearsal",
            "review_mail_allowed_domains": ["example"],
            "nexus_webhook_secret": webhook_secret,
        }
    )
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def provide_db():
        async with factory() as session:
            yield session

    sent_payloads: list[dict[str, str]] = []

    async def fake_post(outbound: dict[str, str], _settings: Settings) -> tuple[bool, str]:
        sent_payloads.append(outbound)
        return True, "Handed to fake n8n WF-K1."

    monkeypatch.setattr(sop_dist_module, "_post_sop_to_n8n", fake_post)

    app = create_app()
    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: settings

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        login = await api.post(
            "/api/v1/auth/login",
            json={"email": consultant.email, "password": password, "company_id": str(company.id)},
        )
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        # 1. Fail-closed: cannot distribute an unapproved draft SOP
        draft_resp = await api.post(
            f"/api/v1/processes/{proc.id}/sop/distribute",
            headers=headers,
            json={
                "recipients": [
                    {"name": "Maya Chen", "email": "maya@northline.example", "role": "Ops Manager"}
                ]
            },
        )
        assert draft_resp.status_code == 409

        # 2. Approve SOP v1
        approve_resp = await api.post(
            f"/api/v1/processes/{proc.id}/sop/approve",
            headers=headers,
            json={"expected_version": 1, "confirm": True},
        )
        assert approve_resp.status_code == 200

        # 3. Distribute to 2 allowed employees + 1 blocked external domain
        dist_resp = await api.post(
            f"/api/v1/processes/{proc.id}/sop/distribute",
            headers=headers,
            json={
                "sop_version": 1,
                "note": "Effective Monday morning.",
                "recipients": [
                    {"name": "Maya Chen", "email": "maya@northline.example", "role": "Ops Lead"},
                    {"name": "Alex Reed", "email": "alex@northline.example", "role": "Order Desk"},
                    {"name": "External", "email": "outside@gmail.com", "role": "Vendor"},
                ],
            },
        )
        assert dist_resp.status_code == 201
        summary = dist_resp.json()
        assert summary["total_sent"] == 3
        assert summary["eligible_count"] == 2
        assert summary["acknowledged_count"] == 0
        assert summary["adoption_pct"] == 0.0
        assert len(sent_payloads) == 2

        # Blocked domain never sent
        blocked = [d for d in summary["distributions"] if d["recipient_email"] == "outside@gmail.com"]
        assert len(blocked) == 1 and blocked[0]["status"] == "blocked"

        # 4. CB-6 is now measured at 0.0% (triggered < 20%)
        async with factory() as check_db:
            cb_before = await evaluate_seven_circuit_breakers(check_db, client_id=company.id)
        cb6_before = next(b for b in cb_before["breakers"] if b["id"] == "low_adoption")
        assert cb6_before["triggered"] is True
        assert "0.0%" in cb6_before["signal"]

        # 5. Unsigned delivery callback rejected fail-closed; signed succeeds
        maya_dist_id = sent_payloads[0]["distribution_id"]
        cb_body = encode_webhook_body(
            {"distribution_id": maya_dist_id, "status": "delivered", "detail": "Mailpit OK"}
        )
        unauth_cb = await api.post(
            "/api/v1/sop-distributions/webhook/delivery-callback",
            content=cb_body,
            headers={"Content-Type": "application/json"},
        )
        assert unauth_cb.status_code == 401
        signed_cb = await api.post(
            "/api/v1/sop-distributions/webhook/delivery-callback",
            content=cb_body,
            headers={
                "Content-Type": "application/json",
                "X-Nexus-Signature": f"sha256={sign_nexus_payload(cb_body, webhook_secret)}",
            },
        )
        assert signed_cb.status_code == 200
        assert signed_cb.json()["status"] == "delivered"

        # 6. Employee opens single-use link WITHOUT any login header, downloads PDF, acknowledges
        maya_token = sent_payloads[0]["ack_url"].rsplit("/sop-ack/", 1)[-1]
        pub_open = await api.get(f"/api/v1/sop-distributions/public/{maya_token}")
        assert pub_open.status_code == 200
        assert pub_open.json()["process_name"] == proc.name

        pub_pdf = await api.get(f"/api/v1/sop-distributions/public/{maya_token}/pdf")
        assert pub_pdf.status_code == 200
        assert pub_pdf.headers["content-type"] == "application/pdf"
        assert pub_pdf.content.startswith(b"%PDF-")

        ack_resp = await api.post(
            f"/api/v1/sop-distributions/public/{maya_token}/acknowledge",
            json={"typed_name": "Maya Chen", "confirm": True, "note": "Clear steps."},
        )
        assert ack_resp.status_code == 200
        assert ack_resp.json()["status"] == "acknowledged"
        assert ack_resp.json()["acknowledged_by_name"] == "Maya Chen"

        # 7. Token is single-use: re-opening returns 404
        reopen = await api.get(f"/api/v1/sop-distributions/public/{maya_token}")
        assert reopen.status_code == 404

        # 8. CB-6 updates live to 50.0% (1/2) -> healthy / untriggered!
        async with factory() as check_db:
            cb_after = await evaluate_seven_circuit_breakers(check_db, client_id=company.id)
        cb6_after = next(b for b in cb_after["breakers"] if b["id"] == "low_adoption")
        assert cb6_after["triggered"] is False
        assert cb6_after["severity"] == "ok"
        assert "50.0%" in cb6_after["signal"]

        # 9. Cross-tenant user gets 404
        other_login = await api.post(
            "/api/v1/auth/login",
            json={
                "email": other_user.email,
                "password": password,
                "company_id": str(other_company.id),
            },
        )
        other_headers = {"Authorization": f"Bearer {other_login.json()['access_token']}"}
        cross = await api.get(
            f"/api/v1/processes/{proc.id}/sop/distributions", headers=other_headers
        )
        assert cross.status_code == 404


async def test_wf_j1_executive_briefing_preview_numeric_lock_and_weekly_webhook(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    password = "Synthetic-briefing-password"
    admin = User(
        email="brief-admin@example.test",
        full_name="Alex Admin",
        hashed_password=hash_password(password),
        role="admin",
    )
    company = Client(name="Northline Supply")
    db_session.add_all([admin, company])
    await db_session.flush()
    db_session.add(CompanyAccess(user_id=admin.id, client_id=company.id))
    db_session.add(
        Contact(
            client_id=company.id,
            full_name="Jordan Shaw",
            title="General Manager",
            stakeholder_role="sponsor",
            email="jordan@northline.example",
        )
    )

    as_is = BusinessProcess(
        id=uuid.uuid4(),
        client_id=company.id,
        name="Order Intake",
        department="Operations",
        status="as_is",
        volume_per_month=300,
        avg_process_time_min=30,
        avg_wait_time_min=240,
        error_rate_pct=10,
        hourly_rate=38,
        graph_nodes=[{"id": "a1", "name": "Manual entry"}],
        graph_edges=[],
        last_analysis={"opi_p": {"score": 52}},
    )
    to_be = BusinessProcess(
        id=uuid.uuid4(),
        client_id=company.id,
        source_process_id=as_is.id,
        name="Order Intake (To-Be)",
        department="Operations",
        status="to_be_designed",
        graph_revision=1,
        volume_per_month=300,
        avg_process_time_min=12,
        avg_wait_time_min=60,
        error_rate_pct=3,
        hourly_rate=38,
        graph_nodes=[{"id": "b1", "name": "Automated intake"}],
        graph_edges=[],
        last_analysis={"opi_p": {"score": 84}},
    )
    db_session.add_all([as_is, to_be])
    await db_session.flush()
    db_session.add(
        AuditEvent(
            workspace_id=company.id,
            entity_type="business_process",
            entity_id=str(to_be.id),
            action=GRAPH_APPROVAL_ACTION,
            actor="Jordan Shaw",
            payload={"revision": 1, "graph_sha256": to_be_graph_sha256(to_be)},
        )
    )
    await db_session.commit()

    webhook_secret = "briefing-test-webhook-secret"
    settings = test_settings.model_copy(
        update={
            "app_env": "rehearsal",
            "review_mail_allowed_domains": ["example"],
            "nexus_webhook_secret": webhook_secret,
        }
    )
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def provide_db():
        async with factory() as session:
            yield session

    dispatched_items: list[dict] = []

    async def fake_post(outbound: dict, _settings: Settings) -> tuple[bool, str]:
        dispatched_items.append(outbound)
        return True, "Handed to fake n8n WF-J1."

    monkeypatch.setattr(briefing_module, "_post_briefing_to_n8n", fake_post)

    # First transport returns valid numeric-locked placeholders
    valid_transport = FakeGeminiTransport(
        response_template=(
            "Leadership progress remains strong with {{APPROVED_STREAMS}} of {{TOTAL_STREAMS}} "
            "process streams formally approved ({{READINESS_PCT}} readiness) and projected annual "
            "savings of {{ANNUAL_SAVINGS}} (three-year NPV {{NPV_3YR}}).\n\n"
            "Governance continues smoothly with {{PENDING_REVIEWS}} pending reviews and SOP "
            "adoption currently {{ADOPTION_PCT}}."
        )
    )
    safe_gemini = SafeGeminiClient(
        settings=settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=valid_transport,
    )

    app = create_app()
    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_safe_gemini_client] = lambda: safe_gemini

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        login = await api.post(
            "/api/v1/auth/login",
            json={"email": admin.email, "password": password, "company_id": str(company.id)},
        )
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        # 1. Preview groups As-Is + approved To-Be into 1 unified 100%-ready stream without double-counting ROI
        preview_resp = await api.get("/api/v1/briefings/preview", headers=headers)
        assert preview_resp.status_code == 200
        preview = preview_resp.json()
        assert preview["metrics"]["total_streams"] == 1
        assert preview["metrics"]["approved_streams"] == 1
        assert preview["metrics"]["readiness_pct"] == 100
        # Savings come from the conservative projection of the approved To-Be only.
        projection = conservative_projection(as_is, to_be)
        assert projection["capture_rate"] == 0.5
        assert projection["net_annual_savings"] > 0
        assert preview["metrics"]["annual_savings_eur"] == projection["net_annual_savings"]
        assert preview["metrics"]["npv_3yr_eur"] == projection["npv_3yr"]
        assert preview["suggested_sponsors"][0]["email"] == "jordan@northline.example"

        # 2. Disallowed domain blocked (422)
        bad_domain = await api.post(
            "/api/v1/briefings/dispatch",
            headers=headers,
            json={
                "recipient_email": "ceo@gmail.com",
                "recipient_name": "Outside CEO",
                "include_ai_narrative": True,
            },
        )
        assert bad_domain.status_code == 422

        # 3. Allowed domain with valid numeric-locked Gemini narrative
        ok_resp = await api.post(
            "/api/v1/briefings/dispatch",
            headers=headers,
            json={
                "recipient_email": "jordan@northline.example",
                "recipient_name": "Jordan Shaw",
                "include_ai_narrative": True,
                "custom_note": "Ready for Monday committee.",
            },
        )
        assert ok_resp.status_code == 200
        body = ok_resp.json()
        assert body["status"] == "accepted_by_n8n"
        assert body["narrative_source"] == "gemini_numeric_locked"
        assert f"EUR {projection['net_annual_savings']:,.0f}" in body["narrative"]
        assert "1 of 1" in body["narrative"]
        assert len(dispatched_items) == 1

        # 4. If Gemini hallucinates a raw number, numeric lock falls back to deterministic prose
        hallucinating_gemini = SafeGeminiClient(
            settings=settings,
            pii_engine=pii_engine,
            vault_service=vault_service,
            egress_guard=egress_guard,
            rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
            transport=FakeGeminiTransport(
                response_template="We will save 999,000 euros instantly without review."
            ),
        )
        app.dependency_overrides[get_safe_gemini_client] = lambda: hallucinating_gemini
        fallback_resp = await api.post(
            "/api/v1/briefings/dispatch",
            headers=headers,
            json={
                "recipient_email": "jordan@northline.example",
                "recipient_name": "Jordan Shaw",
                "include_ai_narrative": True,
            },
        )
        assert fallback_resp.status_code == 200
        assert fallback_resp.json()["narrative_source"] == "deterministic"
        assert "999,000" not in fallback_resp.json()["narrative"]

        # 5. Weekly Monday webhook requires HMAC signature (fail-closed)
        weekly_body = encode_webhook_body({"workflow": "WF-J1", "mode": "weekly"})
        unauth_weekly = await api.post(
            "/api/v1/briefings/webhook/weekly-digest",
            content=weekly_body,
            headers={"Content-Type": "application/json"},
        )
        assert unauth_weekly.status_code == 401

        signed_weekly = await api.post(
            "/api/v1/briefings/webhook/weekly-digest",
            content=weekly_body,
            headers={
                "Content-Type": "application/json",
                "X-Nexus-Signature": f"sha256={sign_nexus_payload(weekly_body, webhook_secret)}",
            },
        )
        assert signed_weekly.status_code == 200
        weekly_json = signed_weekly.json()
        assert weekly_json["count"] == 1
        assert weekly_json["briefings"][0]["recipient_email"] == "jordan@northline.example"
        assert weekly_json["briefings"][0]["kpi_savings"] == f"EUR {projection['net_annual_savings']:,.0f}"
