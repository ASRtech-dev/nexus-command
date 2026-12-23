"""Go-live of an approved To-Be: the human confirmation that the new process is now in use.

Recorded as an append-only audit event (no status change), so deterministic analysis is untouched.
The As-Is it came from is then shown as replaced.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.api.v1.endpoints.process_documents import _sop_document
from app.db.models.crm import BusinessProcess
from app.db.models.immutable_report import AuditEvent
from app.db.session import get_db
from app.services.release_readiness import blocking_release_gates
from app.services.to_be_revisions import (
    GRAPH_APPROVAL_ACTION,
    approval_matches_current_graph,
    to_be_graph_sha256,
)

router = APIRouter(prefix="/processes", tags=["processes"])

ROLLOUT_ACTION = "rolled_out"
REPLACED_ACTION = "replaced_by_rollout"


class RolloutRequest(BaseModel):
    revision: int = Field(ge=1)
    graph_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    confirm: Literal[True]


class RolloutStatus(BaseModel):
    eligible: bool
    blockers: list[str]
    revision: int
    graph_sha256: str
    rolled_out_at: datetime | None = None
    rolled_out_by: str | None = None
    rolled_out_revision: int | None = None
    replaces_id: uuid.UUID | None = None
    replaces_name: str | None = None


def _aware(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value


async def _get_process(
    db: AsyncSession, process_id: uuid.UUID, principal: AuthPrincipal, *, lock: bool = False
) -> BusinessProcess:
    stmt = select(BusinessProcess).where(BusinessProcess.id == process_id)
    if lock:
        stmt = stmt.with_for_update()
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row is None or (principal.company_id is not None and row.client_id != principal.company_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    return row


async def _rollout_status(db: AsyncSession, row: BusinessProcess) -> RolloutStatus:
    revision = int(row.graph_revision or 1)
    digest = to_be_graph_sha256(row)
    source = await db.get(BusinessProcess, row.source_process_id) if row.source_process_id else None
    done = await db.scalar(
        select(AuditEvent)
        .where(
            AuditEvent.entity_type == "business_process",
            AuditEvent.entity_id == str(row.id),
            AuditEvent.action == ROLLOUT_ACTION,
        )
        .order_by(AuditEvent.created_at.desc())
        .limit(1)
    )
    base = {
        "revision": revision,
        "graph_sha256": digest,
        "replaces_id": source.id if source else None,
        "replaces_name": source.name if source else None,
    }
    if done is not None:
        return RolloutStatus(
            eligible=False,
            blockers=[],
            rolled_out_at=_aware(done.created_at),
            rolled_out_by=done.actor,
            rolled_out_revision=(done.payload or {}).get("revision"),
            **base,
        )

    blockers: list[str] = []
    if row.status != "to_be_designed":
        blockers.append("Only a target (To-Be) process can go live.")
        return RolloutStatus(eligible=False, blockers=blockers, **base)
    approvals = (
        await db.scalars(
            select(AuditEvent).where(
                AuditEvent.entity_type == "business_process",
                AuditEvent.entity_id == str(row.id),
                AuditEvent.action == GRAPH_APPROVAL_ACTION,
            )
        )
    ).all()
    if not any(approval_matches_current_graph(ev.payload, row) for ev in approvals):
        blockers.append(f"Revision {revision} of the design is not approved.")
    sop = await _sop_document(db, row)
    latest = sop.versions[0] if sop.versions else None
    if latest is None:
        blockers.append("The target SOP has not been written.")
    elif latest.stale:
        blockers.append("The target SOP is outdated: the design changed after it was written.")
    elif latest.approved_at is None:
        blockers.append(f"SOP version {latest.version} is not approved.")
    gates = await blocking_release_gates(db, row.client_id, row.id, revision)
    blockers.extend(f"Release gate in No-Go: {gate.name}" for gate in gates)
    return RolloutStatus(eligible=not blockers, blockers=blockers, **base)


@router.get("/{process_id}/rollout", response_model=RolloutStatus)
async def get_rollout_status(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> RolloutStatus:
    """Whether this To-Be can go live, and what still blocks it."""
    return await _rollout_status(db, await _get_process(db, process_id, principal))


@router.post("/{process_id}/rollout", response_model=RolloutStatus)
async def confirm_rollout(
    process_id: uuid.UUID,
    payload: RolloutRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=False))
    ],
) -> RolloutStatus:
    """HITL go-live: the team now works with this To-Be; its source As-Is becomes replaced."""
    row = await _get_process(db, process_id, principal, lock=True)
    current = await _rollout_status(db, row)
    if current.rolled_out_at is not None:
        return current
    if (payload.revision, payload.graph_sha256) != (current.revision, current.graph_sha256):
        raise HTTPException(status.HTTP_409_CONFLICT, "The design changed. Review it again.")
    if not current.eligible:
        raise HTTPException(status.HTTP_409_CONFLICT, " ".join(current.blockers))
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action=ROLLOUT_ACTION,
            actor=principal.actor_name,
            payload={
                "revision": current.revision,
                "graph_sha256": current.graph_sha256,
                "name": row.name,
                "replaces_process_id": (
                    str(row.source_process_id) if row.source_process_id else None
                ),
            },
        )
    )
    if row.source_process_id is not None:
        db.add(
            AuditEvent(
                workspace_id=row.client_id,
                entity_type="business_process",
                entity_id=str(row.source_process_id),
                action=REPLACED_ACTION,
                actor=principal.actor_name,
                payload={"replaced_by_process_id": str(row.id), "name": row.name},
            )
        )
    await db.commit()
    return await _rollout_status(db, row)
