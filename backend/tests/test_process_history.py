from __future__ import annotations

import uuid

import httpx
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.seed import seed_initial_data
from app.db.session import get_db
from app.main import create_app


async def test_process_history_and_evidence_count(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    await seed_initial_data(db_session)
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        client_id = (await client.get("/api/v1/clients")).json()[0]["id"]
        procs = (await client.get("/api/v1/processes", params={"client_id": client_id})).json()
        proc_id = procs[0]["id"]
        assert procs[0]["evidence_count"] == 0

        up = await client.post(
            "/api/v1/ingestion/upload",
            data={
                "client_id": client_id,
                "filename_override": "history-notes.txt",
                "text_content": "We receive 250 invoices by email and spend 45 minutes typing them.",
                "use_llm": "false",
            },
        )
        assert up.status_code == 201
        doc_id = up.json()["document_id"] if "document_id" in up.json() else up.json()["id"]
        link = await client.put(f"/api/v1/processes/{proc_id}/evidence/{doc_id}")
        assert link.status_code in (200, 201, 204)
        assert (await client.post(f"/api/v1/processes/{proc_id}/evaluate-methodologies")).status_code == 200

        listed = (await client.get("/api/v1/processes", params={"client_id": client_id})).json()
        assert next(p for p in listed if p["id"] == proc_id)["evidence_count"] == 1

        res = await client.get(f"/api/v1/processes/{proc_id}/history")
        assert res.status_code == 200
        items = res.json()
        actions = {(item["entity_type"], item["action"]) for item in items}
        assert ("business_process", "evidence_linked") in actions
        assert ("business_process", "evaluated_17_methodologies") in actions
        ingested = [i for i in items if i["action"] == "ingested"]
        assert ingested and ingested[0]["detail"] == "history-notes.txt"
        assert all(item["scope"] == "this" for item in items)
        assert [i["at"] for i in items] == sorted((i["at"] for i in items), reverse=True)

        missing = await client.get(f"/api/v1/processes/{uuid.uuid4()}/history")
        assert missing.status_code == 404


async def test_as_is_map_versions_and_validation(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    await seed_initial_data(db_session)
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        client_id = (await client.get("/api/v1/clients")).json()[0]["id"]
        created = await client.post(
            "/api/v1/processes", json={"client_id": client_id, "name": "Versioned As-Is"}
        )
        assert created.status_code == 201, created.text
        proc = created.json()
        proc_id = proc["id"]
        start_rev = proc["graph_revision"]
        nodes = [
            {"id": "a", "name": "Receive", "type": "task", "duration_min": 2, "wait_min": 0},
            {"id": "b", "name": "Check", "type": "task", "duration_min": 3, "wait_min": 5},
        ]
        edges = [{"source": "a", "target": "b"}]

        first = await client.patch(
            f"/api/v1/processes/{proc_id}",
            json={"graph_nodes": nodes, "graph_edges": edges, "graph_change_source": "ai_draft"},
        )
        assert first.status_code == 200
        assert first.json()["graph_revision"] == start_rev + 1
        # Non-graph edits do not create a map version.
        renamed = await client.patch(f"/api/v1/processes/{proc_id}", json={"description": "x y z"})
        assert renamed.json()["graph_revision"] == start_rev + 1

        pending = (await client.get(f"/api/v1/processes/{proc_id}/map-validation")).json()
        assert pending["approved_at"] is None
        bad = await client.post(
            f"/api/v1/processes/{proc_id}/map-validation",
            json={"revision": pending["revision"], "graph_sha256": "0" * 64, "confirm": True},
        )
        assert bad.status_code == 409
        ok = await client.post(
            f"/api/v1/processes/{proc_id}/map-validation",
            json={"revision": pending["revision"], "graph_sha256": pending["graph_sha256"], "confirm": True},
        )
        assert ok.status_code == 200 and ok.json()["approved_by"]

        versions = (await client.get(f"/api/v1/processes/{proc_id}/map-versions")).json()
        assert [v["revision"] for v in versions] == [start_rev + 1, start_rev]
        assert versions[0]["is_current"] and versions[0]["source"] == "ai_draft"
        assert versions[0]["approved_by"] and versions[0]["step_count"] == 2
        assert versions[1]["approved_at"] is None
        assert versions[1]["source"] == "created"

        # A new map version is not covered by the earlier validation.
        nodes2 = [*nodes, {"id": "c", "name": "Post", "type": "task", "duration_min": 1, "wait_min": 0}]
        edges2 = [*edges, {"source": "b", "target": "c"}]
        await client.patch(f"/api/v1/processes/{proc_id}", json={"graph_nodes": nodes2, "graph_edges": edges2})
        assert (await client.get(f"/api/v1/processes/{proc_id}/map-validation")).json()["approved_at"] is None
        versions = (await client.get(f"/api/v1/processes/{proc_id}/map-versions")).json()
        assert versions[0]["source"] == "manual" and versions[0]["approved_at"] is None
        assert versions[1]["approved_by"]


async def test_rollout_requires_approval_and_sop_then_replaces_as_is(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    from app.db.models.crm import BusinessProcess
    from app.db.models.immutable_report import AuditEvent
    from app.services.to_be_revisions import to_be_graph_sha256

    await seed_initial_data(db_session)
    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        client_id = (await client.get("/api/v1/clients")).json()[0]["id"]
        nodes = [{"id": "a", "name": "Receive", "type": "task", "duration_min": 2, "wait_min": 0}]
        as_is = (
            await client.post(
                "/api/v1/processes",
                json={"client_id": client_id, "name": "Old way", "graph_nodes": nodes},
            )
        ).json()
        to_be = (
            await client.post(
                "/api/v1/processes",
                json={"client_id": client_id, "name": "New way", "status": "to_be_designed",
                      "graph_nodes": nodes},
            )
        ).json()
        row = await db_session.get(BusinessProcess, uuid.UUID(to_be["id"]))
        row.source_process_id = uuid.UUID(as_is["id"])
        await db_session.commit()

        status_res = (await client.get(f"/api/v1/processes/{to_be['id']}/rollout")).json()
        assert status_res["eligible"] is False
        assert any("not approved" in b for b in status_res["blockers"])
        assert any("SOP" in b for b in status_res["blockers"])
        body = {"revision": status_res["revision"], "graph_sha256": status_res["graph_sha256"],
                "confirm": True}
        assert (await client.post(f"/api/v1/processes/{to_be['id']}/rollout", json=body)).status_code == 409

        # Approve the revision and record an approved, current SOP directly in the audit trail.
        await db_session.refresh(row)
        approval = await client.get(f"/api/v1/processes/{to_be['id']}/graph-approval")
        approved = await client.post(
            f"/api/v1/processes/{to_be['id']}/graph-approval",
            json={**{k: approval.json()[k] for k in ("revision", "graph_sha256")}, "confirm": True},
        )
        assert approved.status_code == 200
        from app.services.process_documents import process_signature

        for action, payload in (
            ("sop_generated", {"version": 1, "markdown": "# SOP", "process_name": "New way",
                               "department": "Ops", "source_revision": 1, "change_note": "",
                               "source_signature": process_signature(row)}),
            ("sop_approved", {"version": 1, "source_signature": process_signature(row)}),
        ):
            db_session.add(AuditEvent(workspace_id=row.client_id, entity_type="process_sop",
                                      entity_id=str(row.id), action=action, actor="tester",
                                      payload=payload))
        await db_session.commit()
        status_res = (await client.get(f"/api/v1/processes/{to_be['id']}/rollout")).json()
        assert status_res["blockers"] == [] and status_res["eligible"] is True
        assert status_res["graph_sha256"] == to_be_graph_sha256(row)

        done = await client.post(f"/api/v1/processes/{to_be['id']}/rollout", json=body)
        assert done.status_code == 200 and done.json()["rolled_out_by"]
        listed = {p["id"]: p for p in (await client.get(
            "/api/v1/processes", params={"client_id": client_id})).json()}
        assert listed[to_be["id"]]["rolled_out_at"]
        assert listed[as_is["id"]]["replaced_by_id"] == to_be["id"]
