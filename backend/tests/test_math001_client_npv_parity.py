"""MATH-001 regression: Studio Tab 2 and SOW must agree on client NPV and payback.

Synthetic Northline case, same assumptions through both endpoints, retainer 0 and 2,400/month.
The operational NPV (npv_3yr) must keep its retainer-free meaning.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.models import BusinessProcess, Client
from app.db.session import get_db
from app.main import create_app

RATE = 65.0
SCENARIO = 1.0
ANNUITY_10PCT_3Y = sum(1 / 1.10**yr for yr in (1, 2, 3))
NODES = [
    {
        "id": "n1",
        "name": "Receive emailed purchase order",
        "type": "external",
        "role_lane": "Sales",
        "duration_min": 3,
        "wait_min": 30,
    },
    {
        "id": "n2",
        "name": "Extract order lines manually",
        "type": "task",
        "role_lane": "Sales",
        "duration_min": 12,
        "wait_min": 10,
    },
    {
        "id": "n3",
        "name": "Check duplicates and stock",
        "type": "task",
        "role_lane": "Sales",
        "duration_min": 6,
        "wait_min": 15,
    },
    {
        "id": "n4",
        "name": "Resolve exceptions",
        "type": "decision",
        "role_lane": "Sales",
        "duration_min": 8,
        "wait_min": 60,
    },
    {
        "id": "n5",
        "name": "Approve and enter in ERP",
        "type": "database",
        "role_lane": "Finance",
        "duration_min": 5,
        "wait_min": 20,
    },
]
EDGES = [{"source": f"n{i}", "target": f"n{i + 1}", "edge_type": "data_flow"} for i in range(1, 5)]


@pytest.mark.parametrize("retainer", [0.0, 2400.0])
async def test_studio_and_sow_agree_on_client_npv_and_payback(
    db_session: AsyncSession, test_settings: Settings, retainer: float
) -> None:
    client = Client(
        name="Northline Industrial Supply",
        industry="Industrial supplies distribution",
        country="IE",
        monthly_retainer=retainer,
    )
    db_session.add(client)
    await db_session.flush()
    proc = BusinessProcess(
        client_id=client.id,
        name="Customer Order Intake & Entry",
        department="Sales",
        status="as_is",
        volume_per_month=600,
        avg_process_time_min=34,
        avg_wait_time_min=135,
        error_rate_pct=8.0,
        hourly_rate=65.0,
        graph_nodes=NODES,
        graph_edges=EDGES,
    )
    db_session.add(proc)
    await db_session.commit()
    process_id = str(proc.id)

    async def _override_db():
        yield db_session

    app = create_app()
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings.model_copy(
        update={"privacy_mode": "local_only"}
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        studio = await api.post(
            f"/api/v1/processes/{process_id}/evaluate-methodologies",
            params={"consultant_hourly_cost": RATE, "scenario_multiplier": SCENARIO},
        )
        sow = await api.post(
            "/api/v1/automation/sow/preview",
            json={
                "process_id": process_id,
                "consultant_hourly_cost": RATE,
                "scenario_multiplier": SCENARIO,
                "use_n8n_workflow": False,
            },
        )
    assert studio.status_code == 200, studio.text
    assert sow.status_code == 200, sow.text
    summary = studio.json()["automation_recommendations"]["summary"]
    sow_md = sow.json()["content_markdown"]

    impl = summary["total_implementation_cost"]
    net = summary["net_annual_savings"]
    client_net = net - 12 * retainer

    # Operational NPV keeps its retainer-free meaning (golden value, independent of retainer).
    assert summary["npv_3yr"] == pytest.approx(470116.7, abs=0.01)
    assert summary["blended_payback_months"] == 1.2
    assert summary["annual_retainer_cost"] == pytest.approx(12 * retainer)

    # Studio headline: the conservative projection derives from the same stored totals.
    proj = summary["projection"]
    assert proj["capture_rate"] == 0.5
    assert proj["annual_hard_savings"] == round(summary["total_annual_hard_savings"] * 0.5, 2)
    assert proj["net_annual_savings"] == round(
        proj["annual_hard_savings"] - summary["annual_maintenance_opex"], 2
    )
    assert proj["npv_3yr"] == round(proj["net_annual_savings"] * ANNUITY_10PCT_3Y - impl, 2)

    # Client perspective: deterministic formula, then exact parity with the SOW text.
    expected_client_npv = round(client_net * ANNUITY_10PCT_3Y - impl, 2)
    expected_client_pb = round(impl / (client_net / 12.0), 1)
    assert summary["client_npv_3yr"] == pytest.approx(expected_client_npv, abs=0.01)
    assert summary["client_payback_months"] == expected_client_pb
    assert f"Client 3Y NPV: **{summary['client_npv_3yr']:,.0f}" in sow_md
    assert f"Client Payback: **{summary['client_payback_months']} months**" in sow_md
    assert f"(3Y NPV: **{summary['npv_3yr']:,.0f}" in sow_md

    if retainer == 0.0:
        assert summary["client_npv_3yr"] == summary["npv_3yr"]
    else:
        assert summary["client_npv_3yr"] == pytest.approx(398495.0, abs=1.0)
        assert summary["client_payback_months"] == 1.4
