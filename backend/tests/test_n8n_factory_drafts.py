import json

import httpx
import pytest

from app.core.config import Settings
from app.services import compilers


@pytest.mark.parametrize(
    ("published", "list_available", "update_status", "expected_methods", "deployed"),
    [
        (True, True, 200, ["GET"], False),
        (False, False, 200, ["GET"], False),
        (False, True, 503, ["GET", "PUT"], False),
        (False, True, 200, ["GET", "PUT"], True),
    ],
)
async def test_factory_updates_only_the_matching_inactive_draft(
    published: bool,
    list_available: bool,
    update_status: int,
    expected_methods: list[str],
    deployed: bool,
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    process_id = "40afe19c-9818-4d34-a653-402f242b2a1d"
    initial = compilers.compile_to_n8n_workflow(
        process_id=process_id,
        process_name="Old process title",
        client_name="Synthetic company",
        nodes=[{"id": "start", "label": "Start"}],
        edges=[],
    )
    revised = compilers.compile_to_n8n_workflow(
        process_id=process_id,
        process_name="New process title",
        client_name="Synthetic company",
        nodes=[{"id": "start", "label": "Start"}],
        edges=[],
    )
    seen: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request.method)
        if request.method == "GET":
            return httpx.Response(200, json={"data": [
                {"id": "draft", "name": initial["name"], "nodes": initial["nodes"],
                 "active": False, "activeVersionId": "published-v2" if published else None},
                {"id": "g1-active", "name": "WF-G1", "active": True},
                {"id": "g1-legacy", "name": "WF-G1 old", "active": False},
            ]}) if list_available else httpx.Response(503)
        assert request.method == "PUT" and request.url.path.endswith("/draft")
        payload = json.loads(request.content)
        assert payload["name"] == revised["name"]
        assert payload["settings"]["errorWorkflow"] == "g1-active"
        return httpx.Response(update_status)

    http_client = httpx.AsyncClient
    monkeypatch.setattr(
        compilers.httpx, "AsyncClient",
        lambda **kwargs: http_client(**kwargs, transport=httpx.MockTransport(handle)),
    )
    result = await compilers.deploy_workflow_to_local_n8n(
        revised, test_settings.model_copy(update={"n8n_api_key": "fake-key"})
    )
    assert result["deployed"] is deployed
    assert seen == expected_methods
