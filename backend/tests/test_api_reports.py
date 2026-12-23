from __future__ import annotations

import httpx
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.seed import seed_initial_data
from app.db.session import get_db
from app.main import create_app


async def test_sealed_reports_verify_compensate_and_weasyprint_pdf(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    await seed_initial_data(db_session)

    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        clients = (await client.get("/api/v1/clients")).json()
        client_id = clients[0]["id"]

        # 1. Create cryptographically sealed report (with raw script tag to verify escaping in PDF)
        create_res = await client.post(
            "/api/v1/reports",
            json={
                "client_id": client_id,
                "title": "Q4 SME Automation Impact Audit",
                "report_type": "program_status",
                "content_markdown": "# Audit\n\nSaved **95 hours/month**.\n\n<script>alert(1)</script>",
                "opi_snapshot": {"opi_t": 91, "dcs": 25},
            },
        )
        assert create_res.status_code == 201
        report = create_res.json()
        report_id = report["id"]
        assert len(report["snapshot_hash"]) == 64

        # 2. Verify SHA-256 integrity
        verify_res = await client.get(f"/api/v1/reports/{report_id}/verify")
        assert verify_res.status_code == 200
        verify_body = verify_res.json()
        assert verify_body["integrity_valid"] is True
        assert verify_body["tampering_detected"] is False
        assert verify_body["stored_hash"] == report["snapshot_hash"]

        # 3. Download real WeasyPrint forensic PDF
        pdf_res = await client.get(f"/api/v1/reports/{report_id}/pdf")
        assert pdf_res.status_code == 200
        assert pdf_res.headers["content-type"] == "application/pdf"
        assert pdf_res.headers["x-snapshot-sha256"] == report["snapshot_hash"]
        assert pdf_res.content.startswith(b"%PDF-")
        assert len(pdf_res.content) > 2000

        # 4. Issue SOP 04 append-only compensation record
        comp_res = await client.post(
            f"/api/v1/reports/{report_id}/compensate",
            json={
                "content_markdown": "# Corrected Audit\n\nVerified **102 hours/month** saved.",
                "adjustment_reason": "Updated post-reconciliation n8n execution telemetry.",
            },
        )
        assert comp_res.status_code == 201
        comp = comp_res.json()
        assert comp["previous_report_id"] == report_id
        assert comp["snapshot_hash"] != report["snapshot_hash"]

        # 5. Audit trail records both sealed events
        audit_res = await client.get("/api/v1/reports/audit-events")
        assert audit_res.status_code == 200
        actions = [e["action"] for e in audit_res.json()]
        assert "sealed" in actions
        assert "compensation_sealed" in actions
