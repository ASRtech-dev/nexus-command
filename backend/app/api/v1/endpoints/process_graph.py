"""HITL To-Be graph editing (optimistic revisions) and deterministic As-Is baseline comparison."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.api.v1.endpoints.processes import _to_process
from app.api.v1.schemas.crm import ProcessResponse
from app.api.v1.schemas.process_graph import (
    BaselineComparisonResponse,
    GraphRevisionItem,
    ProcessGraphUpdate,
)
from app.db.models.crm import BusinessProcess
from app.db.models.immutable_report import AuditEvent
from app.db.session import get_db
from app.services.graph_engine import analyze_process_graph, carry_lineage, validate_process_graph
from app.services.to_be_revisions import (
    GRAPH_APPROVAL_ACTION,
    build_revised_edges,
    build_revised_nodes,
    compute_baseline_comparison,
    lineage_source_id,
    to_be_graph_sha256,
)

router = APIRouter(prefix="/processes", tags=["processes"])

REVISION_ACTION = "to_be_graph_revised"


class GraphApprovalRequest(BaseModel):
    revision: int = Field(ge=1)
    graph_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    confirm: Literal[True]


class GraphApproval(BaseModel):
    revision: int
    graph_sha256: str
    approved_at: datetime | None = None
    approved_by: str | None = None


async def _graph_approval(db: AsyncSession, row: BusinessProcess) -> GraphApproval:
    if row.status != "to_be_designed":
        raise HTTPException(status.HTTP_409_CONFLICT, "Select a To-Be graph for approval.")
    digest = to_be_graph_sha256(row)
    revision = int(row.graph_revision or 1)
    approval = await db.scalar(
        select(AuditEvent)
        .where(
            AuditEvent.workspace_id == row.client_id,
            AuditEvent.entity_type == "business_process",
            AuditEvent.entity_id == str(row.id),
            AuditEvent.action == GRAPH_APPROVAL_ACTION,
            AuditEvent.payload["graph_sha256"].as_string() == digest,
            AuditEvent.payload["revision"].as_integer() == revision,
        )
        .order_by(AuditEvent.created_at.desc())
        .limit(1)
    )
    approved_at = approval.created_at if approval else None
    if approved_at is not None and approved_at.tzinfo is None:
        approved_at = approved_at.replace(tzinfo=UTC)
    return GraphApproval(
        revision=revision,
        graph_sha256=digest,
        approved_at=approved_at,
        approved_by=approval.actor if approval else None,
    )


@router.get("/{process_id}/graph-approval", response_model=GraphApproval)
async def get_graph_approval(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=False))
    ],
) -> GraphApproval:
    return await _graph_approval(db, await _get_process(db, process_id, principal))


@router.post("/{process_id}/graph-approval", response_model=GraphApproval)
async def approve_graph(
    process_id: uuid.UUID,
    payload: GraphApprovalRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=False))
    ],
) -> GraphApproval:
    row = await _get_process(db, process_id, principal, lock=True)
    current = await _graph_approval(db, row)
    if (payload.revision, payload.graph_sha256) != (current.revision, current.graph_sha256):
        raise HTTPException(status.HTTP_409_CONFLICT, "The To-Be graph changed. Review it again.")
    if current.approved_at is not None:
        return current
    if not row.graph_nodes or validate_process_graph(row.graph_nodes, row.graph_edges or []):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The To-Be graph is invalid.")
    event = AuditEvent(
        workspace_id=row.client_id,
        entity_type="business_process",
        entity_id=str(row.id),
        action=GRAPH_APPROVAL_ACTION,
        actor=principal.actor_name,
        payload={
            "revision": current.revision,
            "graph_sha256": current.graph_sha256,
            "name": row.name,
        },
    )
    db.add(event)
    await db.commit()
    return current.model_copy(update={"approved_at": event.created_at, "approved_by": event.actor})


async def _get_process(
    db: AsyncSession, process_id: uuid.UUID, principal: AuthPrincipal, *, lock: bool = False
):
    stmt = select(BusinessProcess).where(BusinessProcess.id == process_id)
    if lock:
        stmt = stmt.with_for_update()
    row = (await db.execute(stmt)).scalar_one_or_none()
    # Tenant scope: a company-scoped token never sees another company's process (404, no leak).
    if row is None or (
        principal.company_id is not None and row.client_id != principal.company_id
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    return row


@router.put(
    "/{process_id}/graph",
    response_model=ProcessResponse,
    responses={409: {"description": "Not a To-Be or stale revision"}, 422: {}},
)
async def update_process_graph(
    process_id: uuid.UUID,
    payload: ProcessGraphUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
):
    """Persist a human-edited To-Be graph as a new revision (As-Is stays untouched)."""
    row = await _get_process(db, process_id, principal, lock=True)
    if row.status != "to_be_designed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only To-Be processes (status 'to_be_designed') can be edited; As-Is is the "
            "immutable baseline.",
        )
    current_rev = int(row.graph_revision or 1)
    if payload.expected_revision != current_rev:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Stale revision: expected {payload.expected_revision}, current {current_rev}. "
            "Reload the To-Be before saving.",
        )

    incoming_nodes = [n.model_dump() for n in payload.nodes]
    incoming_edges = [e.model_dump() for e in payload.edges]
    errors = validate_process_graph(incoming_nodes, incoming_edges)
    if errors:
        return JSONResponse(status_code=422, content={"errors": errors})

    previous_graph = {
        "nodes": list(row.graph_nodes or []),
        "edges": list(row.graph_edges or []),
    }
    nodes = build_revised_nodes(previous_graph["nodes"], incoming_nodes)
    edges = build_revised_edges(incoming_edges)
    if nodes == previous_graph["nodes"] and edges == previous_graph["edges"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="No changes to save: the graph is identical to the current revision.",
        )
    analysis = analyze_process_graph(
        nodes=nodes,
        edges=edges,
        volume_per_month=row.volume_per_month,
        fallback_process_time_min=row.avg_process_time_min,
        fallback_wait_time_min=row.avg_wait_time_min,
        hourly_rate=row.hourly_rate,
    )
    row.graph_nodes = nodes
    row.graph_edges = edges
    row.last_analysis = carry_lineage(row.last_analysis, analysis)
    row.avg_process_time_min = float(analysis["vsm_summary"]["total_process_time_min"])
    row.avg_wait_time_min = float(analysis["vsm_summary"]["total_wait_time_min"])
    row.graph_revision = current_rev + 1
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action=REVISION_ACTION,
            actor=principal.actor_name,
            payload={
                "from_rev": current_rev,
                "to_rev": current_rev + 1,
                "change_note": payload.change_note.strip(),
                "previous_graph": previous_graph,
            },
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_process(row)


@router.get("/{process_id}/graph-revisions", response_model=list[GraphRevisionItem])
async def list_graph_revisions(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> list[GraphRevisionItem]:
    """Revision history from the append-only audit trail (newest first)."""
    await _get_process(db, process_id, principal)
    events = (
        (
            await db.execute(
                select(AuditEvent)
                .where(
                    AuditEvent.entity_type == "business_process",
                    AuditEvent.entity_id == str(process_id),
                    AuditEvent.action == REVISION_ACTION,
                )
                .order_by(desc(AuditEvent.created_at))
            )
        )
        .scalars()
        .all()
    )
    items: list[GraphRevisionItem] = []
    for ev in events:
        body = ev.payload or {}
        prev = body.get("previous_graph")
        items.append(
            GraphRevisionItem(
                revision=int(body.get("to_rev") or 0),
                actor=ev.actor,
                created_at=ev.created_at,
                change_note=str(body.get("change_note") or ""),
                previous_graph=prev if isinstance(prev, dict) else None,
            )
        )
    items.sort(key=lambda i: i.revision, reverse=True)
    return items


@router.post("/{process_id}/baseline-comparison", response_model=BaselineComparisonResponse)
async def baseline_comparison(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    consultant_hourly_cost: Annotated[float, Query(ge=10.0, le=500.0)] = 65.0,
) -> BaselineComparisonResponse:
    """Read-only deterministic To-Be vs. original As-Is deltas (no LLM, nothing persisted)."""
    to_be = await _get_process(db, process_id, principal)
    source_id = lineage_source_id(to_be)
    as_is = await db.get(BusinessProcess, source_id) if source_id else None
    if as_is is None or as_is.id == to_be.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This process has no linked As-Is baseline.",
        )
    return BaselineComparisonResponse(
        **compute_baseline_comparison(as_is, to_be, consultant_hourly_cost=consultant_hourly_cost)
    )


# ---------------------------------------------------------------------------
# Map versions (As-Is and To-Be) and analyst validation of the current As-Is map
# ---------------------------------------------------------------------------

AS_IS_REVISION_ACTION = "as_is_graph_revised"
AS_IS_VALIDATION_ACTION = "as_is_validated"


def _graph_sha(nodes: list[Any], edges: list[Any]) -> str:
    """Same canonical form as ``to_be_graph_sha256`` for any stored map version."""
    canonical = json.dumps(
        {"nodes": nodes, "edges": edges}, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    )
    return hashlib.sha256(canonical.encode()).hexdigest()


def _aware(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value


class MapVersion(BaseModel):
    revision: int
    created_at: datetime | None = None
    actor: str | None = None
    # created | evidence | ai_draft | manual | edit
    source: str
    note: str = ""
    step_count: int
    nodes: list[dict[str, Any]]
    edges: list[dict[str, Any]]
    is_current: bool
    approved_at: datetime | None = None
    approved_by: str | None = None


@router.get("/{process_id}/map-versions", response_model=list[MapVersion])
async def list_map_versions(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> list[MapVersion]:
    """Every saved version of a process map (newest first) with its approval or validation."""
    row = await _get_process(db, process_id, principal)
    is_to_be = row.status == "to_be_designed"
    approval_action = GRAPH_APPROVAL_ACTION if is_to_be else AS_IS_VALIDATION_ACTION
    events = (
        await db.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.entity_type == "business_process",
                AuditEvent.entity_id == str(row.id),
                AuditEvent.action.in_(
                    (REVISION_ACTION, AS_IS_REVISION_ACTION, approval_action, "created")
                ),
            )
            .order_by(AuditEvent.created_at)
        )
    ).all()

    current_rev = int(row.graph_revision or 1)
    graphs: dict[int, tuple[list[Any], list[Any]]] = {
        current_rev: (list(row.graph_nodes or []), list(row.graph_edges or []))
    }
    meta: dict[int, dict[str, Any]] = {
        1: {"created_at": _aware(row.created_at), "actor": None, "source": "created", "note": ""}
    }
    approvals: list[AuditEvent] = []
    for event in events:
        body = event.payload or {}
        if event.action == approval_action:
            approvals.append(event)
            continue
        if event.action == "created":
            if body.get("source_document_id"):
                meta[1] = {**meta[1], "actor": event.actor, "source": "evidence"}
            continue
        to_rev = body.get("to_rev")
        from_rev = body.get("from_rev")
        if isinstance(to_rev, int):
            meta[to_rev] = {
                "created_at": _aware(event.created_at),
                "actor": event.actor,
                "source": str(body.get("source") or "edit"),
                "note": str(body.get("change_note") or ""),
            }
        previous = body.get("previous_graph")
        if isinstance(from_rev, int) and isinstance(previous, dict):
            graphs.setdefault(
                from_rev, (list(previous.get("nodes") or []), list(previous.get("edges") or []))
            )

    versions: list[MapVersion] = []
    for revision in sorted(graphs, reverse=True):
        nodes, edges = graphs[revision]
        digest = _graph_sha(nodes, edges)
        approval = next(
            (
                a
                for a in reversed(approvals)
                if (a.payload or {}).get("revision") == revision
                and (a.payload or {}).get("graph_sha256") == digest
            ),
            None,
        )
        info = meta.get(revision, {"created_at": None, "actor": None, "source": "edit", "note": ""})
        versions.append(
            MapVersion(
                revision=revision,
                created_at=info["created_at"],
                actor=info["actor"],
                source=info["source"],
                note=info["note"],
                step_count=len(nodes),
                nodes=[n for n in nodes if isinstance(n, dict)],
                edges=[e for e in edges if isinstance(e, dict)],
                is_current=revision == current_rev,
                approved_at=_aware(approval.created_at) if approval else None,
                approved_by=approval.actor if approval else None,
            )
        )
    return versions


async def _map_validation(db: AsyncSession, row: BusinessProcess) -> GraphApproval:
    if row.status == "to_be_designed":
        raise HTTPException(
            status.HTTP_409_CONFLICT, "A To-Be is approved, not validated: use graph-approval."
        )
    digest = to_be_graph_sha256(row)
    revision = int(row.graph_revision or 1)
    event = await db.scalar(
        select(AuditEvent)
        .where(
            AuditEvent.entity_type == "business_process",
            AuditEvent.entity_id == str(row.id),
            AuditEvent.action == AS_IS_VALIDATION_ACTION,
            AuditEvent.payload["graph_sha256"].as_string() == digest,
            AuditEvent.payload["revision"].as_integer() == revision,
        )
        .order_by(AuditEvent.created_at.desc())
        .limit(1)
    )
    return GraphApproval(
        revision=revision,
        graph_sha256=digest,
        approved_at=_aware(event.created_at) if event else None,
        approved_by=event.actor if event else None,
    )


@router.get("/{process_id}/map-validation", response_model=GraphApproval)
async def get_map_validation(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> GraphApproval:
    """Whether an analyst confirmed that the current As-Is map matches how the work is done."""
    return await _map_validation(db, await _get_process(db, process_id, principal))


@router.post("/{process_id}/map-validation", response_model=GraphApproval)
async def validate_map(
    process_id: uuid.UUID,
    payload: GraphApprovalRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=False))
    ],
) -> GraphApproval:
    """Analyst confirmation (HITL) bound to the exact current As-Is map revision."""
    row = await _get_process(db, process_id, principal, lock=True)
    current = await _map_validation(db, row)
    if (payload.revision, payload.graph_sha256) != (current.revision, current.graph_sha256):
        raise HTTPException(status.HTTP_409_CONFLICT, "The map changed. Review it again.")
    if current.approved_at is not None:
        return current
    if not row.graph_nodes:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "There is no map to validate.")
    event = AuditEvent(
        workspace_id=row.client_id,
        entity_type="business_process",
        entity_id=str(row.id),
        action=AS_IS_VALIDATION_ACTION,
        actor=principal.actor_name,
        payload={
            "revision": current.revision,
            "graph_sha256": current.graph_sha256,
            "name": row.name,
        },
    )
    db.add(event)
    await db.commit()
    return current.model_copy(
        update={"approved_at": _aware(event.created_at), "approved_by": event.actor}
    )
