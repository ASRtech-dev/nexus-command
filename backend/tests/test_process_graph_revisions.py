"""HITL To-Be graph revisions, durable lineage and deterministic As-Is baseline comparison."""

from __future__ import annotations

import uuid

import httpx
from httpx import ASGITransport
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.process_documents import _graph_nodes_at_revision
from app.core.config import Settings, get_settings
from app.core.security import create_access_token, hash_password
from app.db.models.crm import BusinessProcess
from app.db.models.immutable_report import AuditEvent
from app.db.models.user import User
from app.db.seed import seed_initial_data
from app.db.session import get_db
from app.main import create_app
from app.services.graph_engine import carry_lineage, validate_process_graph
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.roi_engine import build_automation_recommendations, compute_npv_3yr

AS_IS_NODES = [
    {"id": "s1", "name": "Receive order email", "type": "external", "role_lane": "Sales",
     "duration_min": 5, "wait_min": 30},
    {"id": "s2", "name": "Copy data manual to Excel", "type": "service", "role_lane": "Sales Admin",
     "duration_min": 20, "wait_min": 60},
    {"id": "s3", "name": "Re-key order into ERP", "type": "service", "role_lane": "Finance",
     "duration_min": 15, "wait_min": 45},
    {"id": "s4", "name": "Manager approval", "type": "service", "role_lane": "Finance",
     "duration_min": 10, "wait_min": 120},
    {"id": "s5", "name": "Confirm shipment to customer", "type": "service", "role_lane": "Logistics",
     "duration_min": 8, "wait_min": 10},
]
AS_IS_EDGES = [
    {"source": "s1", "target": "s2"},
    {"source": "s2", "target": "s3"},
    {"source": "s3", "target": "s4"},
    {"source": "s4", "target": "s5"},
]


def _app(db_session: AsyncSession, settings: Settings):
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: settings
    return app


async def _create_pair(client: httpx.AsyncClient) -> tuple[str, dict]:
    client_id = (await client.get("/api/v1/clients")).json()[0]["id"]
    res = await client.post(
        "/api/v1/processes",
        json={
            "client_id": client_id,
            "name": "Order intake (As-Is)",
            "status": "as_is",
            "volume_per_month": 400,
            "hourly_rate": 30,
            "graph_nodes": AS_IS_NODES,
            "graph_edges": AS_IS_EDGES,
        },
    )
    assert res.status_code == 201
    as_is_id = res.json()["id"]
    opt = await client.post(f"/api/v1/processes/{as_is_id}/optimize")
    assert opt.status_code == 201
    to_be = (await client.get(f"/api/v1/processes/{opt.json()['to_be_process_id']}")).json()
    return as_is_id, to_be


def _editable(to_be: dict) -> tuple[list[dict], list[dict]]:
    nodes = [
        {
            "id": n["id"],
            "name": n["name"],
            "type": n.get("type", "service"),
            "role_lane": n.get("role_lane") or "Operations",
            "duration_min": n.get("duration_min", 0),
            "wait_min": n.get("wait_min", 0),
        }
        for n in to_be["graph_nodes"]
    ]
    edges = [{"source": e["source"], "target": e["target"]} for e in to_be["graph_edges"]]
    return nodes, edges


async def test_to_be_graph_revision_audit_lineage_and_baseline(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    await seed_initial_data(db_session)
    app = _app(db_session, test_settings)
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        as_is_id, to_be = await _create_pair(client)
        assert to_be["source_process_id"] == as_is_id
        assert to_be["graph_revision"] == 1
        to_be_id = to_be["id"]
        as_is_before = (await client.get(f"/api/v1/processes/{as_is_id}")).json()
        approval_url = f"/api/v1/processes/{to_be_id}/graph-approval"
        unapproved = (await client.get(approval_url)).json()
        assert unapproved["approved_at"] is None
        confirmation = {
            "revision": 1,
            "graph_sha256": unapproved["graph_sha256"],
            "confirm": True,
        }
        approved = await client.post(approval_url, json=confirmation)
        assert approved.status_code == 200 and approved.json()["approved_at"]
        repeated = await client.post(approval_url, json=confirmation)
        assert repeated.json() == approved.json()
        # The approval is visible wherever the To-Be is listed or checked for implementation
        factory_url = f"/api/v1/automation/factory/status/{to_be_id}"
        shown = (await client.get(f"/api/v1/processes/{to_be_id}")).json()
        assert shown["approved_at"] and shown["approved_by"] == approved.json()["approved_by"]
        listed = (await client.get(f"/api/v1/processes?client_id={to_be['client_id']}")).json()
        assert next(p for p in listed if p["id"] == to_be_id)["approved_at"]
        assert next(p for p in listed if p["id"] == as_is_id)["approved_at"] is None
        factory = (await client.get(factory_url)).json()
        assert factory["revision_approved"] is True
        assert factory["approved_by"] == approved.json()["approved_by"]

        nodes, edges = _editable(to_be)
        nodes[0]["name"] = "Webhook order intake"
        nodes[0]["lean_action"] = "AUTOMATE_AI_AGENT"
        nodes[0]["duration_min"] = 1
        res = await client.put(
            f"/api/v1/processes/{to_be_id}/graph",
            json={"expected_revision": 1, "change_note": "Automate intake", "nodes": nodes,
                  "edges": edges},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["graph_revision"] == 2
        compiled = await client.post(f"/api/v1/processes/{to_be_id}/compile/nexus")
        assert compiled.status_code == 200
        assert compiled.json()["process_id"] == to_be_id
        assert compiled.json()["graph_revision"] == 2
        assert (await client.get(approval_url)).json()["approved_at"] is None
        assert (await client.post(approval_url, json=confirmation)).status_code == 409
        # A new revision is not covered by the earlier approval
        assert (await client.get(f"/api/v1/processes/{to_be_id}")).json()["approved_at"] is None
        assert (await client.get(factory_url)).json()["revision_approved"] is False
        # Controlled SOP PDFs draw the map revision each version was written against
        row = await db_session.get(BusinessProcess, uuid.UUID(to_be_id))
        assert await _graph_nodes_at_revision(db_session, row, 1) == to_be["graph_nodes"]
        assert await _graph_nodes_at_revision(db_session, row, 2) == row.graph_nodes
        assert await _graph_nodes_at_revision(db_session, row, 9) == []
        first = body["graph_nodes"][0]
        assert first["automated"] is True and first["lane_type"] == "ai_agent"
        assert first["lean_action"] == "AUTOMATE_AI_AGENT"
        # Lineage survives the recompute; VSM totals are refreshed from the new graph
        assert body["last_analysis"]["lineage"]["source_process_id"] == as_is_id
        assert body["avg_process_time_min"] == body["last_analysis"]["vsm_summary"][
            "total_process_time_min"
        ]
        # The As-Is baseline is never modified by To-Be edits
        as_is_after = (await client.get(f"/api/v1/processes/{as_is_id}")).json()
        assert as_is_after["graph_nodes"] == as_is_before["graph_nodes"]

        events = (
            await db_session.execute(
                select(AuditEvent).where(
                    AuditEvent.entity_id == to_be_id, AuditEvent.action == "to_be_graph_revised"
                )
            )
        ).scalars().all()
        assert len(events) == 1
        assert events[0].payload["from_rev"] == 1 and events[0].payload["to_rev"] == 2
        assert events[0].payload["previous_graph"]["nodes"] == to_be["graph_nodes"]

        revs = (await client.get(f"/api/v1/processes/{to_be_id}/graph-revisions")).json()
        assert [r["revision"] for r in revs] == [2]
        assert revs[0]["change_note"] == "Automate intake"
        assert revs[0]["previous_graph"]["nodes"] == to_be["graph_nodes"]

        # Stale revision -> 409
        stale = await client.put(
            f"/api/v1/processes/{to_be_id}/graph",
            json={"expected_revision": 1, "change_note": "Late edit", "nodes": nodes,
                  "edges": edges},
        )
        assert stale.status_code == 409

        # As-Is is not editable through the revision endpoint
        as_is_put = await client.put(
            f"/api/v1/processes/{as_is_id}/graph",
            json={"expected_revision": 1, "change_note": "Nope", "nodes": nodes, "edges": edges},
        )
        assert as_is_put.status_code == 409

        # PATCH may no longer rewrite a To-Be graph (points to PUT /graph)
        patch = await client.patch(
            f"/api/v1/processes/{to_be_id}", json={"graph_nodes": nodes}
        )
        assert patch.status_code == 409
        assert "/graph" in patch.json()["detail"]
        # ...but PATCH of other fields keeps the lineage block
        patch_ok = await client.patch(f"/api/v1/processes/{to_be_id}", json={"department": "Ops"})
        assert patch_ok.status_code == 200
        assert patch_ok.json()["last_analysis"]["lineage"]["source_process_id"] == as_is_id
        analyze = await client.post(f"/api/v1/processes/{to_be_id}/analyze")
        assert analyze.status_code == 200
        evaluate = await client.post(f"/api/v1/processes/{to_be_id}/evaluate-methodologies")
        assert evaluate.status_code == 200
        reloaded = (await client.get(f"/api/v1/processes/{to_be_id}")).json()
        assert reloaded["last_analysis"]["lineage"]["source_process_id"] == as_is_id

        # B5: deterministic, read-only baseline comparison
        cmp1 = await client.post(f"/api/v1/processes/{to_be_id}/baseline-comparison")
        cmp2 = await client.post(f"/api/v1/processes/{to_be_id}/baseline-comparison")
        assert cmp1.status_code == 200
        assert cmp1.json() == cmp2.json()
        data = cmp1.json()
        assert data["as_is"]["process_id"] == as_is_id
        assert data["to_be_graph_revision"] == 2
        assert data["to_be"]["lead_time_min"] < data["as_is"]["lead_time_min"]
        d = data["deltas"]
        assert d["npv_3yr"] == compute_npv_3yr(d["net_annual_savings"], d["implementation_cost"])
        assert data["computed_by"] == "deterministic_python"
        no_base = await client.post(f"/api/v1/processes/{as_is_id}/baseline-comparison")
        assert no_base.status_code == 409


async def test_to_be_graph_validation_errors_and_viewer_forbidden(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    await seed_initial_data(db_session)
    viewer = User(
        email="viewer-tobe@nexus.local",
        full_name="Viewer",
        role="viewer",
        hashed_password=hash_password("ViewerPass2026!"),
        is_active=True,
    )
    db_session.add(viewer)
    await db_session.commit()
    await db_session.refresh(viewer)
    token = create_access_token(
        str(viewer.id),
        secret_key=test_settings.jwt_secret_key,
        algorithm=test_settings.jwt_algorithm,
        extra_claims={"role": "viewer", "email": viewer.email},
    )
    app = _app(db_session, test_settings)
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, to_be = await _create_pair(client)
        url = f"/api/v1/processes/{to_be['id']}/graph"
        nodes, edges = _editable(to_be)
        a, b = nodes[0]["id"], nodes[1]["id"]

        async def _put(n: list[dict], e: list[dict]) -> httpx.Response:
            return await client.put(
                url, json={"expected_revision": 1, "change_note": "check", "nodes": n, "edges": e}
            )

        cases = {
            "duplicate_node_id": (nodes + [dict(nodes[0])], edges),
            "dangling_edge": (nodes, edges + [{"source": a, "target": "ghost"}]),
            "self_loop": (nodes, edges + [{"source": a, "target": a}]),
            "duplicate_edge": (nodes, edges + [dict(edges[0])]),
            "cycle": (nodes, edges + [{"source": b, "target": a}]),
        }
        for code, (n, e) in cases.items():
            res = await _put(n, e)
            assert res.status_code == 422, code
            assert code in {err["code"] for err in res.json()["errors"]}, code

        bad_tier = [dict(nodes[0], lean_action="TELEPORT")] + nodes[1:]
        assert (await _put(bad_tier, edges)).status_code == 422
        short_note = await client.put(
            url, json={"expected_revision": 1, "change_note": "x", "nodes": nodes, "edges": edges}
        )
        assert short_note.status_code == 422

        viewer_put = await client.put(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={"expected_revision": 1, "change_note": "viewer", "nodes": nodes, "edges": edges},
        )
        assert viewer_put.status_code == 403
        # Nothing was persisted by any rejected request
        assert (await client.get(f"/api/v1/processes/{to_be['id']}")).json()["graph_revision"] == 1


def test_carry_lineage_and_validate_graph_units() -> None:
    lineage = {"source_process_id": "abc", "source_process_name": "X"}
    assert carry_lineage({"lineage": lineage}, {"is_dag": True})["lineage"] == lineage
    assert carry_lineage(None, {"is_dag": True}) == {"is_dag": True}
    assert carry_lineage({"lineage": lineage}, {"lineage": {"k": 1}})["lineage"] == {"k": 1}
    assert validate_process_graph(
        [{"id": "a"}, {"id": "b"}], [{"source": "a", "target": "b"}]
    ) == []


def test_lean_action_human_override_in_roi_engine() -> None:
    nodes = [dict(n) for n in AS_IS_NODES]
    nodes[1]["lean_action"] = "KEEP_MANUAL"
    meth = evaluate_17_methodologies(
        process_name="t", department="Ops", status="as_is", volume_per_month=400,
        avg_process_time_min=10, avg_wait_time_min=10, error_rate_pct=5, hourly_rate=30,
        nodes=nodes, edges=AS_IS_EDGES,
    )
    roi = build_automation_recommendations(
        volume_per_month=400, error_rate_pct=5, hourly_rate=30, nodes=nodes, meth_eval=meth
    )
    rec = next(r for r in roi["step_recommendations"] if r["node_id"] == "s2")
    assert rec["recommended_tier"] == "KEEP_MANUAL"
    assert rec["rationale"] == "Human override (HITL)"
    assert roi["summary"]["npv_3yr"] == compute_npv_3yr(
        roi["summary"]["net_annual_savings"], roi["summary"]["total_implementation_cost"]
    )


async def test_graph_endpoints_are_tenant_scoped_and_reject_unchanged_saves(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    await seed_initial_data(db_session)
    app = _app(db_session, test_settings)
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, to_be = await _create_pair(client)
        to_be_id = to_be["id"]
        url = f"/api/v1/processes/{to_be_id}/graph"
        nodes, edges = _editable(to_be)
        nodes[0]["name"] = "Webhook intake"
        body = {"expected_revision": 1, "change_note": "rename", "nodes": nodes, "edges": edges}
        assert (await client.put(url, json=body)).status_code == 200
        # Saving the identical graph again must not create a noise revision.
        same = await client.put(url, json={**body, "expected_revision": 2})
        assert same.status_code == 409
        assert (await client.get(f"/api/v1/processes/{to_be_id}")).json()["graph_revision"] == 2

        clients = (await client.get("/api/v1/clients")).json()
        other = next(c for c in clients if c["id"] != to_be["client_id"])
        admin = (
            await db_session.execute(select(User).where(User.role == "admin"))
        ).scalars().first()
        token = create_access_token(
            str(admin.id),
            secret_key=test_settings.jwt_secret_key,
            algorithm=test_settings.jwt_algorithm,
            extra_claims={"role": "admin", "email": admin.email, "company_id": other["id"]},
        )
        foreign = {"Authorization": f"Bearer {token}"}
        for method, path in [
            ("GET", f"/api/v1/processes/{to_be_id}/graph-revisions"),
            ("GET", f"/api/v1/processes/{to_be_id}/graph-approval"),
            ("POST", f"/api/v1/processes/{to_be_id}/baseline-comparison"),
        ]:
            res = await client.request(method, path, headers=foreign)
            assert res.status_code == 404, path
        res = await client.put(url, headers=foreign, json={**body, "expected_revision": 2})
        assert res.status_code == 404
        # The shared test session keeps the scoped company in db.info; real requests do not.
        db_session.info.pop("company_id", None)
        assert (await client.get(f"/api/v1/processes/{to_be_id}")).json()["graph_revision"] == 2
