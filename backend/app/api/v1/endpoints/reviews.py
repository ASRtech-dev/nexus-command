"""Role-based review rounds for sealed reports (analyse -> modify -> validate -> accept).

* Consultants preview the routing, confirm the assignments and dispatch them.
* n8n WF-H1 emails each assignee the sealed PDF and a single-use decision link.
* Assignees record their own decision through that link (HITL). n8n can report delivery
  status but can never decide; sign-off is blocked if the sealed report changed.
* When a stage is complete, the next stage is dispatched automatically.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, get_safe_gemini_client, require_roles
from app.api.v1.endpoints.automation import _verify_webhook_request
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client, Contact
from app.db.models.immutable_report import AuditEvent, ImmutableExecReport
from app.db.models.review import REVIEW_TASKS, TASK_DECISIONS, TASK_SEQUENCE, ReviewAssignment
from app.db.session import get_db
from app.infrastructure.llm.gemini_client import GeminiGenerationRequest, SafeGeminiClient
from app.services.circuit_breakers import (
    encode_webhook_body,
    sign_nexus_payload,
    verify_nexus_signature,
)
from app.services.report_pdf import render_sealed_report_pdf
from app.services.review_routing import TASK_LABELS, route_contact, template_cover_message

router = APIRouter(prefix="/reviews", tags=["reviews"])
public_router = APIRouter(prefix="/reviews", tags=["reviews-public"])
logger = logging.getLogger(__name__)

TaskType = Literal["analyse", "modify", "validate", "accept"]
REVIEW_WEBHOOK_PATH = "webhook/nexus-review-dispatch"
_ACTIVE_STATUSES = ("dispatched", "delivered", "opened")
_REMINDER_WINDOW = timedelta(days=1)
_REMINDER_RETRY_DELAY = timedelta(days=1)


# ---------- schemas ----------
class RoutingPreviewRequest(BaseModel):
    report_id: uuid.UUID


class RoutedAssignment(BaseModel):
    contact_id: uuid.UUID
    full_name: str
    title: str
    email: str
    task_type: TaskType
    task_label: str
    sequence: int
    rule: str


class RoundAssignmentIn(BaseModel):
    contact_id: uuid.UUID
    task_type: TaskType


class RoundCreateRequest(BaseModel):
    report_id: uuid.UUID
    process_id: uuid.UUID | None = None
    due_in_days: int = Field(default=5, ge=1, le=60)
    assignments: list[RoundAssignmentIn] = Field(min_length=1, max_length=40)


class AssignmentResponse(BaseModel):
    id: uuid.UUID
    round_id: uuid.UUID
    report_id: uuid.UUID
    process_id: uuid.UUID | None
    contact_id: uuid.UUID
    contact_name: str
    contact_email: str
    task_type: str
    task_label: str
    sequence: int
    status: str
    delivery_detail: str
    decision: str | None
    decision_comment: str
    decided_by_name: str
    decided_at: datetime | None
    cover_message: str
    cover_source: str
    due_at: datetime | None
    created_at: datetime


class CoverUpdateRequest(BaseModel):
    cover_message: str = Field(min_length=10, max_length=4000)


class DispatchResult(BaseModel):
    dispatched: list[AssignmentResponse]
    waiting: list[AssignmentResponse]
    detail: str


class DeliveryCallback(BaseModel):
    assignment_id: uuid.UUID
    status: Literal["delivered", "failed"]
    detail: str = Field(default="", max_length=500)
    reminder_attempt: datetime | None = None

    model_config = {"extra": "forbid"}


class PublicReviewView(BaseModel):
    assignment_id: uuid.UUID
    task_type: str
    task_label: str
    allowed_decisions: list[str]
    recipient_name: str
    company: str
    report_title: str
    report_type: str
    snapshot_hash: str
    report_markdown: str
    cover_message: str
    status: str
    decision: str | None
    decided_at: datetime | None
    due_at: datetime | None


class DecisionRequest(BaseModel):
    decision: Literal["approved", "changes_requested", "rejected", "signed_off"]
    comment: str = Field(default="", max_length=4000)
    typed_name: str = Field(min_length=2, max_length=200)
    confirm: bool


# ---------- helpers ----------
def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _now() -> datetime:
    return datetime.now(UTC)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _to_response(row: ReviewAssignment, contact: Contact | None) -> AssignmentResponse:
    return AssignmentResponse(
        id=row.id,
        round_id=row.round_id,
        report_id=row.report_id,
        process_id=row.process_id,
        contact_id=row.contact_id,
        contact_name=contact.full_name if contact else "",
        contact_email=contact.email if contact else "",
        task_type=row.task_type,
        task_label=TASK_LABELS.get(row.task_type, row.task_type),
        sequence=row.sequence,
        status=row.status,
        delivery_detail=row.delivery_detail,
        decision=row.decision,
        decision_comment=row.decision_comment,
        decided_by_name=row.decided_by_name,
        decided_at=row.decided_at,
        cover_message=row.cover_message,
        cover_source=row.cover_source,
        due_at=row.due_at,
        created_at=row.created_at,
    )


def _audit(row: ReviewAssignment, action: str, actor: str, payload: dict[str, Any]) -> AuditEvent:
    return AuditEvent(
        workspace_id=row.client_id,
        entity_type="review_assignment",
        entity_id=str(row.id),
        action=action,
        actor=actor[:200],
        payload={
            "round_id": str(row.round_id),
            "task_type": row.task_type,
            "report_id": str(row.report_id),
            "process_id": str(row.process_id) if row.process_id else None,
            "due_at": row.due_at.isoformat() if row.due_at else None,
            **payload,
        },
    )


def _sealed_company(report: ImmutableExecReport, client: Client | None) -> str:
    frozen = (report.opi_snapshot or {}).get("_sealed_client_name")
    if isinstance(frozen, str) and frozen.strip():
        return frozen.strip()
    return client.name if client else ""


def _domain_allowed(email: str, settings: Settings) -> bool:
    domain = email.rsplit("@", 1)[-1].lower() if "@" in email else ""
    if not domain:
        return False
    return any(
        domain == allowed or domain.endswith(f".{allowed}")
        for allowed in settings.review_mail_allowed_domains
    )


def _prerequisites_met(row: ReviewAssignment, round_rows: list[ReviewAssignment]) -> bool:
    """analyse -> modify -> validate -> accept. Accept needs every validation approved."""
    # Blocked (domain) or superseded rows can never be decided, so they must not stall a round.
    earlier = [
        r for r in round_rows
        if r.sequence < row.sequence and r.status not in ("cancelled", "blocked", "superseded")
    ]
    if row.task_type == "accept":
        validations = [r for r in earlier if r.task_type == "validate"]
        return all(r.decision == "approved" for r in validations) and all(
            r.decision is not None for r in earlier
        )
    previous_stage = [r for r in earlier if r.sequence == max((x.sequence for x in earlier),
                                                              default=0)]
    return all(r.decision is not None for r in previous_stage)


def _review_email(
    row: ReviewAssignment,
    *,
    contact: Contact,
    report: ImmutableExecReport,
    company: str,
    decision_url: str,
) -> dict[str, str]:
    due = _aware(row.due_at)
    return {
        "assignment_id": str(row.id),
        "task_type": row.task_type,
        "task_label": TASK_LABELS[row.task_type],
        "recipient_email": contact.email,
        "recipient_name": contact.full_name,
        "company": company,
        "report_title": report.title,
        "snapshot_hash8": report.snapshot_hash[:8],
        "due_label": due.strftime("%d %b %Y") if due else "",
        "cover_message": row.cover_message,
        "decision_url": decision_url,
    }


async def _post_to_n8n(
    outbound: dict[str, str], settings: Settings
) -> tuple[bool, str]:
    secret = settings.nexus_webhook_secret.strip()
    if not secret or secret.startswith("CHANGE_ME_"):
        return False, "WF-H1 webhook signing is unavailable."
    raw = encode_webhook_body(outbound)
    headers = {
        "Content-Type": "application/json",
        "X-Nexus-Signature": f"sha256={sign_nexus_payload(raw, secret)}",
        "X-Nexus-Webhook-Secret": secret,
    }
    target = f"{settings.n8n_internal_url.rstrip('/')}/{REVIEW_WEBHOOK_PATH}"
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(target, content=raw, headers=headers)
        if 200 <= resp.status_code < 300:
            return True, f"Handed to n8n WF-H1 (HTTP {resp.status_code})."
        return (
            False,
            f"n8n WF-H1 returned HTTP {resp.status_code} (workflow may be inactive).",
        )
    except Exception as exc:  # noqa: BLE001 - delivery problems are reported, never raised
        return False, f"n8n unreachable ({type(exc).__name__})."


async def _send_to_n8n(
    row: ReviewAssignment,
    *,
    contact: Contact,
    report: ImmutableExecReport,
    company: str,
    settings: Settings,
) -> tuple[bool, str, str]:
    """Mint the original single-use link and hand the email to n8n WF-H1."""
    token = secrets.token_urlsafe(32)
    row.token_sha256 = _hash_token(token)
    row.token_expires_at = _now() + timedelta(days=settings.review_link_ttl_days)
    decision_url = f"{settings.public_app_url.rstrip('/')}/review/{token}"
    forwarded, detail = await _post_to_n8n(
        _review_email(row, contact=contact, report=report, company=company,
                      decision_url=decision_url),
        settings,
    )
    return forwarded, detail, decision_url


async def _dispatch_rows(
    db: AsyncSession,
    rows: list[ReviewAssignment],
    *,
    round_rows: list[ReviewAssignment],
    actor: str,
    settings: Settings,
) -> tuple[list[ReviewAssignment], list[ReviewAssignment], dict[uuid.UUID, Contact]]:
    dispatched: list[ReviewAssignment] = []
    waiting: list[ReviewAssignment] = []
    contacts: dict[uuid.UUID, Contact] = {}
    report_cache: dict[uuid.UUID, ImmutableExecReport] = {}
    for row in rows:
        contact = await db.get(Contact, row.contact_id)
        if contact is None:
            continue
        contacts[row.id] = contact
        if row.status not in ("draft", "queued_local", "delivery_failed"):
            continue
        if not _prerequisites_met(row, round_rows):
            waiting.append(row)
            continue
        if not _domain_allowed(contact.email, settings):
            row.status = "blocked"
            row.delivery_detail = "Recipient domain is not in REVIEW_MAIL_ALLOWED_DOMAINS."
            db.add(_audit(row, "dispatch_blocked_domain", actor, {}))
            continue
        report = report_cache.get(row.report_id) or await db.get(ImmutableExecReport,
                                                                  row.report_id)
        if report is None:
            continue
        report_cache[row.report_id] = report
        if report.snapshot_hash != row.report_snapshot_hash:
            row.status = "superseded"
            row.delivery_detail = "The sealed report changed after this round was created."
            db.add(_audit(row, "superseded", actor, {}))
            continue
        company = _sealed_company(report, await db.get(Client, row.client_id))
        forwarded, detail, _url = await _send_to_n8n(
            row, contact=contact, report=report, company=company, settings=settings
        )
        row.status = "dispatched" if forwarded else "queued_local"
        row.delivery_detail = detail
        db.add(_audit(row, row.status, actor, {"forwarded": forwarded}))
        dispatched.append(row)
    return dispatched, waiting, contacts


async def _round_rows(db: AsyncSession, round_id: uuid.UUID) -> list[ReviewAssignment]:
    result = await db.execute(
        select(ReviewAssignment)
        .where(ReviewAssignment.round_id == round_id)
        .order_by(ReviewAssignment.sequence, ReviewAssignment.created_at)
    )
    return list(result.scalars())


# ---------- consultant endpoints ----------
@router.post("/routing/preview", response_model=list[RoutedAssignment])
async def preview_routing(
    payload: RoutingPreviewRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> list[RoutedAssignment]:
    report = await db.get(ImmutableExecReport, payload.report_id)
    if report is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Report not found.")
    contacts = (
        await db.execute(
            select(Contact).where(Contact.client_id == report.client_id).order_by(Contact.full_name)
        )
    ).scalars()
    routed: list[RoutedAssignment] = []
    for contact in contacts:
        for task in route_contact(contact.title, contact.stakeholder_role):
            routed.append(
                RoutedAssignment(
                    contact_id=contact.id,
                    full_name=contact.full_name,
                    title=contact.title,
                    email=contact.email,
                    task_type=task.task_type,  # type: ignore[arg-type]
                    task_label=TASK_LABELS[task.task_type],
                    sequence=task.sequence,
                    rule=task.rule,
                )
            )
    return sorted(routed, key=lambda r: (r.sequence, r.full_name))


@router.post("/rounds", response_model=list[AssignmentResponse], status_code=201)
async def create_review_round(
    payload: RoundCreateRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> list[AssignmentResponse]:
    report = await db.get(ImmutableExecReport, payload.report_id)
    if report is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Report not found.")
    if payload.process_id is not None:
        process = await db.get(BusinessProcess, payload.process_id)
        if process is None or process.client_id != report.client_id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
    client = await db.get(Client, report.client_id)
    company = _sealed_company(report, client)
    round_id = uuid.uuid4()
    due_at = _now() + timedelta(days=payload.due_in_days)
    seen: set[tuple[uuid.UUID, str]] = set()
    rows: list[tuple[ReviewAssignment, Contact]] = []
    for item in payload.assignments:
        key = (item.contact_id, item.task_type)
        if key in seen:
            continue
        seen.add(key)
        contact = await db.get(Contact, item.contact_id)
        if contact is None or contact.client_id != report.client_id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Contact not found for this company.")
        row = ReviewAssignment(
            client_id=report.client_id,
            report_id=report.id,
            process_id=payload.process_id,
            contact_id=contact.id,
            round_id=round_id,
            task_type=item.task_type,
            sequence=TASK_SEQUENCE[item.task_type],
            status="draft",
            due_at=due_at,
            report_snapshot_hash=report.snapshot_hash,
            created_by=principal.actor_name[:200],
            cover_message=template_cover_message(
                task_type=item.task_type,
                recipient_name=contact.full_name,
                report_title=report.title,
                company=company,
                due_label=f" by {due_at.strftime('%d %b %Y')}",
            ),
            cover_source="template",
        )
        db.add(row)
        rows.append((row, contact))
    await db.flush()
    for row, _contact in rows:
        db.add(_audit(row, "created", principal.actor_name, {"report_id": str(report.id)}))
    await db.commit()
    return [_to_response(row, contact) for row, contact in rows]


@router.get("/assignments", response_model=list[AssignmentResponse])
async def list_assignments(
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    report_id: uuid.UUID | None = None,
) -> list[AssignmentResponse]:
    stmt = select(ReviewAssignment).order_by(
        ReviewAssignment.created_at.desc(), ReviewAssignment.sequence
    )
    if report_id is not None:
        stmt = stmt.where(ReviewAssignment.report_id == report_id)
    rows = list((await db.execute(stmt.limit(200))).scalars())
    out = []
    for row in rows:
        out.append(_to_response(row, await db.get(Contact, row.contact_id)))
    return out


@router.post("/assignments/{assignment_id}/cover-draft", response_model=AssignmentResponse)
async def draft_cover_with_ai(
    assignment_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AssignmentResponse:
    """Gemini drafts a role-specific cover message; a person edits it before dispatch."""
    row = await db.get(ReviewAssignment, assignment_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found.")
    if row.status not in ("draft", "queued_local", "delivery_failed"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Only undelivered assignments can change.")
    contact = await db.get(Contact, row.contact_id)
    report = await db.get(ImmutableExecReport, row.report_id)
    client = await db.get(Client, row.client_id)
    if contact is None or report is None or client is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment data not found.")
    company = _sealed_company(report, client)
    contacts = (
        await db.execute(select(Contact).where(Contact.client_id == client.id))
    ).scalars().all()
    blocklist = tuple(
        dict.fromkeys(
            [client.name, *(c.full_name for c in contacts), *(c.email for c in contacts if c.email)]
        )
    )
    due = _aware(row.due_at)
    prompt = (
        f"Write a short, warm and professional email body (max 140 words, plain text, no "
        f"markdown, no subject line) to {contact.full_name} ({contact.title}) at {company}.\n"
        f"Their task on this report is: {TASK_LABELS[row.task_type]}.\n"
        f"Report: {report.title}.\n"
        f"Deadline: {due.strftime('%d %B %Y') if due else 'not set'}.\n"
        "Explain in 2-3 sentences what we need from them for THIS task only, mention that the "
        "sealed PDF is attached and that they record their decision through the secure link "
        "below the message. Never invent figures, percentages or amounts. Never promise that "
        "anything will be activated automatically.\n\n"
        f"Report excerpt for context:\n{report.content_markdown[:1800]}"
    )
    try:
        gen = await gemini.generate_text(
            db,
            GeminiGenerationRequest(
                prompt=prompt,
                system_instruction=(
                    "You draft review-request emails for a process-improvement consultancy. "
                    "Keep any [PLACEHOLDER] tags exactly as given."
                ),
                operation="review_cover_draft",
                client_blocklist=blocklist,
                rehydrate_response=True,
                persist_vault=False,
                scope_type="review_cover",
                scope_id=row.id,
                user_id=principal.user_id,
            ),
        )
        text = (gen.rehydrated_response or "").strip()
        if not text:
            raise ValueError("empty draft")
        row.cover_message = text[:4000]
        row.cover_source = "gemini_draft"
        db.add(_audit(row, "cover_drafted_ai", principal.actor_name,
                      {"llm_audit_log_id": str(gen.audit_log_id)}))
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001 - deterministic fallback keeps the flow usable
        logger.warning("Review cover draft fell back to template: %s", type(exc).__name__)
        row.cover_message = template_cover_message(
            task_type=row.task_type,
            recipient_name=contact.full_name,
            report_title=report.title,
            company=company,
            due_label=f" by {due.strftime('%d %b %Y')}" if due else "",
        )
        row.cover_source = "template"
        row.delivery_detail = f"AI draft unavailable ({type(exc).__name__}); template used."
    await db.commit()
    return _to_response(row, contact)


@router.patch("/assignments/{assignment_id}", response_model=AssignmentResponse)
async def update_cover_message(
    assignment_id: uuid.UUID,
    payload: CoverUpdateRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> AssignmentResponse:
    row = await db.get(ReviewAssignment, assignment_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found.")
    if row.status not in ("draft", "queued_local", "delivery_failed"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Only undelivered assignments can change.")
    row.cover_message = payload.cover_message.strip()
    row.cover_source = "human_reviewed"
    db.add(_audit(row, "cover_edited", principal.actor_name, {}))
    await db.commit()
    return _to_response(row, await db.get(Contact, row.contact_id))


@router.post("/rounds/{round_id}/dispatch", response_model=DispatchResult)
async def dispatch_round(
    round_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> DispatchResult:
    """Send every assignment whose earlier stage is complete; later stages follow automatically."""
    rows = await _round_rows(db, round_id)
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Review round not found.")
    dispatched, waiting, contacts = await _dispatch_rows(
        db, rows, round_rows=rows, actor=principal.actor_name, settings=settings
    )
    await db.commit()
    forwarded = sum(1 for r in dispatched if r.status == "dispatched")
    detail = (
        f"{forwarded} of {len(dispatched)} emails handed to n8n WF-H1; "
        f"{len(waiting)} waiting for an earlier stage."
    )
    return DispatchResult(
        dispatched=[_to_response(r, contacts.get(r.id)) for r in dispatched],
        waiting=[_to_response(r, contacts.get(r.id)) for r in waiting],
        detail=detail,
    )


# ---------- n8n (webhook-authenticated) endpoints ----------
@public_router.post("/webhook/reminders")
async def run_review_reminders(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, int]:
    """Claim due, undecided reviews and send one reminder per successful delivery."""
    secret = settings.nexus_webhook_secret.strip()
    signature = request.headers.get("X-Nexus-Signature", "")
    if not secret or secret.startswith("CHANGE_ME_") or not verify_nexus_signature(
        await request.body(), signature, secret
    ):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "A signed reminder request is required.")
    now = _now()
    rows = (await db.scalars(
        select(ReviewAssignment)
        .join(Contact, Contact.id == ReviewAssignment.contact_id)
        .join(Client, Client.id == ReviewAssignment.client_id)
        .join(ImmutableExecReport, ImmutableExecReport.id == ReviewAssignment.report_id)
        .where(
            ReviewAssignment.status.in_(_ACTIVE_STATUSES),
            ReviewAssignment.decision.is_(None),
            ReviewAssignment.due_at <= now + _REMINDER_WINDOW,
            ReviewAssignment.reminder_delivered_at.is_(None),
            or_(
                ReviewAssignment.reminder_attempted_at.is_(None),
                ReviewAssignment.reminder_attempted_at <= now - _REMINDER_RETRY_DELAY,
            ),
            Client.lifecycle_stage != "churned",
            Contact.client_id == ReviewAssignment.client_id,
            ImmutableExecReport.snapshot_hash == ReviewAssignment.report_snapshot_hash,
        )
        .order_by(
            ReviewAssignment.reminder_attempted_at.asc().nulls_first(), ReviewAssignment.due_at
        )
        .limit(20)
        .with_for_update(of=ReviewAssignment, skip_locked=True)
    )).all()
    attempts: list[tuple[ReviewAssignment, dict[str, str]]] = []
    for row in rows:
        contact = await db.get(Contact, row.contact_id)
        report = await db.get(ImmutableExecReport, row.report_id)
        company = await db.get(Client, row.client_id)
        if contact is None or report is None or company is None:
            continue
        row.reminder_attempted_at = now
        if not _domain_allowed(contact.email, settings):
            db.add(_audit(row, "reminder_blocked_domain", "n8n WF-H1", {}))
            continue

        token = secrets.token_urlsafe(32)
        row.reminder_token_sha256 = _hash_token(token)
        row.reminder_expires_at = now + timedelta(days=settings.review_link_ttl_days)
        email = _review_email(
            row, contact=contact, report=report, company=_sealed_company(report, company),
            decision_url=f"{settings.public_app_url.rstrip('/')}/review/{token}",
        )
        email["reminder_attempt"] = now.isoformat()
        email["cover_message"] = (
            f"Hello {contact.full_name},\n\n"
            f"Your {TASK_LABELS[row.task_type].lower()} review of this sealed report "
            "is still pending. Please use the link to record your decision."
        )
        attempts.append((row, email))
        db.add(_audit(row, "reminder_requested", "n8n WF-H1", {}))

    # Commit the attempts and replacement reminder links before n8n fetches the PDF.
    # The original email link is still valid until the assignment is decided or it expires.
    await db.commit()
    outcomes = await asyncio.gather(*(_post_to_n8n(email, settings) for _, email in attempts))
    for (row, _), (forwarded, detail) in zip(attempts, outcomes, strict=True):
        if not forwarded:
            db.add(_audit(row, "reminder_delivery_failed", "n8n WF-H1", {"detail": detail}))
    await db.commit()
    return {"requested": len(attempts), "forwarded": sum(ok for ok, _ in outcomes)}


@public_router.get("/webhook/assignments/{assignment_id}/pdf")
async def assignment_pdf_for_n8n(
    assignment_id: uuid.UUID,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    _verify_webhook_request(b"", request, settings)
    row = await db.get(ReviewAssignment, assignment_id)
    if row is None or row.status not in (*_ACTIVE_STATUSES, "queued_local"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No active assignment.")
    report = await db.get(ImmutableExecReport, row.report_id)
    if report is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Report not found.")
    company = _sealed_company(report, await db.get(Client, row.client_id))
    pdf = await asyncio.to_thread(
        render_sealed_report_pdf,
        title=report.title,
        client_name=company,
        report_type=report.report_type,
        content_markdown=report.content_markdown,
        snapshot_hash=report.snapshot_hash,
        created_by=report.created_by,
        created_at=report.created_at,
        previous_report_id=str(report.previous_report_id) if report.previous_report_id else None,
        adjustment_reason=report.adjustment_reason,
    )
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="nexus-report-'
                 f'{report.snapshot_hash[:8]}.pdf"'},
    )


@public_router.post("/webhook/delivery-callback")
async def review_delivery_callback(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, str]:
    raw = await request.body()
    _verify_webhook_request(raw, request, settings)
    try:
        payload = DeliveryCallback.model_validate_json(raw)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid callback.") from exc
    row = await db.get(ReviewAssignment, payload.assignment_id, with_for_update=True)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found.")
    if payload.reminder_attempt is not None:
        if _aware(payload.reminder_attempt) != _aware(row.reminder_attempted_at):
            return {"status": "ignored"}
        if row.reminder_delivered_at is not None:
            return {"status": "delivered"}
        if payload.status == "delivered":
            row.reminder_delivered_at = _now()
        action = (
            "reminder_delivered" if payload.status == "delivered" else "reminder_delivery_failed"
        )
        db.add(_audit(row, action, "n8n WF-H1", {"detail": payload.detail}))
        await db.commit()
        return {"status": payload.status}
    if row.status in ("dispatched", "queued_local"):
        row.status = "delivered" if payload.status == "delivered" else "delivery_failed"
    row.delivery_detail = (payload.detail or row.delivery_detail)[:500]
    db.add(_audit(row, f"delivery_{payload.status}", "n8n WF-H1", {}))
    await db.commit()
    return {"status": row.status}


# ---------- assignee (signed link) endpoints ----------
async def _row_for_token(
    db: AsyncSession, token: str, *, lock: bool = False
) -> ReviewAssignment:
    if len(token) < 20 or len(token) > 100:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Review link not found.")
    digest = _hash_token(token)
    stmt = select(ReviewAssignment).where(
        or_(
            ReviewAssignment.token_sha256 == digest,
            ReviewAssignment.reminder_token_sha256 == digest,
        )
    )
    if lock:
        stmt = stmt.with_for_update()
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Review link not found.")
    expires = _aware(
        row.reminder_expires_at if row.reminder_token_sha256 == digest else row.token_expires_at
    )
    if expires is not None and expires < _now():
        raise HTTPException(status.HTTP_410_GONE, "This review link has expired.")
    return row


@public_router.get("/public/{token}", response_model=PublicReviewView)
async def open_review_link(
    token: str,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> PublicReviewView:
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store"
    row = await _row_for_token(db, token, lock=True)
    report = await db.get(ImmutableExecReport, row.report_id)
    contact = await db.get(Contact, row.contact_id)
    if report is None or contact is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Review link not found.")
    if row.status in ("dispatched", "delivered", "queued_local"):
        row.status = "opened"
        db.add(_audit(row, "opened", contact.full_name, {}))
        await db.commit()
    return PublicReviewView(
        assignment_id=row.id,
        task_type=row.task_type,
        task_label=TASK_LABELS[row.task_type],
        allowed_decisions=list(TASK_DECISIONS[row.task_type]),
        recipient_name=contact.full_name,
        company=_sealed_company(report, await db.get(Client, row.client_id)),
        report_title=report.title,
        report_type=report.report_type,
        snapshot_hash=report.snapshot_hash,
        report_markdown=report.content_markdown,
        cover_message=row.cover_message,
        status=row.status,
        decision=row.decision,
        decided_at=row.decided_at,
        due_at=row.due_at,
    )


@public_router.get("/public/{token}/pdf")
async def review_link_pdf(
    token: str,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    row = await _row_for_token(db, token)
    report = await db.get(ImmutableExecReport, row.report_id)
    if report is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Report not found.")
    company = _sealed_company(report, await db.get(Client, row.client_id))
    pdf = await asyncio.to_thread(
        render_sealed_report_pdf,
        title=report.title,
        client_name=company,
        report_type=report.report_type,
        content_markdown=report.content_markdown,
        snapshot_hash=report.snapshot_hash,
        created_by=report.created_by,
        created_at=report.created_at,
        previous_report_id=str(report.previous_report_id) if report.previous_report_id else None,
        adjustment_reason=report.adjustment_reason,
    )
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": (
                f'inline; filename="nexus-report-{report.snapshot_hash[:8]}.pdf"'
            ),
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
        },
    )


@public_router.post("/public/{token}/decision", response_model=PublicReviewView)
async def record_decision(
    token: str,
    payload: DecisionRequest,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PublicReviewView:
    """The assignee's own decision (HITL). Single use; sign-off checks the sealed hash."""
    if not payload.confirm:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Explicit confirmation needed.")
    row = await _row_for_token(db, token, lock=True)
    if row.decision is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "A decision was already recorded.")
    if row.status not in (*_ACTIVE_STATUSES, "queued_local"):
        raise HTTPException(status.HTTP_409_CONFLICT, "This review is not open.")
    if payload.decision not in TASK_DECISIONS[row.task_type]:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"'{payload.decision}' is not a valid decision for {TASK_LABELS[row.task_type]}.",
        )
    report = await db.get(ImmutableExecReport, row.report_id)
    if report is None or report.snapshot_hash != row.report_snapshot_hash:
        row.status = "superseded"
        db.add(_audit(row, "superseded", payload.typed_name, {}))
        await db.commit()
        raise HTTPException(
            status.HTTP_409_CONFLICT, "The sealed report changed; ask for a new link."
        )
    if row.task_type == "accept":
        round_rows = await _round_rows(db, row.round_id)
        if not _prerequisites_met(row, round_rows):
            raise HTTPException(status.HTTP_409_CONFLICT, "Validation is not complete yet.")
    row.decision = payload.decision
    row.decision_comment = payload.comment.strip()
    row.decided_by_name = payload.typed_name.strip()
    row.decided_at = _now()
    row.status = "decided"
    row.token_sha256 = None  # single use
    row.reminder_token_sha256 = None
    db.add(
        _audit(
            row,
            f"decision_{payload.decision}",
            payload.typed_name,
            {"comment": payload.comment[:500], "report_hash": report.snapshot_hash},
        )
    )
    await db.flush()

    # Automation: when a stage is complete, dispatch the next stage of the round.
    round_rows = await _round_rows(db, row.round_id)
    pending_next = [r for r in round_rows if r.status in ("draft", "queued_local")]
    if pending_next:
        await _dispatch_rows(
            db, pending_next, round_rows=round_rows, actor="Nexus review automation",
            settings=settings,
        )
    await db.commit()

    response.headers["Referrer-Policy"] = "no-referrer"
    contact = await db.get(Contact, row.contact_id)
    return PublicReviewView(
        assignment_id=row.id,
        task_type=row.task_type,
        task_label=TASK_LABELS[row.task_type],
        allowed_decisions=list(TASK_DECISIONS[row.task_type]),
        recipient_name=contact.full_name if contact else "",
        company=_sealed_company(report, await db.get(Client, row.client_id)),
        report_title=report.title,
        report_type=report.report_type,
        snapshot_hash=report.snapshot_hash,
        report_markdown=report.content_markdown,
        cover_message=row.cover_message,
        status=row.status,
        decision=row.decision,
        decided_at=row.decided_at,
        due_at=row.due_at,
    )


__all__ = ["REVIEW_TASKS", "public_router", "router"]
