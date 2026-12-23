import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.core.security import hash_password
from app.db.models import Client, CompanyAccess, User
from app.db.session import get_db
from app.main import create_app


async def test_workspace_stores_are_company_scoped(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    password = "Synthetic-workspace-password"
    member = User(
        email="ws-member@example.test",
        full_name="Member",
        hashed_password=hash_password(password),
        role="consultant",
    )
    alpha = Client(name="Workspace Alpha")
    beta = Client(name="Workspace Beta")
    db_session.add_all([member, alpha, beta])
    await db_session.flush()
    db_session.add_all(
        [
            CompanyAccess(user_id=member.id, client_id=alpha.id),
            CompanyAccess(user_id=member.id, client_id=beta.id),
        ]
    )
    await db_session.commit()
    alpha_id, beta_id = str(alpha.id), str(beta.id)
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def provide_db():
        async with factory() as session:
            yield session

    app = create_app()
    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: test_settings.model_copy(
        update={"app_env": "rehearsal"}
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:

        async def headers_for(company_id: str) -> dict[str, str]:
            login = await api.post(
                "/api/v1/auth/login",
                json={"email": member.email, "password": password, "company_id": company_id},
            )
            assert login.status_code == 200
            return {"Authorization": f"Bearer {login.json()['access_token']}"}

        alpha_headers = await headers_for(alpha_id)
        beta_headers = await headers_for(beta_id)

        saved = await api.put(
            "/api/v1/workspace/stores/risks",
            json={"entries": [{"id": "r1", "title": "Supplier delay"}]},
            headers=alpha_headers,
        )
        assert saved.status_code == 200
        assert saved.json() == {"store_key": "risks", "count": 1}
        # Overwrite keeps a single row per (company, store).
        await api.put(
            "/api/v1/workspace/stores/risks",
            json={"entries": [{"id": "r1"}, {"id": "r2"}]},
            headers=alpha_headers,
        )

        alpha_view = (await api.get("/api/v1/workspace/stores", headers=alpha_headers)).json()
        assert alpha_view["company_id"] == alpha_id
        assert [row["id"] for row in alpha_view["stores"]["risks"]["entries"]] == ["r1", "r2"]

        beta_view = (await api.get("/api/v1/workspace/stores", headers=beta_headers)).json()
        assert beta_view["stores"] == {}

        for bad_key in ("immutable-reports", "Risks", "../x"):
            rejected = await api.put(
                f"/api/v1/workspace/stores/{bad_key}", json={"entries": []}, headers=alpha_headers
            )
            assert rejected.status_code in (404, 422)

        assert (await api.get("/api/v1/workspace/stores")).status_code == 401
