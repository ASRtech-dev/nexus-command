"""Compose the structured Executive Process & ROI Dossier from persisted results.

The composer only *reads* values already computed by deterministic code (methodologies engine,
roi_engine summary, graph VSM roll-ups). It can attach a prior, revision-matched narrative and
never calls an LLM. Its output (title, markdown, opi_snapshot["dossier"]) is sealed via
compute_report_hash and must be deterministic for the same database state.
"""

from __future__ import annotations

import re
import uuid
from typing import Any

import networkx as nx
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.crm import BusinessProcess, Client
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import ProcessAnalysisRun
from app.services.process_documents import COMPARISON, document_events, process_signature
from app.services.roi_engine import conservative_projection_from

DOSSIER_SCHEMA = "nexus.dossier.v1"
DOSSIER_REPORT_TYPE = "executive_summary"
MAX_DOSSIER_STEPS = 60
TO_BE_AUDIT_ACTIONS = ("optimized_from_as_is", "applied_co_design_patch")

_TO_BE_PREFIX_RE = re.compile(r"^\[To-Be [^\]]*\]\s*")

TIER_ACTIONS: dict[str, str] = {
    "ELIMINATE": "Eliminate (non-value-adding)",
    "SIMPLIFY_STANDARDIZE": "Simplify & standardise",
    "KEEP_MANUAL": "Keep manual",
    "HUMAN_IN_THE_LOOP": "Assist with human approval",
    "AUTOMATE_DETERMINISTIC": "Automate (rule-based)",
    "AUTOMATE_AI_AGENT": "AI-assisted, human-reviewed",
}

VALUE_CLASS_LABELS: dict[str, str] = {
    "VA": "Value-adding",
    "BNVA": "Business-required",
    "BVA": "Business-required",
    "NVA": "Non-value-adding",
}

_ASSISTED_TIERS = frozenset({"HUMAN_IN_THE_LOOP", "AUTOMATE_DETERMINISTIC", "AUTOMATE_AI_AGENT"})

RACI_ROLES = ["Consultant", "Process owner", "Client sponsor", "Nexus AI agent (proposes only)"]
RACI_MATRIX: list[dict[str, Any]] = [
    {"activity": "Analyse", "cells": ["R/A", "C", "I", "C"]},
    {"activity": "Modify", "cells": ["R", "A", "I", "C"]},
    {"activity": "Validate", "cells": ["C", "R/A", "I", "-"]},
    {"activity": "Sign off", "cells": ["I", "C", "R/A", "-"]},
]

RISKS_AND_CONTROLS: list[dict[str, str]] = [
    {
        "risk": "Incorrect data written to the ERP",
        "control": "A person reviews and approves every ERP write (human-in-the-loop) "
        "before it happens.",
    },
    {
        "risk": "AI output acted on without review",
        "control": "Verified AI agents are configured with can_auto_approve = false; "
        "they propose, people decide.",
    },
    {
        "risk": "Automation running before sign-off",
        "control": "Every proposed n8n workflow ships inactive (active: false) and is only "
        "activated after explicit approval.",
    },
    {
        "risk": "Personal data leaving the company",
        "control": "Reversible pseudonymization and data minimisation (GDPR Art. 4(5) / "
        "Art. 32) are applied before any optional cloud LLM call.",
    },
    {
        "risk": "Names in free text not detected",
        "control": "EgressGuard validates structured identifiers (emails, IBAN, tax IDs, "
        "cards, phones, client blocklist); free-text person and organisation names are not "
        "guaranteed to be caught, so drafts stay under human review.",
    },
    {
        "risk": "Estimates treated as guarantees",
        "control": "Figures are deterministic estimates from the stated assumptions; they "
        "are re-measured after the pilot before any wider rollout.",
    },
]


class DossierCompositionError(Exception):
    """Raised when the dossier cannot be composed (missing process or analysis)."""

    def __init__(self, message: str, *, status_code: int) -> None:
        super().__init__(message)
        self.status_code = status_code


def currency_for_country(country: str | None) -> str:
    """Same rule as the SOW builder (automation.py)."""
    return "USD" if (country or "").upper() in {"US", "MX"} else "EUR"


def format_money(value: Any, currency: str) -> str:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return "n/a"
    symbol = {"EUR": "€", "USD": "$", "GBP": "£"}.get(currency)
    amount = f"{abs(float(value)):,.0f}"
    sign = "-" if float(value) < 0 else ""
    return f"{sign}{symbol}{amount}" if symbol else f"{sign}{amount} {currency}"


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _clean_step_name(name: str) -> str:
    return _TO_BE_PREFIX_RE.sub("", name).strip() or name


def _ordered_nodes(nodes: list[dict[str, Any]], edges: list[dict[str, Any]]) -> list[dict]:
    """Stable topological order (falls back to stored order for cyclic graphs)."""
    index = {str(n.get("id") or f"step_{i + 1}"): i for i, n in enumerate(nodes)}
    graph = nx.DiGraph()
    graph.add_nodes_from(index)
    for e in edges:
        src = str(e.get("source") or e.get("source_node_id") or "")
        tgt = str(e.get("target") or e.get("target_node_id") or "")
        if src in index and tgt in index and src != tgt:
            graph.add_edge(src, tgt)
    try:
        order = list(nx.lexicographical_topological_sort(graph, key=lambda k: index[k]))
    except nx.NetworkXUnfeasible:
        order = sorted(index, key=lambda k: index[k])
    by_id = {str(n.get("id") or f"step_{i + 1}"): n for i, n in enumerate(nodes)}
    return [by_id[k] for k in order]


async def _latest_run(db: AsyncSession, process_id: uuid.UUID) -> ProcessAnalysisRun | None:
    return (
        await db.execute(
            select(ProcessAnalysisRun)
            .where(ProcessAnalysisRun.process_id == process_id)
            .order_by(desc(ProcessAnalysisRun.created_at))
            .limit(1)
        )
    ).scalar_one_or_none()


async def _get_process(db: AsyncSession, process_id: Any) -> BusinessProcess | None:
    try:
        pid = process_id if isinstance(process_id, uuid.UUID) else uuid.UUID(str(process_id))
    except ValueError:
        return None
    return (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == pid))
    ).scalar_one_or_none()


def _lineage_source(proc: BusinessProcess) -> str | None:
    lineage = (proc.last_analysis or {}).get("lineage") if proc.last_analysis else None
    if isinstance(lineage, dict) and lineage.get("source_process_id"):
        return str(lineage["source_process_id"])
    return None


async def _to_be_audit_links(db: AsyncSession) -> list[tuple[str, str]]:
    """(to_be_process_id, source_process_id) pairs from the append-only audit trail."""
    rows = (
        (
            await db.execute(
                select(AuditEvent)
                .where(
                    AuditEvent.entity_type == "business_process",
                    AuditEvent.action.in_(TO_BE_AUDIT_ACTIONS),
                )
                .order_by(desc(AuditEvent.created_at))
                .limit(500)
            )
        )
        .scalars()
        .all()
    )
    links: list[tuple[str, str]] = []
    for row in rows:
        src = (row.payload or {}).get("source_process_id")
        if src:
            links.append((str(row.entity_id), str(src)))
    return links


async def _resolve_as_is_and_to_be(
    db: AsyncSession, proc: BusinessProcess
) -> tuple[BusinessProcess, BusinessProcess | None]:
    links: list[tuple[str, str]] | None = None

    # 1) Is the selected process itself a To-Be? (column first, then lineage, then audit trail)
    source_id = getattr(proc, "source_process_id", None) or _lineage_source(proc)
    if not source_id:
        links = await _to_be_audit_links(db)
        source_id = next((src for tb, src in links if tb == str(proc.id)), None)
    if source_id and str(source_id) != str(proc.id):
        as_is = await _get_process(db, source_id)
        if as_is is not None and as_is.client_id == proc.client_id:
            return as_is, proc

    # 2) Selected process is the As-Is: find its most recent To-Be
    siblings = (
        (
            await db.execute(
                select(BusinessProcess)
                .where(BusinessProcess.client_id == proc.client_id, BusinessProcess.id != proc.id)
                .order_by(desc(BusinessProcess.created_at))
            )
        )
        .scalars()
        .all()
    )
    for cand in siblings:
        cand_src = getattr(cand, "source_process_id", None) or _lineage_source(cand)
        if cand_src and str(cand_src) == str(proc.id):
            return proc, cand
    if links is None:
        links = await _to_be_audit_links(db)
    linked = {tb for tb, src in links if src == str(proc.id)}
    for cand in siblings:
        if str(cand.id) in linked:
            return proc, cand
    return proc, None


def _vsm_lead_time(proc: BusinessProcess | None) -> float | None:
    if proc is None:
        return None
    vsm = (proc.last_analysis or {}).get("vsm_summary") if proc.last_analysis else None
    if isinstance(vsm, dict):
        return _num(vsm.get("lead_time_min"))
    return None


def _build_steps(
    as_is: BusinessProcess,
    to_be: BusinessProcess | None,
    recs: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool]:
    rec_by_id = {str(r.get("node_id")): r for r in recs}
    as_is_nodes = _ordered_nodes(list(as_is.graph_nodes or []), list(as_is.graph_edges or []))
    to_be_ids: set[str] | None = None
    eliminated_lineage: set[str] = set()
    if to_be is not None:
        to_be_ids = {str(n.get("id")) for n in (to_be.graph_nodes or [])}
        lineage = (to_be.last_analysis or {}).get("lineage") if to_be.last_analysis else None
        if isinstance(lineage, dict):
            eliminated_lineage = {str(x) for x in lineage.get("eliminated_steps") or []}

    as_is_steps: list[dict[str, Any]] = []
    for i, n in enumerate(as_is_nodes[:MAX_DOSSIER_STEPS]):
        nid = str(n.get("id") or f"step_{i + 1}")
        rec = rec_by_id.get(nid, {})
        tier = str(rec.get("recommended_tier") or "")
        if to_be_ids is not None:
            eliminated = nid in eliminated_lineage or nid not in to_be_ids
        else:
            eliminated = tier == "ELIMINATE"
        va = str(rec.get("va_classification") or "")
        as_is_steps.append(
            {
                "id": nid,
                "name": _clean_step_name(str(n.get("name") or nid)),
                "lane": str(n.get("role_lane") or rec.get("role_lane") or "Operations"),
                "value_class": va,
                "value_class_label": VALUE_CLASS_LABELS.get(va, va or "n/a"),
                "time_min": _num(n.get("duration_min")),
                "wait_min": _num(n.get("wait_min")),
                "tier": tier,
                "action": TIER_ACTIONS.get(tier, tier.replace("_", " ").title() or "n/a"),
                "bottleneck": bool(rec.get("is_toc_bottleneck")),
                "eliminated": eliminated,
                "annual_savings": _num(rec.get("annual_hard_savings")),
                "quadrant": str(rec.get("quadrant") or ""),
            }
        )

    projected = to_be is None
    to_be_steps: list[dict[str, Any]] = []
    if to_be is not None:
        to_be_nodes = _ordered_nodes(list(to_be.graph_nodes or []), list(to_be.graph_edges or []))
        for i, n in enumerate(to_be_nodes[:MAX_DOSSIER_STEPS]):
            nid = str(n.get("id") or f"step_{i + 1}")
            tier = str(rec_by_id.get(nid, {}).get("recommended_tier") or "")
            to_be_steps.append(
                {
                    "id": nid,
                    "name": _clean_step_name(str(n.get("name") or nid)),
                    "lane": str(n.get("role_lane") or "Operations"),
                    "time_min": _num(n.get("duration_min")),
                    "wait_min": _num(n.get("wait_min")),
                    "tier": tier,
                    "action": TIER_ACTIONS.get(tier, "Redesigned step"),
                    "automated": bool(n.get("automated")) or tier in _ASSISTED_TIERS,
                    "eliminated": False,
                }
            )
    else:
        for s in as_is_steps:
            if s["eliminated"]:
                continue
            to_be_steps.append(
                {
                    "id": s["id"],
                    "name": s["name"],
                    "lane": s["lane"],
                    "time_min": None,
                    "wait_min": None,
                    "tier": s["tier"],
                    "action": s["action"],
                    "automated": s["tier"] in _ASSISTED_TIERS,
                    "eliminated": False,
                }
            )
    return as_is_steps, to_be_steps, projected


def _methodology_block(results: dict[str, Any]) -> dict[str, Any]:
    sigma = results.get("sigma_copq") or {}
    pfmea = results.get("pfmea") or {}
    toc = results.get("toc") or {}
    bottleneck = toc.get("primary_bottleneck") or {}
    bpr = results.get("bpr") or {}
    vsm = results.get("vsm") or {}
    return {
        "sigma_level": _num(sigma.get("sigma_level")),
        "dpmo": _num(sigma.get("dpmo")),
        "first_pass_yield_pct": _num(sigma.get("first_pass_yield_pct")),
        "annual_copq": _num(sigma.get("annual_copq")),
        "pfmea_max_rpn": _num(pfmea.get("max_rpn")),
        "pfmea_critical_modes": _num(pfmea.get("critical_modes_count")),
        "toc_bottleneck": _clean_step_name(str(bottleneck.get("name") or "n/a")),
        "toc_bottleneck_wait_min": _num(bottleneck.get("wait_min")),
        "bpr_required": bool(bpr.get("bpr_required")),
        "bpr_verdict": str(bpr.get("verdict") or ""),
        "vsm_lead_time_min": _num(vsm.get("lead_time_min")),
        "vsm_process_time_min": _num(vsm.get("total_process_time_min")),
        "vsm_value_add_ratio_pct": _num(vsm.get("value_add_ratio_pct")),
        "vsm_pce_pct": _num(vsm.get("process_cycle_efficiency_pct")),
    }


_ROI_KEYS = (
    "total_annual_hard_savings",
    "annual_maintenance_opex",
    "net_annual_savings",
    "annual_retainer_cost",
    "client_net_annual_savings",
    "total_implementation_cost",
    "npv_3yr",
    "client_npv_3yr",
    "blended_payback_months",
    "client_payback_months",
    "blended_year1_roi_pct",
    "total_monthly_hours_saved",
    "monthly_wait_hours_exposed",
    "quick_wins_count",
    "recommended_dominant_tier",
    "consultant_hourly_cost",
    "scenario_multiplier",
)


def _fmt_minutes(value: float | None) -> str:
    if value is None:
        return "n/a"
    if value >= 120:
        return f"{value / 60:.1f} h"
    return f"{value:,.0f} min"


def _build_markdown(
    *,
    client: Client,
    as_is: BusinessProcess,
    roi: dict[str, Any],
    currency: str,
    kpis: dict[str, Any],
    methodology: dict[str, Any],
    as_is_steps: list[dict[str, Any]],
    next_steps: list[str],
) -> str:
    def m(key: str) -> str:
        return format_money(roi.get(key), currency)

    payback = roi.get("blended_payback_months")
    payback_txt = f"{payback} months" if payback is not None else "not reached"
    proj = dict(roi.get("projection") or {})
    proj_payback = proj.get("payback_months")
    proj_payback_txt = f"{proj_payback} months" if proj_payback is not None else "not reached"
    capture_pct = f"{float(proj.get('capture_rate') or 0.0):.0%}"
    bullets = [
        f"Conservative projection ({capture_pct} of the modeled savings realised): "
        f"{format_money(proj.get('net_annual_savings'), currency)} net per year, 3-year NPV "
        f"{format_money(proj.get('npv_3yr'), currency)}, payback {proj_payback_txt}.",
        f"Design ceiling (full model): gross annual savings of "
        f"{m('total_annual_hard_savings')} (labour and cost of poor quality); "
        f"{m('net_annual_savings')} per year after the 15% maintenance OPEX.",
        f"Design ceiling 3-year NPV at 10%: {m('npv_3yr')} on an implementation cost of "
        f"{m('total_implementation_cost')}; operational payback: {payback_txt}.",
        f"Process health (OPI-P) is {kpis['opi_p']}/100 ({kpis['opi_p_status']}); the main "
        f'constraint is "{methodology["toc_bottleneck"]}".',
    ]
    if methodology["bpr_required"]:
        bullets.append("Redesign the flow and remove non-value-adding steps before automating.")
    else:
        bullets.append("The baseline is suitable for targeted Lean improvements and automation.")
    bullets.append(
        "A person approves every ERP write; proposed workflows stay inactive until sign-off."
    )

    lines = [
        f"# Executive Process & ROI Dossier — {as_is.name}",
        f"**Company:** {client.name} ({client.industry}) · **Department:** {as_is.department}",
        "",
        "## Executive summary",
        *[f"- {b}" for b in bullets],
        "",
        "## Financial summary",
        "| Item | Value |",
        "| :--- | ---: |",
        f"| Projected net annual savings (conservative, {capture_pct}) | "
        f"{format_money(proj.get('net_annual_savings'), currency)} |",
        f"| Projected 3-year NPV (conservative) | {format_money(proj.get('npv_3yr'), currency)} |",
        f"| Projected payback (conservative) | {proj_payback_txt} |",
        f"| Gross annual savings (design ceiling) | {m('total_annual_hard_savings')} |",
        f"| Maintenance OPEX (15% of automation build) | {m('annual_maintenance_opex')} |",
        f"| Net annual savings | {m('net_annual_savings')} |",
        f"| Governance retainer (annual) | {m('annual_retainer_cost')} |",
        f"| Client net annual savings | {m('client_net_annual_savings')} |",
        f"| Implementation cost | {m('total_implementation_cost')} |",
        f"| 3-year NPV (10%) | {m('npv_3yr')} |",
        f"| Payback (operational) | {payback_txt} |",
        "",
        "## Process steps (As-Is)",
        "| Step | Value class | Time | Recommended action |",
        "| :--- | :--- | ---: | :--- |",
        *[
            f"| {s['name']}{' (constraint)' if s['bottleneck'] else ''} | "
            f"{s['value_class_label']} | {_fmt_minutes(s['time_min'])} | {s['action']} |"
            for s in as_is_steps
        ],
        "",
        "## Next steps",
        *[f"{i}. {s}" for i, s in enumerate(next_steps, start=1)],
        "",
        "Personal data is protected by reversible pseudonymization and data minimisation "
        "(GDPR Art. 4(5) / Art. 32).",
    ]
    return "\n".join(lines)


async def compose_process_dossier(db: AsyncSession, process_id: Any, actor: str) -> dict[str, Any]:
    """Return {title, report_type, client_id, program_id, content_markdown, opi_snapshot}."""
    proc = await _get_process(db, process_id)
    if proc is None:
        raise DossierCompositionError("Process not found.", status_code=404)
    client = (
        await db.execute(select(Client).where(Client.id == proc.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise DossierCompositionError("Client not found.", status_code=404)

    run = await _latest_run(db, proc.id)
    if run is None:
        raise DossierCompositionError(
            "Run the 17 methodologies + ROI analysis for this process first.", status_code=409
        )
    roi_eval = dict(run.automation_recommendations or {})
    summary = dict(roi_eval.get("summary") or {})
    if not summary:
        raise DossierCompositionError(
            "The latest analysis run has no ROI summary; re-run the analysis.", status_code=409
        )

    as_is, to_be = await _resolve_as_is_and_to_be(db, proc)
    as_is_run = run if as_is.id == proc.id else (await _latest_run(db, as_is.id))
    to_be_run = None
    if to_be is not None:
        to_be_run = run if to_be.id == proc.id else (await _latest_run(db, to_be.id))

    recs_source = as_is_run or run
    recs = list((recs_source.automation_recommendations or {}).get("step_recommendations") or [])
    as_is_steps, to_be_steps, projected = _build_steps(as_is, to_be, recs)

    currency = currency_for_country(client.country)
    roi = {k: summary.get(k) for k in _ROI_KEYS}
    # Older runs predate the stored projection; it is derived from the same stored figures.
    roi["projection"] = summary.get("projection") or conservative_projection_from(
        float(roi.get("total_annual_hard_savings") or 0.0),
        float(roi.get("annual_maintenance_opex") or 0.0),
        float(roi.get("total_implementation_cost") or 0.0),
    )
    roi["hourly_rate"] = _num(proc.hourly_rate)
    roi["opex_rate_pct"] = 15
    roi["discount_rate_pct"] = 10
    methodology = _methodology_block(dict(run.methodology_results or {}))

    kpis = {
        "annual_hard_savings": summary.get("total_annual_hard_savings"),
        "npv_3yr": summary.get("npv_3yr"),
        "payback_months": summary.get("blended_payback_months"),
        "opi_p": run.opi_p_score,
        "opi_p_status": run.opi_p_status,
    }
    comparison = {
        "lead_time_before_min": _vsm_lead_time(as_is),
        "lead_time_after_min": _vsm_lead_time(to_be),
        "opi_p_before": as_is_run.opi_p_score if as_is_run else None,
        "opi_p_after": to_be_run.opi_p_score if to_be_run else None,
        "projected_to_be": projected,
    }

    quick_wins = [
        _clean_step_name(str(r.get("step_name"))) for r in recs if r.get("quadrant") == "QUICK_WIN"
    ][:3]
    next_steps = [
        "Process owner validates the As-Is steps, timings and volumes in this dossier.",
        (
            "Pilot the quick wins first: " + ", ".join(quick_wins) + "."
            if quick_wins
            else "Agree the first pilot step with the process owner."
        ),
        "Keep every proposed workflow inactive until the client sponsor signs off.",
        "Re-run the analysis after the pilot and compare measured results with these estimates.",
    ]

    title = f"Executive Process & ROI Dossier — {as_is.name}"[:240]
    content_markdown = _build_markdown(
        client=client,
        as_is=as_is,
        roi=roi,
        currency=currency,
        kpis=kpis,
        methodology=methodology,
        as_is_steps=as_is_steps,
        next_steps=next_steps,
    )
    dossier = {
        "schema": DOSSIER_SCHEMA,
        "currency": currency,
        "company": {
            "name": client.name,
            "industry": client.industry,
            "country": client.country,
        },
        "process": {
            "id": str(as_is.id),
            "name": as_is.name,
            "department": as_is.department,
            "volume_per_month": as_is.volume_per_month,
            "error_rate_pct": _num(as_is.error_rate_pct),
        },
        "to_be_process": ({"id": str(to_be.id), "name": to_be.name} if to_be is not None else None),
        "analysis_run": {
            "id": str(run.id),
            "process_id": str(proc.id),
            "created_by": run.created_by,
        },
        "prepared_by": actor,
        "kpis": kpis,
        "comparison": comparison,
        "as_is_steps": as_is_steps,
        "to_be_steps": to_be_steps,
        "methodology": methodology,
        "roi": roi,
        "risks_controls": RISKS_AND_CONTROLS,
        "raci": {"roles": RACI_ROLES, "rows": RACI_MATRIX},
        "next_steps": next_steps,
    }
    if to_be is not None:
        comparisons = await document_events(db, to_be, COMPARISON)
        if comparisons:
            saved = comparisons[0].payload
            if saved.get("source_signature") == process_signature(as_is, to_be):
                narrative = saved["narrative"]
                dossier["graph_comparison_narrative"] = {
                    **narrative,
                    "mode": saved["mode"],
                    "revision": saved["source_revision"],
                }
                ideas = "\n".join(f"{i}. {idea}" for i, idea in enumerate(narrative["ideas"], 1))
                content_markdown += (
                    f"\n\n## Comparison narrative · To-Be revision {saved['source_revision']}\n\n"
                    f"{narrative['differences']}\n\n"
                    f"### Assessment and trade-offs\n\n{narrative['rationale']}\n\n"
                    f"### How the To-Be works\n\n{narrative['process_explanation']}\n\n"
                    f"### Three ideas to test\n\n{ideas}"
                )
    opi_snapshot = {
        "opi_p": run.opi_p_score,
        "annual_hard_savings": summary.get("total_annual_hard_savings"),
        "payback_months": summary.get("blended_payback_months"),
        "npv_3yr": summary.get("npv_3yr"),
        "dossier": dossier,
    }
    return {
        "client_id": client.id,
        "program_id": as_is.program_id,
        "process_id": proc.id,
        "client_name": client.name,
        "title": title,
        "report_type": DOSSIER_REPORT_TYPE,
        "content_markdown": content_markdown,
        "opi_snapshot": opi_snapshot,
    }
