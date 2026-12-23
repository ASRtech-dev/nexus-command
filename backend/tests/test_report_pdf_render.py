"""Sealed report rendering: pinned hash contract, legacy layout, structured dossier, limits."""

from __future__ import annotations

import io
import re
from datetime import UTC, datetime

import httpx
import pytest
from httpx import ASGITransport
from pypdf import PdfReader
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.main import create_app
from app.services import report_pdf
from app.services.report_pdf import (
    RENDERER_VERSION,
    _build_render_context,
    _svg_flow,
    compute_report_hash,
    render_sealed_report_pdf,
)

CLIENT_ID = "11111111-1111-1111-1111-111111111111"

# Computed from the code BEFORE the renderer refactor: these values must never change,
# otherwise every existing sealed report would fail verification.
PINNED_HASH_ORIGINAL = "46c52fdb5e3d45c3d36ed9305768ccb6311d210d1218e677657f1aa7f9a9f4c4"
PINNED_HASH_COMPENSATION = "3113ce76b8dc741b26e84108aab69839ae476a24bd46fdb4d305d916ee228870"

NODES = [
    {
        "id": "n1",
        "name": "Receive emailed purchase order",
        "role_lane": "Order desk",
        "type": "external",
        "duration_min": 6.3,
        "wait_min": 120.0,
    },
    {
        "id": "n2",
        "name": "Re-key order lines into ERP",
        "role_lane": "Order desk",
        "type": "frontend",
        "duration_min": 14.7,
        "wait_min": 192.0,
        "critical": True,
    },
    {
        "id": "n3",
        "name": "Fix duplicates & exceptions",
        "role_lane": "Customer service",
        "type": "queue",
        "duration_min": 6.3,
        "wait_min": 96.0,
    },
    {
        "id": "n4",
        "name": "Approve order & credit check",
        "role_lane": "Finance",
        "type": "service",
        "duration_min": 4.9,
        "wait_min": 72.0,
    },
    {
        "id": "n5",
        "name": "Post to ERP & confirm",
        "role_lane": "Order desk",
        "type": "database",
        "duration_min": 2.8,
        "wait_min": 5.0,
    },
]
EDGES = [
    {"source": "n1", "target": "n2", "edge_type": "data_flow"},
    {"source": "n2", "target": "n3", "edge_type": "async_event"},
    {"source": "n3", "target": "n4", "edge_type": "sync_call"},
    {"source": "n4", "target": "n5", "edge_type": "data_flow"},
]


def _pdf_text(pdf: bytes) -> str:
    text = "\n".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(pdf)).pages)
    return re.sub(r"\s+", " ", text)


def test_compute_report_hash_is_pinned() -> None:
    assert (
        compute_report_hash(
            client_id=CLIENT_ID,
            title="Lean & ROI Audit — Order Intake",
            report_type="executive_summary",
            content_markdown="# Audit\n\nSaved **95 hours/month** — café.",
            opi_snapshot={
                "opi_p": 61.5,
                "npv_3yr": 281835.0,
                "neg_zero": -0.0,
                "_sealed_client_name": "Northline Industrial Supply",
                "nested": {"b": [1, 2.5, "x"], "a": None},
            },
        )
        == PINNED_HASH_ORIGINAL
    )
    assert (
        compute_report_hash(
            client_id=CLIENT_ID,
            title="Fix",
            report_type="program_status",
            content_markdown="x",
            opi_snapshot={},
            previous_report_id="22222222-2222-2222-2222-222222222222",
            adjustment_reason="Reason here",
        )
        == PINNED_HASH_COMPENSATION
    )


def test_legacy_render_has_cover_integrity_page_and_no_fetches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    def _recording_fetcher(url: str, *_a, **_k):
        calls.append(url)
        raise ValueError("blocked")

    monkeypatch.setattr(report_pdf, "_deny_external_url_fetcher", _recording_fetcher)
    digest = "ab" * 32
    pdf = render_sealed_report_pdf(
        title="Q4 Status",
        client_name="Northline Industrial Supply",
        report_type="program_status",
        content_markdown=(
            "# Status\n\n| Item | Value |\n| :--- | ---: |\n| Savings | 1,200 EUR |\n\n"
            "- [ ] Sponsor sign-off\n\n🔥 constraint\n\n<script>alert(1)</script>"
        ),
        snapshot_hash=digest,
        created_by="Consultant",
        created_at=datetime(2026, 1, 2, 3, 4, tzinfo=UTC),
    )
    assert pdf.startswith(b"%PDF-")
    text = _pdf_text(pdf)
    assert "Program Status Report" in text
    assert "Sealed – SOP 04" in text or "Sealed – SOP 04" in text
    assert digest in text.replace(" ", "")
    assert "Northline Industrial Supply" in text
    assert "Page 1 /" in text
    assert RENDERER_VERSION in text
    assert "<script>" in text  # rendered as escaped text, never executed markup
    assert calls == []


def test_svg_flow_escapes_labels_and_falls_back_for_large_flows() -> None:
    svg = _svg_flow(
        [
            {
                "name": '<script>alert("x")</script> & co',
                "lane": "<b>Lane</b>",
                "value_class": "NVA",
                "eliminated": True,
            },
            {"name": "Next", "lane": "Ops", "value_class": "VA"},
        ]
    )
    assert svg.startswith("<svg")
    assert "<script" not in svg and "<b>" not in svg
    assert "&lt;script&gt;" in svg and "&amp; co" in svg
    assert "href" not in svg and "url(" not in svg
    assert _svg_flow([{"name": f"s{i}", "lane": "Ops"} for i in range(26)]) == ""
    assert _svg_flow([]) == ""


def test_render_context_uses_dossier_template_only_for_schema_v1() -> None:
    base = dict(
        title="T",
        client_name="Co",
        report_type="executive_summary",
        content_markdown="# T",
        snapshot_hash="0" * 64,
        created_by="me",
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    legacy_ctx = _build_render_context(**base)
    assert legacy_ctx["template"] == "legacy.html"
    hostile = _build_render_context(**{**base, "client_name": 'X"; } body { color: red'})
    assert '"' not in hostile["css_footer"] and "{" not in hostile["css_header"]
    fake = {"dossier": {"schema": "other"}}
    assert _build_render_context(**base, opi_snapshot=fake)["template"] == "legacy.html"
    real = {"dossier": {"schema": "nexus.dossier.v1", "process": {"name": "P"}}}
    ctx = _build_render_context(**base, opi_snapshot=real)
    assert ctx["template"] == "dossier.html"
    assert ctx["report_type_label"] == "Executive Process & ROI Dossier"


def _app(db_session: AsyncSession, test_settings: Settings):
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    return app


async def _northline_process(api: httpx.AsyncClient) -> tuple[dict, dict]:
    c = await api.post(
        "/api/v1/clients",
        json={
            "name": "Northline Industrial Supply",
            "industry": "Industrial supplies",
            "country": "IE",
            "hourly_rate_baseline": 65.0,
        },
    )
    assert c.status_code == 201, c.text
    client = c.json()
    p = await api.post(
        "/api/v1/processes",
        json={
            "client_id": client["id"],
            "name": "Customer Order Intake & Entry",
            "department": "Sales",
            "status": "as_is",
            "volume_per_month": 320,
            "avg_process_time_min": 35.0,
            "avg_wait_time_min": 480.0,
            "error_rate_pct": 12.0,
            "hourly_rate": 65.0,
            "automation_tier": "unclassified",
            "graph_nodes": NODES,
            "graph_edges": EDGES,
        },
    )
    assert p.status_code == 201, p.text
    return client, p.json()


async def test_dossier_preview_seal_verify_and_pdf(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    app = _app(db_session, test_settings)
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as api:
        client, proc = await _northline_process(api)

        no_run = await api.post("/api/v1/reports/dossier/preview", json={"process_id": proc["id"]})
        assert no_run.status_code == 409

        ev = await api.post(f"/api/v1/processes/{proc['id']}/evaluate-methodologies")
        assert ev.status_code == 200, ev.text
        summary = ev.json()["automation_recommendations"]["summary"]
        opt = await api.post(f"/api/v1/processes/{proc['id']}/optimize")
        assert opt.status_code == 201, opt.text

        prev = await api.post("/api/v1/reports/dossier/preview", json={"process_id": proc["id"]})
        assert prev.status_code == 200, prev.text
        body = prev.json()
        dossier = body["opi_snapshot"]["dossier"]
        assert dossier["schema"] == "nexus.dossier.v1"
        assert body["report_type"] == "executive_summary"
        assert "\U0001f525" not in body["content_markdown"]
        # Figures are copied from the deterministic ROI summary, never recomputed.
        for key in (
            "total_annual_hard_savings",
            "annual_maintenance_opex",
            "net_annual_savings",
            "npv_3yr",
            "blended_payback_months",
        ):
            assert dossier["roi"][key] == summary[key]
        assert dossier["to_be_process"] is not None
        assert dossier["comparison"]["projected_to_be"] is False
        assert "Consultant" in dossier["raci"]["roles"]

        # Preview writes nothing
        assert (await api.get("/api/v1/reports")).json() == []

        refused = await api.post(
            "/api/v1/reports/dossier", json={"process_id": proc["id"], "confirm": False}
        )
        assert refused.status_code == 400
        stale = await api.post(
            "/api/v1/reports/dossier",
            json={"process_id": proc["id"], "confirm": True, "preview_digest": "0" * 64},
        )
        assert stale.status_code == 409

        sealed = await api.post(
            "/api/v1/reports/dossier",
            json={
                "process_id": proc["id"],
                "confirm": True,
                "preview_digest": body["preview_digest"],
            },
        )
        assert sealed.status_code == 201, sealed.text
        report = sealed.json()
        assert report["snapshot_hash"] == body["preview_digest"]
        assert report["opi_snapshot"]["_sealed_client_name"] == client["name"]
        assert report["report_type_label"] == "Executive Process & ROI Dossier"
        assert report["pdf_renderer_version"] == RENDERER_VERSION

        pdf = await api.get(f"/api/v1/reports/{report['id']}/pdf")
        assert pdf.status_code == 200
        text = _pdf_text(pdf.content)
        for needle in (
            "Executive Summary",
            "As-Is",
            "To-Be",
            "RACI",
            "pseudonymization",
            "Northline Industrial Supply",
            "Page 1 /",
        ):
            assert needle in text, needle
        assert report["snapshot_hash"] in text.replace(" ", "")
        assert "anonymi" not in text.lower()
        assert "100%" not in text

        verify = await api.get(f"/api/v1/reports/{report['id']}/verify")
        assert verify.json()["integrity_valid"] is True

        audit = (await api.get("/api/v1/reports/audit-events")).json()
        assert any(
            e["action"] == "sealed" and e["payload"].get("source") == "process_dossier"
            for e in audit
        )


async def test_compensation_pdf_shows_supersedes_and_oversized_snapshot_is_rejected(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    app = _app(db_session, test_settings)
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as api:
        client, _ = await _northline_process(api)
        too_big = await api.post(
            "/api/v1/reports",
            json={
                "client_id": client["id"],
                "title": "Big snapshot",
                "content_markdown": "x",
                "opi_snapshot": {"blob": "x" * 70_000},
            },
        )
        assert too_big.status_code == 422

        orig = await api.post(
            "/api/v1/reports",
            json={
                "client_id": client["id"],
                "title": "Original report",
                "report_type": "roi_summary",
                "content_markdown": "# SOW\n\nBody",
            },
        )
        assert orig.status_code == 201
        orig_id = orig.json()["id"]
        comp = await api.post(
            f"/api/v1/reports/{orig_id}/compensate",
            json={
                "content_markdown": "# SOW\n\nFixed",
                "adjustment_reason": "Corrected after reconciliation.",
            },
        )
        assert comp.status_code == 201
        pdf = await api.get(f"/api/v1/reports/{comp.json()['id']}/pdf")
        text = _pdf_text(pdf.content)
        assert "Commercial Proposal & SOW" in text
        assert "supersedes" in text.lower()
        assert orig_id in text.replace(" ", "")
        verify = await api.get(f"/api/v1/reports/{comp.json()['id']}/verify")
        assert verify.json()["integrity_valid"] is True
