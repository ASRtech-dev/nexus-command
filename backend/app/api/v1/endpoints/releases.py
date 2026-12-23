from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.db.models.crm import BusinessProcess, Client
from app.db.models.immutable_report import AuditEvent
from app.db.models.release_gate import ReleaseGate
from app.db.session import get_db

router = APIRouter(prefix="/releases", tags=["releases"])


class ReleaseCriterionItem(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:10], max_length=64)
    name: str = Field(..., min_length=2, max_length=200)
    category: str = Field(default="security", max_length=64)
    description: str = Field(default="", max_length=1000)
    required: bool = True
    result: Literal["pass", "fail", "partial", "not_evaluated"] = "not_evaluated"
    evidence: str = Field(default="", max_length=1000)


class ReleaseGateCreate(BaseModel):
    client_id: uuid.UUID
    process_id: uuid.UUID | None = None
    name: str = Field(..., min_length=2, max_length=200)
    version: str = Field(default="v1.0.0", max_length=40)
    is_mandatory: bool = True
    criteria: list[ReleaseCriterionItem] = Field(default_factory=list, max_length=50)


class ReleaseGateEvaluateRequest(BaseModel):
    criteria: list[ReleaseCriterionItem] | None = Field(default=None, max_length=50)
    status: Literal["planning", "in_progress", "ready", "released", "cancelled"] | None = None
    is_mandatory: bool | None = None


class ReleaseGateResponse(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    process_id: uuid.UUID | None
    name: str
    version: str
    is_mandatory: bool
    status: str
    go_no_go_result: Literal["GO", "NO_GO", "CONDITIONAL"]
    criteria: list[ReleaseCriterionItem]
    updated_by: str
    created_at: datetime
    updated_at: datetime


def compute_server_go_no_go(criteria: list[dict]) -> Literal["GO", "NO_GO", "CONDITIONAL"]:
    """Deterministic server-side Go/No-Go verdict computed from readiness criteria."""
    if not criteria:
        return "NO_GO"
    has_conditional = False
    for c in criteria:
        required = bool(c.get("required", True))
        res = str(c.get("result") or "not_evaluated").lower()
        if required and res in {"fail", "not_evaluated", "partial"}:
            return "NO_GO"
        if res in {"fail", "partial"}:
            has_conditional = True
    return "CONDITIONAL" if has_conditional else "GO"


def _to_response(row: ReleaseGate) -> ReleaseGateResponse:
    items = [ReleaseCriterionItem(**c) for c in (row.criteria_json or [])]
    return ReleaseGateResponse(
        id=row.id,
        client_id=row.client_id,
        process_id=row.process_id,
        name=row.name,
        version=row.version,
        is_mandatory=row.is_mandatory,
        status=row.status,
        go_no_go_result=row.go_no_go_result,  # type: ignore[arg-type]
        criteria=items,
        updated_by=row.updated_by,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


@router.get("", response_model=list[ReleaseGateResponse])
async def list_release_gates(
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
    process_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[ReleaseGateResponse]:
    stmt = select(ReleaseGate).order_by(desc(ReleaseGate.updated_at))
    if principal.company_id is not None:
        stmt = stmt.where(ReleaseGate.client_id == principal.company_id)
    if client_id is not None:
        stmt = stmt.where(ReleaseGate.client_id == client_id)
    if process_id is not None:
        stmt = stmt.where(ReleaseGate.process_id == process_id)
    rows = (await db.execute(stmt)).scalars().all()
    return [_to_response(r) for r in rows]


@router.post("", response_model=ReleaseGateResponse, status_code=status.HTTP_201_CREATED)
async def create_release_gate(
    payload: ReleaseGateCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ReleaseGateResponse:
    client = (
        await db.execute(select(Client).where(Client.id == payload.client_id))
    ).scalar_one_or_none()
    if client is None or (principal.company_id is not None and client.id != principal.company_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")
    if payload.process_id is not None:
        proc = (
            await db.execute(
                select(BusinessProcess).where(BusinessProcess.id == payload.process_id)
            )
        ).scalar_one_or_none()
        if proc is None or proc.client_id != payload.client_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Process not found."
            )

    criteria_dicts = [c.model_dump() for c in payload.criteria]
    verdict = compute_server_go_no_go(criteria_dicts)
    row = ReleaseGate(
        id=uuid.uuid4(),
        client_id=payload.client_id,
        process_id=payload.process_id,
        name=payload.name.strip(),
        version=payload.version.strip(),
        is_mandatory=payload.is_mandatory,
        status="planning",
        go_no_go_result=verdict,
        criteria_json=criteria_dicts,
        updated_by=principal.actor_name,
    )
    db.add(row)
    db.add(
        AuditEvent(
            entity_type="release_gate",
            entity_id=str(row.id),
            action="created",
            actor=principal.actor_name,
            payload={
                "name": row.name,
                "go_no_go_result": verdict,
                "is_mandatory": row.is_mandatory,
            },
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_response(row)


@router.put("/{gate_id}/evaluate", response_model=ReleaseGateResponse)
async def evaluate_release_gate(
    gate_id: uuid.UUID,
    payload: ReleaseGateEvaluateRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ReleaseGateResponse:
    """Evaluate readiness criteria server-side and enforce hard Go/No-Go on release promotion."""
    row = (
        await db.execute(select(ReleaseGate).where(ReleaseGate.id == gate_id))
    ).scalar_one_or_none()
    if row is None or (principal.company_id is not None and row.client_id != principal.company_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Release gate not found."
        )

    if payload.criteria is not None:
        row.criteria_json = [c.model_dump() for c in payload.criteria]
    if payload.is_mandatory is not None:
        row.is_mandatory = payload.is_mandatory

    verdict = compute_server_go_no_go(list(row.criteria_json or []))
    row.go_no_go_result = verdict

    if payload.status is not None:
        if payload.status == "released" and verdict == "NO_GO":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Server Go/No-Go Gate BLOCKED promotion of '{row.name}' to 'released': "
                    "mandatory readiness criteria are failing or unevaluated (NO_GO)."
                ),
            )
        row.status = payload.status

    row.updated_by = principal.actor_name
    db.add(
        AuditEvent(
            entity_type="release_gate",
            entity_id=str(row.id),
            action="evaluated",
            actor=principal.actor_name,
            payload={"go_no_go_result": verdict, "status": row.status},
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_response(row)
