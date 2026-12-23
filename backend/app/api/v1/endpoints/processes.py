from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, get_pii_engine, get_safe_gemini_client, require_roles
from app.api.v1.schemas.crm import (
    ProcessAnalysisResponse,
    ProcessCreate,
    ProcessEvidenceResponse,
    ProcessHistoryItem,
    ProcessResponse,
    ProcessUpdate,
)
from app.api.v1.schemas.intelligence import AsIsDraftRequest, AsIsDraftResponse
from app.core.config import Settings, get_settings
from app.db.base import utc_now
from app.db.models.crm import BusinessProcess, Client, Contact
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import DiscoveryDocument, ProcessEvidence
from app.db.session import get_db
from app.infrastructure.llm import SafeGeminiClient
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import VaultState
from app.services.as_is_synthesizer import synthesize_as_is_from_evidence
from app.services.graph_engine import analyze_process_graph, carry_lineage
from app.services.to_be_revisions import GRAPH_APPROVAL_ACTION, approval_matches_current_graph

router = APIRouter(prefix="/processes", tags=["processes"])

AS_IS_REVISION_ACTION = "as_is_graph_revised"
AS_IS_DRAFT_ACTION = "as_is_draft_generated"
_ANALYSIS_STAGES = {"as_is", "analyzing"}


async def _evidence_document(
    db: AsyncSession, document_id: uuid.UUID, client_id: uuid.UUID
) -> DiscoveryDocument:
    document = await db.scalar(
        select(DiscoveryDocument).where(
            DiscoveryDocument.id == document_id, DiscoveryDocument.client_id == client_id
        )
    )
    if document is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Discovery document not found."
        )
    return document


async def _promoted_process(
    db: AsyncSession, document_id: uuid.UUID, client_id: uuid.UUID
) -> BusinessProcess | None:
    return await db.scalar(
        select(BusinessProcess)
        .join(ProcessEvidence, ProcessEvidence.process_id == BusinessProcess.id)
        .where(
            ProcessEvidence.document_id == document_id,
            ProcessEvidence.client_id == client_id,
            ProcessEvidence.promotion.is_(True),
            BusinessProcess.client_id == client_id,
        )
    )


async def _load_to_be_approvals(
    db: AsyncSession, rows: Sequence[BusinessProcess]
) -> dict[uuid.UUID, tuple[datetime, str]]:
    to_be_rows = [r for r in rows if r.status == "to_be_designed"]
    if not to_be_rows:
        return {}
    by_id = {str(r.id): r for r in to_be_rows}
    client_ids = {r.client_id for r in to_be_rows}
    events = (
        await db.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.workspace_id.in_(client_ids),
                AuditEvent.entity_type == "business_process",
                AuditEvent.entity_id.in_(list(by_id.keys())),
                AuditEvent.action == GRAPH_APPROVAL_ACTION,
            )
            .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
        )
    ).all()
    approvals: dict[uuid.UUID, tuple[datetime, str]] = {}
    for ev in events:
        try:
            pid = uuid.UUID(ev.entity_id)
        except ValueError:
            continue
        if pid in approvals:
            continue
        row = by_id.get(ev.entity_id)
        if row is not None and row.client_id == ev.workspace_id and approval_matches_current_graph(
            ev.payload, row
        ):
            ts = ev.created_at
            if ts.tzinfo is None:
                ts = ts.replace(tzinfo=UTC)
            approvals[pid] = (ts, ev.actor)
    return approvals


async def _load_rollouts(
    db: AsyncSession, rows: Sequence[BusinessProcess]
) -> dict[uuid.UUID, dict[str, object]]:
    """Go-live of To-Be rows and, for As-Is rows, the rolled-out To-Be that replaced them."""
    if not rows:
        return {}
    ids = {str(r.id) for r in rows}
    events = (
        await db.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.entity_type == "business_process",
                AuditEvent.action.in_(("rolled_out", "replaced_by_rollout")),
                AuditEvent.entity_id.in_(list(ids)),
            )
            .order_by(AuditEvent.created_at.desc())
        )
    ).all()
    updates: dict[uuid.UUID, dict[str, object]] = {}
    for ev in events:
        pid = uuid.UUID(ev.entity_id)
        if pid in updates:
            continue
        if ev.action == "rolled_out":
            ts = ev.created_at
            updates[pid] = {
                "rolled_out_at": ts.replace(tzinfo=UTC) if ts.tzinfo is None else ts,
                "rolled_out_by": ev.actor,
            }
        else:
            by = (ev.payload or {}).get("replaced_by_process_id")
            if by:
                updates[pid] = {"replaced_by_id": uuid.UUID(str(by))}
    return updates


def _to_process(
    row: BusinessProcess, approval: tuple[datetime, str] | None = None
) -> ProcessResponse:
    return ProcessResponse(
        id=row.id,
        client_id=row.client_id,
        program_id=row.program_id,
        name=row.name,
        department=row.department,
        description=row.description,
        status=row.status,
        volume_per_month=row.volume_per_month,
        avg_process_time_min=row.avg_process_time_min,
        avg_wait_time_min=row.avg_wait_time_min,
        error_rate_pct=row.error_rate_pct,
        hourly_rate=row.hourly_rate,
        automation_tier=row.automation_tier,
        graph_nodes=list(row.graph_nodes or []),
        graph_edges=list(row.graph_edges or []),
        last_analysis=row.last_analysis,
        source_process_id=row.source_process_id,
        graph_revision=int(row.graph_revision or 1),
        approved_at=approval[0] if approval else None,
        approved_by=approval[1] if approval else None,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def _load_evidence_counts(
    db: AsyncSession, rows: Sequence[BusinessProcess]
) -> dict[uuid.UUID, int]:
    """Distinct source documents per process; a To-Be also counts its As-Is evidence."""
    if not rows:
        return {}
    scope = {r.id for r in rows} | {r.source_process_id for r in rows if r.source_process_id}
    links = (
        await db.execute(
            select(ProcessEvidence.process_id, ProcessEvidence.document_id).where(
                ProcessEvidence.process_id.in_(scope)
            )
        )
    ).all()
    docs: dict[uuid.UUID, set[uuid.UUID]] = {}
    for process_id, document_id in links:
        docs.setdefault(process_id, set()).add(document_id)
    counts: dict[uuid.UUID, int] = {}
    for r in rows:
        merged = set(docs.get(r.id, set()))
        if r.source_process_id:
            merged |= docs.get(r.source_process_id, set())
        counts[r.id] = len(merged)
    return counts


@router.get("", response_model=list[ProcessResponse])
async def list_processes(
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
    pii_engine: Annotated[PIIAnonymizerEngine, Depends(get_pii_engine)],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
    program_id: Annotated[uuid.UUID | None, Query()] = None,
    redacted: Annotated[bool, Query()] = False,
) -> list[ProcessResponse]:
    if redacted and client_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="client_id is required when redacted=true for tenant PII isolation.",
        )

    stmt = select(BusinessProcess).order_by(desc(BusinessProcess.created_at))
    if client_id is not None:
        stmt = stmt.where(BusinessProcess.client_id == client_id)
    if program_id is not None:
        stmt = stmt.where(BusinessProcess.program_id == program_id)
    rows = (await db.execute(stmt)).scalars().all()
    approvals = await _load_to_be_approvals(db, rows)
    evidence = await _load_evidence_counts(db, rows)
    rollouts = await _load_rollouts(db, rows)
    responses = [
        _to_process(r, approvals.get(r.id)).model_copy(
            update={"evidence_count": evidence.get(r.id, 0), **rollouts.get(r.id, {})}
        )
        for r in rows
    ]
    if not redacted:
        return responses

    client = (await db.execute(select(Client).where(Client.id == client_id))).scalar_one_or_none()
    contacts = (
        (await db.execute(select(Contact).where(Contact.client_id == client_id))).scalars().all()
    )
    blocklist: list[str] = []
    if client is not None:
        blocklist.append(client.name)
        blocklist.extend(list(client.pii_blocklist or []))
    for ct in contacts:
        for fld in (ct.full_name, ct.email, ct.phone):
            if fld and fld.strip():
                blocklist.append(fld.strip())

    vault_state = VaultState()
    redacted_items: list[ProcessResponse] = []
    for item in responses:
        red_name = (
            await pii_engine.redact(item.name, vault_state=vault_state, client_blocklist=blocklist)
        ).redacted_text
        red_desc = (
            (
                await pii_engine.redact(
                    item.description, vault_state=vault_state, client_blocklist=blocklist
                )
            ).redacted_text
            if item.description
            else ""
        )
        red_nodes: list[dict] = []
        for node in item.graph_nodes:
            n_copy = dict(node)
            if isinstance(n_copy.get("name"), str) and n_copy["name"]:
                n_copy["name"] = (
                    await pii_engine.redact(
                        n_copy["name"], vault_state=vault_state, client_blocklist=blocklist
                    )
                ).redacted_text
            if isinstance(n_copy.get("role_lane"), str) and n_copy["role_lane"]:
                n_copy["role_lane"] = (
                    await pii_engine.redact(
                        n_copy["role_lane"], vault_state=vault_state, client_blocklist=blocklist
                    )
                ).redacted_text
            red_nodes.append(n_copy)
        redacted_items.append(
            item.model_copy(
                update={
                    "name": red_name,
                    "description": red_desc,
                    "graph_nodes": red_nodes,
                }
            )
        )
    return redacted_items


@router.post("", response_model=ProcessResponse, status_code=status.HTTP_201_CREATED)
async def create_process(
    payload: ProcessCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ProcessResponse:
    client = (
        await db.execute(select(Client).where(Client.id == payload.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    if payload.source_document_id is not None:
        await _evidence_document(db, payload.source_document_id, payload.client_id)
        existing = await _promoted_process(db, payload.source_document_id, payload.client_id)
        if existing is not None:
            return _to_process(existing)

    analysis = analyze_process_graph(
        nodes=payload.graph_nodes,
        edges=payload.graph_edges,
        volume_per_month=payload.volume_per_month,
        fallback_process_time_min=payload.avg_process_time_min,
        fallback_wait_time_min=payload.avg_wait_time_min,
        hourly_rate=payload.hourly_rate,
    )

    row = BusinessProcess(
        id=uuid.uuid4(),
        client_id=payload.client_id,
        program_id=payload.program_id,
        name=payload.name.strip(),
        department=payload.department.strip(),
        description=payload.description.strip(),
        status=payload.status,
        volume_per_month=payload.volume_per_month,
        avg_process_time_min=payload.avg_process_time_min,
        avg_wait_time_min=payload.avg_wait_time_min,
        error_rate_pct=payload.error_rate_pct,
        hourly_rate=payload.hourly_rate,
        automation_tier=payload.automation_tier,
        graph_nodes=payload.graph_nodes,
        graph_edges=payload.graph_edges,
        last_analysis=analysis,
        analysis_requested_at=utc_now() if payload.status in _ANALYSIS_STAGES else None,
    )
    db.add(row)
    if payload.source_document_id is not None:
        await db.flush()
        db.add(
            ProcessEvidence(
                process_id=row.id,
                document_id=payload.source_document_id,
                client_id=payload.client_id,
                promotion=True,
            )
        )
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action="created",
            actor=principal.actor_name,
            payload={
                "client_id": str(payload.client_id),
                "name": row.name,
                "analysis_registered": row.analysis_requested_at is not None,
                **(
                    {"source_document_id": str(payload.source_document_id)}
                    if payload.source_document_id is not None
                    else {}
                ),
            },
        )
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if payload.source_document_id is not None:
            existing = await _promoted_process(db, payload.source_document_id, payload.client_id)
            if existing is not None:
                return _to_process(existing)
        raise
    await db.refresh(row)
    return _to_process(row)


_HISTORY_DETAIL_KEYS = (
    "version",
    "revision",
    "filename",
    "from_rev",
    "to_rev",
    "steps",
    "mode",
    "source",
)
_SOURCE_LABELS = {"filename"}


def _history_detail(payload: dict | None) -> str:
    """Short, non-sensitive summary of an audit payload (no document bodies, emails or notes)."""
    body = payload or {}
    parts: list[str] = []
    for key in _HISTORY_DETAIL_KEYS:
        value = body.get(key)
        if value is None or value == "":
            continue
        if key == "version":
            parts.append(f"v{value}")
        elif key == "revision":
            parts.append(f"rev. {value}")
        elif key == "steps":
            parts.append(f"{value} steps")
        elif key == "from_rev":
            parts.append(f"rev. {value} \u2192 {body.get('to_rev', '?')}")
        elif key == "to_rev":
            continue
        elif key in _SOURCE_LABELS:
            parts.append(str(value)[:120])
        else:
            parts.append(str(value)[:40])
    return " \u00b7 ".join(parts)


@router.get("/{process_id}/history", response_model=list[ProcessHistoryItem])
async def get_process_history(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    limit: Annotated[int, Query(ge=1, le=300)] = 150,
) -> list[ProcessHistoryItem]:
    """Unified timeline of a process (and, for a To-Be, its source As-Is) from audit events."""
    process = await db.get(BusinessProcess, process_id)
    if process is None or (
        principal.company_id is not None and process.client_id != principal.company_id
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    scope_of: dict[str, str] = {str(process.id): "this"}
    if process.source_process_id is not None:
        scope_of[str(process.source_process_id)] = "as_is"
    scope_uuids = [uuid.UUID(pid) for pid in scope_of]

    doc_scope: dict[str, str] = {}
    for proc_id, doc_id in (
        await db.execute(
            select(ProcessEvidence.process_id, ProcessEvidence.document_id).where(
                ProcessEvidence.process_id.in_(scope_uuids)
            )
        )
    ).all():
        doc_scope.setdefault(str(doc_id), scope_of[str(proc_id)])

    # Show documents by the name the evidence list uses (audit payloads keep a redacted copy).
    filenames: dict[str, str] = {}
    if doc_scope:
        for doc_id, filename in (
            await db.execute(
                select(DiscoveryDocument.id, DiscoveryDocument.filename).where(
                    DiscoveryDocument.id.in_([uuid.UUID(d) for d in doc_scope])
                )
            )
        ).all():
            filenames[str(doc_id)] = filename

    process_events = (
        await db.execute(
            select(AuditEvent)
            .where(
                AuditEvent.entity_type.in_(
                    ("business_process", "process_sop", "process_comparison")
                ),
                AuditEvent.entity_id.in_(list(scope_of)),
            )
            .order_by(desc(AuditEvent.created_at))
            .limit(limit)
        )
    ).scalars().all()
    doc_events = (
        (
            await db.execute(
                select(AuditEvent)
                .where(
                    AuditEvent.entity_type == "discovery_document",
                    AuditEvent.entity_id.in_(list(doc_scope)),
                )
                .order_by(desc(AuditEvent.created_at))
                .limit(limit)
            )
        ).scalars().all()
        if doc_scope
        else []
    )
    distribution_events = [
        event
        for event in (
            await db.execute(
                select(AuditEvent)
                .where(
                    AuditEvent.entity_type == "sop_distribution",
                    AuditEvent.workspace_id == process.client_id,
                )
                .order_by(desc(AuditEvent.created_at))
                .limit(500)
            )
        ).scalars().all()
        if str((event.payload or {}).get("process_id")) in scope_of
    ]

    items: list[ProcessHistoryItem] = []
    for event in [*process_events, *doc_events, *distribution_events]:
        if event.entity_type == "discovery_document":
            scope = doc_scope.get(event.entity_id, "this")
        elif event.entity_type == "sop_distribution":
            scope = scope_of.get(str((event.payload or {}).get("process_id")), "this")
        else:
            scope = scope_of.get(event.entity_id, "this")
        items.append(
            ProcessHistoryItem(
                id=event.id,
                at=event.created_at,
                entity_type=event.entity_type,
                action=event.action,
                actor=event.actor,
                scope=scope,
                detail=(
                    filenames.get(event.entity_id, "")[:120]
                    if event.entity_type == "discovery_document"
                    else _history_detail(event.payload)
                ),
            )
        )
    items.sort(key=lambda item: item.at, reverse=True)
    return items[:limit]


@router.get("/{process_id}", response_model=ProcessResponse)
async def get_process(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
) -> ProcessResponse:
    row = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    approvals = await _load_to_be_approvals(db, [row])
    rollouts = await _load_rollouts(db, [row])
    return _to_process(row, approvals.get(row.id)).model_copy(update=rollouts.get(row.id, {}))


@router.get("/{process_id}/evidence", response_model=list[ProcessEvidenceResponse])
async def list_process_evidence(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> list[ProcessEvidenceResponse]:
    process = await db.get(BusinessProcess, process_id)
    if process is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    entries = await db.execute(
        select(ProcessEvidence, DiscoveryDocument)
        .join(DiscoveryDocument, DiscoveryDocument.id == ProcessEvidence.document_id)
        .where(
            ProcessEvidence.process_id == process_id,
            ProcessEvidence.client_id == process.client_id,
            DiscoveryDocument.client_id == process.client_id,
        )
        .order_by(desc(ProcessEvidence.linked_at))
    )
    return [
        ProcessEvidenceResponse(
            document_id=document.id,
            filename=document.filename,
            source_type=document.source_type,
            linked_at=link.linked_at,
        )
        for link, document in entries
    ]


@router.put("/{process_id}/evidence/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def link_process_evidence(
    process_id: uuid.UUID,
    document_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> None:
    process = await db.get(BusinessProcess, process_id)
    if process is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    await _evidence_document(db, document_id, process.client_id)
    key = (process_id, document_id)
    if await db.get(ProcessEvidence, key) is not None:
        return
    db.add(
        ProcessEvidence(process_id=process_id, document_id=document_id, client_id=process.client_id)
    )
    db.add(
        AuditEvent(
            workspace_id=process.client_id,
            entity_type="business_process",
            entity_id=str(process_id),
            action="evidence_linked",
            actor=principal.actor_name,
            payload={"client_id": str(process.client_id), "document_id": str(document_id)},
        )
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if await db.get(ProcessEvidence, key) is None:
            raise


@router.post("/{process_id}/as-is-draft", response_model=AsIsDraftResponse)
async def draft_as_is_from_evidence(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
    payload: AsIsDraftRequest | None = None,
) -> AsIsDraftResponse:
    """Synthesize an As-Is DRAFT from all linked evidence. Writes nothing (HITL apply)."""
    process = await db.get(BusinessProcess, process_id)
    if process is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    client = await db.get(Client, process.client_id)
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")
    try:
        res = await synthesize_as_is_from_evidence(
            db,
            process=process,
            client=client,
            use_llm=payload.use_llm if payload is not None else True,
            safe_gemini=safe_gemini,
            settings=settings,
            user_id=principal.user_id,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    draft = res.get("draft") or {}
    db.add(
        AuditEvent(
            workspace_id=process.client_id,
            entity_type="business_process",
            entity_id=str(process.id),
            action=AS_IS_DRAFT_ACTION,
            actor=principal.actor_name,
            payload={
                "mode": str(res.get("mode") or ""),
                "steps": len(draft.get("graph_nodes") or []),
                "sources": len(res.get("source_documents") or []),
            },
        )
    )
    await db.commit()
    return AsIsDraftResponse(**res)


@router.patch("/{process_id}", response_model=ProcessResponse)
async def update_process(
    process_id: uuid.UUID,
    payload: ProcessUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ProcessResponse:
    row = (
        await db.execute(
            select(BusinessProcess).where(BusinessProcess.id == process_id).with_for_update()
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    updates = payload.model_dump(exclude_unset=True)
    change_source = updates.pop("graph_change_source", None) or "manual"
    if row.status == "to_be_designed" and ({"graph_nodes", "graph_edges"} & updates.keys()):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "To-Be graphs are revisioned: use PUT /api/v1/processes/{id}/graph "
                "with expected_revision and change_note."
            ),
        )
    previous_status = row.status
    previous_graph = {"nodes": list(row.graph_nodes or []), "edges": list(row.graph_edges or [])}
    for field_name, val in updates.items():
        setattr(row, field_name, val.strip() if isinstance(val, str) else val)
    if row.status != previous_status:
        if row.status in _ANALYSIS_STAGES and row.analysis_requested_at is None:
            row.analysis_requested_at = utc_now()
        elif row.status not in _ANALYSIS_STAGES:
            row.analysis_requested_at = None

    row.last_analysis = carry_lineage(
        row.last_analysis,
        analyze_process_graph(
            nodes=list(row.graph_nodes or []),
            edges=list(row.graph_edges or []),
            volume_per_month=row.volume_per_month,
            fallback_process_time_min=row.avg_process_time_min,
            fallback_wait_time_min=row.avg_wait_time_min,
            hourly_rate=row.hourly_rate,
        ),
    )
    new_graph = {"nodes": list(row.graph_nodes or []), "edges": list(row.graph_edges or [])}
    if new_graph != previous_graph:
        # Each change of the current (As-Is) map is a new version; the replaced map is kept in the
        # append-only audit trail so earlier versions stay viewable.
        from_rev = int(row.graph_revision or 1)
        row.graph_revision = from_rev + 1
        db.add(
            AuditEvent(
                workspace_id=row.client_id,
                entity_type="business_process",
                entity_id=str(row.id),
                action=AS_IS_REVISION_ACTION,
                actor=principal.actor_name,
                payload={
                    "from_rev": from_rev,
                    "to_rev": from_rev + 1,
                    "source": change_source,
                    "previous_graph": previous_graph,
                },
            )
        )
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action="updated",
            actor=principal.actor_name,
            payload={
                "fields": sorted(updates),
                "name": row.name,
                "analysis_registered": row.status != previous_status
                and row.analysis_requested_at is not None,
            },
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_process(row)


@router.post("/{process_id}/analysis-request", status_code=status.HTTP_204_NO_CONTENT)
async def register_process_for_analysis(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=False))
    ],
) -> None:
    row = await db.scalar(
        select(BusinessProcess).where(BusinessProcess.id == process_id).with_for_update()
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
    if row.status not in _ANALYSIS_STAGES:
        raise HTTPException(status.HTTP_409_CONFLICT, "Select an As-Is process for analysis.")
    if row.analysis_requested_at is not None:
        return
    row.analysis_requested_at = utc_now()
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action="analysis_registered",
            actor=principal.actor_name,
            payload={"name": row.name},
        )
    )
    await db.commit()


@router.delete("/{process_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_process(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("admin", allow_webhook=False))],
) -> None:
    row = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action="deleted",
            actor=principal.actor_name,
            payload={"name": row.name},
        )
    )
    await db.delete(row)
    await db.commit()


@router.post("/{process_id}/analyze", response_model=ProcessAnalysisResponse)
async def analyze_process(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ProcessAnalysisResponse:
    """Run deterministic server-side NetworkX DAG, Blast Radius, SPOF, and VSM analysis."""
    row = (
        await db.execute(
            select(BusinessProcess).where(BusinessProcess.id == process_id).with_for_update()
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    analysis = analyze_process_graph(
        nodes=list(row.graph_nodes or []),
        edges=list(row.graph_edges or []),
        volume_per_month=row.volume_per_month,
        fallback_process_time_min=row.avg_process_time_min,
        fallback_wait_time_min=row.avg_wait_time_min,
        hourly_rate=row.hourly_rate,
    )
    row.last_analysis = carry_lineage(row.last_analysis, analysis)
    row.analysis_requested_at = None
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action="analyzed_networkx",
            actor=principal.actor_name,
            payload={
                "is_dag": analysis["is_dag"],
                "spof_count": len(analysis["spof_nodes"]),
                "lead_time_min": analysis["vsm_summary"]["lead_time_min"],
            },
        )
    )
    await db.commit()
    return ProcessAnalysisResponse(process_id=row.id, **analysis)
