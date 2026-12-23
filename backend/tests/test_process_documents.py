"""Comparison generation and durable human-approved SOP revisions."""

import json
import uuid
from types import SimpleNamespace

import httpx
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_safe_gemini_client
from app.core.config import Settings
from app.db.seed import seed_initial_data
from app.infrastructure.llm import GeminiGenerationRequest
from tests.test_process_graph_revisions import _app, _create_pair, _editable


class DocumentGemini:
    invent_number = False

    async def generate_text(self, _db: AsyncSession, request: GeminiGenerationRequest):
        if request.operation == "process_comparison_dossier":
            body = {
                "differences": "The proposal changes manual intake.",
                "rationale": "Review the modelled lead time and operating cost.",
                "process_explanation": "The intake team applies the revised handoff.",
                "ideas": [
                    "Observe waiting times in the pilot.",
                    "Test the exception handling paths.",
                    "Compare rework by handoff role.",
                ],
            }
            if self.invent_number:
                body["rationale"] = "The proposal guarantees 99% savings."
        elif request.operation == "process_sop_draft":
            body = {
                "purpose": "Apply the order intake workflow.",
                "roles": "The sales team receives orders.",
                "procedure": "1. Record the incoming order.\n2. Confirm completeness.",
                "controls": "Return incomplete requests to Sales.",
                "records": "Maintain a traceable order record.",
            }
        else:
            body = {}
        return SimpleNamespace(rehydrated_response=json.dumps(body), audit_log_id=uuid.uuid4())


async def test_comparison_and_sop_follow_current_process_revision(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    await seed_initial_data(db_session)
    app = _app(db_session, test_settings)
    gemini = DocumentGemini()
    app.dependency_overrides[get_safe_gemini_client] = lambda: gemini
    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        as_is, to_be = await _create_pair(client)
        route = f"/api/v1/processes/{to_be['id']}"
        compare = f"{route}/comparison-dossier"
        assert (await client.get(compare)).json() is None

        dossier = (await client.post(compare)).json()
        assert dossier["mode"] == "gemini"
        assert dossier["stale"] is False
        assert "Three ideas to test" in dossier["markdown"]
        assert "Projected three-year NPV" in dossier["markdown"]
        optimized = await client.post(f"/api/v1/processes/{as_is}/optimize", json={"use_llm": True})
        assert optimized.status_code == 201, optimized.text
        automatically_documented = optimized.json()["to_be_process_id"]
        auto_dossier = await client.get(
            f"/api/v1/processes/{automatically_documented}/comparison-dossier"
        )
        assert auto_dossier.json()["mode"] == "gemini"

        assert (await client.post(f"{route}/evaluate-methodologies")).status_code == 200
        preview = await client.post(
            "/api/v1/reports/dossier/preview",
            json={
                "process_id": to_be["id"],
            },
        )
        assert preview.status_code == 200, preview.text
        assert "The proposal changes manual intake." in preview.json()["content_markdown"]
        gemini.invent_number = True
        fallback = (await client.post(compare)).json()
        assert fallback["mode"] == "deterministic"
        assert "99%" not in fallback["markdown"]

        as_is_sop = await client.post(
            f"/api/v1/processes/{as_is}/sop/generate", json={"expected_version": 0}
        )
        assert as_is_sop.status_code == 200, as_is_sop.text
        sop = f"{route}/sop"
        drafted = await client.post(f"{sop}/generate", json={"expected_version": 0})
        assert drafted.status_code == 200, drafted.text
        draft = drafted.json()["versions"][0]
        assert draft["version"] == 1 and draft["approved_at"] is None
        assert draft["department"] == to_be["department"]
        approved = await client.post(
            f"{sop}/approve", json={"expected_version": 1, "confirm": True}
        )
        assert approved.status_code == 200, approved.text
        assert approved.json()["versions"][0]["approved_at"]

        edit = await client.put(
            sop,
            json={
                "expected_version": 1,
                "markdown": draft["markdown"] + "\n\nRetain a duplicate for internal review.",
                "change_note": "Clarify record handling",
            },
        )
        assert edit.status_code == 200, edit.text
        latest, previous = edit.json()["versions"]
        assert latest["version"] == 2 and latest["approved_at"] is None
        assert previous["approved_at"] and previous["markdown"] == draft["markdown"]

        stale = await client.post(f"{sop}/approve", json={"expected_version": 1, "confirm": True})
        assert stale.status_code == 409
        nodes, edges = _editable(to_be)
        nodes[0]["name"] = "Receive order via a shared inbox"
        updated = await client.put(
            f"{route}/graph",
            json={
                "expected_revision": 1,
                "change_note": "Update intake step",
                "nodes": nodes,
                "edges": edges,
            },
        )
        assert updated.status_code == 200, updated.text
        assert (await client.get(compare)).json()["stale"] is True
        changed = await client.post(f"{sop}/approve", json={"expected_version": 2, "confirm": True})
        assert changed.status_code == 409
