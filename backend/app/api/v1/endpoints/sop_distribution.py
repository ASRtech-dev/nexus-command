"""Controlled SOP distribution & team read-acknowledgment (WF-K1 -> CB-6 Adoption).

* Only approved, non-stale SOP versions can be distributed (fail-closed HTTP 409).
* Operational staff do not require a Nexus Command login: WF-K1 emails each recipient
  the controlled A4 SOP PDF and a personal single-use acknowledgment link (/sop-ack/<token>).
* Acknowledgments are strictly human-recorded (HITL). n8n can only report SMTP delivery status.
* Every distribution and acknowledgment recomputes deterministic adoption % and emits an
  `adoption_metric` telemetry event so Circuit Breaker CB-6 (Low Adoption) reflects live reality.
"""

from __future__ import annotations

import hashlib
import re
import secrets
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.api.v1.endpoints.automation import _verify_webhook_request
from app.api.v1.endpoints.process_documents import (
    _graph_nodes_at_revision,
    _load_process,
    _sop_document,
)
from app.api.v1.endpoints.reviews import _domain_allowed
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client, Contact
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import TelemetryEvent
from app.db.models.sop_distribution import SopDistribution
from app.db.session import get_db
from app.services.circuit_breakers import encode_webhook_body, sign_nexus_payload
from app.services.sop_pdf import compute_sop_hash, render_sop_pdf

router = APIRouter(tags=["sop-distribution"])
public_router = APIRouter(prefix="/sop-distributions", tags=["sop-distribution-public"])

SOP_DISTRIBUTE_WEBHOOK_PATH = "webhook/nexus-sop-distribute"
# Lifecycle: pending_dispatch -> dispatched | queued_local -> delivered | delivery_failed
# -> acknowledged. A row is committed (with its token and SOP version/hash) before n8n
# is called, and later results never move a row backwards.
PENDING_DISPATCH = "pending_dispatch"
_HANDOFF_STATES = (PENDING_DISPATCH, "dispatched", "queued_local")
_CALLBACK_FROM = {
    "delivered": (*_HANDOFF_STATES, "delivery_failed"),
    "delivery_failed": _HANDOFF_STATES,
}
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


# ---------- schemas ----------
class RecipientInput(BaseModel):
    contact_id: uuid.UUID | None = None
    name: str = Field(min_length=2, max_length=200)
    email: str = Field(min_length=5, max_length=320)
    role: str = Field(default="", max_length=150)


class SopDistributeRequest(BaseModel):
    sop_version: int | None = Field(default=None, ge=1)
    recipients: list[RecipientInput] = Field(min_length=1, max_length=50)
    note: str = Field(default="", max_length=1500)


class SopDistributionItem(BaseModel):
    id: uuid.UUID
    process_id: uuid.UUID
    sop_version: int
    sop_document_number: str
    sop_sha256: str
    recipient_name: str
    recipient_email: str
    recipient_role: str
    status: str
    delivery_detail: str
    acknowledged_at: datetime | None
    acknowledged_by_name: str
    acknowledgment_note: str
    dispatched_by: str
    created_at: datetime


class SopDistributionSummary(BaseModel):
    process_id: uuid.UUID
    total_sent: int
    eligible_count: int
    acknowledged_count: int
    pending_count: int
    adoption_pct: float | None
    distributions: list[SopDistributionItem]


class SopDeliveryCallback(BaseModel):
    distribution_id: uuid.UUID
    status: Literal["delivered", "failed"]
    detail: str = Field(default="", max_length=500)

    model_config = {"extra": "forbid"}


class PublicSopAckView(BaseModel):
    distribution_id: uuid.UUID
    document_number: str
    sop_version: int
    sop_sha256: str
    company: str
    process_name: str
    department: str
    recipient_name: str
    recipient_role: str
    sop_markdown: str
    approved_by: str | None
    approved_at: datetime | None
    status: str
    acknowledged_at: datetime | None
    acknowledged_by_name: str
    acknowledgment_note: str


class SopAcknowledgeRequest(BaseModel):
    typed_name: str = Field(min_length=2, max_length=200)
    confirm: Literal[True]
    note: str = Field(default="", max_length=1500)


# ---------- helpers ----------
def _now() -> datetime:
    return datetime.now(UTC)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _to_item(row: SopDistribution) -> SopDistributionItem:
    return SopDistributionItem(
        id=row.id,
        process_id=row.process_id,
        sop_version=row.sop_version,
        sop_document_number=row.sop_document_number,
        sop_sha256=row.sop_sha256,
        recipient_name=row.recipient_name,
        recipient_email=row.recipient_email,
        recipient_role=row.recipient_role,
        status=row.status,
        delivery_detail=row.delivery_detail,
        acknowledged_at=row.acknowledged_at,
        acknowledged_by_name=row.acknowledged_by_name,
        acknowledgment_note=row.acknowledgment_note,
        dispatched_by=row.dispatched_by,
        created_at=row.created_at,
    )


def current_eligible(rows: Sequence[SopDistribution]) -> list[SopDistribution]:
    """Deliverable rows of the latest distributed SOP version of each process.

    A declared reading of a superseded version does not count toward the current one.
    """
    eligible = [r for r in rows if r.status not in ("blocked", "cancelled")]
    latest: dict[uuid.UUID, int] = {}
    for r in eligible:
        latest[r.process_id] = max(latest.get(r.process_id, 0), int(r.sop_version))
    return [r for r in eligible if int(r.sop_version) == latest[r.process_id]]


def _summarize(process_id: uuid.UUID, rows: list[SopDistribution]) -> SopDistributionSummary:
    eligible = current_eligible(rows)
    acknowledged = [r for r in eligible if r.status == "acknowledged" or r.acknowledged_at]
    eligible_count = len(eligible)
    ack_count = len(acknowledged)
    adoption_pct = (
        round((ack_count / eligible_count) * 100.0, 1) if eligible_count > 0 else None
    )
    return SopDistributionSummary(
        process_id=process_id,
        total_sent=len(rows),
        eligible_count=eligible_count,
        acknowledged_count=ack_count,
        pending_count=max(0, eligible_count - ack_count),
        adoption_pct=adoption_pct,
        distributions=[_to_item(r) for r in rows],
    )


async def _emit_company_adoption_metric(
    db: AsyncSession,
    *,
    client_id: uuid.UUID,
    process_id: uuid.UUID,
    sop_version: int,
) -> float | None:
    """Recompute deterministic company-wide SOP adoption % and publish to CB-6 telemetry."""
    all_rows = (
        await db.scalars(
            select(SopDistribution).where(SopDistribution.client_id == client_id)
        )
    ).all()
    eligible = current_eligible(all_rows)
    if not eligible:
        return None
    ack_count = sum(1 for r in eligible if r.status == "acknowledged" or r.acknowledged_at)
    adoption_pct = round((ack_count / len(eligible)) * 100.0, 1)
    db.add(
        TelemetryEvent(
            id=uuid.uuid4(),
            client_id=client_id,
            workflow_id="WF-K1",
            source="nexus-backend",
            event_type="adoption_metric",
            status="ok",
            payload={
                "adoption_pct": adoption_pct,
                "acknowledged_count": ack_count,
                "eligible_count": len(eligible),
                "process_id": str(process_id),
                "sop_version": sop_version,
            },
        )
    )
    return adoption_pct


async def _post_sop_to_n8n(
    outbound: dict[str, str], settings: Settings
) -> tuple[bool, str]:
    secret = settings.nexus_webhook_secret.strip()
    if not secret or secret.startswith("CHANGE_ME_"):
        return False, "WF-K1 webhook signing is unavailable."
    raw = encode_webhook_body(outbound)
    headers = {
        "Content-Type": "application/json",
        "X-Nexus-Signature": f"sha256={sign_nexus_payload(raw, secret)}",
        "X-Nexus-Webhook-Secret": secret,
    }
    target = f"{settings.n8n_internal_url.rstrip('/')}/{SOP_DISTRIBUTE_WEBHOOK_PATH}"
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(target, content=raw, headers=headers)
        if 200 <= resp.status_code < 300:
            return True, f"Handed to n8n WF-K1 (HTTP {resp.status_code})."
        return (
            False,
            f"n8n WF-K1 returned HTTP {resp.status_code} (workflow may be inactive).",
        )
    except Exception as exc:  # noqa: BLE001
        return False, f"n8n unreachable ({type(exc).__name__})."


def _mint_ack_token(row: SopDistribution, settings: Settings) -> str:
    """Store only the token hash on the row; the plain token travels once, to n8n."""
    token = secrets.token_urlsafe(32)
    row.token_sha256 = _hash_token(token)
    row.token_expires_at = _now() + timedelta(days=settings.review_link_ttl_days)
    return token


async def _send_sop_email(
    row: SopDistribution,
    *,
    token: str,
    company_name: str,
    process_name: str,
    department: str,
    note: str,
    settings: Settings,
) -> tuple[bool, str, str]:
    ack_url = f"{settings.public_app_url.rstrip('/')}/sop-ack/{token}"
    outbound = {
        "distribution_id": str(row.id),
        "recipient_email": row.recipient_email,
        "recipient_name": row.recipient_name,
        "recipient_role": row.recipient_role,
        "company": company_name,
        "process_name": process_name,
        "department": department,
        "document_number": row.sop_document_number,
        "sop_version": str(row.sop_version),
        "sop_sha256_short": row.sop_sha256[:12],
        "note": note,
        "ack_url": ack_url,
    }
    forwarded, detail = await _post_sop_to_n8n(outbound, settings)
    return forwarded, detail, ack_url


async def _render_distribution_pdf(
    db: AsyncSession, row: SopDistribution
) -> tuple[bytes, str, str]:
    process = await db.get(BusinessProcess, row.process_id)
    if process is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
    document = await _sop_document(db, process)
    selected = next((v for v in document.versions if v.version == row.sop_version), None)
    if selected is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Distributed SOP version not found.")
    client = await db.get(Client, process.client_id)
    pdf_bytes, content_hash = render_sop_pdf(
        document_number=document.document_number,
        client_name=client.name if client else "Company",
        process_name=selected.process_name,
        department=selected.department,
        process_status=process.status,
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
    slug = (
        re.sub(r"[^a-zA-Z0-9_-]+", "-", selected.process_name.lower()).strip("-")[:48] or "process"
    )
    return pdf_bytes, content_hash, f"SOP-{slug}-v{selected.version}.pdf"


# ---------- authenticated endpoints ----------
@router.get(
    "/processes/{process_id}/sop/distributions",
    response_model=SopDistributionSummary,
)
async def list_sop_distributions(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> SopDistributionSummary:
    process = await _load_process(db, process_id)
    if principal.company_id is not None and process.client_id != principal.company_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
    rows = (
        await db.scalars(
            select(SopDistribution)
            .where(SopDistribution.process_id == process.id)
            .order_by(desc(SopDistribution.created_at))
        )
    ).all()
    return _summarize(process.id, list(rows))


@router.post(
    "/processes/{process_id}/sop/distribute",
    response_model=SopDistributionSummary,
    status_code=status.HTTP_201_CREATED,
)
async def distribute_approved_sop(
    process_id: uuid.UUID,
    payload: SopDistributeRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> SopDistributionSummary:
    """Distribute an approved, up-to-date SOP PDF via WF-K1 and start CB-6 adoption tracking."""
    process = await _load_process(db, process_id)
    if principal.company_id is not None and process.client_id != principal.company_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")

    document = await _sop_document(db, process)
    if not document.versions:
        raise HTTPException(status.HTTP_409_CONFLICT, "No SOP exists for this process yet.")
    selected = (
        next((v for v in document.versions if v.version == payload.sop_version), None)
        if payload.sop_version is not None
        else document.versions[0]
    )
    if selected is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Requested SOP version not found.")
    if selected.approved_at is None or selected.stale:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Only an approved, up-to-date SOP version can be distributed to teams.",
        )

    client = await db.get(Client, process.client_id)
    company_name = client.name if client else "Company"
    sop_sha256 = compute_sop_hash(
        document_number=document.document_number,
        version=selected.version,
        process_name=selected.process_name,
        department=selected.department,
        process_revision=selected.process_revision,
        markdown=selected.markdown,
        approved_by=selected.approved_by,
    )

    # 1. Validate the whole batch before anything is stored or handed to n8n.
    seen_emails: set[str] = set()
    accepted: list[tuple[RecipientInput, str, uuid.UUID | None]] = []
    for recipient in payload.recipients:
        clean_email = recipient.email.strip().lower()
        if not _EMAIL_RE.fullmatch(clean_email):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Invalid recipient email: {recipient.email}",
            )
        if clean_email in seen_emails:
            continue
        seen_emails.add(clean_email)
        contact_id = recipient.contact_id
        if contact_id is not None:
            contact = await db.get(Contact, contact_id)
            if contact is None or contact.client_id != process.client_id:
                contact_id = None
        accepted.append((recipient, clean_email, contact_id))

    # 2. Record every distribution with its token hash and SOP version/hash, then commit,
    #    so n8n can fetch the PDF (from another session) on its very first request.
    to_dispatch: list[tuple[SopDistribution, str]] = []
    for recipient, clean_email, contact_id in accepted:
        row = SopDistribution(
            id=uuid.uuid4(),
            client_id=process.client_id,
            process_id=process.id,
            contact_id=contact_id,
            sop_version=selected.version,
            sop_document_number=document.document_number,
            sop_sha256=sop_sha256,
            recipient_name=recipient.name.strip(),
            recipient_email=clean_email,
            recipient_role=recipient.role.strip(),
            dispatched_by=principal.actor_name,
        )
        if not _domain_allowed(clean_email, settings):
            row.status = "blocked"
            row.delivery_detail = (
                "Email domain is outside REVIEW_MAIL_ALLOWED_DOMAINS; delivery blocked."
            )
        else:
            row.status = PENDING_DISPATCH
            row.delivery_detail = "Recorded; awaiting hand-off to n8n WF-K1."
            to_dispatch.append((row, _mint_ack_token(row, settings)))
        db.add(row)
        db.add(
            AuditEvent(
                workspace_id=process.client_id,
                entity_type="sop_distribution",
                entity_id=str(row.id),
                action="sop_blocked" if row.status == "blocked" else "sop_recorded",
                actor=principal.actor_name,
                payload={
                    "process_id": str(process.id),
                    "sop_version": selected.version,
                    "sop_sha256": sop_sha256,
                    "recipient_email": clean_email,
                },
            )
        )

    await db.flush()
    await _emit_company_adoption_metric(
        db,
        client_id=process.client_id,
        process_id=process.id,
        sop_version=selected.version,
    )
    await db.commit()

    # 3. Hand each committed distribution to n8n. The hand-off result only replaces
    #    pending_dispatch: a delivery callback or acknowledgment that arrived first wins.
    for row, token in to_dispatch:
        forwarded, detail, _url = await _send_sop_email(
            row,
            token=token,
            company_name=company_name,
            process_name=selected.process_name,
            department=selected.department,
            note=payload.note.strip(),
            settings=settings,
        )
        handoff = "dispatched" if forwarded else "queued_local"
        # Company sessions refuse bulk UPDATEs, so re-read the row under a row lock
        # (PostgreSQL) and write only if nothing newer has been recorded meanwhile.
        current = (
            await db.scalars(
                select(SopDistribution)
                .where(SopDistribution.id == row.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).one()
        if current.status == PENDING_DISPATCH:
            current.status = handoff
            current.delivery_detail = detail
        db.add(
            AuditEvent(
                workspace_id=process.client_id,
                entity_type="sop_distribution",
                entity_id=str(row.id),
                action=f"sop_{handoff}",
                actor=principal.actor_name,
                payload={"detail": detail, "sop_version": selected.version},
            )
        )
        await db.commit()

    all_rows = (
        await db.scalars(
            select(SopDistribution)
            .where(SopDistribution.process_id == process.id)
            .order_by(desc(SopDistribution.created_at))
            .execution_options(populate_existing=True)
        )
    ).all()
    return _summarize(process.id, list(all_rows))


# ---------- WF-K1 signed webhook endpoints ----------
@public_router.get("/webhook/{distribution_id}/pdf")
async def webhook_fetch_sop_pdf(
    distribution_id: uuid.UUID,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    """WF-K1 fetches the controlled approved SOP PDF to attach to the rollout email."""
    raw = await request.body()
    _verify_webhook_request(raw, request, settings)
    row = await db.get(SopDistribution, distribution_id)
    if row is None or row.status in ("blocked", "cancelled"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "SOP distribution not active.")
    pdf_bytes, content_hash, filename = await _render_distribution_pdf(db, row)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-SOP-SHA256": content_hash,
        },
    )


@public_router.post("/webhook/delivery-callback")
async def webhook_sop_delivery_callback(
    payload: SopDeliveryCallback,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, object]:
    """WF-K1 reports SMTP delivery result. Never modifies acknowledgment state (HITL)."""
    raw = await request.body()
    _verify_webhook_request(raw, request, settings)
    row = await db.get(SopDistribution, payload.distribution_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Distribution not found.")
    target = "delivered" if payload.status == "delivered" else "delivery_failed"
    # Conditional write: never regress acknowledged/blocked/cancelled, never let a late
    # failure overwrite a delivery, and never depend on what this session read earlier.
    result = await db.execute(
        update(SopDistribution)
        .where(
            SopDistribution.id == row.id,
            SopDistribution.status.in_(_CALLBACK_FROM[target]),
        )
        .values(status=target, delivery_detail=payload.detail)
        .execution_options(synchronize_session=False)
    )
    applied = result.rowcount == 1
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="sop_distribution",
            entity_id=str(row.id),
            action=f"delivery_{payload.status}",
            actor="n8n:wf-k1",
            payload={
                "detail": payload.detail,
                "sop_version": row.sop_version,
                "applied": applied,
            },
        )
    )
    await db.commit()
    await db.refresh(row)
    return {
        "distribution_id": str(row.id),
        "status": row.status,
        "recorded": True,
        "applied": applied,
    }


# ---------- Public employee acknowledgment endpoints (/sop-ack/:token) ----------
async def _load_by_token(db: AsyncSession, token: str) -> SopDistribution:
    token_hash = _hash_token(token)
    row = (
        await db.scalars(
            select(SopDistribution).where(SopDistribution.token_sha256 == token_hash)
        )
    ).first()
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "This SOP acknowledgment link is invalid, expired, or has already been confirmed.",
        )
    exp = _aware(row.token_expires_at)
    if exp is not None and exp < _now():
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "This SOP acknowledgment link has expired.",
        )
    return row


async def _public_view(db: AsyncSession, row: SopDistribution) -> PublicSopAckView:
    process = await db.get(BusinessProcess, row.process_id)
    if process is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
    client = await db.get(Client, row.client_id)
    document = await _sop_document(db, process)
    selected = next((v for v in document.versions if v.version == row.sop_version), None)
    if selected is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "SOP version not found.")
    return PublicSopAckView(
        distribution_id=row.id,
        document_number=row.sop_document_number,
        sop_version=row.sop_version,
        sop_sha256=row.sop_sha256,
        company=client.name if client else "Company",
        process_name=selected.process_name,
        department=selected.department,
        recipient_name=row.recipient_name,
        recipient_role=row.recipient_role,
        sop_markdown=selected.markdown,
        approved_by=selected.approved_by,
        approved_at=selected.approved_at,
        status=row.status,
        acknowledged_at=row.acknowledged_at,
        acknowledged_by_name=row.acknowledged_by_name,
        acknowledgment_note=row.acknowledgment_note,
    )


@public_router.get("/public/{token}", response_model=PublicSopAckView)
async def open_public_sop_ack(
    token: str,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PublicSopAckView:
    row = await _load_by_token(db, token)
    return await _public_view(db, row)


@public_router.get("/public/{token}/pdf")
async def download_public_sop_pdf(
    token: str,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    row = await _load_by_token(db, token)
    pdf_bytes, content_hash, filename = await _render_distribution_pdf(db, row)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "X-SOP-SHA256": content_hash,
        },
    )


@public_router.post("/public/{token}/acknowledge", response_model=PublicSopAckView)
async def acknowledge_public_sop(
    token: str,
    payload: SopAcknowledgeRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PublicSopAckView:
    """Employee confirms reading the approved SOP; consumes single-use token & updates CB-6.

    The token is consumed by one conditional UPDATE (first statement of the transaction):
    of two simultaneous confirmations only one matches the stored hash.
    """
    token_hash = _hash_token(token)
    now = _now()
    typed_name = payload.typed_name.strip()
    note = payload.note.strip()
    consumed = await db.execute(
        update(SopDistribution)
        .where(
            SopDistribution.token_sha256 == token_hash,
            SopDistribution.acknowledged_at.is_(None),
            SopDistribution.status.not_in(("blocked", "cancelled")),
        )
        .values(
            status="acknowledged",
            acknowledged_at=now,
            acknowledged_by_name=typed_name,
            acknowledgment_note=note,
            token_sha256=None,
        )
        .returning(SopDistribution.id)
        .execution_options(synchronize_session=False)
    )
    consumed_id = consumed.scalar_one_or_none()
    if consumed_id is None:
        await db.rollback()
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "This SOP acknowledgment link is invalid, expired, or has already been confirmed.",
        )
    row = (
        await db.scalars(
            select(SopDistribution)
            .where(SopDistribution.id == consumed_id)
            .execution_options(populate_existing=True)
        )
    ).one_or_none()
    exp = _aware(row.token_expires_at) if row is not None else None
    if row is None or (exp is not None and exp < now):
        await db.rollback()  # restores the token; an expired link stays unusable
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "This SOP acknowledgment link has expired.",
        )

    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="sop_distribution",
            entity_id=str(row.id),
            action="sop_acknowledged",
            actor=row.acknowledged_by_name,
            payload={
                "process_id": str(row.process_id),
                "sop_version": row.sop_version,
                "sop_sha256": row.sop_sha256,
                "recipient_email": row.recipient_email,
                "note": row.acknowledgment_note,
            },
        )
    )
    await db.flush()
    await _emit_company_adoption_metric(
        db,
        client_id=row.client_id,
        process_id=row.process_id,
        sop_version=row.sop_version,
    )
    await db.commit()
    return await _public_view(db, row)
