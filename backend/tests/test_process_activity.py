from datetime import timedelta
from uuid import UUID

import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.core.security import hash_password
from app.db.base import utc_now
from app.db.models import BusinessProcess, Client, User
from app.db.session import get_db
from app.main import create_app


async def test_process_activity_is_company_scoped_with_per_user_receipts_and_live_reminders(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    password = "Synthetic-example-password"
    password_hash = hash_password(password)
    owner = User(
        email="owner@example.test", full_name="Owner", hashed_password=password_hash, role="admin"
    )
    peer = User(
        email="peer@example.test", full_name="Peer", hashed_password=password_hash, role="admin"
    )
    alpha, beta = Client(name="Alpha"), Client(name="Beta")
    db_session.add_all([owner, peer, alpha, beta])
    await db_session.commit()
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def provide_db():
        async with factory() as session:
            yield session

    app = create_app()
    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: test_settings.model_copy(
        update={"app_env": "rehearsal"}
    )
    activity = "/api/v1/workspace/activity"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:

        async def sign_in(user: User, company: Client) -> dict[str, str]:
            response = await api.post(
                "/api/v1/auth/login",
                json={"email": user.email, "password": password, "company_id": str(company.id)},
            )
            assert response.status_code == 200
            return {"Authorization": f"Bearer {response.json()['access_token']}"}

        headers = await sign_in(owner, alpha)
        other_user = await sign_in(peer, alpha)
        other_company = await sign_in(owner, beta)
        created = await api.post(
            "/api/v1/processes",
            headers=headers,
            json={"name": "Process Alpha", "client_id": str(alpha.id)},
        )
        assert created.status_code == 201
        process_id = UUID(created.json()["id"])
        process = await db_session.get(BusinessProcess, process_id)
        assert process and process.analysis_requested_at
        process.analysis_requested_at = utc_now() - timedelta(hours=49)
        await db_session.commit()

        page = (await api.get(activity, params={"area": "studio"}, headers=headers)).json()
        event = page["events"][0]
        assert event["action"] == "created" and event["analysis_registered"]
        assert page["reminder_count"] == 1
        receipt_route = f"{activity}/studio/{event['id']}/read"
        assert (await api.put(receipt_route, headers=other_company)).status_code == 404
        for _ in range(2):
            assert (await api.put(receipt_route, headers=headers)).status_code == 204
        updated_page = (await api.get(activity, params={"area": "studio"}, headers=headers)).json()
        assert updated_page["events"] == [] and updated_page["reminder_count"] == 1
        assert (await api.get(activity, params={"area": "studio"}, headers=other_user)).json()[
            "unread_count"
        ] == 1
        assert (await api.get(activity, params={"area": "studio"}, headers=other_company)).json()[
            "unread_count"
        ] == 0

        process_route = f"/api/v1/processes/{process_id}"
        analyzed = await api.post(process_route + "/analyze", headers=headers)
        assert analyzed.status_code == 200
        page = (await api.get(activity, params={"area": "studio"}, headers=headers)).json()
        assert page["reminder_count"] == 0
        for _ in range(2):
            assert (
                await api.post(process_route + "/analysis-request", headers=headers)
            ).status_code == 204
        assert (await api.delete(process_route, headers=headers)).status_code == 204
        history = (
            await api.get(
                activity, params={"area": "studio", "unread_only": False}, headers=headers
            )
        ).json()
        assert [event["action"] for event in history["events"]] == [
            "deleted",
            "analysis_registered",
            "analyzed_networkx",
            "created",
        ]
        assert history["events"][-1]["read"]
