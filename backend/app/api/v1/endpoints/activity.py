"""Company-scoped process activity backed by the append-only audit log."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.db.base import utc_now
from app.db.models import ActivityReadReceipt, AuditEvent, BusinessProcess
from app.db.session import get_db

router = APIRouter(prefix="/activity")

_ACTIONS = {
    "studio": {
        "business_process": (
            "created",
            "updated",
            "deleted",
            "evidence_linked",
            "analyzed_networkx",
            "evaluated_17_methodologies",
            "analysis_registered",
            "generated_to_be",
            "optimized_from_as_is",
            "applied_co_design_patch",
            "to_be_graph_revised",
            "approved",
            "deployment_blocked_no_go",
        ),
        "copilot_agent_action": ("execute_evaluate_process", "execute_deploy_n8n_draft"),
        "n8n_factory": (
            "triggered_wf_e1",
            "wf_e1_queued",
            "n8n_draft_deployed",
            "n8n_draft_not_deployed",
        ),
        "discovery_document": ("ingested",),
        "process_comparison": ("comparison_generated",),
        "process_sop": ("sop_generated", "sop_revised", "sop_approved"),
    },
    "reports": {
        "review_assignment": (
            "dispatched",
            "dispatch_blocked_domain",
            "delivery_failed",
            "decision_approved",
            "decision_changes_requested",
            "decision_rejected",
            "decision_signed_off",
            "reminder_delivered",
            "reminder_delivery_failed",
            "reminder_blocked_domain",
        ),
    },
}
_PAGE_SIZE = 25
_ANALYSIS_DELAY = timedelta(hours=48)

Area = Literal["studio", "reports"]
Principal = Annotated[
    AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=False))
]
Database = Annotated[AsyncSession, Depends(get_db)]


class ActivityItem(BaseModel):
    id: UUID
    process_id: UUID | None = None
    action: str
    entity_type: str
    label: str
    actor: str
    happened_at: datetime
    read: bool
    can_request_analysis: bool = False
    analysis_registered: bool = False


class AnalysisReminder(BaseModel):
    process_id: UUID
    name: str
    due_at: datetime


class ActivityPage(BaseModel):
    events: list[ActivityItem]
    unread_count: int
    has_more: bool
    reminders: list[AnalysisReminder]
    reminder_count: int


def _session(principal: AuthPrincipal) -> tuple[UUID, UUID]:
    if principal.company_id is None or principal.user_id is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Sign in to a company first.")
    return principal.company_id, principal.user_id


def _visible(area: Area):
    return and_(
        or_(
            *(
                and_(AuditEvent.entity_type == entity, AuditEvent.action.in_(actions))
                for entity, actions in _ACTIONS[area].items()
            )
        ),
        or_(
            AuditEvent.entity_type != "discovery_document",
            AuditEvent.payload["chunks_indexed"].as_integer() > 0,
        ),
    )


@router.get("", response_model=ActivityPage)
async def list_activity(
    area: Area,
    principal: Principal,
    db: Database,
    unread_only: bool = True,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> ActivityPage:
    client_id, user_id = _session(principal)
    receipts = and_(
        ActivityReadReceipt.client_id == client_id,
        ActivityReadReceipt.user_id == user_id,
        ActivityReadReceipt.event_id == AuditEvent.id,
    )
    scope = and_(AuditEvent.workspace_id == client_id, _visible(area))
    unread = ActivityReadReceipt.event_id.is_(None)
    unread_count = await db.scalar(
        select(func.count())
        .select_from(AuditEvent)
        .outerjoin(ActivityReadReceipt, receipts)
        .where(scope, unread)
    )
    records = (
        select(AuditEvent, ActivityReadReceipt.event_id)
        .outerjoin(ActivityReadReceipt, receipts)
        .where(scope)
    )
    if unread_only:
        records = records.where(unread)
    rows = (
        await db.execute(
            records.order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
            .offset(offset)
            .limit(_PAGE_SIZE + 1)
        )
    ).all()

    process_rows = {}
    if area == "studio":
        ids = {
            UUID(event.entity_id) for event, _ in rows if event.entity_type != "discovery_document"
        }
        process_rows = {
            process.id: process
            for process in (
                await db.scalars(
                    select(BusinessProcess).where(
                        BusinessProcess.client_id == client_id, BusinessProcess.id.in_(ids)
                    )
                )
            )
        }

    items = []
    for event, receipt in rows[:_PAGE_SIZE]:
        process = process_rows.get(UUID(event.entity_id))
        label = (
            event.payload.get("name")
            or event.payload.get("filename")
            or event.payload.get("process_name")
            or event.payload.get("task_type")
            or (process.name if process else "")
        )
        items.append(
            ActivityItem(
                id=event.id,
                process_id=process.id if process else None,
                action=event.action,
                entity_type=event.entity_type,
                label=str(label),
                actor=event.actor,
                happened_at=event.created_at,
                read=receipt is not None,
                analysis_registered=bool(event.payload.get("analysis_registered")),
                can_request_analysis=bool(
                    process
                    and process.status in ("as_is", "analyzing")
                    and process.analysis_requested_at is None
                    and principal.role in ("consultant", "admin")
                ),
            )
        )

    reminders = []
    reminder_count = 0
    if area == "studio":
        overdue = and_(
            BusinessProcess.client_id == client_id,
            BusinessProcess.status.in_(("as_is", "analyzing")),
            BusinessProcess.analysis_requested_at <= utc_now() - _ANALYSIS_DELAY,
        )
        reminder_count = await db.scalar(
            select(func.count()).select_from(BusinessProcess).where(overdue)
        )
        reminders = [
            AnalysisReminder(
                process_id=row.id, name=row.name, due_at=row.analysis_requested_at + _ANALYSIS_DELAY
            )
            for row in await db.scalars(
                select(BusinessProcess)
                .where(overdue)
                .order_by(BusinessProcess.analysis_requested_at, BusinessProcess.id)
                .offset(offset)
                .limit(_PAGE_SIZE)
            )
        ]
    return ActivityPage(
        events=items,
        unread_count=unread_count or 0,
        reminders=reminders,
        reminder_count=reminder_count or 0,
        has_more=len(rows) > _PAGE_SIZE or (reminder_count or 0) > offset + _PAGE_SIZE,
    )


@router.put("/{area}/{event_id}/read", status_code=status.HTTP_204_NO_CONTENT)
async def acknowledge_activity(
    area: Area, event_id: UUID, principal: Principal, db: Database
) -> None:
    client_id, user_id = _session(principal)
    visible = await db.scalar(
        select(AuditEvent.id).where(
            AuditEvent.workspace_id == client_id, AuditEvent.id == event_id, _visible(area)
        )
    )
    if visible is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Activity not found.")
    key = (client_id, user_id, event_id)
    if await db.get(ActivityReadReceipt, key) is not None:
        return
    db.add(ActivityReadReceipt(client_id=client_id, user_id=user_id, event_id=event_id))
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if await db.get(ActivityReadReceipt, key) is None:
            raise
