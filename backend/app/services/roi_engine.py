from __future__ import annotations

import re
from typing import Any

from app.services.methodologies_engine import _is_automated_step

# Deterministic T-shirt sizing table (hours of local n8n/Python consulting build)
TSHIRT_HOURS: dict[str, int] = {"S": 8, "M": 24, "L": 60, "XL": 120}

_PII_ROLE_RE = re.compile(
    r"\b(finance|finanz|finanzas|legal|jurid\w*|contab\w*|factur\w*|rrhh|hr|compliance|payroll|nomin\w*)\b",
    re.IGNORECASE,
)

_HITL_CUE_RE = re.compile(
    r"\b(human[\s-]in[\s-]the[\s-]loop|hitl|aprob\w*|approv\w*|firma\w*|sign[\s-]off)\b",
    re.IGNORECASE,
)

# Word-boundary PII/legal regex prevents substring false positives (e.g., 'cif' inside 'descifrar')
_PII_NAME_RE = re.compile(
    r"\b(pii|rgpd|gdpr|dsgvo|bank\w*|banco|bancar\w*|legal|jurid\w*|financ\w*|"
    r"contab\w*|reconcil\w*|concili\w*|invoice\w*|factur\w*|albar\w*|nomin\w*|"
    r"payroll|iban|dni|cif|nif|curp|rfc|rechnung\w*|vertrag\w*)\b",
    re.IGNORECASE,
)

_OPEX_TIERS = frozenset({"HUMAN_IN_THE_LOOP", "AUTOMATE_DETERMINISTIC", "AUTOMATE_AI_AGENT"})


_VALID_TIERS = frozenset(
    {
        "ELIMINATE",
        "SIMPLIFY_STANDARDIZE",
        "KEEP_MANUAL",
        "HUMAN_IN_THE_LOOP",
        "AUTOMATE_DETERMINISTIC",
        "AUTOMATE_AI_AGENT",
    }
)


def compute_npv_3yr(net_annual_savings: float, implementation_cost: float) -> float:
    """Pure 3-year NPV at a 10% discount rate (equal annual net cash flows, year-0 investment)."""
    return round(
        sum(float(net_annual_savings) / (1.10**yr) for yr in (1, 2, 3))
        - float(implementation_cost),
        2,
    )


# Share of the modeled savings assumed to be realised in practice. Models describe the designed
# steady state; pilots rarely reach it (exceptions, review of AI output, adoption ramp). Every
# headline projection uses this rate; the full model is reported as the design ceiling.
PROJECTION_CAPTURE_RATE = 0.5


def conservative_projection_from(
    annual_hard_savings: float, annual_opex: float, implementation_cost: float
) -> dict[str, Any]:
    """Conservative projection: capture rate on modeled savings, full OPEX and build cost."""
    hard = round(max(0.0, float(annual_hard_savings)) * PROJECTION_CAPTURE_RATE, 2)
    impl_cost = round(max(0.0, float(implementation_cost)), 2)
    net_annual = round(hard - max(0.0, float(annual_opex)), 2)
    payback: float | None = None
    if net_annual > 0.0:
        payback = 0.0 if impl_cost == 0.0 else round(impl_cost / (net_annual / 12.0), 1)
    return {
        "capture_rate": PROJECTION_CAPTURE_RATE,
        "annual_hard_savings": hard,
        "implementation_cost": impl_cost,
        "net_annual_savings": net_annual,
        "npv_3yr": compute_npv_3yr(net_annual, impl_cost),
        "payback_months": payback,
    }


def with_projection(recommendations: dict[str, Any]) -> dict[str, Any]:
    """Add the conservative projection to a stored recommendation set that predates it."""
    summary = recommendations.get("summary")
    if not isinstance(summary, dict) or isinstance(summary.get("projection"), dict):
        return recommendations
    projection = conservative_projection_from(
        float(summary.get("total_annual_hard_savings") or 0.0),
        float(summary.get("annual_maintenance_opex") or 0.0),
        float(summary.get("total_implementation_cost") or 0.0),
    )
    return {**recommendations, "summary": {**summary, "projection": projection}}


def _clamp_rubric(val: Any, fallback: int) -> int:
    try:
        parsed = int(val)
    except (TypeError, ValueError):
        return fallback
    return max(1, min(5, parsed))


def _score_rubrics(
    node: dict[str, Any],
    *,
    error_rate_pct: float,
    bpr_required: bool,
) -> dict[str, int]:
    """Infer D1..D7 (1-5) deterministically from step metadata (or accept clamped overrides)."""
    name_l = str(node.get("name", "")).lower()
    ntype = str(node.get("type", "service")).lower()
    role_l = str(node.get("role_lane", "")).lower()

    # D1: Rule Determinism | D2: Data Structure | D3: API Readiness | D4: Stability
    # D5: Exception Rate   | D6: Legal/PII Sensitivity | D7: Human Empathy
    is_manual = any(
        k in name_l
        for k in (
            "manual",
            "excel",
            "re-key",
            "rekey",
            "copy",
            "copiar",
            "pegar",
            "a mano",
            "hoja",
            "email",
            "correo",
            "whatsapp",
        )
    )
    is_ai_doc = any(
        k in name_l
        for k in (
            "ocr",
            "triage",
            "gemini",
            "classif",
            "clasif",
            "extract",
            "extraer",
            "review",
            "revis",
            "analiz",
            "lectura",
            "resum",
            "klassif",
        )
    )
    is_hitl_cue = bool(_HITL_CUE_RE.search(name_l))
    is_pii = is_hitl_cue or bool(_PII_NAME_RE.search(name_l))
    is_empathy = any(
        k in name_l
        for k in (
            "negoti",
            "negoci",
            "counsel",
            "coach",
            "sales call",
            "llamada",
            "escalat",
            "reclam",
            "disput",
            "verhandl",
        )
    )

    d1 = 4 if ntype in {"service", "database", "queue"} or "router" in name_l else 3
    if ntype in {"database", "service"} and not is_ai_doc:
        d2 = 4
    elif is_ai_doc or "email" in name_l or "correo" in name_l or "whatsapp" in name_l:
        d2 = 2
    else:
        d2 = 3
    d3 = 4 if ntype in {"service", "database", "external"} else (2 if is_manual else 3)
    d4 = 2 if bpr_required else (4 if ntype != "frontend" else 3)
    d5 = 4 if error_rate_pct >= 12.0 else (3 if error_rate_pct >= 5.0 else 1)
    d6 = 4 if is_pii or bool(_PII_ROLE_RE.search(role_l)) else 2
    d7 = 4 if is_empathy else 1

    overrides = node.get("rubrics") if isinstance(node.get("rubrics"), dict) else {}
    return {
        "D1_rule_determinism": _clamp_rubric(overrides.get("D1"), d1),
        "D2_data_structure": _clamp_rubric(overrides.get("D2"), d2),
        "D3_api_readiness": _clamp_rubric(overrides.get("D3"), d3),
        "D4_process_stability": _clamp_rubric(overrides.get("D4"), d4),
        "D5_exception_rate": _clamp_rubric(overrides.get("D5"), d5),
        "D6_legal_pii_sensitivity": _clamp_rubric(overrides.get("D6"), d6),
        "D7_human_empathy": _clamp_rubric(overrides.get("D7"), d7),
    }


def _classify_6_tier(
    *,
    va_class: str,
    rubrics: dict[str, int],
    bpr_required: bool,
    fmea_severity: int,
    error_rate_pct: float,
) -> tuple[str, float, float, str]:
    """Strict 6-Tier Automation Classifier following blueprint precedence ('Lean First')."""
    d1 = rubrics["D1_rule_determinism"]
    d2 = rubrics["D2_data_structure"]
    d3 = rubrics["D3_api_readiness"]
    d4 = rubrics["D4_process_stability"]
    d5 = rubrics["D5_exception_rate"]
    d6 = rubrics["D6_legal_pii_sensitivity"]
    d7 = rubrics["D7_human_empathy"]

    das = round(((d1 * 0.35 + d2 * 0.30 + d3 * 0.25 + d4 * 0.10) / 5.0) * 100.0, 1)
    ais = round((((6 - d2) * 0.35 + d3 * 0.25 + (6 - d7) * 0.20 + d5 * 0.20) / 5.0) * 100.0, 1)

    # Precedence 1: ELIMINATE
    if va_class == "NVA" and d6 <= 2:
        return (
            "ELIMINATE",
            das,
            ais,
            "Non-value-added step with no legal/PII mandate. Remove for 100% immediate savings.",
        )
    # Precedence 2: KEEP_MANUAL (never override high-empathy customer steps with BPR)
    if d7 >= 4:
        return (
            "KEEP_MANUAL",
            das,
            ais,
            "High human empathy required. Keep human-led to preserve client trust.",
        )
    # Precedence 3: SIMPLIFY_STANDARDIZE
    if d4 <= 2 or bpr_required:
        return (
            "SIMPLIFY_STANDARDIZE",
            das,
            ais,
            "Process unstable or BPR gate triggered. Standardize SOP & Poka-Yoke before coding.",
        )
    # Precedence 4: HUMAN_IN_THE_LOOP (requires PII/legal risk, critical+sensitive, or >25% error)
    if d6 >= 4 or (fmea_severity >= 5 and d6 >= 3) or error_rate_pct > 25.0:
        return (
            "HUMAN_IN_THE_LOOP",
            das,
            ais,
            "High PII/FMEA impact. Use n8n + PII-safe Gemini draft + 1-click human approval.",
        )
    # Precedence 5: AUTOMATE_DETERMINISTIC
    if d1 >= 4 and d2 >= 4 and d3 >= 3 and das >= 70.0:
        return (
            "AUTOMATE_DETERMINISTIC",
            das,
            ais,
            "Clear rules & structured APIs. Build pure local n8n workflow (zero LLM latency/cost).",
        )
    # Precedence 6: AUTOMATE_AI_AGENT
    if d2 in {2, 3} and ais >= 60.0:
        return (
            "AUTOMATE_AI_AGENT",
            das,
            ais,
            "Semi/unstructured inputs. Deploy n8n + PII-redacted Gemini JSON + Pydantic validator.",
        )
    return (
        "SIMPLIFY_STANDARDIZE",
        das,
        ais,
        "Standardize input schema (Poka-Yoke) & SOP before building local n8n automation.",
    )


def build_automation_recommendations(
    *,
    volume_per_month: int,
    error_rate_pct: float,
    hourly_rate: float,
    nodes: list[dict[str, Any]],
    meth_eval: dict[str, Any],
    consultant_hourly_cost: float = 65.0,
    scenario_multiplier: float = 1.0,
    process_status: str = "as_is",
    monthly_retainer: float = 0.0,
) -> dict[str, Any]:
    """Compute per-step 6-Tier recommendations, CFO-proof hard ROI, net Payback, and Quadrants."""
    bpr_required = bool(meth_eval["methodologies"]["bpr"]["bpr_required"])
    bottleneck_id = str(meth_eval["methodologies"]["toc"]["primary_bottleneck"]["node_id"])
    va_by_id = {
        s["node_id"]: s["classification"] for s in meth_eval["methodologies"]["timwoods"]["steps"]
    }
    fmea_modes = meth_eval["methodologies"]["pfmea"]["failure_modes"]
    fmea_by_id = {f["node_id"]: int(f["severity"]) for f in fmea_modes}

    safe_mult = max(0.5, min(2.0, float(scenario_multiplier)))
    raw_vol = max(0, int(volume_per_month or 0))
    vol = int(round(raw_vol * safe_mult)) if raw_vol > 0 else 0
    safe_rate = max(0.0, float(hourly_rate or 0.0))
    safe_consultant_cost = max(0.0, float(consultant_hourly_cost or 0.0))
    err_frac = max(0.0, min(1.0, float(error_rate_pct or 0.0) / 100.0))

    recommendations: list[dict[str, Any]] = []
    total_monthly_hours = 0.0
    total_monthly_wait_hours = 0.0
    total_annual_savings = 0.0
    total_impl_cost = 0.0
    opex_eligible_impl_cost = 0.0

    for idx, n in enumerate(nodes or []):
        if not isinstance(n, dict):
            continue
        nid = str(n.get("id") or f"step_{idx + 1}")
        dur = max(0.0, float(n.get("duration_min", 0.0) or 0.0))
        wait_min = max(0.0, float(n.get("wait_min", 0.0) or 0.0))
        total_monthly_wait_hours += (vol * wait_min) / 60.0
        va_class = va_by_id.get(nid, "VA")
        fmea_sev = fmea_by_id.get(nid, 3)
        already_automated = _is_automated_step(n, process_status)
        rubrics = _score_rubrics(n, error_rate_pct=error_rate_pct, bpr_required=bpr_required)
        tier, das, ais, rationale = _classify_6_tier(
            va_class=va_class,
            rubrics=rubrics,
            bpr_required=bpr_required,
            fmea_severity=fmea_sev,
            error_rate_pct=error_rate_pct,
        )
        # HITL: a consultant-chosen lean_action (To-Be editor) overrides the inferred tier
        if str(n.get("lean_action") or "") in _VALID_TIERS:
            tier = str(n["lean_action"])
            rationale = "Human override (HITL)"

        # Conservative per-tier labor & rework reduction factors (0 incremental ROI if automated)
        if already_automated:
            reduction_factor = 0.0
            rework_reduction = 0.0
            rationale = "Step is already automated; excluded from incremental build ROI."
        else:
            reduction_factor = {
                "ELIMINATE": 1.00,
                "SIMPLIFY_STANDARDIZE": 0.35,
                "KEEP_MANUAL": 0.0,
                "HUMAN_IN_THE_LOOP": 0.65,
                "AUTOMATE_DETERMINISTIC": 0.85,
                "AUTOMATE_AI_AGENT": 0.72,
            }[tier]
            rework_reduction = {
                "ELIMINATE": 1.00,
                "SIMPLIFY_STANDARDIZE": 0.45,
                "KEEP_MANUAL": 0.0,
                "HUMAN_IN_THE_LOOP": 0.70,
                "AUTOMATE_DETERMINISTIC": 0.85,
                "AUTOMATE_AI_AGENT": 0.65,
            }[tier]

        base_hours_mo = (vol * dur) / 60.0
        saved_active_mo = base_hours_mo * reduction_factor
        saved_rework_mo = base_hours_mo * err_frac * 0.75 * rework_reduction
        monthly_hours_saved = round(saved_active_mo + saved_rework_mo, 2)
        annual_labor_savings = round(saved_active_mo * 12.0 * safe_rate, 2)
        annual_copq_savings = round(saved_rework_mo * 12.0 * safe_rate, 2)
        annual_hard_savings = round(annual_labor_savings + annual_copq_savings, 2)

        # Complexity (ICS 1-100) & T-shirt build hours
        is_bottleneck = nid == bottleneck_id
        ics = round(
            min(
                100.0,
                (6 - rubrics["D3_api_readiness"]) * 12.0
                + rubrics["D6_legal_pii_sensitivity"] * 8.0
                + (25.0 if tier == "AUTOMATE_AI_AGENT" else 10.0)
                + (0.0 if tier == "ELIMINATE" else 12.0),
            ),
            1,
        )
        if already_automated or tier in {"ELIMINATE", "KEEP_MANUAL"} or ics <= 30:
            size = "S"
        elif ics <= 55:
            size = "M"
        elif ics <= 78:
            size = "L"
        else:
            size = "XL"
        if already_automated or tier == "KEEP_MANUAL":
            impl_hours = 0
        elif tier == "ELIMINATE":
            impl_hours = 2
        else:
            impl_hours = TSHIRT_HOURS[size]
        impl_cost = round(impl_hours * safe_consultant_cost, 2)

        step_opex = (
            round(impl_cost * 0.15, 2)
            if (tier in _OPEX_TIERS and not already_automated)
            else 0.0
        )
        step_net_annual = round(annual_hard_savings - step_opex, 2)
        if impl_cost == 0.0 and step_net_annual > 0.0:
            payback_months: float | None = 0.0
        elif step_net_annual > 0.0:
            payback_months = round(impl_cost / (step_net_annual / 12.0), 1)
        else:
            payback_months = None

        year1_roi_pct = (
            round(((step_net_annual - impl_cost) / impl_cost) * 100.0, 1)
            if impl_cost > 0
            else (999.0 if step_net_annual > 0 else 0.0)
        )

        # Impact vs. Effort Quadrant (with 1.25x TOC bottleneck priority multiplier)
        impact_score = annual_hard_savings * (1.25 if is_bottleneck else 1.0)
        if (
            already_automated
            or tier == "KEEP_MANUAL"
            or payback_months is None
            or (payback_months > 18.0 and not is_bottleneck)
        ):
            quadrant = "DEFER_AVOID"
        elif impact_score >= 4000.0 and impl_hours <= 24:
            quadrant = "QUICK_WIN"
        elif impact_score >= 4000.0:
            quadrant = "STRATEGIC_BET"
        else:
            quadrant = "FILL_IN"

        recommendations.append(
            {
                "node_id": nid,
                "step_name": str(n.get("name", nid)),
                "role_lane": str(n.get("role_lane", "Operations")),
                "va_classification": va_class,
                "already_automated": already_automated,
                "is_toc_bottleneck": is_bottleneck,
                "rubrics": rubrics,
                "das_score": das,
                "ais_score": ais,
                "recommended_tier": tier,
                "rationale": rationale,
                "monthly_hours_saved": monthly_hours_saved,
                "annual_labor_savings": annual_labor_savings,
                "annual_copq_savings": annual_copq_savings,
                "annual_hard_savings": annual_hard_savings,
                "ics_score": ics,
                "tshirt_size": size,
                "implementation_hours": impl_hours,
                "implementation_cost": impl_cost,
                "payback_months": payback_months,
                "year1_roi_pct": year1_roi_pct,
                "quadrant": quadrant,
            }
        )

    recommendations.sort(
        key=lambda r: (
            0 if r["quadrant"] == "QUICK_WIN" else (1 if r["quadrant"] == "STRATEGIC_BET" else 2),
            -r["annual_hard_savings"],
        )
    )

    # Strictly aggregate ONLY actionable (non-DEFER_AVOID) investments — never inject rejected steps
    actionable = [r for r in recommendations if r["quadrant"] != "DEFER_AVOID"]
    for r in actionable:
        total_monthly_hours += float(r["monthly_hours_saved"])
        total_annual_savings += float(r["annual_hard_savings"])
        total_impl_cost += float(r["implementation_cost"])
        if r["recommended_tier"] in _OPEX_TIERS and not r.get("already_automated"):
            opex_eligible_impl_cost += float(r["implementation_cost"])

    # Charge 15% annual maintenance OPEX only on automation/HITL/AI software builds
    annual_opex = round(opex_eligible_impl_cost * 0.15, 2)
    annual_retainer_cost = round(max(0.0, float(monthly_retainer or 0.0)) * 12.0, 2)
    net_annual_savings = round(total_annual_savings - annual_opex, 2)
    client_net_annual_savings = round(net_annual_savings - annual_retainer_cost, 2)
    npv_3yr = compute_npv_3yr(net_annual_savings, total_impl_cost)
    client_npv_3yr = compute_npv_3yr(client_net_annual_savings, total_impl_cost)

    # Net Payback (consistent with NPV net cash flows)
    if total_impl_cost == 0.0 and net_annual_savings > 0.0:
        overall_payback: float | None = 0.0
    elif net_annual_savings > 0.0:
        overall_payback = round(total_impl_cost / (net_annual_savings / 12.0), 1)
    else:
        overall_payback = None

    if total_impl_cost == 0.0 and client_net_annual_savings > 0.0:
        client_payback: float | None = 0.0
    elif client_net_annual_savings > 0.0:
        client_payback = round(total_impl_cost / (client_net_annual_savings / 12.0), 1)
    else:
        client_payback = None

    overall_roi = (
        round(((net_annual_savings - total_impl_cost) / total_impl_cost) * 100.0, 1)
        if total_impl_cost > 0
        else 0.0
    )

    savings_by_tier: dict[str, float] = {}
    for r in actionable:
        t_key = str(r["recommended_tier"])
        savings_by_tier[t_key] = savings_by_tier.get(t_key, 0.0) + float(r["annual_hard_savings"])
    if not savings_by_tier:
        for r in recommendations:
            t_key = str(r["recommended_tier"])
            savings_by_tier[t_key] = savings_by_tier.get(t_key, 0.0) + float(
                r["annual_hard_savings"]
            )
    dominant_tier = (
        max(savings_by_tier.items(), key=lambda kv: kv[1])[0]
        if savings_by_tier
        else "SIMPLIFY_STANDARDIZE"
    )
    return {
        "summary": {
            "total_monthly_hours_saved": round(total_monthly_hours, 2),
            "monthly_wait_hours_exposed": round(total_monthly_wait_hours, 2),
            "total_annual_hard_savings": round(total_annual_savings, 2),
            "annual_maintenance_opex": annual_opex,
            "annual_retainer_cost": annual_retainer_cost,
            "net_annual_savings": net_annual_savings,
            "client_net_annual_savings": client_net_annual_savings,
            "npv_3yr": npv_3yr,
            "client_npv_3yr": client_npv_3yr,
            "total_implementation_cost": round(total_impl_cost, 2),
            "blended_payback_months": overall_payback,
            "client_payback_months": client_payback,
            "blended_year1_roi_pct": overall_roi,
            "quick_wins_count": sum(1 for r in recommendations if r["quadrant"] == "QUICK_WIN"),
            "recommended_dominant_tier": dominant_tier,
            "consultant_hourly_cost": round(safe_consultant_cost, 2),
            "scenario_multiplier": round(safe_mult, 2),
            "projection": conservative_projection_from(
                total_annual_savings, annual_opex, total_impl_cost
            ),
        },
        "step_recommendations": recommendations,
    }
