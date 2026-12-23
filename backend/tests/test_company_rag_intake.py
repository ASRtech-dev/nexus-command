from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.db.models import AuditEvent
from app.db.session import get_db
from app.main import create_app


async def test_company_inboxes_index_without_creating_processes(
    db_session: AsyncSession, test_settings: Settings, tmp_path: Path
) -> None:
    settings = test_settings.model_copy(
        update={
            "shared_intake_dir": str(tmp_path),
            "nexus_webhook_secret": "synthetic-company-inbox-secret",
            "privacy_mode": "local_only",
        }
    )
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def provide_db():
        async with factory() as session:
            yield session

    app = create_app()
    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: settings
    headers = {"X-Nexus-Webhook-Secret": settings.nexus_webhook_secret}
    route = "/api/v1/ingestion/intake-file"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        company_ids = []
        for name in ("Synthetic North", "Synthetic North Workshop"):
            result = await api.post("/api/v1/clients", json={"name": name})
            assert result.status_code == 201
            company_id = result.json()["id"]
            assert (tmp_path / company_id).is_dir()
            company_ids.append(company_id)
        first_id, second_id = company_ids
        initial = await api.get(
            "/api/v1/ingestion/search", params={"q": "purchase order", "client_id": second_id}
        )
        assert initial.json()["hits"] == []

        for company_id in company_ids:
            (tmp_path / company_id / "interview.txt").write_text(
                "The order desk receives a purchase order and verifies the quantities.",
                encoding="utf-8",
            )

        async def submit(path: str, company_id: str):
            return await api.post(
                route, headers=headers, json={"filename": path, "client_id": company_id}
            )

        assert (await submit("synthetic-north/interview.txt", first_id)).status_code == 422
        assert (await submit(f"{first_id}/interview.txt", second_id)).status_code == 422
        auto_create = await api.post(
            route,
            headers=headers,
            json={"filename": f"{first_id}/interview.txt", "auto_create_process": True},
        )
        assert auto_create.status_code == 422
        first = await submit(f"{first_id}/interview.txt", first_id)
        second = await submit(f"{second_id}/interview.txt", second_id)
        retried = await submit(f"{second_id}/interview.txt", second_id)
        renamed = tmp_path / second_id / "renamed.txt"
        renamed.write_bytes((tmp_path / second_id / "interview.txt").read_bytes())
        duplicate = await submit(f"{second_id}/renamed.txt", second_id)
        assert first.status_code == second.status_code == retried.status_code == 201
        assert first.json()["id"] != second.json()["id"]
        assert retried.json()["id"] == second.json()["id"]
        assert retried.json()["deduplicated"] is True
        assert duplicate.json()["id"] == second.json()["id"]
        assert duplicate.json()["deduplicated"] is True
        notices = (
            await db_session.scalars(
                select(AuditEvent).where(AuditEvent.entity_type == "discovery_document")
            )
        ).all()
        assert {str(event.workspace_id) for event in notices} == {first_id, second_id}
        assert len(notices) == 2
        for company_id, document in zip(company_ids, (first, second), strict=True):
            search = await api.get(
                "/api/v1/ingestion/search",
                params={"q": "purchase order", "client_id": company_id},
            )
            hits = search.json()["hits"]
            assert hits and {hit["document_id"] for hit in hits} == {document.json()["id"]}
            processes = await api.get("/api/v1/processes", params={"client_id": company_id})
            assert processes.json() == []
