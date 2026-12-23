"""Weekly & on-demand Executive Briefing (WF-J1).

* All financial, process-funnel, review, adoption (CB-6), and circuit-breaker metrics are
  computed strictly in deterministic Python — never by an LLM.
* Optional sponsor narrative passes exclusively through SafeGeminiClient with numeric
  placeholders verified by `sow_guard.find_unverified_numbers`; falls back automatically
  to deterministic prose if Gemini is unavailable, blocked (local_only), or emits raw numbers.
* n8n WF-J1 handles HTML formatting, optional latest sealed PDF attachment, SMTP delivery
  (Mailpit / corporate relay), and Monday 08:00 scheduling under fail-closed HMAC auth.
"""

from __future__ import annotations

import logging
import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, get_safe_gemini_client, require_roles
from app.api.v1.endpoints.automation import _verify_webhook_request
from app.api.v1.endpoints.reviews import _domain_allowed
from app.api.v1.endpoints.sop_distribution import current_eligible
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client, Contact
from app.db.models.immutable_report import AuditEvent, ImmutableExecReport
from app.db.models.intelligence import TelemetryEvent
from app.db.models.release_gate import ReleaseGate
from app.db.models.review import ReviewAssignment
from app.db.models.sop_distribution import SopDistribution
from app.db.session import get_db
from app.infrastructure.llm import GeminiGenerationRequest, SafeGeminiClient
from app.services.circuit_breakers import (
    encode_webhook_body,
    evaluate_seven_circuit_breakers,
    sign_nexus_payload,
)
from app.services.report_pdf import render_sealed_report_pdf
from app.services.roi_engine import PROJECTION_CAPTURE_RATE
from app.services.sow_guard import find_unverified_numbers
from app.services.to_be_revisions import (
    GRAPH_APPROVAL_ACTION,
    approval_matches_current_graph,
    conservative_projection,
    lineage_source_id,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/briefings", tags=["executive-briefings"])
public_router = APIRouter(prefix="/briefings", tags=["executive-briefings-webhook"])

BRIEFING_WEBHOOK_PATH = "webhook/nexus-executive-briefing"
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


# ---------- schemas ----------
class SuggestedSponsor(BaseModel):
    contact_id: uuid.UUID
    full_name: str
    title: str
    stakeholder_role: str
    email: str


class LatestReportRef(BaseModel):
    id: uuid.UUID
    title: str
    report_type: str
    snapshot_hash8: str
    created_at: datetime


class ExecutiveDigestMetrics(BaseModel):
    total_streams: int
    mapped_streams: int
    analysed_streams: int
    to_be_streams: int
    approved_streams: int
    automated_streams: int
    readiness_pct: int
    annual_savings_eur: float
    npv_3yr_eur: float
    avg_opi_p: float | None
    pending_reviews_count: int
    overdue_reviews_count: int
    sop_eligible_count: int
    sop_acknowledged_count: int
    sop_adoption_pct: float | None
    sealed_reports_count: int
    circuit_breakers_status: str
    active_breakers_count: int


class BriefingContext(BaseModel):
    """Explicit report / process revision / gate the briefing was opened from."""

    report_id: uuid.UUID | None = None
    process_id: uuid.UUID | None = None
    process_name: str | None = None
    graph_revision: int | None = None
    release_gate_id: uuid.UUID | None = None
    release_gate_name: str | None = None


class ExecutiveBriefingPreview(BaseModel):
    client_id: uuid.UUID
    company_name: str
    generated_at: datetime
    metrics: ExecutiveDigestMetrics
    # Savings and NPV are deterministic projections from the ROI model, not measured impact.
    savings_basis: Literal["projected_estimate"] = "projected_estimate"
    context: BriefingContext = Field(default_factory=BriefingContext)
    report_source: Literal["explicit", "latest", "none"] = "none"
    highlights: list[str]
    attention_items: list[str]
    deterministic_narrative: str
    latest_report: LatestReportRef | None
    suggested_sponsors: list[SuggestedSponsor]


class BriefingDispatchRequest(BaseModel):
    client_id: uuid.UUID | None = None
    recipient_email: str = Field(min_length=5, max_length=320)
    recipient_name: str = Field(min_length=2, max_length=200)
    include_ai_narrative: bool = True
    custom_note: str = Field(default="", max_length=1500)
    report_id: uuid.UUID | None = None
    process_id: uuid.UUID | None = None
    graph_revision: int | None = Field(default=None, ge=1)
    release_gate_id: uuid.UUID | None = None


DeliveryStatus = Literal["accepted_by_n8n", "accepted_by_smtp", "failed"]


class BriefingDispatchResponse(BaseModel):
    dispatch_id: str
    status: DeliveryStatus
    n8n_forwarded: bool
    narrative_source: Literal["gemini_numeric_locked", "deterministic"]
    narrative: str
    detail: str
    latest_report_id: uuid.UUID | None
    context: BriefingContext = Field(default_factory=BriefingContext)


class BriefingDispatchRecord(BaseModel):
    dispatch_id: str
    created_at: datetime
    mode: Literal["on_demand", "weekly"]
    recipient_email: str
    status: DeliveryStatus
    detail: str
    report_id: uuid.UUID | None
    context: BriefingContext


# ---------- deterministic digest engine ----------
def _now() -> datetime:
    return datetime.now(UTC)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _extract_opi_score(last_analysis: dict[str, Any] | None) -> float | None:
    if not isinstance(last_analysis, dict):
        return None
    opi = last_analysis.get("opi_p")
    if isinstance(opi, int | float):
        return float(opi)
    if isinstance(opi, dict):
        for key in ("score", "total_score"):
            val = opi.get(key)
            if isinstance(val, int | float):
                return float(val)
    return None


def _stage_rank(proc: BusinessProcess, *, is_approved: bool) -> int:
    has_map = bool(proc.graph_nodes)
    if proc.status == "automated":
        return 5
    if proc.status == "to_be_designed" and has_map:
        return 4 if is_approved else 3
    if _extract_opi_score(proc.last_analysis) is not None:
        return 2
    if has_map or proc.status == "analyzing":
        return 1
    return 0


def _fmt_eur(value: float) -> str:
    return f"EUR {value:,.0f}"


def _build_deterministic_narrative(
    company_name: str,
    metrics: ExecutiveDigestMetrics,
    highlights: list[str],
    attention_items: list[str],
) -> str:
    opi_part = (
        f" Average process maturity (OPI-P) stands at {metrics.avg_opi_p:.1f}/100."
        if metrics.avg_opi_p is not None
        else ""
    )
    adoption_part = (
        f" Controlled SOP read-acknowledgment stands at {metrics.sop_adoption_pct:.1f}% "
        f"({metrics.sop_acknowledged_count}/{metrics.sop_eligible_count} team members "
        "declared they read it)."
        if metrics.sop_adoption_pct is not None
        else " No controlled SOP rollout has been distributed yet."
    )
    p1 = (
        f"{company_name} currently tracks {metrics.total_streams} process improvement stream(s), "
        f"with {metrics.approved_streams} formally approved To-Be design(s) "
        f"({metrics.readiness_pct}% overall lifecycle readiness) and projected annual "
        f"savings of {_fmt_eur(metrics.annual_savings_eur)} (estimate; projected 3Y NPV "
        f"{_fmt_eur(metrics.npv_3yr_eur)}), not yet measured impact.{opi_part}"
    )
    p2 = (
        f"Governance status is {metrics.circuit_breakers_status.upper()} with "
        f"{metrics.active_breakers_count} active circuit breaker(s) and "
        f"{metrics.pending_reviews_count} pending human review(s) "
        f"({metrics.overdue_reviews_count} overdue).{adoption_part}"
    )
    extra = ""
    if attention_items:
        extra = f"\n\nPriority focus for leadership: {attention_items[0]}"
    elif highlights:
        extra = f"\n\nKey milestone: {highlights[0]}"
    return f"{p1}\n\n{p2}{extra}"


def _report_ref(report: ImmutableExecReport) -> LatestReportRef:
    return LatestReportRef(
        id=report.id,
        title=report.title,
        report_type=report.report_type,
        snapshot_hash8=report.snapshot_hash[:8],
        created_at=report.created_at,
    )


async def _build_company_digest(
    db: AsyncSession,
    client: Client,
    context: BriefingContext | None = None,
    explicit_report: ImmutableExecReport | None = None,
) -> ExecutiveBriefingPreview:
    now = _now()
    processes = list(
        (
            await db.scalars(
                select(BusinessProcess).where(BusinessProcess.client_id == client.id)
            )
        ).all()
    )
    proc_by_id = {p.id: p for p in processes}

    # Resolve real revision + graph SHA-256 approvals from append-only audit events
    approved_ids: set[uuid.UUID] = set()
    if proc_by_id:
        str_by_id = {str(p.id): p for p in processes}
        approval_events = (
            await db.scalars(
                select(AuditEvent)
                .where(
                    AuditEvent.workspace_id == client.id,
                    AuditEvent.entity_type == "business_process",
                    AuditEvent.entity_id.in_(list(str_by_id.keys())),
                    AuditEvent.action == GRAPH_APPROVAL_ACTION,
                )
                .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
            )
        ).all()
        seen_ev_pids: set[uuid.UUID] = set()
        for ev in approval_events:
            row = str_by_id.get(ev.entity_id)
            if row is None or row.id in seen_ev_pids:
                continue
            seen_ev_pids.add(row.id)
            if approval_matches_current_graph(ev.payload, row):
                approved_ids.add(row.id)

    # Group As-Is + To-Be children into unified improvement streams
    stream_rank: dict[uuid.UUID, int] = {}
    stream_opi: dict[uuid.UUID, float] = {}
    stream_roi: dict[uuid.UUID, tuple[float, float]] = {}

    for proc in processes:
        parent_id = lineage_source_id(proc)
        root_id = parent_id if parent_id in proc_by_id and parent_id != proc.id else proc.id
        rank = _stage_rank(proc, is_approved=proc.id in approved_ids)
        if rank > stream_rank.get(root_id, -1):
            stream_rank[root_id] = rank

        opi = _extract_opi_score(proc.last_analysis)
        if opi is not None and (root_id not in stream_opi or proc.id != root_id):
            stream_opi[root_id] = opi

        # Projected savings come only from approved To-Be designs with a linked As-Is
        # baseline, using the conservative deterministic projection.
        if proc.id in approved_ids and root_id != proc.id:
            projection = conservative_projection(proc_by_id[root_id], proc)
            if projection["net_annual_savings"] > 0:
                stream_roi[root_id] = (projection["net_annual_savings"], projection["npv_3yr"])

    total_streams = len(stream_rank)
    mapped_streams = sum(1 for r in stream_rank.values() if r >= 1)
    analysed_streams = sum(1 for r in stream_rank.values() if r >= 2)
    to_be_streams = sum(1 for r in stream_rank.values() if r >= 3)
    approved_streams = sum(1 for r in stream_rank.values() if r >= 4)
    automated_streams = sum(1 for r in stream_rank.values() if r >= 5)
    readiness_pct = (
        round(
            (
                (mapped_streams + analysed_streams + to_be_streams + approved_streams)
                * 0.25
                / total_streams
            )
            * 100
        )
        if total_streams > 0
        else 0
    )

    annual_savings = round(sum(pair[0] for pair in stream_roi.values()), 2)
    npv_3yr = round(sum(pair[1] for pair in stream_roi.values()), 2)
    avg_opi_p = (
        round(sum(stream_opi.values()) / len(stream_opi), 1) if stream_opi else None
    )

    # Pending & overdue human reviews
    reviews = list(
        (
            await db.scalars(
                select(ReviewAssignment).where(
                    ReviewAssignment.client_id == client.id,
                    ReviewAssignment.decision.is_(None),
                    ReviewAssignment.status.in_(("dispatched", "delivered", "opened")),
                )
            )
        ).all()
    )
    overdue_reviews = sum(
        1 for r in reviews if (due := _aware(r.due_at)) is not None and due < now
    )

    # Controlled SOP adoption (WF-K1 -> CB-6)
    sop_rows = list(
        (
            await db.scalars(
                select(SopDistribution).where(SopDistribution.client_id == client.id)
            )
        ).all()
    )
    sop_eligible = current_eligible(sop_rows)
    sop_ack = [r for r in sop_eligible if r.status == "acknowledged" or r.acknowledged_at]
    sop_adoption_pct = (
        round((len(sop_ack) / len(sop_eligible)) * 100.0, 1) if sop_eligible else None
    )

    # Sealed reports
    reports = list(
        (
            await db.scalars(
                select(ImmutableExecReport)
                .where(ImmutableExecReport.client_id == client.id)
                .order_by(desc(ImmutableExecReport.created_at))
            )
        ).all()
    )
    # A briefing opened from a process or gate keeps its explicit report; otherwise
    # the latest sealed report is attached.
    if explicit_report is not None:
        latest_report: LatestReportRef | None = _report_ref(explicit_report)
        report_source: Literal["explicit", "latest", "none"] = "explicit"
    elif reports:
        latest_report, report_source = _report_ref(reports[0]), "latest"
    else:
        latest_report, report_source = None, "none"

    breakers = await evaluate_seven_circuit_breakers(db, client_id=client.id)

    metrics = ExecutiveDigestMetrics(
        total_streams=total_streams,
        mapped_streams=mapped_streams,
        analysed_streams=analysed_streams,
        to_be_streams=to_be_streams,
        approved_streams=approved_streams,
        automated_streams=automated_streams,
        readiness_pct=readiness_pct,
        annual_savings_eur=annual_savings,
        npv_3yr_eur=npv_3yr,
        avg_opi_p=avg_opi_p,
        pending_reviews_count=len(reviews),
        overdue_reviews_count=overdue_reviews,
        sop_eligible_count=len(sop_eligible),
        sop_acknowledged_count=len(sop_ack),
        sop_adoption_pct=sop_adoption_pct,
        sealed_reports_count=len(reports),
        circuit_breakers_status=str(breakers["overall_status"]),
        active_breakers_count=int(breakers["active_breakers_count"]),
    )

    highlights: list[str] = []
    if approved_streams > 0:
        highlights.append(
            f"{approved_streams} of {total_streams} process stream(s) have "
            "formally approved To-Be designs."
        )
    elif to_be_streams > 0:
        highlights.append(
            f"{to_be_streams} To-Be redesign(s) are drafted and awaiting formal approval."
        )
    if annual_savings > 0:
        highlights.append(
            f"Projected net savings (conservative estimate from the deterministic ROI "
            f"model, assuming {PROJECTION_CAPTURE_RATE:.0%} of the modeled time reduction "
            f"is realised): {_fmt_eur(annual_savings)}/year (projected 3Y NPV "
            f"{_fmt_eur(npv_3yr)})."
        )
    if sop_adoption_pct is not None:
        highlights.append(
            f"Team SOP read-acknowledgment reached {sop_adoption_pct:.1f}% "
            f"({len(sop_ack)}/{len(sop_eligible)})."
        )
    if latest_report is not None:
        label = (
            "Referenced sealed report" if report_source == "explicit" else "Latest sealed report"
        )
        highlights.append(f"{label}: {latest_report.title} (#{latest_report.snapshot_hash8}).")
    if context is not None and context.process_name and context.graph_revision:
        highlights.append(
            f"Context: {context.process_name}, To-Be revision r{context.graph_revision}"
            + (f", gate {context.release_gate_name}" if context.release_gate_name else "")
            + "."
        )

    attention_items: list[str] = []
    if overdue_reviews > 0:
        attention_items.append(
            f"{overdue_reviews} review assignment(s) are past their due date."
        )
    elif reviews:
        attention_items.append(
            f"{len(reviews)} review assignment(s) await human decision or sign-off."
        )
    if metrics.active_breakers_count > 0:
        attention_items.append(
            f"{metrics.active_breakers_count} operational circuit breaker(s) require inspection "
            f"(overall: {metrics.circuit_breakers_status})."
        )
    if sop_adoption_pct is not None and sop_adoption_pct < 50.0:
        attention_items.append(
            f"SOP team acknowledgment is below 50% ({sop_adoption_pct:.1f}%) — "
            "follow up with operational leads."
        )

    contacts = list(
        (
            await db.scalars(
                select(Contact)
                .where(Contact.client_id == client.id)
                .order_by(Contact.full_name.asc())
            )
        ).all()
    )
    # Prioritize sponsor -> champion -> others with email
    role_order = {"sponsor": 0, "champion": 1, "technical_owner": 2, "end_user": 3, "blocker": 4}
    suggested_sponsors = [
        SuggestedSponsor(
            contact_id=c.id,
            full_name=c.full_name,
            title=c.title,
            stakeholder_role=c.stakeholder_role,
            email=c.email,
        )
        for c in sorted(
            (c for c in contacts if c.email.strip()),
            key=lambda c: (role_order.get(c.stakeholder_role, 9), c.full_name.lower()),
        )
    ]

    deterministic_narrative = _build_deterministic_narrative(
        client.name, metrics, highlights, attention_items
    )
    return ExecutiveBriefingPreview(
        client_id=client.id,
        company_name=client.name,
        generated_at=now,
        metrics=metrics,
        highlights=highlights,
        attention_items=attention_items,
        deterministic_narrative=deterministic_narrative,
        latest_report=latest_report,
        suggested_sponsors=suggested_sponsors,
        context=context or BriefingContext(),
        report_source=report_source,
    )


async def _draft_numeric_locked_narrative(
    preview: ExecutiveBriefingPreview,
    *,
    db: AsyncSession,
    safe_gemini: SafeGeminiClient,
    user_id: uuid.UUID | None,
) -> tuple[str, Literal["gemini_numeric_locked", "deterministic"]]:
    """Ask SafeGeminiClient for concise sponsor prose using strict numeric placeholders."""
    m = preview.metrics
    placeholders = {
        "{{APPROVED_STREAMS}}": str(m.approved_streams),
        "{{TOTAL_STREAMS}}": str(m.total_streams),
        "{{READINESS_PCT}}": f"{m.readiness_pct}%",
        "{{ANNUAL_SAVINGS}}": f"{_fmt_eur(m.annual_savings_eur)} (projected estimate)",
        "{{NPV_3YR}}": f"{_fmt_eur(m.npv_3yr_eur)} (projected)",
        "{{AVG_OPI_P}}": f"{m.avg_opi_p:.1f}/100" if m.avg_opi_p is not None else "unmeasured",
        "{{PENDING_REVIEWS}}": str(m.pending_reviews_count),
        "{{ADOPTION_PCT}}": (
            f"{m.sop_adoption_pct:.1f}%"
            if m.sop_adoption_pct is not None
            else "not yet distributed"
        ),
    }
    prompt = (
        "Write a concise, factual two-paragraph executive briefing email body for an internal "
        "company sponsor summarizing process improvement progress.\n"
        "STRICT RULES:\n"
        "1. Do NOT write raw digits or numbers anywhere (no percentages, currencies, or counts).\n"
        "2. Instead, embed these exact tokens verbatim where relevant: "
        "{{APPROVED_STREAMS}}, {{TOTAL_STREAMS}}, {{READINESS_PCT}}, {{ANNUAL_SAVINGS}}, "
        "{{NPV_3YR}}, {{AVG_OPI_P}}, {{PENDING_REVIEWS}}, {{ADOPTION_PCT}}.\n"
        "3. Never claim 100% anonymization or guaranteed compliance; describe PII controls as "
        "reversible pseudonymization.\n"
        "4. Savings and NPV are projections from the ROI model: call them projected or "
        "estimated, never achieved or realised.\n"
        f"Company context: {preview.company_name}. "
        f"Circuit breaker status: {m.circuit_breakers_status}. "
        f"Highlights: {'; '.join(preview.highlights) or 'None'}. "
        f"Attention items: {'; '.join(preview.attention_items) or 'None'}."
    )
    try:
        gen = await safe_gemini.generate_text(
            db,
            GeminiGenerationRequest(
                prompt=prompt,
                operation="wf_j1_executive_briefing",
                system_instruction=(
                    "You are an executive operations advisor. Never invent metrics or emit digits; "
                    "only use the provided {{PLACEHOLDER}} tokens."
                ),
                scope_type="client",
                scope_id=preview.client_id,
                user_id=user_id,
            ),
        )
        draft = (gen.rehydrated_response or "").strip()
        if not draft:
            return preview.deterministic_narrative, "deterministic"
        # Strip valid {{...}} placeholders before checking for any raw unverified numbers
        stripped_draft = re.sub(r"\{\{[A-Z0-9_]+\}\}", " ", draft)
        if find_unverified_numbers(stripped_draft, set()):
            return preview.deterministic_narrative, "deterministic"
        rendered = draft
        for token, val in placeholders.items():
            rendered = rendered.replace(token, val)
        return rendered, "gemini_numeric_locked"
    except Exception as exc:  # noqa: BLE001 - graceful fallback to deterministic prose
        logger.info("WF-J1 Gemini narrative fallback to deterministic: %s", type(exc).__name__)
        return preview.deterministic_narrative, "deterministic"


async def _post_briefing_to_n8n(
    outbound: dict[str, Any], settings: Settings
) -> tuple[bool, str]:
    secret = settings.nexus_webhook_secret.strip()
    if not secret or secret.startswith("CHANGE_ME_"):
        return False, "WF-J1 webhook signing is unavailable."
    raw = encode_webhook_body(outbound)
    headers = {
        "Content-Type": "application/json",
        "X-Nexus-Signature": f"sha256={sign_nexus_payload(raw, secret)}",
        "X-Nexus-Webhook-Secret": secret,
    }
    target = f"{settings.n8n_internal_url.rstrip('/')}/{BRIEFING_WEBHOOK_PATH}"
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(target, content=raw, headers=headers)
        if 200 <= resp.status_code < 300:
            return True, f"Handed to n8n WF-J1 (HTTP {resp.status_code})."
        return (
            False,
            f"n8n WF-J1 returned HTTP {resp.status_code} (workflow may be inactive).",
        )
    except Exception as exc:  # noqa: BLE001
        return False, f"n8n unreachable ({type(exc).__name__})."


def _build_outbound_payload(
    preview: ExecutiveBriefingPreview,
    *,
    dispatch_id: str,
    recipient_email: str,
    recipient_name: str,
    narrative: str,
    narrative_source: str,
    custom_note: str,
    settings: Settings,
) -> dict[str, Any]:
    m = preview.metrics
    return {
        "dispatch_id": dispatch_id,
        "client_id": str(preview.client_id),
        "company": preview.company_name,
        "recipient_email": recipient_email,
        "recipient_name": recipient_name,
        "generated_date": preview.generated_at.strftime("%d %b %Y"),
        "narrative": narrative,
        "narrative_source": narrative_source,
        "custom_note": custom_note,
        "app_url": settings.public_app_url.rstrip("/"),
        "latest_report_id": str(preview.latest_report.id) if preview.latest_report else "",
        "latest_report_title": preview.latest_report.title if preview.latest_report else "",
        "latest_report_hash8": (
            preview.latest_report.snapshot_hash8 if preview.latest_report else ""
        ),
        "kpi_approved": f"{m.approved_streams}/{m.total_streams}",
        "kpi_readiness": f"{m.readiness_pct}%",
        "kpi_savings": _fmt_eur(m.annual_savings_eur),
        "kpi_npv": _fmt_eur(m.npv_3yr_eur),
        "kpi_savings_label": "Projected savings/yr (estimate)",
        "savings_basis": preview.savings_basis,
        "context_process_name": preview.context.process_name or "",
        "context_revision": (
            f"r{preview.context.graph_revision}" if preview.context.graph_revision else ""
        ),
        "context_gate_name": preview.context.release_gate_name or "",
        "kpi_pending_reviews": str(m.pending_reviews_count),
        "kpi_adoption": (
            f"{m.sop_adoption_pct:.1f}%" if m.sop_adoption_pct is not None else "Unmeasured"
        ),
        "kpi_breakers": f"{m.circuit_breakers_status.upper()} ({m.active_breakers_count})",
        "highlights": preview.highlights[:5],
        "attention_items": preview.attention_items[:5],
    }


async def _resolve_client(
    db: AsyncSession, principal: AuthPrincipal, requested_client_id: uuid.UUID | None
) -> Client:
    target_id = principal.company_id or requested_client_id
    if (
        principal.company_id is not None
        and requested_client_id is not None
        and requested_client_id != principal.company_id
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Company not found.")
    if target_id is None:
        client = (
            await db.scalars(select(Client).order_by(Client.created_at.asc()).limit(1))
        ).first()
    else:
        client = await db.get(Client, target_id)
    if client is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Company not found.")
    return client


_REVISION_LABEL = re.compile(r"r([1-9][0-9]*)")


async def _resolve_briefing_context(
    db: AsyncSession,
    client: Client,
    *,
    report_id: uuid.UUID | None,
    process_id: uuid.UUID | None,
    graph_revision: int | None,
    release_gate_id: uuid.UUID | None,
) -> tuple[BriefingContext, ImmutableExecReport | None]:
    """Validate the explicit report / process revision / gate against the company."""
    report: ImmutableExecReport | None = None
    if report_id is not None:
        report = await db.get(ImmutableExecReport, report_id)
        if report is None or report.client_id != client.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Sealed report not found.")

    gate: ReleaseGate | None = None
    if release_gate_id is not None:
        gate = await db.get(ReleaseGate, release_gate_id)
        if gate is None or gate.client_id != client.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Release gate not found.")
        if process_id is None:
            process_id = gate.process_id
        elif gate.process_id is not None and gate.process_id != process_id:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "The gate belongs to another process."
            )
        label = _REVISION_LABEL.fullmatch(gate.version or "")
        if label is not None:
            gate_revision = int(label.group(1))
            if graph_revision is None:
                graph_revision = gate_revision
            elif graph_revision != gate_revision:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    "The gate applies to another process revision.",
                )

    process: BusinessProcess | None = None
    if process_id is not None:
        process = await db.get(BusinessProcess, process_id)
        if process is None or process.client_id != client.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Process not found.")
        current = int(process.graph_revision or 1)
        if graph_revision is not None and graph_revision > current:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "Unknown process revision."
            )
    elif graph_revision is not None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "A revision needs its process."
        )

    return (
        BriefingContext(
            report_id=report.id if report else None,
            process_id=process.id if process else None,
            process_name=process.name if process else None,
            graph_revision=graph_revision if process else None,
            release_gate_id=gate.id if gate else None,
            release_gate_name=gate.name if gate else None,
        ),
        report,
    )


def _context_payload(context: BriefingContext) -> dict[str, Any]:
    return {key: (str(val) if isinstance(val, uuid.UUID) else val)
            for key, val in context.model_dump().items()}


def _delivery_status(
    forwarded: bool, handoff_detail: str, telemetry: TelemetryEvent | None
) -> tuple[DeliveryStatus, str]:
    """n8n hand-off from the audit trail, SMTP outcome from WF-J1 telemetry."""
    if not forwarded:
        return "failed", handoff_detail or "Not accepted by n8n."
    if telemetry is None:
        return "accepted_by_n8n", "Accepted by n8n; SMTP result not reported yet."
    payload = telemetry.payload or {}
    smtp_status = str(payload.get("smtp_status") or "")
    detail = str(payload.get("detail") or "")[:300]
    if telemetry.status == "ok" and smtp_status != "failed":
        return "accepted_by_smtp", detail or "Accepted by the SMTP server."
    return "failed", detail or "SMTP delivery failed."


# ---------- authenticated endpoints ----------
@router.get("/preview", response_model=ExecutiveBriefingPreview)
async def preview_executive_briefing(
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
    report_id: Annotated[uuid.UUID | None, Query()] = None,
    process_id: Annotated[uuid.UUID | None, Query()] = None,
    graph_revision: Annotated[int | None, Query(ge=1)] = None,
    release_gate_id: Annotated[uuid.UUID | None, Query()] = None,
) -> ExecutiveBriefingPreview:
    """Return deterministic live metrics & narrative preview for the active company's briefing."""
    client = await _resolve_client(db, principal, client_id)
    context, report = await _resolve_briefing_context(
        db,
        client,
        report_id=report_id,
        process_id=process_id,
        graph_revision=graph_revision,
        release_gate_id=release_gate_id,
    )
    return await _build_company_digest(db, client, context, report)


@router.post("/dispatch", response_model=BriefingDispatchResponse)
async def dispatch_executive_briefing(
    payload: BriefingDispatchRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> BriefingDispatchResponse:
    """Send an on-demand Executive Briefing via n8n WF-J1 (numeric-locked prose + latest PDF)."""
    clean_email = payload.recipient_email.strip().lower()
    if not _EMAIL_RE.fullmatch(clean_email):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid recipient email.")
    if not _domain_allowed(clean_email, settings):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Recipient email domain is outside REVIEW_MAIL_ALLOWED_DOMAINS.",
        )

    client = await _resolve_client(db, principal, payload.client_id)
    context, report = await _resolve_briefing_context(
        db,
        client,
        report_id=payload.report_id,
        process_id=payload.process_id,
        graph_revision=payload.graph_revision,
        release_gate_id=payload.release_gate_id,
    )
    preview = await _build_company_digest(db, client, context, report)

    if payload.include_ai_narrative:
        narrative, narrative_source = await _draft_numeric_locked_narrative(
            preview, db=db, safe_gemini=safe_gemini, user_id=principal.user_id
        )
    else:
        narrative, narrative_source = preview.deterministic_narrative, "deterministic"

    dispatch_id = f"br-{uuid.uuid4().hex[:10]}"
    outbound = _build_outbound_payload(
        preview,
        dispatch_id=dispatch_id,
        recipient_email=clean_email,
        recipient_name=payload.recipient_name.strip(),
        narrative=narrative,
        narrative_source=narrative_source,
        custom_note=payload.custom_note.strip(),
        settings=settings,
    )
    forwarded, detail = await _post_briefing_to_n8n(outbound, settings)

    db.add(
        AuditEvent(
            workspace_id=client.id,
            entity_type="executive_briefing",
            entity_id=dispatch_id,
            action="dispatched" if forwarded else "queued_local",
            actor=principal.actor_name,
            payload={
                "dispatch_id": dispatch_id,
                "mode": "on_demand",
                "recipient_email": clean_email,
                "narrative_source": narrative_source,
                "n8n_forwarded": forwarded,
                "detail": detail,
                "latest_report_id": (
                    str(preview.latest_report.id) if preview.latest_report else None
                ),
                "report_source": preview.report_source,
                "context": _context_payload(context),
            },
        )
    )
    await db.commit()

    return BriefingDispatchResponse(
        dispatch_id=dispatch_id,
        status="accepted_by_n8n" if forwarded else "failed",
        n8n_forwarded=forwarded,
        narrative_source=narrative_source,
        narrative=narrative,
        detail=detail,
        latest_report_id=preview.latest_report.id if preview.latest_report else None,
        context=context,
    )


@router.get("/dispatches", response_model=list[BriefingDispatchRecord])
async def list_briefing_dispatches(
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> list[BriefingDispatchRecord]:
    """Recent briefings and their delivery state, matched to WF-J1 telemetry by dispatch_id."""
    client = await _resolve_client(db, principal, client_id)
    events = (
        await db.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.workspace_id == client.id,
                AuditEvent.entity_type == "executive_briefing",
            )
            .order_by(desc(AuditEvent.created_at), desc(AuditEvent.id))
            .limit(limit)
        )
    ).all()
    wanted = {ev.entity_id for ev in events}
    telemetry: dict[str, TelemetryEvent] = {}
    if wanted:
        rows = (
            await db.scalars(
                select(TelemetryEvent)
                .where(
                    TelemetryEvent.workflow_id == "WF-J1",
                    TelemetryEvent.client_id == client.id,
                )
                .order_by(desc(TelemetryEvent.created_at))
                .limit(500)
            )
        ).all()
        for row in rows:
            key = str((row.payload or {}).get("dispatch_id") or "")
            if key in wanted and key not in telemetry:
                telemetry[key] = row  # newest result per dispatch

    records: list[BriefingDispatchRecord] = []
    for ev in events:
        data = ev.payload or {}
        state, detail = _delivery_status(
            bool(data.get("n8n_forwarded")),
            str(data.get("detail") or ""),
            telemetry.get(ev.entity_id),
        )
        raw_report = data.get("latest_report_id")
        raw_context = data.get("context") if isinstance(data.get("context"), dict) else {}
        records.append(
            BriefingDispatchRecord(
                dispatch_id=ev.entity_id,
                created_at=ev.created_at,
                mode="weekly" if data.get("mode") == "weekly" else "on_demand",
                recipient_email=str(data.get("recipient_email") or ""),
                status=state,
                detail=detail,
                report_id=uuid.UUID(raw_report) if raw_report else None,
                context=BriefingContext.model_validate(raw_context),
            )
        )
    return records


# ---------- WF-J1 signed webhook endpoints ----------
@public_router.post("/webhook/weekly-digest")
async def webhook_weekly_digest(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """Called every Monday 08:00 by WF-J1 to collect eligible company executive digests."""
    raw = await request.body()
    _verify_webhook_request(raw, request, settings)

    clients = list((await db.scalars(select(Client).order_by(Client.name.asc()))).all())
    briefings: list[dict[str, Any]] = []
    for client in clients:
        preview = await _build_company_digest(db, client)
        sponsor = next(
            (
                s
                for s in preview.suggested_sponsors
                if s.stakeholder_role in ("sponsor", "champion")
                and _domain_allowed(s.email, settings)
            ),
            None,
        )
        if sponsor is None:
            continue
        dispatch_id = f"brw-{uuid.uuid4().hex[:10]}"
        db.add(
            AuditEvent(
                workspace_id=client.id,
                entity_type="executive_briefing",
                entity_id=dispatch_id,
                action="dispatched",
                actor="n8n:wf-j1-weekly",
                payload={
                    "dispatch_id": dispatch_id,
                    "mode": "weekly",
                    "recipient_email": sponsor.email,
                    "narrative_source": "deterministic",
                    "n8n_forwarded": True,
                    "detail": "Requested by the WF-J1 weekly schedule.",
                    "latest_report_id": (
                        str(preview.latest_report.id) if preview.latest_report else None
                    ),
                    "report_source": preview.report_source,
                    "context": _context_payload(preview.context),
                },
            )
        )
        briefings.append(
            _build_outbound_payload(
                preview,
                dispatch_id=dispatch_id,
                recipient_email=sponsor.email,
                recipient_name=sponsor.full_name,
                narrative=preview.deterministic_narrative,
                narrative_source="deterministic",
                custom_note="",
                settings=settings,
            )
        )
    await db.commit()
    return {"count": len(briefings), "briefings": briefings}


@public_router.get("/webhook/reports/{report_id}/pdf")
async def webhook_fetch_briefing_report_pdf(
    report_id: uuid.UUID,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    """WF-J1 fetches the latest sealed report PDF to attach to the executive briefing email."""
    raw = await request.body()
    _verify_webhook_request(raw, request, settings)
    report = await db.get(ImmutableExecReport, report_id)
    if report is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Sealed report not found.")
    client = await db.get(Client, report.client_id) if report.client_id else None
    frozen_client = (report.opi_snapshot or {}).get("_sealed_client_name")
    client_name = (
        frozen_client.strip()
        if isinstance(frozen_client, str) and frozen_client.strip()
        else (client.name if client else "Company")
    )
    pdf_bytes = render_sealed_report_pdf(
        title=report.title,
        report_type=report.report_type,
        client_name=client_name,
        snapshot_hash=report.snapshot_hash,
        content_markdown=report.content_markdown,
        opi_snapshot=report.opi_snapshot or {},
        created_at=report.created_at,
        created_by=report.created_by,
        previous_report_id=str(report.previous_report_id) if report.previous_report_id else None,
        adjustment_reason=report.adjustment_reason,
        report_id=str(report.id),
    )
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", report.title.lower()).strip("-")[:48] or "report"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{slug}-{report.snapshot_hash[:8]}.pdf"'
        },
    )
