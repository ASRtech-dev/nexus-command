"""Consultant-authored process dossiers and version-controlled SOPs."""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, get_safe_gemini_client, require_roles
from app.db.models.crm import BusinessProcess, Client
from app.db.models.immutable_report import AuditEvent
from app.db.session import get_db
from app.infrastructure.llm import SafeGeminiClient
from app.services.process_documents import (
    COMPARISON,
    SOP,
    SOP_HEADINGS,
    DocumentConflict,
    document_events,
    draft_sop_markdown,
    generate_process_comparison,
    load_comparison_baseline,
    lock_document_process,
    process_signature,
)
from app.services.sop_pdf import render_sop_pdf

router = APIRouter(prefix="/processes/{process_id}", tags=["process-documents"])
ReadPrincipal = Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))]
WritePrincipal = Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))]
Db = Annotated[AsyncSession, Depends(get_db)]
Gemini = Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)]


class ComparisonDocument(BaseModel):
    markdown: str
    process_revision: int
    mode: Literal["gemini", "deterministic"]
    generated_at: datetime
    stale: bool


class SopVersion(BaseModel):
    version: int
    markdown: str
    process_name: str
    department: str
    process_revision: int
    date: datetime
    author: str
    change_note: str
    approved_at: datetime | None = None
    approved_by: str | None = None
    stale: bool


class SopDocument(BaseModel):
    document_number: str
    # "current": SOP of an As-Is process (today's practice); "target": SOP of a To-Be proposal.
    basis: Literal["current", "target"] = "current"
    versions: list[SopVersion]


class SopExpectedVersion(BaseModel):
    expected_version: int = Field(ge=0)


class SopEdit(SopExpectedVersion):
    model_config = ConfigDict(str_strip_whitespace=True)

    markdown: str = Field(min_length=30, max_length=20000)
    change_note: str = Field(min_length=3, max_length=500)


class SopApproval(SopExpectedVersion):
    confirm: Literal[True]


async def _load_process(db: AsyncSession, process_id: uuid.UUID) -> BusinessProcess:
    process = await db.get(BusinessProcess, process_id)
    if process is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
    return process


async def _lock_process(
    db: AsyncSession, process_id: uuid.UUID, client_id: uuid.UUID
) -> BusinessProcess:
    try:
        return await lock_document_process(db, process_id, client_id)
    except DocumentConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc


def _comparison_view(event: AuditEvent, signature: str | None) -> ComparisonDocument:
    payload = event.payload
    return ComparisonDocument(
        markdown=payload["markdown"],
        process_revision=payload["source_revision"],
        mode=payload["mode"],
        generated_at=event.created_at,
        stale=payload["source_signature"] != signature,
    )


@router.get("/comparison-dossier")
async def get_comparison_dossier(
    process_id: uuid.UUID, db: Db, _principal: ReadPrincipal
) -> ComparisonDocument | None:
    process = await _load_process(db, process_id)
    events = await document_events(db, process, COMPARISON)
    if not events:
        return None
    baseline = await load_comparison_baseline(db, process)
    return _comparison_view(
        events[0], process_signature(baseline, process) if baseline is not None else None
    )


@router.post("/comparison-dossier")
async def request_comparison_dossier(
    process_id: uuid.UUID, db: Db, principal: WritePrincipal, gemini: Gemini
) -> ComparisonDocument:
    process = await _load_process(db, process_id)
    baseline = await load_comparison_baseline(db, process)
    if baseline is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This To-Be has no linked As-Is baseline.")
    signature = process_signature(baseline, process)
    try:
        event = await generate_process_comparison(
            db, process, baseline, gemini, actor=principal.actor_name, user_id=principal.user_id
        )
    except DocumentConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    return _comparison_view(event, signature)


async def _sop_document(db: AsyncSession, process: BusinessProcess) -> SopDocument:
    events = await document_events(db, process, SOP)
    approvals = {
        event.payload["version"]: event for event in events if event.action == "sop_approved"
    }
    signature = process_signature(process)
    versions = []
    for event in events:
        if event.action == "sop_approved":
            continue
        payload = event.payload
        approval = approvals.get(payload["version"])
        versions.append(
            SopVersion(
                version=payload["version"],
                markdown=payload["markdown"],
                process_name=payload["process_name"],
                department=payload["department"],
                process_revision=payload["source_revision"],
                date=event.created_at,
                author=event.actor,
                change_note=payload["change_note"],
                approved_at=approval.created_at if approval else None,
                approved_by=approval.actor if approval else None,
                stale=payload["source_signature"] != signature,
            )
        )
    return SopDocument(
        document_number=f"SOP-{process.id}",
        basis="target" if _is_target(process) else "current",
        versions=sorted(versions, key=lambda version: version.version, reverse=True),
    )


def _check_version(document: SopDocument, expected: int) -> SopVersion | None:
    latest = document.versions[0] if document.versions else None
    if (latest.version if latest else 0) != expected:
        raise HTTPException(status.HTTP_409_CONFLICT, "The SOP version changed. Reload the SOP.")
    return latest


async def _append_sop_version(
    db: AsyncSession,
    process: BusinessProcess,
    principal: AuthPrincipal,
    *,
    version: int,
    markdown: str,
    note: str,
    llm_audit_id: str | None = None,
) -> SopDocument:
    db.add(
        AuditEvent(
            workspace_id=process.client_id,
            entity_type=SOP,
            entity_id=str(process.id),
            action="sop_generated" if llm_audit_id else "sop_revised",
            actor=principal.actor_name,
            payload={
                "version": version,
                "markdown": markdown,
                "change_note": note,
                "process_name": process.name,
                "department": process.department,
                "source_signature": process_signature(process),
                "source_revision": process.graph_revision or 1,
                "llm_audit_log_id": llm_audit_id,
            },
        )
    )
    await db.commit()
    return await _sop_document(db, process)


def _is_target(process: BusinessProcess) -> bool:
    return (
        process.status in ("to_be_designed", "automated")
        or process.source_process_id is not None
    )


@router.get("/sop")
async def get_sop(process_id: uuid.UUID, db: Db, _principal: ReadPrincipal) -> SopDocument:
    return await _sop_document(db, await _load_process(db, process_id))


async def _graph_nodes_at_revision(
    db: AsyncSession, process: BusinessProcess, revision: int
) -> list[dict[str, Any]]:
    """Nodes of the map revision an SOP version was written against.

    The current revision lives on the row; older ones are the ``previous_graph`` snapshot of the
    append-only ``to_be_graph_revised`` event that replaced them. Unknown revisions render no
    diagram rather than a diagram of a different revision.
    """
    if revision == int(process.graph_revision or 1):
        return list(process.graph_nodes or [])
    events = (
        await db.scalars(
            select(AuditEvent).where(
                AuditEvent.workspace_id == process.client_id,
                AuditEvent.entity_type == "business_process",
                AuditEvent.entity_id == str(process.id),
                AuditEvent.action.in_(("to_be_graph_revised", "as_is_graph_revised")),
            )
        )
    ).all()
    for event in events:
        body = event.payload or {}
        previous = body.get("previous_graph")
        if body.get("from_rev") == revision and isinstance(previous, dict):
            nodes = previous.get("nodes")
            return [n for n in nodes if isinstance(n, dict)] if isinstance(nodes, list) else []
    return []


@router.get("/sop/pdf")
async def download_sop_pdf(
    process_id: uuid.UUID,
    db: Db,
    principal: ReadPrincipal,
    version: Annotated[int | None, Query(ge=1)] = None,
    inline: bool = False,
) -> Response:
    """Render and stream a controlled ISO 9001 / EPA QA/G-6 SOP as a paginated A4 PDF."""
    process = await _load_process(db, process_id)
    if principal.company_id is not None and process.client_id != principal.company_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
    document = await _sop_document(db, process)
    if not document.versions:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No SOP draft exists for this process.")
    selected = (
        next((item for item in document.versions if item.version == version), None)
        if version is not None
        else document.versions[0]
    )
    if selected is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"SOP version {version} not found.")

    client = await db.get(Client, process.client_id)
    pdf_bytes, content_hash = render_sop_pdf(
        document_number=document.document_number,
        client_name=client.name if client else "Company",
        process_name=selected.process_name,
        department=selected.department,
        process_status="to_be_designed" if _is_target(process) else process.status,
        process_revision=selected.process_revision,
        version=selected.version,
        markdown=selected.markdown,
        date=selected.date,
        author=selected.author,
        approved_at=selected.approved_at,
        approved_by=selected.approved_by,
        stale=selected.stale,
        history=[item.model_dump() for item in document.versions],
        graph_nodes=await _graph_nodes_at_revision(db, process, selected.process_revision),
    )
    safe_slug = (
        re.sub(r"[^a-zA-Z0-9_-]+", "-", selected.process_name.lower()).strip("-")[:48] or "process"
    )
    filename = f"SOP-{safe_slug}-v{selected.version}.pdf"
    disposition = "inline" if inline else "attachment"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'{disposition}; filename="{filename}"',
            "X-SOP-SHA256": content_hash,
        },
    )


@router.post("/sop/generate")
async def generate_sop(
    process_id: uuid.UUID,
    body: SopExpectedVersion,
    db: Db,
    principal: WritePrincipal,
    gemini: Gemini,
) -> SopDocument:
    process = await _load_process(db, process_id)
    _check_version(await _sop_document(db, process), body.expected_version)
    if not process.graph_nodes:
        raise HTTPException(status.HTTP_409_CONFLICT, "Add process steps before generating an SOP.")
    signature, client_id = process_signature(process), process.client_id
    markdown, audit_id = await draft_sop_markdown(db, process, gemini, principal.user_id)
    process = await _lock_process(db, process_id, client_id)
    _check_version(await _sop_document(db, process), body.expected_version)
    if signature != process_signature(process):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "The process changed. Generate the SOP again."
        )
    return await _append_sop_version(
        db,
        process,
        principal,
        version=body.expected_version + 1,
        markdown=markdown,
        note="Gemini draft",
        llm_audit_id=audit_id,
    )


@router.put("/sop")
async def edit_sop(
    process_id: uuid.UUID, body: SopEdit, db: Db, principal: WritePrincipal
) -> SopDocument:
    candidate = await _load_process(db, process_id)
    process = await _lock_process(db, process_id, candidate.client_id)
    document = await _sop_document(db, process)
    latest = _check_version(document, body.expected_version)
    if latest is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Generate the initial SOP first.")
    if latest.markdown == body.markdown and not latest.stale:
        return document
    return await _append_sop_version(
        db,
        process,
        principal,
        version=latest.version + 1,
        markdown=body.markdown,
        note=body.change_note,
    )


@router.post("/sop/approve")
async def approve_sop(
    process_id: uuid.UUID, body: SopApproval, db: Db, principal: WritePrincipal
) -> SopDocument:
    candidate = await _load_process(db, process_id)
    process = await _lock_process(db, process_id, candidate.client_id)
    document = await _sop_document(db, process)
    latest = _check_version(document, body.expected_version)
    if latest is None or latest.stale:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Save an SOP version for the current process."
        )
    if latest.approved_at is not None:
        return document
    # Keep document control outside editable Markdown. Require the body sections before approval.
    blocks = re.split(r"(?m)^##[ \t]+([^\r\n]+)\r?\n", latest.markdown)[1:]
    sections = {
        heading.strip(): content.strip()
        for heading, content in zip(blocks[::2], blocks[1::2], strict=True)
    }
    if any(not sections.get(title) for title in SOP_HEADINGS.values()):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Fill in each required SOP section."
        )
    db.add(
        AuditEvent(
            workspace_id=process.client_id,
            entity_type=SOP,
            entity_id=str(process.id),
            action="sop_approved",
            actor=principal.actor_name,
            payload={"version": latest.version, "source_signature": process_signature(process)},
        )
    )
    await db.commit()
    return await _sop_document(db, process)
