from __future__ import annotations

import httpx
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.seed import DEMO_USER_EMAIL, DEMO_USER_PASSWORD, seed_initial_data
from app.db.session import get_db
from app.main import create_app


async def test_auth_login_me_register_and_crm_process_analysis(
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
        # 1. Unauthenticated /auth/me rejected
        unauth = await client.get("/api/v1/auth/me")
        assert unauth.status_code == 401

        # 2. Bad password rejected
        bad_login = await client.post(
            "/api/v1/auth/login",
            json={"email": DEMO_USER_EMAIL, "password": "wrong-password"},
        )
        assert bad_login.status_code == 401

        # 3. Valid login returns signed JWT
        login_res = await client.post(
            "/api/v1/auth/login",
            json={"email": DEMO_USER_EMAIL, "password": DEMO_USER_PASSWORD},
        )
        assert login_res.status_code == 200
        token = login_res.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        me_res = await client.get("/api/v1/auth/me", headers=headers)
        assert me_res.status_code == 200
        assert me_res.json()["email"] == DEMO_USER_EMAIL
        assert me_res.json()["role"] == "admin"

        # 4. Seeded 3 SME clients exist
        clients_res = await client.get("/api/v1/clients", headers=headers)
        assert clients_res.status_code == 200
        assert len(clients_res.json()) == 3

        # 5. Create new SME Client + Contact + Program + BusinessProcess + NetworkX analyze
        new_client = await client.post(
            "/api/v1/clients",
            headers=headers,
            json={
                "name": "Industrias Norte PyME",
                "industry": "Manufacturing",
                "company_size": "25-50",
                "country": "ES",
                "lifecycle_stage": "discovery",
                "hourly_rate_baseline": 38.0,
                "tech_stack": ["Odoo", "Excel"],
            },
        )
        assert new_client.status_code == 201
        client_id = new_client.json()["id"]

        contact_res = await client.post(
            f"/api/v1/clients/{client_id}/contacts",
            headers=headers,
            json={
                "full_name": "Lucía Fernández",
                "title": "Plant Manager",
                "stakeholder_role": "sponsor",
                "email": "lfernandez@industriasnorte.example",
            },
        )
        assert contact_res.status_code == 201

        prog_res = await client.post(
            "/api/v1/programs",
            headers=headers,
            json={
                "client_id": client_id,
                "name": "Odoo Automation Phase 1",
                "start_date": "2026-01-01",
                "end_date": "2026-06-30",
            },
        )
        assert prog_res.status_code == 201
        program_id = prog_res.json()["id"]

        proc_res = await client.post(
            "/api/v1/processes",
            headers=headers,
            json={
                "client_id": client_id,
                "program_id": program_id,
                "name": "Quote-to-Order Processing",
                "department": "Sales",
                "volume_per_month": 150,
                "hourly_rate": 38.0,
                "graph_nodes": [
                    {"id": "q1", "name": "Receive RFQ", "role_lane": "Sales", "duration_min": 10, "wait_min": 30},
                    {"id": "q2", "name": "Calculate Margin", "role_lane": "Finance", "duration_min": 20, "wait_min": 60, "critical": True},
                    {"id": "q3", "name": "Send Quote PDF", "role_lane": "Sales", "duration_min": 5, "wait_min": 5},
                ],
                "graph_edges": [
                    {"source": "q1", "target": "q2"},
                    {"source": "q2", "target": "q3"},
                ],
            },
        )
        assert proc_res.status_code == 201
        process_id = proc_res.json()["id"]

        analyze_res = await client.post(f"/api/v1/processes/{process_id}/analyze", headers=headers)
        assert analyze_res.status_code == 200
        body = analyze_res.json()
        assert body["is_dag"] is True
        assert body["handoff_count"] == 2
        assert body["critical_path_nodes"] == ["q1", "q2", "q3"]
        assert body["vsm_summary"]["total_process_time_min"] == 35.0
