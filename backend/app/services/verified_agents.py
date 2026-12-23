from __future__ import annotations

import logging
import re
import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models.crm import BusinessProcess, Client, Contact
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import DiscoveryDocument, KnowledgeChunk, ProcessEvidence
from app.infrastructure.llm import GeminiGenerationRequest, SafeGeminiClient
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.roi_engine import build_automation_recommendations
from app.services.sow_guard import apply_sow_numeric_lock, build_sow_placeholder_map

logger = logging.getLogger(__name__)

AudienceType = Literal["ceo", "cfo", "operations"]


# ==================== PYDANTIC SCHEMAS FOR VERIFIED AGENTS ====================


class _GapContradictionItem(BaseModel):
    topic: str = Field(..., min_length=3, max_length=160)
    detail: str = Field(..., min_length=5, max_length=400)
    quote_a: str = Field(default="", max_length=240)
    quote_b: str = Field(default="", max_length=240)


class _GapQuestionItem(BaseModel):
    target_role: str = Field(default="Operations Lead", max_length=80)
    question: str = Field(..., min_length=8, max_length=280)
    why_it_matters: str = Field(default="", max_length=240)
    supporting_quote: str = Field(default="", max_length=240)


class GapHunterLLMSchema(BaseModel):
    contradictions: list[_GapContradictionItem] = Field(default_factory=list, max_length=6)
    missing_data_gaps: list[str] = Field(default_factory=list, max_length=8)
    followup_questions: list[_GapQuestionItem] = Field(default_factory=list, max_length=8)


class _AdrAlternativeItem(BaseModel):
    option: str = Field(..., min_length=3, max_length=160)
    pros: list[str] = Field(default_factory=list, max_length=4)
    cons: list[str] = Field(default_factory=list, max_length=4)


class _AdrPreMortemItem(BaseModel):
    failure_mode: str = Field(..., min_length=5, max_length=240)
    trigger: str = Field(default="", max_length=240)
    mitigation: str = Field(default="", max_length=240)


class AdrCriticLLMSchema(BaseModel):
    verdict_summary: str = Field(..., min_length=10, max_length=500)
    pre_mortem_scenarios: list[_AdrPreMortemItem] = Field(default_factory=list, max_length=5)
    alternatives: list[_AdrAlternativeItem] = Field(default_factory=list, max_length=3)
    blind_spots: list[str] = Field(default_factory=list, max_length=6)
    referenced_node_ids: list[str] = Field(default_factory=list, max_length=15)
    referenced_risk_ids: list[str] = Field(default_factory=list, max_length=15)
    referenced_adr_ids: list[str] = Field(default_factory=list, max_length=15)


# ==================== 1. EXECUTIVE STORYTELLER (NUMERIC LOCKED) ====================


async def generate_multi_audience_story(
    db: AsyncSession,
    *,
    process_id: uuid.UUID,
    audience: AudienceType,
    consultant_hourly_cost: float,
    scenario_multiplier: float,
    use_llm: bool,
    actor: str,
    user_id: uuid.UUID | None,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
) -> dict[str, Any]:
    """Generate CEO / CFO / Operations narrative locked to Python ROI math."""
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise ValueError("Process not found.")

    client = (
        await db.execute(select(Client).where(Client.id == proc.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise ValueError("Client not found.")

    eff_vol = max(1, int(round(proc.volume_per_month * scenario_multiplier)))
    meth_eval = evaluate_17_methodologies(
        process_name=proc.name,
        department=proc.department,
        status=proc.status,
        volume_per_month=eff_vol,
        avg_process_time_min=proc.avg_process_time_min,
        avg_wait_time_min=proc.avg_wait_time_min,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=list(proc.graph_nodes or []),
        edges=list(proc.graph_edges or []),
    )
    roi_eval = build_automation_recommendations(
        volume_per_month=proc.volume_per_month,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=list(proc.graph_nodes or []),
        meth_eval=meth_eval,
        consultant_hourly_cost=consultant_hourly_cost,
        scenario_multiplier=scenario_multiplier,
        process_status=proc.status,
    )
    summary = roi_eval["summary"]
    currency = "USD" if client.country.upper() in {"US", "MX"} else "EUR"
    placeholders, allowed_numbers = build_sow_placeholder_map(
        summary=summary,
        meth_eval=meth_eval,
        retainer=client.monthly_retainer,
        currency=currency,
    )
    bottleneck = meth_eval["methodologies"]["toc"]["primary_bottleneck"]["name"]
    bpr_required = bool(meth_eval["methodologies"]["bpr"]["bpr_required"])

    audience_labels = {
        "ceo": "CEO / Board Strategic Brief",
        "cfo": "CFO Financial & Risk Business Case",
        "operations": "Operations & Team Adoption Playbook",
    }
    title = f"{audience_labels[audience]} — {client.name} ({proc.name})"
    bpr_txt = (
        "Redesign process flow before automating"
        if bpr_required
        else "Ready for targeted Lean + local n8n automation"
    )
    p_opi = placeholders["{{OPI_P}}"]
    p_sig = placeholders["{{SIGMA_LEVEL}}"]
    p_rpn = placeholders["{{MAX_RPN}}"]
    p_sav = placeholders["{{ANNUAL_SAVINGS}}"]
    p_npv = placeholders["{{NPV_3YR}}"]
    p_hrs = placeholders["{{HOURS_SAVED}}"]
    p_qw = placeholders["{{QUICK_WINS}}"]
    p_cost = placeholders["{{IMPL_COST}}"]
    p_pb = placeholders["{{PAYBACK}}"]
    p_ret = placeholders["{{MONTHLY_RETAINER}}"]

    if audience == "ceo":
        det_md = "\n".join(
            [
                f"# {title}",
                "## Strategic Imperative",
                f"- Baseline for **{proc.name}** scores **{p_opi}** "
                f"(Sigma **{p_sig}**, Max PFMEA RPN **{p_rpn}**).",
                f"- Primary throughput bottleneck (TOC): **{bottleneck}**.",
                f"- BPR Verdict: **{bpr_txt}**.",
                "",
                "## Growth & Capacity Impact (Deterministic Python Math)",
                f"- **Annual Hard Savings:** {p_sav} · **3-Year NPV (@10%):** {p_npv}",
                f"- **Team Capacity Unlocked:** {p_hrs} across **{p_qw}** quick wins.",
                "- **Privacy & Governance:** Local 4-Layer PII Firewall + `active: false` gates.",
            ]
        )
    elif audience == "cfo":
        det_md = "\n".join(
            [
                f"# {title}",
                "## Capital Allocation & ROI Proof (Deterministic Python Math)",
                f"- **One-Time Implementation CAPEX:** {p_cost}",
                f"- **Annual Hard Savings (Labor + COPQ):** {p_sav}",
                f"- **3-Year Discounted NPV (@10%):** {p_npv}",
                f"- **Blended Net Payback:** {p_pb} (after 15% annual OPEX)",
                f"- **Monthly Governance Retainer:** {p_ret}",
                "",
                "## Financial & Compliance Risk Controls",
                f"- **Scenario Tested:** {scenario_multiplier:.2f}x volume at "
                f"{consultant_hourly_cost:,.0f} {currency}/h.",
                f"- **PFMEA Risk Ceiling:** {p_rpn} · **Process Sigma:** {p_sig}.",
                "- **Audit Trail:** Pending human review prior to SOP 04 SHA-256 sealing.",
            ]
        )
    else:
        det_md = "\n".join(
            [
                f"# {title}",
                "## What Changes for the Operations Team (Adoption First — CB-6 Guard)",
                f"- **Primary Friction Removed:** Repetitive work around **{bottleneck}**.",
                f"- **Hours Returned to Team:** **{p_hrs}** freed from manual rework.",
                f"- **Quick Wins First:** **{p_qw}** low-friction improvements before automation.",
                "",
                "## Human-in-the-Loop Safety & Rollout Rules",
                "- Workflows land in `active: false` staging until team sign-off.",
                "- All customer PII stays protected inside the local 4-Layer PII Firewall.",
                f"- Baseline quality target: lift OPI-P from **{p_opi}** safely.",
            ]
        )

    verification_mode = "deterministic_local"
    numeric_lock_passed = True
    llm_rejected = False
    rejection_reasons: list[str] = []
    final_md = det_md

    if (
        use_llm
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        contacts = (
            await db.execute(select(Contact).where(Contact.client_id == client.id))
        ).scalars().all()
        blocklist = [client.name, *list(client.pii_blocklist or [])]
        for ct in contacts:
            for fld in (ct.full_name, ct.email, ct.phone):
                if fld and fld.strip():
                    blocklist.append(fld.strip())

        token_list = ", ".join(placeholders.keys())
        audience_focus = {
            "ceo": "strategic growth, operational leverage, and governance clarity",
            "cfo": "capital efficiency, CAPEX/OPEX discipline, and deterministic ROI",
            "operations": "removing daily friction, HITL safety, and preventing CB-6 low adoption",
        }[audience]
        try:
            gen = await safe_gemini.generate_text(
                db,
                GeminiGenerationRequest(
                    prompt=(
                        f"Draft a concise 2-paragraph executive brief for a {audience.upper()} "
                        f"focused on {audience_focus}.\n"
                        f"Industry: {client.industry}. Process: {proc.name} ({proc.department}). "
                        f"Primary bottleneck: {bottleneck}. BPR required: {bpr_required}.\n"
                        f"MANDATORY: Reference figures ONLY with these exact tokens: {token_list}."
                    ),
                    system_instruction=(
                        "You are a Principal AI & Lean Six Sigma Consultant. "
                        f"STRICT NUMERIC LOCK: Use ONLY {token_list} for numbers/KPIs. "
                        "NEVER write raw numbers, currency amounts, or percentages. "
                        "NEVER output markdown images (![]()). "
                        "Preserve anonymized PII tokens verbatim."
                    ),
                    operation=f"storyteller_{audience}",
                    client_blocklist=tuple(dict.fromkeys(blocklist)),
                    rehydrate_response=True,
                    persist_vault=True,
                    scope_type=f"storyteller_{audience}",
                    user_id=user_id,
                ),
            )
            verified_md, reasons = apply_sow_numeric_lock(
                gen.rehydrated_response,
                placeholders=placeholders,
                allowed_numbers=allowed_numbers,
                deterministic_appendix_md=det_md,
            )
            if verified_md is not None:
                final_md = verified_md
                verification_mode = "gemini_numeric_verified"
            else:
                llm_rejected = True
                numeric_lock_passed = False
                rejection_reasons = reasons
                db.add(
                    AuditEvent(
                        entity_type="executive_story",
                        entity_id=str(proc.id),
                        action="llm_rejected",
                        actor=actor,
                        payload={"audience": audience, "rejection_reasons": reasons},
                    )
                )
                await db.commit()
        except Exception as exc:
            logger.warning("Executive storyteller fell back to deterministic mode: %s", exc)

    return {
        "process_id": str(proc.id),
        "audience": audience,
        "title": title,
        "content_markdown": final_md,
        "verification_mode": verification_mode,
        "numeric_lock_passed": numeric_lock_passed,
        "llm_rejected": llm_rejected,
        "rejection_reasons": rejection_reasons,
        "kpi_snapshot": {
            "opi_p": meth_eval["opi_p"]["score"],
            "annual_hard_savings": summary["total_annual_hard_savings"],
            "npv_3yr": summary["npv_3yr"],
            "implementation_cost": summary["total_implementation_cost"],
            "blended_payback_months": summary["blended_payback_months"],
            "currency": currency,
        },
    }


# ==================== 2. DISCOVERY GAP HUNTER (QUOTE-MATCH VERIFIED) ====================


def _normalize_for_quote_match(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", text.lower())).strip()


def _quote_is_anchored(quote: str, corpus_normalized: str) -> bool:
    q_norm = _normalize_for_quote_match(quote)
    if len(q_norm) < 12:
        return False
    if q_norm in corpus_normalized:
        return True
    words = q_norm.split()
    if len(words) >= 4:
        window = " ".join(words[:4])
        if window in corpus_normalized:
            return True
    return False


async def run_discovery_gap_hunter(
    db: AsyncSession,
    *,
    client_id: uuid.UUID,
    use_llm: bool,
    user_id: uuid.UUID | None,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
    process_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    """Cross-analyze Discovery artifacts for contradictions & gaps with quote-match.

    With ``process_id`` the analysis only covers the evidence linked to that process (and,
    for a To-Be, to its source As-Is), so volumes of unrelated processes are never compared.
    """
    client = (
        await db.execute(select(Client).where(Client.id == client_id))
    ).scalar_one_or_none()
    if client is None:
        raise ValueError("Client not found.")

    doc_query = select(DiscoveryDocument).where(DiscoveryDocument.client_id == client.id)
    if process_id is not None:
        process = await db.get(BusinessProcess, process_id)
        if process is None or process.client_id != client.id:
            raise ValueError("Process not found for this company.")
        scope_ids = {process.id}
        if process.source_process_id is not None:
            scope_ids.add(process.source_process_id)
        linked_ids = select(ProcessEvidence.document_id).where(
            ProcessEvidence.client_id == client.id,
            ProcessEvidence.process_id.in_(scope_ids),
        )
        doc_query = doc_query.where(DiscoveryDocument.id.in_(linked_ids))
    docs = (
        await db.execute(doc_query.order_by(desc(DiscoveryDocument.created_at)).limit(12))
    ).scalars().all()
    # Round-robin by chunk index so the opening of every analyzed document reaches the
    # verifier, instead of whatever rows the database returns first.
    chunks = (
        await db.execute(
            select(KnowledgeChunk)
            .join(DiscoveryDocument, DiscoveryDocument.id == KnowledgeChunk.document_id)
            .where(
                KnowledgeChunk.client_id == client.id,
                KnowledgeChunk.document_id.in_([d.id for d in docs]),
            )
            .order_by(KnowledgeChunk.chunk_index, DiscoveryDocument.created_at)
            .limit(40)
        )
    ).scalars().all() if docs else []
    contacts = (
        await db.execute(select(Contact).where(Contact.client_id == client.id))
    ).scalars().all()

    if not docs:
        return {
            "client_id": str(client.id),
            "process_id": str(process_id) if process_id else None,
            "status": "insufficient_evidence",
            "verification_mode": "deterministic_local",
            "documents_analyzed": 0,
            "contradictions": [],
            "missing_data_gaps": [
                "Evidencia insuficiente: vincula al menos un documento a este proceso."
                if process_id is not None
                else "Evidencia insuficiente: sube al menos un documento, audio o notas "
                "de entrevista."
            ],
            "followup_questions": [],
            "discarded_unanchored_quotes": 0,
        }

    contradictions: list[dict[str, str]] = []
    missing_gaps: list[str] = []
    followup_questions: list[dict[str, str]] = []

    vol_readings: list[tuple[str, int]] = []
    touch_readings: list[tuple[str, float]] = []
    default_fields: set[str] = set()

    for d in docs:
        prof = d.extracted_profile or {}
        cand = prof.get("as_is_process_candidate") or {}
        prov = (prof.get("business_context_profile") or {}).get("field_provenance") or {}
        if prov.get("volume_per_month") == "detected_from_transcript" and cand.get(
            "volume_per_month"
        ):
            vol_readings.append((d.filename, int(cand["volume_per_month"])))
        if prov.get("avg_process_time_min") == "detected_from_transcript" and cand.get(
            "avg_process_time_min"
        ):
            touch_readings.append((d.filename, float(cand["avg_process_time_min"])))
        for field_k, origin in prov.items():
            if origin == "default_estimate":
                default_fields.add(field_k)

    if len(vol_readings) >= 2:
        min_v = min(vol_readings, key=lambda x: x[1])
        max_v = max(vol_readings, key=lambda x: x[1])
        if min_v[1] > 0 and (max_v[1] / min_v[1]) >= 1.35:
            contradictions.append(
                {
                    "topic": "Monthly Volume Discrepancy",
                    "detail": (
                        f"'{min_v[0]}' reports {min_v[1]}/mo while "
                        f"'{max_v[0]}' reports {max_v[1]}/mo (>35% variance)."
                    ),
                    "quote_a": f"{min_v[0]}: {min_v[1]}/mo",
                    "quote_b": f"{max_v[0]}: {max_v[1]}/mo",
                    "verified": "deterministic",
                }
            )

    if len(touch_readings) >= 2:
        min_t = min(touch_readings, key=lambda x: x[1])
        max_t = max(touch_readings, key=lambda x: x[1])
        if min_t[1] > 0 and (max_t[1] / min_t[1]) >= 1.35:
            contradictions.append(
                {
                    "topic": "Touch Time Discrepancy",
                    "detail": (
                        f"'{min_t[0]}' estimates {min_t[1]} min while "
                        f"'{max_t[0]}' estimates {max_t[1]} min."
                    ),
                    "quote_a": f"{min_t[0]}: {min_t[1]} min",
                    "quote_b": f"{max_t[0]}: {max_t[1]} min",
                    "verified": "deterministic",
                }
            )

    field_labels = {
        "volume_per_month": "Exact monthly case volume (currently using fallback default)",
        "avg_process_time_min": "Measured touch time per step (no stopwatch/log reading yet)",
        "avg_wait_time_min": "Queue / waiting time between handoffs",
        "error_rate_pct": "Actual rework / defect rate % (needed for Sigma & COPQ)",
    }
    for f_key in sorted(default_fields):
        if f_key in field_labels:
            missing_gaps.append(field_labels[f_key])

    role_lookup = {ct.stakeholder_role: ct.title or ct.stakeholder_role for ct in contacts}
    ops_role = role_lookup.get("end_user") or role_lookup.get("champion") or "Operations Lead"
    tech_role = role_lookup.get("technical_owner") or "IT / ERP Owner"
    sponsor_role = role_lookup.get("sponsor") or "Executive Sponsor / CFO"

    if "volume_per_month" in default_fields:
        followup_questions.append(
            {
                "target_role": ops_role,
                "question": (
                    "Can we export the last 90 days of ticket/order counts "
                    "to replace the default monthly volume?"
                ),
                "why_it_matters": "Drives deterministic ROI, Takt Time, and Payback accuracy.",
                "supporting_quote": "",
            }
        )
    if "error_rate_pct" in default_fields:
        followup_questions.append(
            {
                "target_role": ops_role,
                "question": (
                    "What percentage of cases require manual rework, correction, "
                    "or re-entry each week?"
                ),
                "why_it_matters": "Needed to compute true COPQ and Sigma capability.",
                "supporting_quote": "",
            }
        )
    if "avg_wait_time_min" in default_fields:
        followup_questions.append(
            {
                "target_role": ops_role,
                "question": (
                    "How long do requests sit waiting in inbox/approval queues "
                    "before the next role picks them up?"
                ),
                "why_it_matters": "Separates Touch Time from Queue Wait Time in VSM.",
                "supporting_quote": "",
            }
        )
    stack_str = ", ".join(client.tech_stack[:4]) or "core ERP/CRM systems"
    followup_questions.append(
        {
            "target_role": tech_role,
            "question": f"Which APIs, webhooks, or CSV exports exist on {stack_str}?",
            "why_it_matters": "Confirms feasible n8n connectors vs. HITL/manual boundaries.",
            "supporting_quote": "",
        }
    )
    followup_questions.append(
        {
            "target_role": sponsor_role,
            "question": (
                "What SLA breach or approval threshold defines the mandatory Go/No-Go gate?"
            ),
            "why_it_matters": "Locks commercial scope and operational circuit breaker limits.",
            "supporting_quote": "",
        }
    )

    verification_mode = "deterministic_local"
    discarded_unanchored = 0

    if (
        use_llm
        and chunks
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        corpus_text = "\n".join(c.content for c in chunks)
        corpus_norm = _normalize_for_quote_match(corpus_text)
        snippet_lines = [
            f"[DOC:{c.document_id} | {c.citation}] {c.content[:280]}" for c in chunks[:16]
        ]
        try:
            gen = await safe_gemini.generate_text(
                db,
                GeminiGenerationRequest(
                    prompt=(
                        "Analyze these PII-redacted discovery chunks for contradictions, missing "
                        "operational metrics, and surgical follow-up questions.\n"
                        "STRICT RULE: Every quote_a, quote_b, or supporting_quote MUST be copied "
                        "VERBATIM from the chunks below. If there is no contradiction, return an "
                        "empty list.\n\nCHUNKS:\n" + "\n".join(snippet_lines)
                    ),
                    system_instruction=(
                        "You are a Lean Six Sigma Discovery Gap Hunter. Return strict JSON "
                        "matching the schema. Never invent metrics or quotes."
                    ),
                    operation="discovery_gap_hunter",
                    client_blocklist=tuple([client.name, *list(client.pii_blocklist or [])]),
                    rehydrate_response=False,
                    persist_vault=False,
                    user_id=user_id,
                    response_mime_type="application/json",
                    response_schema=GapHunterLLMSchema,
                ),
            )
            parsed = GapHunterLLMSchema.model_validate_json(gen.raw_response)
            for item in parsed.contradictions:
                qa_ok = bool(item.quote_a and _quote_is_anchored(item.quote_a, corpus_norm))
                qb_ok = bool(item.quote_b and _quote_is_anchored(item.quote_b, corpus_norm))
                if qa_ok or qb_ok:
                    contradictions.append(
                        {
                            "topic": item.topic,
                            "detail": item.detail,
                            "quote_a": item.quote_a if qa_ok else "",
                            "quote_b": item.quote_b if qb_ok else "",
                            "verified": "quote_matched",
                        }
                    )
                else:
                    discarded_unanchored += 1

            for gap in parsed.missing_data_gaps:
                g_clean = gap.strip()
                if g_clean and g_clean not in missing_gaps:
                    missing_gaps.append(g_clean)

            for q in parsed.followup_questions:
                quote_ok = bool(
                    q.supporting_quote and _quote_is_anchored(q.supporting_quote, corpus_norm)
                )
                if q.supporting_quote and not quote_ok:
                    discarded_unanchored += 1
                followup_questions.append(
                    {
                        "target_role": q.target_role,
                        "question": q.question,
                        "why_it_matters": q.why_it_matters,
                        "supporting_quote": q.supporting_quote if quote_ok else "",
                    }
                )
            verification_mode = "gemini_quote_verified"
        except Exception as exc:
            logger.warning("Gap Hunter LLM fell back to deterministic analysis: %s", exc)

    return {
        "client_id": str(client.id),
        "process_id": str(process_id) if process_id else None,
        "status": "ok",
        "verification_mode": verification_mode,
        "documents_analyzed": len(docs),
        "contradictions": contradictions[:8],
        "missing_data_gaps": missing_gaps[:10],
        "followup_questions": followup_questions[:8],
        "discarded_unanchored_quotes": discarded_unanchored,
    }


# ==================== 3. ADR DEVIL'S ADVOCATE (STRICT ID GROUNDING) ====================


async def run_adr_devils_advocate(
    db: AsyncSession,
    *,
    title: str,
    context: str,
    decision: str,
    consequences: str,
    tags: list[str],
    nodes: list[dict[str, Any]],
    risks: list[dict[str, Any]],
    existing_adrs: list[dict[str, Any]],
    use_llm: bool,
    user_id: uuid.UUID | None,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
) -> dict[str, Any]:
    """Critique an ADR with Pre-Mortem & Alternatives, enforcing Strict ID Grounding."""
    valid_node_ids = {str(n["id"]) for n in nodes if n.get("id")}
    valid_risk_ids = {str(r["id"]) for r in risks if r.get("id")}
    valid_adr_ids = {str(a["id"]) for a in existing_adrs if a.get("id")}

    node_by_id = {str(n["id"]): n for n in nodes if n.get("id")}
    tag_set = {t.lower().strip() for t in tags if t.strip()}
    text_lower = f"{title} {context} {decision}".lower()

    touched_nodes = [
        n
        for n in nodes
        if n.get("id")
        and (
            any(str(t).lower() in tag_set for t in (n.get("tags") or []))
            or str(n.get("name", "")).lower() in text_lower
            or bool(n.get("critical"))
        )
    ][:6]
    high_risks = [
        r
        for r in risks
        if r.get("id")
        and str(r.get("status", "")).lower() != "resolved"
        and int(r.get("rpn", 0) or 0) >= 30
    ][:5]
    accepted_adrs = [
        a for a in existing_adrs if a.get("id") and str(a.get("status", "")).lower() == "accepted"
    ][:4]

    ref_nodes = [str(n["id"]) for n in touched_nodes]
    ref_risks = [str(r["id"]) for r in high_risks]
    ref_adrs = [str(a["id"]) for a in accepted_adrs]

    crit_names = [str(n.get("name", n["id"])) for n in touched_nodes if n.get("critical")]
    pre_mortem = [
        {
            "failure_mode": (
                f"Blast-radius cascade across critical component(s): {', '.join(crit_names)}"
                if crit_names
                else "Hidden operational coupling across mapped architecture nodes"
            ),
            "trigger": "Unverified contract change or missing fallback path during rollout.",
            "mitigation": (
                "Gate rollout behind staging toggle (`active: false`) and mandatory Go/No-Go."
            ),
        },
        {
            "failure_mode": (
                "Unresolved PFMEA risk interaction"
                if high_risks
                else "Rollback complexity under production load"
            ),
            "trigger": (
                f"{len(high_risks)} open PFMEA risk(s) overlap this program scope."
                if high_risks
                else "Decision lacks explicit reversibility criteria."
            ),
            "mitigation": "Document explicit rollback SLA and link alerts to WF-B1/WF-G1.",
        },
    ]
    alternatives = [
        {
            "option": f"Option A (Proposed): {title[:90]}",
            "pros": [
                "Directly addresses documented context",
                "Explicitly tracked via SOP 04 ADR",
            ],
            "cons": [
                f"Touches {len(touched_nodes)} component(s) and {len(high_risks)} active risk(s)"
            ],
        },
        {
            "option": "Option B (Incremental Strangler / HITL Pilot)",
            "pros": [
                "Caps blast radius to a single workflow lane first",
                "Zero downtime rollback via inactive toggle",
            ],
            "cons": ["Slightly slower full migration timeline"],
        },
    ]
    blind_spots: list[str] = []
    if not consequences.strip():
        blind_spots.append(
            "Consequences section is empty — quantify maintenance and rollback trade-offs."
        )
    if not any("pii" in t or "security" in t or "rgpd" in t for t in tag_set):
        blind_spots.append(
            "No security/RGPD tag declared — verify PII Firewall boundaries explicitly."
        )
    if accepted_adrs:
        blind_spots.append(
            f"Cross-check compatibility against {len(accepted_adrs)} already-accepted ADR(s)."
        )

    verdict_summary = (
        f"Deterministic Pre-Mortem checked {len(nodes)} architecture node(s), "
        f"{len(high_risks)} open PFMEA risk(s), and {len(accepted_adrs)} accepted ADR(s)."
    )
    verification_mode = "deterministic_local"
    stripped_invalid_ids: list[str] = []

    if (
        use_llm
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        node_lines = [
            f"- id={n['id']} | name={n.get('name')} | type={n.get('type')} "
            f"| critical={bool(n.get('critical'))}"
            for n in nodes[:25]
            if n.get("id")
        ]
        risk_lines = [
            f"- id={r['id']} | title={r.get('title')} | rpn={r.get('rpn')} "
            f"| status={r.get('status')}"
            for r in risks[:20]
            if r.get("id")
        ]
        adr_lines = [
            f"- id={a['id']} | title={a.get('title')} | status={a.get('status')}"
            for a in existing_adrs[:15]
            if a.get("id")
        ]
        try:
            gen = await safe_gemini.generate_text(
                db,
                GeminiGenerationRequest(
                    prompt=(
                        "Critique this Architecture Decision Record as a Principal Architect.\n"
                        f"TITLE: {title}\nCONTEXT: {context}\nDECISION: {decision}\n"
                        f"CONSEQUENCES: {consequences}\nTAGS: {', '.join(tags)}\n\n"
                        f"REAL ARCHITECTURE NODES:\n{chr(10).join(node_lines) or '(none)'}\n\n"
                        f"REAL PFMEA RISKS:\n{chr(10).join(risk_lines) or '(none)'}\n\n"
                        f"EXISTING ADRS:\n{chr(10).join(adr_lines) or '(none)'}\n\n"
                        "STRICT RULE: Only cite exact IDs from above in referenced_*_ids."
                    ),
                    system_instruction=(
                        "You are an ADR Devil's Advocate reviewer. Return strict JSON. "
                        "Never invent node, risk, or ADR IDs."
                    ),
                    operation="adr_devils_advocate",
                    rehydrate_response=True,
                    persist_vault=False,
                    user_id=user_id,
                    response_mime_type="application/json",
                    response_schema=AdrCriticLLMSchema,
                ),
            )
            parsed = AdrCriticLLMSchema.model_validate_json(gen.rehydrated_response)

            grounded_nodes = []
            for nid in parsed.referenced_node_ids:
                if nid in valid_node_ids:
                    grounded_nodes.append(nid)
                else:
                    stripped_invalid_ids.append(f"node:{nid}")
            grounded_risks = []
            for rid in parsed.referenced_risk_ids:
                if rid in valid_risk_ids:
                    grounded_risks.append(rid)
                else:
                    stripped_invalid_ids.append(f"risk:{rid}")
            grounded_adrs = []
            for aid in parsed.referenced_adr_ids:
                if aid in valid_adr_ids:
                    grounded_adrs.append(aid)
                else:
                    stripped_invalid_ids.append(f"adr:{aid}")

            verdict_summary = parsed.verdict_summary
            if parsed.pre_mortem_scenarios:
                pre_mortem = [s.model_dump() for s in parsed.pre_mortem_scenarios]
            if parsed.alternatives:
                alternatives = [a.model_dump() for a in parsed.alternatives]
            if parsed.blind_spots:
                blind_spots = list(parsed.blind_spots)
            ref_nodes = grounded_nodes or ref_nodes
            ref_risks = grounded_risks or ref_risks
            ref_adrs = grounded_adrs or ref_adrs
            verification_mode = "gemini_id_grounded"
        except Exception as exc:
            logger.warning("ADR Devil's Advocate fell back to deterministic critique: %s", exc)

    return {
        "verification_mode": verification_mode,
        "verdict_summary": verdict_summary,
        "pre_mortem_scenarios": pre_mortem,
        "alternatives": alternatives,
        "blind_spots": blind_spots,
        "referenced_nodes": [
            {"id": nid, "name": str(node_by_id[nid].get("name", nid))}
            for nid in ref_nodes
            if nid in node_by_id
        ],
        "referenced_risk_ids": ref_risks,
        "referenced_adr_ids": ref_adrs,
        "stripped_invalid_ids": stripped_invalid_ids,
    }
