from __future__ import annotations

import asyncio
import hmac
import re
import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.api.v1.schemas.reports import (
    AuditEventResponse,
    CompensationReportCreate,
    DossierPreviewRequest,
    DossierPreviewResponse,
    DossierSealRequest,
    IntegrityVerificationResponse,
    SealedReportCreate,
    SealedReportResponse,
    ensure_snapshot_size,
)
from app.db.models.crm import Client
from app.db.models.immutable_report import AuditEvent, ImmutableExecReport
from app.db.session import get_db
from app.services.report_composer import DossierCompositionError, compose_process_dossier
from app.services.report_pdf import (
    RENDERER_VERSION,
    compute_report_hash,
    render_sealed_report_pdf,
    report_type_label,
)

router = APIRouter(prefix="/reports", tags=["reports"])


def _to_report(row: ImmutableExecReport) -> SealedReportResponse:
    return SealedReportResponse(
        id=row.id,
        client_id=row.client_id,
        program_id=row.program_id,
        title=row.title,
        report_type=row.report_type,
        content_markdown=row.content_markdown,
        opi_snapshot=dict(row.opi_snapshot or {}),
        snapshot_hash=row.snapshot_hash,
        previous_report_id=row.previous_report_id,
        adjustment_reason=row.adjustment_reason,
        created_by=row.created_by,
        created_at=row.created_at,
        report_type_label=report_type_label(row.report_type),
        pdf_renderer_version=RENDERER_VERSION,
    )


async def _seal_new_report(
    db: AsyncSession,
    principal: AuthPrincipal,
    *,
    client: Client,
    program_id: uuid.UUID | None,
    title: str,
    report_type: str,
    content_markdown: str,
    opi_snapshot: dict[str, Any],
    audit_extra: dict[str, Any] | None = None,
) -> ImmutableExecReport:
    """Shared SOP 04 sealing path: freeze client name, hash, insert row + audit event."""
    # Freeze client name inside snapshot BEFORE hashing so future renames never alter sealed PDFs
    frozen_snapshot = dict(opi_snapshot or {})
    frozen_snapshot.setdefault("_sealed_client_name", client.name)
    try:
        ensure_snapshot_size(frozen_snapshot)
        digest = compute_report_hash(
            client_id=str(client.id),
            title=title,
            report_type=report_type,
            content_markdown=content_markdown,
            opi_snapshot=frozen_snapshot,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    row = ImmutableExecReport(
        id=uuid.uuid4(),
        client_id=client.id,
        program_id=program_id,
        title=title,
        report_type=report_type,
        content_markdown=content_markdown,
        opi_snapshot=frozen_snapshot,
        snapshot_hash=digest,
        created_by=principal.actor_name,
    )
    db.add(row)
    db.add(
        AuditEvent(
            entity_type="immutable_exec_report",
            entity_id=str(row.id),
            action="sealed",
            actor=principal.actor_name,
            payload={"snapshot_hash": digest, "title": row.title, **(audit_extra or {})},
        )
    )
    await db.commit()
    await db.refresh(row)
    return row


@router.get("", response_model=list[SealedReportResponse])
async def list_sealed_reports(
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
    program_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[SealedReportResponse]:
    stmt = select(ImmutableExecReport).order_by(desc(ImmutableExecReport.created_at))
    if client_id is not None:
        stmt = stmt.where(ImmutableExecReport.client_id == client_id)
    if program_id is not None:
        stmt = stmt.where(ImmutableExecReport.program_id == program_id)
    rows = (await db.execute(stmt)).scalars().all()
    return [_to_report(r) for r in rows]


@router.post("", response_model=SealedReportResponse, status_code=status.HTTP_201_CREATED)
async def create_sealed_report(
    payload: SealedReportCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> SealedReportResponse:
    """Create a cryptographically sealed SOP 04 append-only Executive Report."""
    client = (
        await db.execute(select(Client).where(Client.id == payload.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    row = await _seal_new_report(
        db,
        principal,
        client=client,
        program_id=payload.program_id,
        title=payload.title.strip(),
        report_type=payload.report_type.strip(),
        content_markdown=payload.content_markdown,
        opi_snapshot=dict(payload.opi_snapshot or {}),
    )
    return _to_report(row)


async def _compose_dossier_or_http(
    db: AsyncSession, process_id: uuid.UUID, actor: str
) -> dict[str, Any]:
    try:
        return await compose_process_dossier(db, process_id, actor)
    except DossierCompositionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


def _dossier_digest(composed: dict[str, Any]) -> str:
    snapshot = dict(composed["opi_snapshot"])
    snapshot.setdefault("_sealed_client_name", composed["client_name"])
    return compute_report_hash(
        client_id=str(composed["client_id"]),
        title=composed["title"],
        report_type=composed["report_type"],
        content_markdown=composed["content_markdown"],
        opi_snapshot=snapshot,
    )


@router.post("/dossier/preview", response_model=DossierPreviewResponse)
async def preview_process_dossier(
    payload: DossierPreviewRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> DossierPreviewResponse:
    """Compose the Executive Process & ROI Dossier from deterministic results (no write)."""
    composed = await _compose_dossier_or_http(db, payload.process_id, principal.actor_name)
    try:
        ensure_snapshot_size(composed["opi_snapshot"])
        digest = _dossier_digest(composed)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    return DossierPreviewResponse(
        client_id=composed["client_id"],
        process_id=composed["process_id"],
        title=composed["title"],
        report_type=composed["report_type"],
        report_type_label=report_type_label(composed["report_type"]),
        content_markdown=composed["content_markdown"],
        opi_snapshot=composed["opi_snapshot"],
        preview_digest=digest,
    )


@router.post(
    "/dossier", response_model=SealedReportResponse, status_code=status.HTTP_201_CREATED
)
async def seal_process_dossier(
    payload: DossierSealRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> SealedReportResponse:
    """HITL-confirmed sealing of the composed dossier via the standard SOP 04 hash path."""
    if payload.confirm is not True:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit confirmation (confirm: true) is required to seal a dossier.",
        )
    composed = await _compose_dossier_or_http(db, payload.process_id, principal.actor_name)
    if payload.preview_digest is not None:
        try:
            current = _dossier_digest(composed)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
            ) from exc
        if not hmac.compare_digest(current, payload.preview_digest):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The analysis changed since the preview. Review the dossier again.",
            )
    client = (
        await db.execute(select(Client).where(Client.id == composed["client_id"]))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")
    row = await _seal_new_report(
        db,
        principal,
        client=client,
        program_id=composed["program_id"],
        title=composed["title"],
        report_type=composed["report_type"],
        content_markdown=composed["content_markdown"],
        opi_snapshot=composed["opi_snapshot"],
        audit_extra={"source": "process_dossier", "process_id": str(composed["process_id"])},
    )
    return _to_report(row)


@router.get("/audit-events", response_model=list[AuditEventResponse])
async def list_audit_events(
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[AuditEventResponse]:
    rows = (
        await db.execute(select(AuditEvent).order_by(desc(AuditEvent.created_at)).limit(limit))
    ).scalars().all()
    return [
        AuditEventResponse(
            id=r.id,
            entity_type=r.entity_type,
            entity_id=r.entity_id,
            action=r.action,
            actor=r.actor,
            payload=dict(r.payload or {}),
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post(
    "/{report_id}/compensate",
    response_model=SealedReportResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_compensation_report(
    report_id: uuid.UUID,
    payload: CompensationReportCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> SealedReportResponse:
    """SOP 04 append-only correction: links a new compensation record without altering original."""
    original = (
        await db.execute(select(ImmutableExecReport).where(ImmutableExecReport.id == report_id))
    ).scalar_one_or_none()
    if original is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Original report not found.",
        )

    new_title = (payload.title or f"[Compensation] {original.title}").strip()
    snapshot = (
        dict(payload.opi_snapshot)
        if payload.opi_snapshot is not None
        else dict(original.opi_snapshot or {})
    )
    orig_client_name = (original.opi_snapshot or {}).get("_sealed_client_name")
    if orig_client_name:
        snapshot.setdefault("_sealed_client_name", orig_client_name)
    reason = payload.adjustment_reason.strip()
    try:
        digest = compute_report_hash(
            client_id=str(original.client_id),
            title=new_title,
            report_type=original.report_type,
            content_markdown=payload.content_markdown,
            opi_snapshot=snapshot,
            previous_report_id=str(original.id),
            adjustment_reason=reason,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    row = ImmutableExecReport(
        id=uuid.uuid4(),
        client_id=original.client_id,
        program_id=original.program_id,
        title=new_title,
        report_type=original.report_type,
        content_markdown=payload.content_markdown,
        opi_snapshot=snapshot,
        snapshot_hash=digest,
        previous_report_id=original.id,
        adjustment_reason=reason,
        created_by=principal.actor_name,
    )
    db.add(row)
    db.add(
        AuditEvent(
            entity_type="immutable_exec_report",
            entity_id=str(row.id),
            action="compensation_sealed",
            actor=principal.actor_name,
            payload={
                "previous_report_id": str(original.id),
                "snapshot_hash": digest,
                "adjustment_reason": reason,
            },
        )
    )
    await db.commit()
    await db.refresh(row)
    return _to_report(row)


@router.get("/{report_id}/verify", response_model=IntegrityVerificationResponse)
async def verify_report_integrity(
    report_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> IntegrityVerificationResponse:
    """Recompute canonical SHA-256 hash using constant-time compare (SOP 04 NEX-11)."""
    row = (
        await db.execute(select(ImmutableExecReport).where(ImmutableExecReport.id == report_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found.")

    recomputed = compute_report_hash(
        client_id=str(row.client_id),
        title=row.title,
        report_type=row.report_type,
        content_markdown=row.content_markdown,
        opi_snapshot=dict(row.opi_snapshot or {}),
        previous_report_id=str(row.previous_report_id) if row.previous_report_id else None,
        adjustment_reason=row.adjustment_reason,
    )
    valid = hmac.compare_digest(recomputed, row.snapshot_hash)
    return IntegrityVerificationResponse(
        report_id=row.id,
        stored_hash=row.snapshot_hash,
        recomputed_hash=recomputed,
        integrity_valid=valid,
        tampering_detected=not valid,
    )


@router.get("/{report_id}/pdf")
async def download_sealed_report_pdf(
    report_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> Response:
    """Render and stream a forensic SHA-256-stamped executive PDF via WeasyPrint."""
    row = (
        await db.execute(select(ImmutableExecReport).where(ImmutableExecReport.id == report_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found.")

    frozen_name = (row.opi_snapshot or {}).get("_sealed_client_name")
    if isinstance(frozen_name, str) and frozen_name.strip():
        client_name = frozen_name.strip()
    else:
        client = (
            await db.execute(select(Client).where(Client.id == row.client_id))
        ).scalar_one_or_none()
        client_name = client.name if client else str(row.client_id)

    pdf_bytes = await asyncio.to_thread(
        render_sealed_report_pdf,
        title=row.title,
        client_name=client_name,
        report_type=row.report_type,
        content_markdown=row.content_markdown,
        snapshot_hash=row.snapshot_hash,
        created_by=row.created_by,
        created_at=row.created_at,
        previous_report_id=str(row.previous_report_id) if row.previous_report_id else None,
        adjustment_reason=row.adjustment_reason,
        opi_snapshot=dict(row.opi_snapshot or {}),
        report_id=str(row.id),
    )

    safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", row.title.lower()).strip("-")[:50] or "report"
    filename = f"nexus-sealed-{safe_slug}-{row.snapshot_hash[:8]}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Snapshot-SHA256": row.snapshot_hash,
        },
    )
