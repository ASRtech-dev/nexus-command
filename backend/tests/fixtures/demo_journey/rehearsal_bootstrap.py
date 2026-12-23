"""Temporary visual-rehearsal bootstrap (logical isolation, PO option C, 2026-12-08).

Creates a fresh SQLite schema with ONE fictitious company and ONE synthetic user, then exits.
Fail-closed: refuses any DATABASE_URL that is not SQLite, so it can never touch PostgreSQL.
All values are synthetic and exist only inside the throwaway rehearsal container.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import uuid
from pathlib import Path

from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import get_settings
from app.core.security import hash_password
from app.db import models  # noqa: F401  (registers every table on Base.metadata)
from app.db.base import Base
from app.db.models import BusinessProcess, Client, Contact, User
from app.db.session import get_session_factory

REHEARSAL_USER_EMAIL = "demo.ensayo@nexus-demo.example"
REHEARSAL_USER_PASSWORD = "Ensayo-Sintetico-2026!"  # noqa: S105  # synthetic rehearsal-only account
REHEARSAL_CLIENT_NAME = "Distribuciones Ejemplo Norte"


async def main(*, northline: bool = False) -> None:
    settings = get_settings()
    if not settings.database_url.startswith("sqlite"):
        raise SystemExit("Rehearsal bootstrap refuses non-SQLite DATABASE_URL.")

    engine = create_async_engine(settings.database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await engine.dispose()

    profile = (
        json.loads(Path(__file__).with_name("northline_company.json").read_text(encoding="utf-8"))
        if northline
        else None
    )
    client_id = uuid.uuid4()
    async with get_session_factory()() as session:
        session.add(
            User(
                id=uuid.uuid4(),
                email=REHEARSAL_USER_EMAIL,
                full_name="Northline Demo Admin" if profile else "Consultora Demo (sintética)",
                hashed_password=hash_password(REHEARSAL_USER_PASSWORD),
                role="admin",
                is_active=True,
            )
        )
        session.add(
            Client(
                id=client_id,
                name=profile["name"] if profile else REHEARSAL_CLIENT_NAME,
                industry=profile["industry"] if profile else "Distribución mayorista (ficticia)",
                company_size="10-50",
                country=profile["country"] if profile else "ES",
                lifecycle_stage="discovery",
                hourly_rate_baseline=profile["hourly_rate"] if profile else 32.0,
                monthly_retainer=0.0,
                tech_stack=[],
                pii_blocklist=[contact["full_name"] for contact in profile["stakeholders"]]
                if profile
                else ["Laura Prueba", REHEARSAL_CLIENT_NAME],
                notes=(f"Fictional demo company. {profile['employee_count']} employees.")
                if profile
                else "Empresa ficticia para el ensayo de la demo. Todos los datos son sintéticos.",
            )
        )
        if profile:
            await session.flush()
            session.add_all(
                Contact(client_id=client_id, **contact) for contact in profile["stakeholders"]
            )
            session.add_all(
                BusinessProcess(
                    client_id=client_id,
                    department=team["name"],
                    name=process["name"],
                    description=f"{process['description']} Catalog entry; no measured data yet.",
                    volume_per_month=0,
                    avg_process_time_min=0,
                    avg_wait_time_min=0,
                    error_rate_pct=0,
                    hourly_rate=profile["hourly_rate"],
                )
                for team in profile["teams"]
                for process in team["processes"]
                if not process.get("discovery_demo")
            )
        await session.commit()
    name = profile["name"] if profile else REHEARSAL_CLIENT_NAME
    print(f"Rehearsal DB ready: 1 synthetic user, 1 fictitious company ({name}).")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--northline", action="store_true", help="Load the English Northline demo.")
    asyncio.run(main(northline=parser.parse_args().northline))
