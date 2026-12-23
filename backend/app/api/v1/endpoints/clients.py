from __future__ import annotations

import asyncio
import logging
import uuid
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.api.v1.schemas.crm import (
    ClientCreate,
    ClientResponse,
    ClientUpdate,
    ContactCreate,
    ContactResponse,
    ProgramCreate,
    ProgramResponse,
    ProgramUpdate,
)
from app.core.config import Settings, get_settings
from app.db.models.crm import Client, Contact, Program
from app.db.models.immutable_report import AuditEvent, ImmutableExecReport
from app.db.models.intelligence import TelemetryEvent
from app.db.seed import DEMO_CLIENT_NAMES, seed_initial_data
from app.db.session import get_db

router = APIRouter(tags=["crm"])
logger = logging.getLogger(__name__)


def _prepare_intake_directory(root: str, company_id: uuid.UUID) -> None:
    intake_root = Path(root)
    if intake_root.is_dir():
        (intake_root / str(company_id)).mkdir(exist_ok=True)


async def prepare_company_intake_folders(db: AsyncSession, root: str) -> None:
    """Give every existing company its WF-A1 inbox (new companies get theirs on creation)."""
    for company_id in (await db.execute(select(Client.id))).scalars().all():
        try:
            await asyncio.to_thread(_prepare_intake_directory, root, company_id)
        except OSError:
            logger.warning("Could not prepare shared intake directory for company %s", company_id)


def _to_client(row: Client) -> ClientResponse:
    return ClientResponse(
        id=row.id,
        name=row.name,
        industry=row.industry,
        company_size=row.company_size,
        country=row.country,
        lifecycle_stage=row.lifecycle_stage,
        hourly_rate_baseline=row.hourly_rate_baseline,
        monthly_retainer=row.monthly_retainer,
        tech_stack=list(row.tech_stack or []),
        pii_blocklist=list(row.pii_blocklist or []),
        notes=row.notes,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _to_contact(row: Contact) -> ContactResponse:
    return ContactResponse(
        id=row.id,
        client_id=row.client_id,
        full_name=row.full_name,
        title=row.title,
        stakeholder_role=row.stakeholder_role,
        email=row.email,
        phone=row.phone,
        notes=row.notes,
        created_at=row.created_at,
    )


def _to_program(row: Program) -> ProgramResponse:
    return ProgramResponse(
        id=row.id,
        client_id=row.client_id,
        name=row.name,
        description=row.description,
        start_date=row.start_date,
        end_date=row.end_date,
        status=row.status,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


# ==================== CLIENTS ====================


@router.get("/clients", response_model=list[ClientResponse])
async def list_clients(
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> list[ClientResponse]:
    query = select(Client).order_by(Client.name)
    if principal.company_id is not None:
        # A company-bound session only sees its own company.
        query = query.where(Client.id == principal.company_id)
    rows = (await db.execute(query)).scalars().all()
    return [_to_client(r) for r in rows]


@router.post("/clients", response_model=ClientResponse, status_code=status.HTTP_201_CREATED)
async def create_client(
    payload: ClientCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> ClientResponse:
    row = Client(
        id=uuid.uuid4(),
        name=payload.name.strip(),
        industry=payload.industry.strip(),
        company_size=payload.company_size.strip(),
        country=payload.country.strip(),
        lifecycle_stage=payload.lifecycle_stage,
        hourly_rate_baseline=payload.hourly_rate_baseline,
        monthly_retainer=payload.monthly_retainer,
        tech_stack=payload.tech_stack,
        pii_blocklist=payload.pii_blocklist or [payload.name.strip()],
        notes=payload.notes.strip(),
    )
    db.add(row)
    db.add(
        AuditEvent(
            entity_type="client",
            entity_id=str(row.id),
            action="created",
            actor=principal.actor_name,
            payload={"name": row.name, "industry": row.industry},
        )
    )
    await db.commit()
    await db.refresh(row)
    try:
        await asyncio.to_thread(_prepare_intake_directory, settings.shared_intake_dir, row.id)
    except OSError:
        logger.warning("Could not prepare shared intake directory for company %s", row.id)
    return _to_client(row)


@router.get("/clients/{client_id}", response_model=ClientResponse)
async def get_client(
    client_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> ClientResponse:
    row = (await db.execute(select(Client).where(Client.id == client_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")
    return _to_client(row)


@router.patch("/clients/{client_id}", response_model=ClientResponse)
async def update_client(
    client_id: uuid.UUID,
    payload: ClientUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ClientResponse:
    row = (await db.execute(select(Client).where(Client.id == client_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    updates = payload.model_dump(exclude_unset=True)
    for field_name, val in updates.items():
        setattr(row, field_name, val.strip() if isinstance(val, str) else val)

    db.add(
        AuditEvent(
            entity_type="client",
            entity_id=str(row.id),
            action="updated",
            actor=principal.actor_name,
            payload={"fields": sorted(updates.keys())},
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_client(row)


@router.delete("/clients/{client_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_client(
    client_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("admin", allow_webhook=False))],
) -> None:
    row = (await db.execute(select(Client).where(Client.id == client_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    sealed_exists = (
        await db.execute(
            select(ImmutableExecReport.id)
            .where(ImmutableExecReport.client_id == client_id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if sealed_exists is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Cannot delete client with cryptographically sealed SOP 04 reports "
                "(append-only legal retention)."
            ),
        )

    db.add(
        AuditEvent(
            entity_type="client",
            entity_id=str(row.id),
            action="deleted",
            actor=principal.actor_name,
            payload={"name": row.name},
        )
    )
    await db.delete(row)
    await db.commit()


@router.post("/clients/reset-demo")
async def reset_demo_portfolio(
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("admin", allow_webhook=False))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, object]:
    """Admin-only dev reset: removes unsealed custom demo clients and restores portfolio."""
    if principal.company_id is not None or settings.app_env == "production":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Disabled in production.")

    sealed_client_ids = set(
        (await db.execute(select(ImmutableExecReport.client_id).distinct())).scalars().all()
    )
    all_clients = (await db.execute(select(Client))).scalars().all()
    removed_clients = 0
    preserved_real_clients = 0
    for cl in all_clients:
        if cl.name not in DEMO_CLIENT_NAMES:
            preserved_real_clients += 1
            continue
        if cl.id not in sealed_client_ids:
            await db.delete(cl)
            removed_clients += 1
    await db.flush()

    await seed_initial_data(db, only_missing_demo=True)
    db.add(
        TelemetryEvent(
            workflow_id="demo-reset",
            source="fastapi",
            event_type="heartbeat",
            status="ok",
            latency_ms=3.5,
            payload={
                "actor": principal.actor_name,
                "removed_unsealed_demo_clients": removed_clients,
                "preserved_real_clients": preserved_real_clients,
            },
        )
    )
    await db.commit()
    return {
        "reset": True,
        "status": "ok",
        "removed_unsealed_clients": removed_clients,
        "preserved_sealed_clients": len(sealed_client_ids),
        "preserved_real_clients": preserved_real_clients,
    }


# ==================== CONTACTS ====================


@router.get("/clients/{client_id}/contacts", response_model=list[ContactResponse])
async def list_contacts(
    client_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> list[ContactResponse]:
    rows = (
        await db.execute(
            select(Contact).where(Contact.client_id == client_id).order_by(Contact.full_name)
        )
    ).scalars().all()
    return [_to_contact(r) for r in rows]


@router.post(
    "/clients/{client_id}/contacts",
    response_model=ContactResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_contact(
    client_id: uuid.UUID,
    payload: ContactCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ContactResponse:
    client = (await db.execute(select(Client).where(Client.id == client_id))).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    row = Contact(
        id=uuid.uuid4(),
        client_id=client_id,
        full_name=payload.full_name.strip(),
        title=payload.title.strip(),
        stakeholder_role=payload.stakeholder_role,
        email=payload.email.strip(),
        phone=payload.phone.strip(),
        notes=payload.notes.strip(),
    )
    db.add(row)
    db.add(
        AuditEvent(
            entity_type="contact",
            entity_id=str(row.id),
            action="created",
            actor=principal.actor_name,
            payload={"client_id": str(client_id), "role": row.stakeholder_role},
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_contact(row)


@router.delete("/contacts/{contact_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_contact(
    contact_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("admin", allow_webhook=False))],
) -> None:
    row = (await db.execute(select(Contact).where(Contact.id == contact_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found.")
    db.add(
        AuditEvent(
            entity_type="contact",
            entity_id=str(row.id),
            action="deleted",
            actor=principal.actor_name,
            payload={"client_id": str(row.client_id)},
        )
    )
    await db.delete(row)
    await db.commit()


# ==================== PROGRAMS ====================


@router.get("/programs", response_model=list[ProgramResponse])
async def list_programs(
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[ProgramResponse]:
    stmt = select(Program).order_by(desc(Program.created_at))
    if client_id is not None:
        stmt = stmt.where(Program.client_id == client_id)
    rows = (await db.execute(stmt)).scalars().all()
    return [_to_program(r) for r in rows]


@router.post("/programs", response_model=ProgramResponse, status_code=status.HTTP_201_CREATED)
async def create_program(
    payload: ProgramCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ProgramResponse:
    client = (
        await db.execute(select(Client).where(Client.id == payload.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    row = Program(
        id=uuid.uuid4(),
        client_id=payload.client_id,
        name=payload.name.strip(),
        description=payload.description.strip(),
        start_date=payload.start_date,
        end_date=payload.end_date,
        status=payload.status,
    )
    db.add(row)
    db.add(
        AuditEvent(
            entity_type="program",
            entity_id=str(row.id),
            action="created",
            actor=principal.actor_name,
            payload={"client_id": str(payload.client_id), "name": row.name},
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_program(row)


@router.patch("/programs/{program_id}", response_model=ProgramResponse)
async def update_program(
    program_id: uuid.UUID,
    payload: ProgramUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ProgramResponse:
    row = (await db.execute(select(Program).where(Program.id == program_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Program not found.")
    updates = payload.model_dump(exclude_unset=True)
    for field_name, val in updates.items():
        setattr(row, field_name, val.strip() if isinstance(val, str) else val)
    db.add(
        AuditEvent(
            entity_type="program",
            entity_id=str(row.id),
            action="updated",
            actor=principal.actor_name,
            payload={"fields": sorted(updates.keys())},
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_program(row)


@router.delete("/programs/{program_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_program(
    program_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("admin", allow_webhook=False))],
) -> None:
    row = (await db.execute(select(Program).where(Program.id == program_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Program not found.")

    sealed_exists = (
        await db.execute(
            select(ImmutableExecReport.id)
            .where(ImmutableExecReport.program_id == program_id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if sealed_exists is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Cannot delete program with cryptographically sealed SOP 04 reports "
                "(append-only legal retention)."
            ),
        )

    db.add(
        AuditEvent(
            entity_type="program",
            entity_id=str(row.id),
            action="deleted",
            actor=principal.actor_name,
            payload={"name": row.name},
        )
    )
    await db.delete(row)
    await db.commit()
