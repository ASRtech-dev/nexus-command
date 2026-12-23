import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.core.security import hash_password
from app.db.models import BusinessProcess, Client, CompanyAccess, DiscoveryDocument, User
from app.db.session import get_db
from app.main import create_app


async def test_company_session_requires_access_and_scopes_records(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    password = "Synthetic-workspace-password"
    password_hash = hash_password(password)
    owner = User(
        email="owner@example.test", full_name="Owner", hashed_password=password_hash, role="admin"
    )
    member = User(
        email="member@example.test",
        full_name="Member",
        hashed_password=password_hash,
        role="consultant",
    )
    alpha = Client(name="Company Alpha")
    beta = Client(name="Company Beta")
    db_session.add_all([owner, member, alpha, beta])
    await db_session.flush()
    process_a = BusinessProcess(client_id=alpha.id, name="Alpha process")
    process_b = BusinessProcess(client_id=beta.id, name="Beta process")
    document_a = DiscoveryDocument(
        client_id=alpha.id, filename="interview.txt", sha256_hash="a" * 64, created_by=member.email
    )
    document_b = DiscoveryDocument(
        client_id=beta.id, filename="interview.txt", sha256_hash="b" * 64, created_by=owner.email
    )
    db_session.add_all(
        [
            CompanyAccess(user_id=member.id, client_id=alpha.id),
            process_a,
            process_b,
            document_a,
            document_b,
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
        directory = await api.get("/api/v1/auth/companies")
        assert directory.json() == [
            {"id": alpha_id, "name": "Company Alpha"},
            {"id": beta_id, "name": "Company Beta"},
        ]

        async def sign_in(email: str, company_id: str | None):
            return await api.post(
                "/api/v1/auth/login",
                json={"email": email, "password": password, "company_id": company_id},
            )

        assert (await sign_in(member.email, None)).status_code == 400
        assert (await sign_in(member.email, beta_id)).status_code == 403
        member_login = await sign_in(member.email, alpha_id)
        assert member_login.status_code == 200
        headers = {"Authorization": f"Bearer {member_login.json()['access_token']}"}
        assert (await api.get("/api/v1/auth/me", headers=headers)).json()["company"][
            "id"
        ] == alpha_id
        assert [
            row["id"] for row in (await api.get("/api/v1/clients", headers=headers)).json()
        ] == [alpha_id]
        assert (await api.get(f"/api/v1/clients/{beta_id}", headers=headers)).status_code == 404
        assert [
            row["id"] for row in (await api.get("/api/v1/processes", headers=headers)).json()
        ] == [str(process_a.id)]
        assert (
            await api.get(f"/api/v1/processes/{process_b.id}", headers=headers)
        ).status_code == 404
        assert (
            await api.get(f"/api/v1/processes?client_id={beta_id}", headers=headers)
        ).json() == []
        assert (
            await api.post(
                "/api/v1/reports",
                headers=headers,
                json={
                    "client_id": beta_id,
                    "title": "Synthetic report",
                    "report_type": "program_status",
                    "content_markdown": "Synthetic report content for the test.",
                },
            )
        ).status_code == 404
        report = await api.post(
            "/api/v1/reports",
            headers=headers,
            json={
                "client_id": alpha_id,
                "title": "Synthetic report",
                "report_type": "program_status",
                "content_markdown": "Synthetic report content for the test.",
            },
        )
        assert report.status_code == 201

        process_route = f"/api/v1/processes/{process_a.id}/evidence"
        assert (
            await api.put(f"{process_route}/{document_b.id}", headers=headers)
        ).status_code == 404
        assert (
            await api.get(f"/api/v1/processes/{process_b.id}/evidence", headers=headers)
        ).status_code == 404
        assert (await api.get(process_route, headers=headers)).json() == []
        for _ in range(2):
            assert (
                await api.put(f"{process_route}/{document_a.id}", headers=headers)
            ).status_code == 204
        entries = (await api.get(process_route, headers=headers)).json()
        assert [entry["document_id"] for entry in entries] == [str(document_a.id)]

        payload = {
            "client_id": alpha_id,
            "name": "Promoted process",
            "source_document_id": str(document_a.id),
        }
        first = await api.post("/api/v1/processes", headers=headers, json=payload)
        retried = await api.post("/api/v1/processes", headers=headers, json=payload)
        assert first.status_code == retried.status_code == 201
        assert retried.json()["id"] == first.json()["id"]
        promotion_route = f"/api/v1/processes/{first.json()['id']}/evidence"
        assert [
            entry["document_id"]
            for entry in (await api.get(promotion_route, headers=headers)).json()
        ] == [str(document_a.id)]

        owner_login = await sign_in(owner.email, beta_id)
        assert owner_login.status_code == 200
        owner_headers = {"Authorization": f"Bearer {owner_login.json()['access_token']}"}
        assert (await api.get("/api/v1/reports", headers=owner_headers)).json() == []
        assert (
            await api.get(f"/api/v1/reports/{report.json()['id']}/verify", headers=owner_headers)
        ).status_code == 404
