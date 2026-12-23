"""Hardening of WF-K1 (SOP rollout), WF-J1 (executive briefing) and shared release gates.

Every request runs in its own database session against a file-backed SQLite database, so
reads from "n8n" (PDF fetch, callbacks, acknowledgments) see only committed data. The n8n
and SMTP transports are simulated; no mail leaves the test process.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api.deps import get_safe_gemini_client
from app.api.v1.endpoints import briefing as briefing_module
from app.api.v1.endpoints import intelligence as intelligence_module
from app.api.v1.endpoints import sop_distribution as sop_dist_module
from app.core.config import Settings, get_settings
from app.core.security import hash_password
from app.db.base import Base
from app.db.models import BusinessProcess, Client, CompanyAccess, Contact, User
from app.db.models.immutable_report import AuditEvent, ImmutableExecReport
from app.db.models.release_gate import ReleaseGate
from app.db.models.sop_distribution import SopDistribution
from app.db.session import get_db
from app.main import create_app
from app.services import process_generator as process_generator_module
from app.services.circuit_breakers import encode_webhook_body, sign_nexus_payload
from app.services.process_documents import SOP, process_signature

WEBHOOK_SECRET = "hardening-test-webhook-secret"
PASSWORD = "Synthetic-hardening-password"

SOP_MD = """## Purpose and scope

Standardize synthetic order intake for the test team.

## Roles and prerequisites

Desk lead reviews flagged exceptions.

## Procedure

1. Open the incoming order.
2. Confirm the quoted price.

## Controls and exceptions

Escalate mismatches to finance.

## Records and references

Order log and audit trail.
"""


@pytest.fixture
async def session_factory(tmp_path: Path) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'nexus.db'}", future=True)

    @event.listens_for(engine.sync_engine, "connect")
    def _pragmas(dbapi_connection, _record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.close()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    await engine.dispose()


def _settings(test_settings: Settings) -> Settings:
    return test_settings.model_copy(
        update={
            "app_env": "rehearsal",
            "review_mail_allowed_domains": ["example"],
            "nexus_webhook_secret": WEBHOOK_SECRET,
            "n8n_api_key": "",
        }
    )


def _app(factory: async_sessionmaker[AsyncSession], settings: Settings):
    app = create_app()

    async def provide_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: settings
    return app


def _signed(body: dict[str, Any]) -> tuple[bytes, dict[str, str]]:
    raw = encode_webhook_body(body)
    return raw, {
        "Content-Type": "application/json",
        "X-Nexus-Signature": f"sha256={sign_nexus_payload(raw, WEBHOOK_SECRET)}",
    }


async def _seed_company(factory, *, role: str = "consultant") -> dict[str, Any]:
    async with factory() as db:
        user = User(
            email=f"lead-{uuid.uuid4().hex[:6]}@example.test",
            full_name="Synthetic Lead",
            hashed_password=hash_password(PASSWORD),
            role=role,
        )
        company = Client(name="Synthetic Industrial")
        db.add_all([user, company])
        await db.flush()
        db.add(CompanyAccess(user_id=user.id, client_id=company.id))
        proc = BusinessProcess(
            id=uuid.uuid4(),
            client_id=company.id,
            name="Synthetic Order Intake (To-Be)",
            department="Operations",
            status="to_be_designed",
            graph_revision=3,
            graph_nodes=[
                {"id": "s1", "name": "Receive order", "role_lane": "Ops", "lean_action": "keep"},
                {"id": "s2", "name": "Validate price", "role_lane": "Ops", "lean_action": "automate"},
            ],
            graph_edges=[{"source": "s1", "target": "s2"}],
        )
        db.add(proc)
        await db.commit()
        return {"user": user, "company": company, "process": proc}


async def _login(api: httpx.AsyncClient, seed: dict[str, Any]) -> dict[str, str]:
    resp = await api.post(
        "/api/v1/auth/login",
        json={
            "email": seed["user"].email,
            "password": PASSWORD,
            "company_id": str(seed["company"].id),
        },
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


async def _approved_sop(factory, api, headers, seed) -> None:
    proc = seed["process"]
    async with factory() as db:
        db.add(
            AuditEvent(
                workspace_id=seed["company"].id,
                entity_type=SOP,
                entity_id=str(proc.id),
                action="sop_generated",
                actor="Synthetic Lead",
                payload={
                    "version": 1,
                    "markdown": SOP_MD,
                    "change_note": "Synthetic draft",
                    "process_name": proc.name,
                    "department": proc.department,
                    "source_signature": process_signature(proc),
                    "source_revision": 3,
                    "llm_audit_log_id": None,
                },
            )
        )
        await db.commit()
    approve = await api.post(
        f"/api/v1/processes/{proc.id}/sop/approve",
        headers=headers,
        json={"expected_version": 1, "confirm": True},
    )
    assert approve.status_code == 200, approve.text


# --------------------------------------------------------------------------- WF-K1
async def test_wf_k1_invalid_batch_records_and_sends_nothing(
    session_factory, test_settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(test_settings)
    seed = await _seed_company(session_factory)
    calls: list[dict[str, str]] = []

    async def fake_post(outbound, _settings):
        calls.append(outbound)
        return True, "fake n8n"

    monkeypatch.setattr(sop_dist_module, "_post_sop_to_n8n", fake_post)
    app = _app(session_factory, settings)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
        headers = await _login(api, seed)
        await _approved_sop(session_factory, api, headers, seed)
        resp = await api.post(
            f"/api/v1/processes/{seed['process'].id}/sop/distribute",
            headers=headers,
            json={
                "recipients": [
                    {"name": "Ana Test", "email": "ana@synthetic.example"},
                    {"name": "Broken Address", "email": "not-an-email"},
                    {"name": "Ben Test", "email": "ben@synthetic.example"},
                ]
            },
        )
    assert resp.status_code == 422
    assert calls == []
    async with session_factory() as db:
        assert await db.scalar(select(func.count()).select_from(SopDistribution)) == 0


async def test_wf_k1_first_pdf_request_and_callbacks_never_regress(
    session_factory, test_settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(test_settings)
    seed = await _seed_company(session_factory)
    app = _app(session_factory, settings)
    observed: list[dict[str, Any]] = []
    api_holder: dict[str, httpx.AsyncClient] = {}

    async def fake_post(outbound: dict[str, str], _settings: Settings) -> tuple[bool, str]:
        """Simulated n8n: reads from independent sessions before the hand-off returns."""
        api = api_holder["api"]
        dist_id = outbound["distribution_id"]
        async with session_factory() as other:
            row = await other.get(SopDistribution, uuid.UUID(dist_id))
            assert row is not None, "distribution must be committed before n8n is called"
            observed.append(
                {"status": row.status, "sha": row.sop_sha256, "version": row.sop_version,
                 "has_token": row.token_sha256 is not None}
            )
        pdf = await api.get(
            f"/api/v1/sop-distributions/webhook/{dist_id}/pdf",
            headers={"X-Nexus-Webhook-Secret": WEBHOOK_SECRET},
        )
        assert pdf.status_code == 200, pdf.text
        assert pdf.content.startswith(b"%PDF-")
        assert pdf.headers["X-SOP-SHA256"] == observed[-1]["sha"]
        assert outbound["sop_sha256_short"] == observed[-1]["sha"][:12]
        # SMTP result arrives before the hand-off response is processed.
        raw, hdrs = _signed({"distribution_id": dist_id, "status": "delivered", "detail": "smtp ok"})
        cb = await api.post(
            "/api/v1/sop-distributions/webhook/delivery-callback", content=raw, headers=hdrs
        )
        assert cb.status_code == 200 and cb.json()["status"] == "delivered"
        if outbound["recipient_email"].startswith("ben"):
            token = outbound["ack_url"].rsplit("/sop-ack/", 1)[-1]
            ack = await api.post(
                f"/api/v1/sop-distributions/public/{token}/acknowledge",
                json={"typed_name": "Ben Test", "confirm": True},
            )
            assert ack.status_code == 200
        return True, "Handed to simulated n8n WF-K1."

    monkeypatch.setattr(sop_dist_module, "_post_sop_to_n8n", fake_post)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
        api_holder["api"] = api
        headers = await _login(api, seed)
        await _approved_sop(session_factory, api, headers, seed)
        resp = await api.post(
            f"/api/v1/processes/{seed['process'].id}/sop/distribute",
            headers=headers,
            json={
                "sop_version": 1,
                "recipients": [
                    {"name": "Ana Test", "email": "ana@synthetic.example"},
                    {"name": "Ben Test", "email": "ben@synthetic.example"},
                ],
            },
        )
        assert resp.status_code == 201, resp.text
        by_email = {d["recipient_email"]: d for d in resp.json()["distributions"]}
        # The hand-off result did not overwrite later states.
        assert by_email["ana@synthetic.example"]["status"] == "delivered"
        assert by_email["ben@synthetic.example"]["status"] == "acknowledged"
        assert all(o["status"] == "pending_dispatch" and o["version"] == 1 and o["has_token"]
                   for o in observed)

        # A late failure never replaces a delivery or an acknowledgment.
        for email in ("ana@synthetic.example", "ben@synthetic.example"):
            raw, hdrs = _signed(
                {"distribution_id": by_email[email]["id"], "status": "failed", "detail": "late"}
            )
            late = await api.post(
                "/api/v1/sop-distributions/webhook/delivery-callback", content=raw, headers=hdrs
            )
            assert late.status_code == 200 and late.json()["applied"] is False
        listing = await api.get(
            f"/api/v1/processes/{seed['process'].id}/sop/distributions", headers=headers
        )
        statuses = {d["recipient_email"]: d["status"] for d in listing.json()["distributions"]}
        assert statuses == {
            "ana@synthetic.example": "delivered",
            "ben@synthetic.example": "acknowledged",
        }


async def test_wf_k1_two_simultaneous_acknowledgments_record_one(
    session_factory, test_settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(test_settings)
    seed = await _seed_company(session_factory)
    tokens: list[str] = []

    async def fake_post(outbound, _settings):
        tokens.append(outbound["ack_url"].rsplit("/sop-ack/", 1)[-1])
        return True, "fake n8n"

    monkeypatch.setattr(sop_dist_module, "_post_sop_to_n8n", fake_post)
    app = _app(session_factory, settings)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
        headers = await _login(api, seed)
        await _approved_sop(session_factory, api, headers, seed)
        dist = await api.post(
            f"/api/v1/processes/{seed['process'].id}/sop/distribute",
            headers=headers,
            json={"recipients": [{"name": "Ana Test", "email": "ana@synthetic.example"}]},
        )
        assert dist.status_code == 201

        async def acknowledge(name: str) -> httpx.Response:
            return await api.post(
                f"/api/v1/sop-distributions/public/{tokens[0]}/acknowledge",
                json={"typed_name": name, "confirm": True},
            )

        first, second = await asyncio.gather(acknowledge("Ana Test"), acknowledge("Ana Again"))
    assert sorted([first.status_code, second.status_code]) == [200, 404]
    async with session_factory() as db:
        acks = await db.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.action == "sop_acknowledged")
        )
        row = (await db.scalars(select(SopDistribution))).one()
    assert acks == 1
    assert row.status == "acknowledged" and row.token_sha256 is None
    winner = first if first.status_code == 200 else second
    assert row.acknowledged_by_name == winner.json()["acknowledged_by_name"]


# --------------------------------------------------------------------------- WF-J1
async def _seed_briefing(factory) -> dict[str, Any]:
    seed = await _seed_company(factory, role="admin")
    async with factory() as db:
        db.add(
            Contact(
                client_id=seed["company"].id,
                full_name="Sam Sponsor",
                title="General Manager",
                stakeholder_role="sponsor",
                email="sam@synthetic.example",
            )
        )
        proc = await db.get(BusinessProcess, seed["process"].id)
        proc.last_analysis = {"roi_summary": {"annual_savings_eur": 50000, "npv_3yr_eur": 90000}}
        older = ImmutableExecReport(
            client_id=seed["company"].id, title="Revision 2 dossier", content_markdown="# r2",
            snapshot_hash="a" * 64, created_by="Synthetic Lead",
        )
        newer = ImmutableExecReport(
            client_id=seed["company"].id, title="Latest dossier", content_markdown="# latest",
            snapshot_hash="b" * 64, created_by="Synthetic Lead",
        )
        db.add(older)
        await db.flush()
        db.add(newer)
        gate = ReleaseGate(
            client_id=seed["company"].id, process_id=proc.id, name="Go-live r2", version="r2",
            go_no_go_result="GO",
        )
        db.add(gate)
        other = Client(name="Other synthetic company")
        db.add(other)
        await db.flush()
        foreign = ImmutableExecReport(
            client_id=other.id, title="Foreign", content_markdown="# x",
            snapshot_hash="c" * 64, created_by="Other",
        )
        db.add(foreign)
        await db.commit()
        seed.update(older=older, newer=newer, gate=gate, foreign=foreign)
    return seed


async def test_wf_j1_keeps_explicit_report_revision_and_labels_projections(
    session_factory, test_settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(test_settings)
    seed = await _seed_briefing(session_factory)
    sent: list[dict[str, Any]] = []

    async def fake_post(outbound, _settings):
        sent.append(outbound)
        return True, "Handed to simulated n8n WF-J1."

    monkeypatch.setattr(briefing_module, "_post_briefing_to_n8n", fake_post)
    app = _app(session_factory, settings)
    app.dependency_overrides[get_safe_gemini_client] = lambda: None
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
        headers = await _login(api, seed)
        pid = str(seed["process"].id)
        preview = await api.get(
            "/api/v1/briefings/preview",
            headers=headers,
            params={"report_id": str(seed["older"].id), "release_gate_id": str(seed["gate"].id)},
        )
        assert preview.status_code == 200, preview.text
        body = preview.json()
        assert body["report_source"] == "explicit"
        assert body["latest_report"]["id"] == str(seed["older"].id)
        assert body["context"]["process_id"] == pid
        assert body["context"]["graph_revision"] == 2  # taken from the gate label r2
        assert body["savings_basis"] == "projected_estimate"
        assert "projected annual savings" in body["deterministic_narrative"]

        dispatch = await api.post(
            "/api/v1/briefings/dispatch",
            headers=headers,
            json={
                "recipient_email": "sam@synthetic.example",
                "recipient_name": "Sam Sponsor",
                "include_ai_narrative": False,
                "report_id": str(seed["older"].id),
                "process_id": pid,
                "graph_revision": 2,
                "release_gate_id": str(seed["gate"].id),
            },
        )
        assert dispatch.status_code == 200, dispatch.text
        assert dispatch.json()["status"] == "accepted_by_n8n"
        assert sent[0]["latest_report_id"] == str(seed["older"].id)
        assert sent[0]["context_revision"] == "r2"
        assert "Projected" in sent[0]["kpi_savings_label"]

        # A report from another company or a mismatched revision is refused.
        foreign = await api.get(
            "/api/v1/briefings/preview", headers=headers,
            params={"report_id": str(seed["foreign"].id)},
        )
        assert foreign.status_code == 404
        mismatch = await api.get(
            "/api/v1/briefings/preview", headers=headers,
            params={"release_gate_id": str(seed["gate"].id), "graph_revision": 3,
                    "process_id": pid},
        )
        assert mismatch.status_code == 422

        # Without context the latest sealed report is used.
        plain = await api.get("/api/v1/briefings/preview", headers=headers)
        assert plain.json()["report_source"] == "latest"
        assert plain.json()["latest_report"]["id"] == str(seed["newer"].id)


async def test_wf_j1_delivery_states_from_correlated_telemetry(
    session_factory, test_settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(test_settings)
    seed = await _seed_briefing(session_factory)
    accept = iter([True, True, True, False])

    async def fake_post(_outbound, _settings):
        return (True, "Handed to simulated n8n.") if next(accept) else (False, "n8n unreachable.")

    monkeypatch.setattr(briefing_module, "_post_briefing_to_n8n", fake_post)
    app = _app(session_factory, settings)
    app.dependency_overrides[get_safe_gemini_client] = lambda: None
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
        headers = await _login(api, seed)
        ids = []
        for _ in range(4):
            resp = await api.post(
                "/api/v1/briefings/dispatch",
                headers=headers,
                json={"recipient_email": "sam@synthetic.example", "recipient_name": "Sam",
                      "include_ai_narrative": False},
            )
            assert resp.status_code == 200
            ids.append(resp.json()["dispatch_id"])
        assert resp.json()["status"] == "failed"

        # Synthetic WF-J1 telemetry, exactly as the workflow's Report Telemetry node sends it.
        company_id = str(seed["company"].id)
        for dispatch_id, smtp in ((ids[0], "accepted"), (ids[1], "failed")):
            raw, hdrs = _signed({
                "workflow_id": "WF-J1",
                "client_id": company_id,
                "event_type": "execution_ok" if smtp == "accepted" else "execution_error",
                "status": "ok" if smtp == "accepted" else "error",
                "payload": {"dispatch_id": dispatch_id, "narrative_source": "deterministic",
                            "smtp_status": smtp, "detail": f"synthetic {smtp}"},
            })
            tel = await api.post("/api/v1/automation/webhooks/telemetry", content=raw, headers=hdrs)
            assert tel.status_code == 200, tel.text
        # Telemetry for another dispatch id must not leak into these records.
        raw, hdrs = _signed({"workflow_id": "WF-J1", "client_id": company_id, "status": "error",
                             "payload": {"dispatch_id": "br-unrelated", "smtp_status": "failed"}})
        await api.post("/api/v1/automation/webhooks/telemetry", content=raw, headers=hdrs)

        listing = await api.get("/api/v1/briefings/dispatches", headers=headers)
        assert listing.status_code == 200, listing.text
        states = {item["dispatch_id"]: item["status"] for item in listing.json()}
    assert states == {
        ids[0]: "accepted_by_smtp",
        ids[1]: "failed",
        ids[2]: "accepted_by_n8n",
        ids[3]: "failed",
    }


# --------------------------------------------------------------------------- Release gates
async def test_copilot_and_studio_share_the_gate_selector_and_deploy_inactive_drafts(
    session_factory, test_settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(test_settings)
    seed = await _seed_company(session_factory, role="admin")
    deployed: list[dict[str, Any]] = []

    async def fake_deploy(workflow_json, _settings):
        deployed.append(workflow_json)
        return {"deployed": True, "reason": "simulated n8n draft", "n8n_workflow_id": "wf-test"}

    monkeypatch.setattr(process_generator_module, "deploy_workflow_to_local_n8n", fake_deploy)
    monkeypatch.setattr(intelligence_module, "deploy_workflow_to_local_n8n", fake_deploy)
    proc_id, company_id = seed["process"].id, seed["company"].id
    async with session_factory() as db:
        db.add_all([
            ReleaseGate(client_id=company_id, process_id=proc_id, name="Historic r1",
                        version="r1", go_no_go_result="NO_GO"),
            ReleaseGate(client_id=company_id, process_id=proc_id, name="Cancelled",
                        version="r3", go_no_go_result="NO_GO", status="cancelled"),
        ])
        await db.commit()

    app = _app(session_factory, settings)
    app.dependency_overrides[get_safe_gemini_client] = lambda: None

    async def both_channels(api, headers) -> tuple[httpx.Response, httpx.Response]:
        copilot = await api.post(
            "/api/v1/copilot/execute-action",
            headers=headers,
            json={"tool": "deploy_n8n_draft", "params": {"process_id": str(proc_id)}},
        )
        studio = await api.post(
            f"/api/v1/processes/{proc_id}/export/n8n",
            headers=headers,
            json={"deploy_to_local_n8n": True, "expected_revision": 3},
        )
        return copilot, studio

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as api:
        headers = await _login(api, seed)
        copilot, studio = await both_channels(api, headers)
        assert copilot.status_code == 200, copilot.text
        assert studio.status_code == 200, studio.text
        status_resp = await api.get(
            f"/api/v1/automation/factory/status/{proc_id}", headers=headers
        )
        assert status_resp.status_code == 200, status_resp.text
        assert status_resp.json()["blocking_gates"] == []
        assert len(deployed) == 2 and all(wf["active"] is False for wf in deployed)

        async with session_factory() as db:
            db.add(ReleaseGate(client_id=company_id, process_id=proc_id, name="Current r3",
                               version="r3", go_no_go_result="NO_GO"))
            await db.commit()
        copilot, studio = await both_channels(api, headers)
    assert copilot.status_code == 409, copilot.text
    assert studio.status_code == 409, studio.text
    assert "Current r3" in copilot.json()["detail"] and "Current r3" in studio.json()["detail"]
    assert len(deployed) == 2


def test_cb6_counts_only_the_latest_distributed_sop_version():
    from types import SimpleNamespace

    from app.api.v1.endpoints.sop_distribution import current_eligible

    p1, p2 = uuid.uuid4(), uuid.uuid4()

    def row(process_id, version, status):
        return SimpleNamespace(process_id=process_id, sop_version=version, status=status)

    rows = [
        row(p1, 3, "acknowledged"),  # declared reading of a superseded version
        row(p1, 3, "delivered"),
        row(p1, 4, "dispatched"),
        row(p1, 4, "blocked"),
        row(p2, 1, "acknowledged"),
    ]
    current = current_eligible(rows)
    assert [(r.process_id, r.sop_version, r.status) for r in current] == [
        (p1, 4, "dispatched"),
        (p2, 1, "acknowledged"),
    ]
