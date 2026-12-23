from __future__ import annotations

import math
from typing import Any

from app.services.graph_engine import analyze_process_graph

# Complete 17-Methodology Consulting Catalog (DMAIC + DMADV)
METHODOLOGY_CATALOG: list[dict[str, Any]] = [
    # Family A: Lean & Lean Six Sigma (7)
    {
        "slug": "sipoc",
        "name": "SIPOC Diagram",
        "family": "Lean & Lean Six Sigma",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 04 (External Nodes) & Teams",
        "description": "Maps Suppliers, Inputs, Process, Outputs, Customers and boundary gaps.",
    },
    {
        "slug": "timwoods",
        "name": "8 Wastes (TIMWOODS)",
        "family": "Lean & Lean Six Sigma",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 08 (Executive ROI Reports)",
        "description": "Classifies steps as VA / BNVA / NVA and quantifies monthly wasted hours.",
    },
    {
        "slug": "vsm",
        "name": "Value Stream Mapping (VSM)",
        "family": "Lean & Lean Six Sigma",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 02 & Module 08",
        "description": "Calculates Touch Time, Lead Time, VAR%, Rolled %C&A, and Little's Law WIP.",
    },
    {
        "slug": "takt_yamazumi",
        "name": "Takt Time & Yamazumi Balance",
        "family": "Lean & Lean Six Sigma",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 01 (Capacity & Teams)",
        "description": "Compares available capacity per unit against each step's cycle time.",
    },
    {
        "slug": "sigma_copq",
        "name": "DPMO, Sigma Level & COPQ",
        "family": "Lean & Lean Six Sigma",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 02 (Quality Metrics)",
        "description": "Computes DPMO, Sigma Z-score, FPY/RTY, and Cost of Poor Quality.",
    },
    {
        "slug": "ctq_tree",
        "name": "CTQ (Critical-to-Quality) Tree",
        "family": "Lean & Lean Six Sigma",
        "cycle": "DMADV",
        "nexus_mapping": "Module 02 (MetricDefinition + HealthRule)",
        "description": "Translates customer needs into quantitative SLA thresholds and rules.",
    },
    {
        "slug": "pfmea",
        "name": "Process FMEA (PFMEA)",
        "family": "Lean & Lean Six Sigma",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 03 (Technical Risks P x I x D)",
        "description": "Scores failure modes via Occurrence x Severity x Detection (RPN 1-125).",
    },
    # Family B: Root Cause & Bottlenecks (4)
    {
        "slug": "toc",
        "name": "Theory of Constraints (TOC)",
        "family": "Root Cause & Bottlenecks",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 04 (critical=true) & 1.25x ROI Multiplier",
        "description": "Finds the primary system constraint and prescribes 5 Focusing Steps.",
    },
    {
        "slug": "five_whys",
        "name": "5 Whys Causal Chain",
        "family": "Root Cause & Bottlenecks",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 05 (ADR Context)",
        "description": "Builds an acyclic root-cause chain from symptoms to structural fix.",
    },
    {
        "slug": "ishikawa_6m",
        "name": "Ishikawa (6M + 2P) Fishbone",
        "family": "Root Cause & Bottlenecks",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 03 & Module 05",
        "description": "Categorizes defect drivers across Methods, Systems, People & Data.",
    },
    {
        "slug": "pareto_80_20",
        "name": "Pareto (80/20) Vital Few",
        "family": "Root Cause & Bottlenecks",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 01 (High Criticality Initiatives)",
        "description": "Ranks steps by time+rework loss to isolate the <=80% vital few levers.",
    },
    # Family C: Modeling & Redesign (4)
    {
        "slug": "bpmn_2_0",
        "name": "BPMN 2.0 & Swimlane Complexity",
        "family": "Modeling & Redesign",
        "cycle": "DMADV",
        "nexus_mapping": "Module 04 (React Flow) & BPMN XML Export",
        "description": "Measures cross-lane handoffs, rework loops, and cyclomatic complexity.",
    },
    {
        "slug": "kaizen_pdca",
        "name": "Kaizen / PDCA + Poka-Yoke",
        "family": "Modeling & Redesign",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 02 (Trend Verification) & Module 06",
        "description": "Defines continuous PDCA loop with mistake-proofing Poka-Yoke validations.",
    },
    {
        "slug": "bpr",
        "name": "Business Process Reengineering (BPR)",
        "family": "Modeling & Redesign",
        "cycle": "DMADV",
        "nexus_mapping": "Module 05 (Mandatory Redesign ADR Gate)",
        "description": "Blocks automating broken processes when PCE < 10% and Rolled %C&A < 50%.",
    },
    {
        "slug": "service_blueprinting",
        "name": "Service Blueprinting",
        "family": "Modeling & Redesign",
        "cycle": "DMADV",
        "nexus_mapping": "Module 04 (Frontstage vs. Backstage)",
        "description": "Separates customer-visible Frontstage steps from Backstage fail points.",
    },
    # Family D: Mining & Readiness (2)
    {
        "slug": "process_mining_lite",
        "name": "Process Mining Lite (Telemetry Fit)",
        "family": "Mining & Readiness",
        "cycle": "DMAIC",
        "nexus_mapping": "Module 02 (API MetricSource & DCS)",
        "description": "Evaluates event-log readiness, p50/p90 latency baseline, and gaps.",
    },
    {
        "slug": "automation_readiness",
        "name": "7-Dimension Automation Matrix",
        "family": "Mining & Readiness",
        "cycle": "DMADV",
        "nexus_mapping": "6-Tier Automation Classifier & n8n Spawner",
        "description": "Scores D1-D7 per step to route Eliminate/Simplify/HITL/n8n/AI Agent.",
    },
]

_MANUAL_KEYWORDS = (
    "manual",
    "re-key",
    "rekey",
    "excel",
    "copy",
    "copiar",
    "pegar",
    "a mano",
    "hoja",
    "manuell",
    "kopier",
)

_EXPLICIT_WASTE_KEYWORDS = (
    "trash",
    "basura",
    "redundan",
    "duplicad",
    "espera",
    "wait",
    "warte",
    "retrabajo",
    "innecesar",
)

# Business systems of record: manual re-keying here is BNVA (automate), NOT NVA (delete)
_SYSTEM_OF_RECORD_KEYWORDS = (
    "erp",
    "crm",
    "holded",
    "odoo",
    "sap",
    "salesforce",
    "hubspot",
    "zendesk",
    "stripe",
    "jira",
    "navision",
    "sage",
    "a3erp",
    "contasol",
    "factusol",
    "database",
)

_NVA_KEYWORDS = (
    *_MANUAL_KEYWORDS,
    "trash",
    "wait",
    "espera",
    "retrabajo",
    "duplicad",
    "warte",
)

_BNVA_KEYWORDS = (
    "review",
    "revis",
    "valid",
    "check",
    "comprob",
    "verif",
    "approv",
    "aprob",
    "audit",
    "pii",
    "rgpd",
    "gdpr",
    "dsgvo",
    "ocr",
    "reconcil",
    "concili",
    "human",
    "hitl",
    "firma",
    "supervis",
    "prüf",
    "freigab",
)

_AUTO_KEYWORDS = (
    "webhook",
    "n8n",
    "fastapi",
    "automat",
    "auto ",
    "[to-be automate",
)


def _estimate_sigma_level(dpmo: float) -> float:
    """Deterministic inverse-normal approximation (1.5 sigma shift standard, 0.0-6.0)."""
    if dpmo <= 3.4:
        return 6.0
    if dpmo >= 933_193.0:
        return 0.0
    yield_rate = max(1e-6, min(0.999999, 1.0 - (dpmo / 1_000_000.0)))
    if yield_rate < 0.5:
        p = yield_rate
        sign = -1.0
    else:
        p = 1.0 - yield_rate
        sign = 1.0
    t = math.sqrt(-2.0 * math.log(p))
    c0, c1, c2 = 2.515517, 0.802853, 0.010328
    d1, d2, d3 = 1.432788, 0.189269, 0.001308
    z = sign * (t - (c0 + c1 * t + c2 * t * t) / (1.0 + d1 * t + d2 * t * t + d3 * t * t * t))
    return round(max(0.0, min(6.0, z + 1.5)), 2)


def _is_automated_step(node: dict[str, Any], process_status: str) -> bool:
    if "automated" in node and node["automated"] is not None:
        return bool(node["automated"])
    if process_status == "automated":
        return True
    name_l = str(node.get("name", "")).lower()
    if "[to-be automate" in name_l:
        return True
    # Check manual cues BEFORE type in {"database", "queue"} so manual DB/queue steps stay manual
    if any(k in name_l for k in _MANUAL_KEYWORDS):
        return False
    ntype = str(node.get("type", "service")).lower()
    return ntype in {"database", "queue"} or any(k in name_l for k in _AUTO_KEYWORDS)


def _classify_va(node: dict[str, Any]) -> str:
    name_l = str(node.get("name", "")).lower()
    # Automated To-Be steps carrying original label are no longer manual NVA waste
    if bool(node.get("automated")) or "[to-be automate" in name_l:
        if any(k in name_l for k in _BNVA_KEYWORDS):
            return "BNVA"
        return "VA"
    # Manual data entry into a required system of record (ERP/Holded/Odoo/CRM) is BNVA
    # (must be automated, not blindly deleted as ELIMINATE waste) unless explicitly redundant/trash.
    if (
        any(k in name_l for k in _SYSTEM_OF_RECORD_KEYWORDS)
        and not any(k in name_l for k in _EXPLICIT_WASTE_KEYWORDS)
    ):
        return "BNVA"
    if any(k in name_l for k in _NVA_KEYWORDS):
        return "NVA"
    if any(k in name_l for k in _BNVA_KEYWORDS):
        return "BNVA"
    return "VA"


def evaluate_17_methodologies(
    *,
    process_name: str,
    department: str,
    status: str,
    volume_per_month: int,
    avg_process_time_min: float,
    avg_wait_time_min: float,
    error_rate_pct: float,
    hourly_rate: float,
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    telemetry_latencies_ms: list[float] | None = None,
) -> dict[str, Any]:
    """Run all 17 process-improvement methodologies deterministically + compute OPI-P (0-100)."""
    graph_stats = analyze_process_graph(
        nodes=nodes,
        edges=edges,
        volume_per_month=volume_per_month,
        fallback_process_time_min=avg_process_time_min,
        fallback_wait_time_min=avg_wait_time_min,
        hourly_rate=hourly_rate,
    )
    vsm_base = graph_stats["vsm_summary"]
    total_pt = float(vsm_base["total_process_time_min"])
    lead_time = float(vsm_base["lead_time_min"])
    var_pct = float(vsm_base["value_add_ratio_pct"])

    safe_nodes = nodes or [
        {
            "id": "step_core",
            "name": process_name,
            "type": "service",
            "role_lane": department,
            "duration_min": avg_process_time_min,
            "wait_min": avg_wait_time_min,
            "critical": True,
        }
    ]
    n_steps = max(1, len(safe_nodes))
    vol = max(0, int(volume_per_month or 0))
    safe_rate = max(0.0, float(hourly_rate or 0.0))
    err_frac = max(0.0, min(1.0, float(error_rate_pct or 0.0) / 100.0))

    # 1. SIPOC
    lanes = sorted({str(n.get("role_lane") or "Operations") for n in safe_nodes})
    sipoc = {
        "suppliers": [lanes[0], "External Trigger / Client"],
        "inputs": [f"{vol} monthly transactions/requests", "Source documents & ERP records"],
        "process_steps": [str(n.get("name", n.get("id"))) for n in safe_nodes],
        "outputs": ["Processed transaction", "Audit trail & stakeholder notification"],
        "customers": [lanes[-1], "End Customer / Finance"],
        "boundary_warnings": (
            ["Single-lane process; verify external handoffs."] if len(lanes) <= 1 else []
        ),
    }

    # 2. TIMWOODS (8 Wastes) — aligned with COPQ (0.75 rework factor, no NVA double-counting)
    va_min = bnva_min = nva_min = 0.0
    step_waste: list[dict[str, Any]] = []
    auto_count = 0
    for n in safe_nodes:
        dur = max(0.0, float(n.get("duration_min", 0.0) or 0.0))
        wait = max(0.0, float(n.get("wait_min", 0.0) or 0.0))
        cat = _classify_va(n)
        if _is_automated_step(n, status):
            auto_count += 1
        if cat == "VA":
            va_min += dur
        elif cat == "BNVA":
            bnva_min += dur
        else:
            nva_min += dur
        wastes: list[str] = []
        if wait > dur * 1.5 and wait >= 10:
            wastes.append("Waiting")
        if cat == "NVA":
            wastes.append("Over-processing / Manual Motion")
        if err_frac >= 0.05:
            wastes.append("Defects / Rework")
        step_waste.append(
            {
                "node_id": str(n.get("id")),
                "name": str(n.get("name")),
                "classification": cat,
                "active_min": dur,
                "wait_min": wait,
                "wastes": wastes or ["Minimal Waste"],
            }
        )
    non_nva_pt = va_min + bnva_min
    wasted_monthly_hours = round((vol * (nva_min + (non_nva_pt * err_frac * 0.75))) / 60.0, 2)
    timwoods = {
        "va_minutes": round(va_min, 2),
        "bnva_minutes": round(bnva_min, 2),
        "nva_minutes": round(nva_min, 2),
        "wasted_monthly_hours": wasted_monthly_hours,
        "wasted_annual_cost": round(wasted_monthly_hours * 12.0 * safe_rate, 2),
        "steps": step_waste,
    }

    # 3. VSM + Little's Law (Critical-Path Lead Time & Lean PCE <= 100% on parallel DAGs)
    cp_lt = float(graph_stats["critical_path_minutes"])
    cp_set = set(graph_stats.get("critical_path_nodes", []))
    has_dag_edges = bool(graph_stats["is_dag"] and graph_stats["edge_count"] > 0 and cp_lt > 0)
    effective_lead_time = cp_lt if has_dag_edges else lead_time
    if has_dag_edges:
        cp_va_min = sum(
            max(0.0, float(n.get("duration_min", 0.0) or 0.0))
            for n in safe_nodes
            if str(n.get("id")) in cp_set and _classify_va(n) == "VA"
        )
        pce_pct = (
            round(min(100.0, (cp_va_min / effective_lead_time) * 100.0), 2)
            if effective_lead_time > 0
            else 0.0
        )
    else:
        pce_pct = (
            round(min(100.0, (va_min / effective_lead_time) * 100.0), 2)
            if effective_lead_time > 0
            else 0.0
        )

    # Compound step yields strictly bounded by RTY <= FPY
    step_yields: list[float] = []
    for n in safe_nodes:
        step_cat = _classify_va(n)
        is_auto = _is_automated_step(n, status)
        step_risk = 0.55 if step_cat == "NVA" else (0.05 if is_auto else 0.30)
        step_yields.append(max(0.0, 1.0 - min(1.0, err_frac * step_risk)))
    fpy_frac = max(0.0, 1.0 - err_frac)
    rolled_ca_frac = min(fpy_frac, math.prod(step_yields)) if step_yields else fpy_frac
    rolled_ca_pct = round(max(0.0, min(100.0, rolled_ca_frac * 100.0)), 2)

    # Monthly available working minutes (22 days * 8h * 60m = 10560)
    available_min_month = 10_560.0
    arrival_rate_per_min = vol / available_min_month
    wip_littles_law = round(arrival_rate_per_min * effective_lead_time, 2)
    vsm = {
        **vsm_base,
        "effective_lead_time_min": round(effective_lead_time, 2),
        "process_cycle_efficiency_pct": pce_pct,
        "rolled_complete_accurate_pct": rolled_ca_pct,
        "wip_littles_law_units": wip_littles_law,
    }

    # 4. Takt Time & Yamazumi (only flag human/unautomated bottlenecks exceeding Takt)
    takt_time_min = round(available_min_month / max(1, vol), 2)
    overloaded_steps = [
        {
            "node_id": str(n.get("id")),
            "name": str(n.get("name")),
            "cycle_time_min": max(0.0, float(n.get("duration_min", 0.0) or 0.0)),
            "takt_ratio": round(
                max(0.0, float(n.get("duration_min", 0.0) or 0.0)) / max(0.1, takt_time_min), 2
            ),
        }
        for n in safe_nodes
        if not _is_automated_step(n, status)
        and max(0.0, float(n.get("duration_min", 0.0) or 0.0)) > takt_time_min
    ]
    takt_yamazumi = {
        "available_minutes_per_month": available_min_month,
        "takt_time_min": takt_time_min,
        "overloaded_step_count": len(overloaded_steps),
        "overloaded_steps": overloaded_steps,
    }

    # 5. DPMO, Sigma Level & COPQ (full 0..1,000,000 DPMO scale, RTY <= FPY)
    unit_defect_frac = max(err_frac, 1.0 - rolled_ca_frac)
    dpmo = round(min(1_000_000.0, unit_defect_frac * 1_000_000.0), 1)
    sigma_level = _estimate_sigma_level(dpmo)
    fpy_pct = round(fpy_frac * 100.0, 2)
    rework_hours_month = round((vol * err_frac * total_pt * 0.75) / 60.0, 2)
    annual_copq = round(rework_hours_month * 12.0 * safe_rate, 2)
    sigma_copq = {
        "dpmo": dpmo,
        "sigma_level": sigma_level,
        "first_pass_yield_pct": fpy_pct,
        "rolled_throughput_yield_pct": rolled_ca_pct,
        "monthly_rework_hours": rework_hours_month,
        "annual_copq": annual_copq,
    }

    # 6. CTQ Tree (uses true Critical-Path effective_lead_time)
    ctq_tree = {
        "ctqs": [
            {
                "driver": "Speed / SLA",
                "metric_name": f"{process_name} Lead Time",
                "target_max": round(max(5.0, effective_lead_time * 0.35), 1),
                "unit": "duration",
            },
            {
                "driver": "Quality / Accuracy",
                "metric_name": f"{process_name} First-Pass Yield",
                "target_min": 98.0,
                "unit": "percentage",
            },
            {
                "driver": "Reliability / Automation",
                "metric_name": f"{process_name} Execution Uptime",
                "target_min": 99.5,
                "unit": "percentage",
            },
        ]
    }

    # 7. PFMEA (Full 1-5 O/S/D scales, RPN 1-125, low/medium/high/critical bands)
    pfmea_rows: list[dict[str, Any]] = []
    for n in safe_nodes:
        dur = max(0.0, float(n.get("duration_min", 0.0) or 0.0))
        wait = max(0.0, float(n.get("wait_min", 0.0) or 0.0))
        is_crit = bool(n.get("critical", False))
        va_cat = _classify_va(n)
        is_auto = _is_automated_step(n, status)
        if err_frac >= 0.25 or (va_cat == "NVA" and err_frac >= 0.12):
            occ = 5
        elif va_cat == "NVA" or err_frac >= 0.08:
            occ = 4
        elif err_frac >= 0.03:
            occ = 3
        elif is_auto:
            occ = 1
        else:
            occ = 2

        if is_crit:
            sev = 5
        elif dur >= 20 or va_cat == "BNVA":
            sev = 4
        elif dur >= 8:
            sev = 3
        elif dur >= 2:
            sev = 2
        else:
            sev = 1

        if is_auto:
            det = 1
        elif wait >= 120:
            det = 5
        elif wait >= 45:
            det = 4
        elif wait >= 15:
            det = 3
        else:
            det = 2

        rpn = occ * sev * det
        if rpn >= 80:
            rlevel = "critical"
        elif rpn >= 40:
            rlevel = "high"
        elif rpn >= 15:
            rlevel = "medium"
        else:
            rlevel = "low"
        pfmea_rows.append(
            {
                "node_id": str(n.get("id")),
                "step_name": str(n.get("name")),
                "failure_mode": (
                    "Manual data-entry error or silent queue stall"
                    if va_cat == "NVA"
                    else "API timeout / unhandled exception"
                ),
                "occurrence": occ,
                "severity": sev,
                "detection": det,
                "rpn": rpn,
                "risk_level": rlevel,
            }
        )
    pfmea_rows.sort(key=lambda r: r["rpn"], reverse=True)
    max_rpn = pfmea_rows[0]["rpn"] if pfmea_rows else 12
    pfmea = {
        "max_rpn": max_rpn,
        "critical_modes_count": sum(1 for r in pfmea_rows if r["rpn"] >= 80),
        "failure_modes": pfmea_rows,
    }

    # 8. Theory of Constraints (TOC — normalized wait share vs. active Takt utilization)
    toc_scores: list[dict[str, Any]] = []
    lt_denom = max(1.0, effective_lead_time)
    for n in safe_nodes:
        nid = str(n.get("id"))
        dur = max(0.0, float(n.get("duration_min", 0.0) or 0.0))
        wait = max(0.0, float(n.get("wait_min", 0.0) or 0.0))
        is_auto = _is_automated_step(n, status)
        util_factor = 0.35 if is_auto else 1.0
        takt_component = min(60.0, (dur / max(0.5, takt_time_min)) * 45.0 * util_factor)
        wait_component = min(35.0, (wait / lt_denom) * 35.0)
        idx_score = round(
            takt_component + wait_component + (8.0 if nid in cp_set else 0.0),
            2,
        )
        toc_scores.append(
            {
                "node_id": nid,
                "name": str(n.get("name")),
                "constraint_index": idx_score,
                "duration_min": dur,
                "wait_min": wait,
            }
        )
    toc_scores.sort(key=lambda x: x["constraint_index"], reverse=True)
    primary_bottleneck = toc_scores[0]
    toc = {
        "primary_bottleneck": primary_bottleneck,
        "roi_priority_multiplier": 1.25,
        "five_focusing_steps": [
            f"1. Identify: Primary constraint is '{primary_bottleneck['name']}'.",
            "2. Exploit: Eliminate NVA wait and manual re-keying at this step first.",
            "3. Subordinate: Sync upstream triggers to avoid piling up WIP queue.",
            "4. Elevate: Automate via n8n deterministic flow or PII-safe Gemini agent.",
            "5. Repeat: Re-run NetworkX + OPI-P after deployment to find next constraint.",
        ],
    }

    # 9. 5 Whys
    bn_name = primary_bottleneck["name"]
    bn_wait = primary_bottleneck["wait_min"]
    five_whys = {
        "problem_statement": (
            f"Lead time of {round(effective_lead_time, 1)} min (PCE {pce_pct}%) "
            f"and {error_rate_pct}% defect rate centered on '{bn_name}'."
        ),
        "chain": [
            f"Why 1: Transactions wait {bn_wait}m at {bn_name}.",
            "Why 2: Data arrives unstructured across email/chat and requires manual re-entry.",
            "Why 3: Upstream and downstream tools lack automated webhook integration.",
            "Why 4: No schema validation (Poka-Yoke) rejects incomplete inputs at intake.",
            "Why 5: Process evolved ad-hoc without telemetry or standardized orchestration.",
        ],
    }

    # 10. Ishikawa 6M + 2P
    ishikawa_6m = {
        "methods": [
            "Unstandardized manual handoffs",
            f"{graph_stats['handoff_count']} cross-lane switches",
        ],
        "machines_systems": ["Disconnected ERP/Spreadsheet/Email silos", "No webhook triggers"],
        "manpower": ["High repetitive clerical burden", "Key-person dependency on SPOF nodes"],
        "materials_data": ["Unstructured inputs", f"{error_rate_pct}% input/rework defect rate"],
        "measurement": ["Manual tracking instead of live API telemetry"],
        "policies_procedures": ["Mandatory PII/GDPR verification without automated redaction"],
    }

    # 11. Pareto (80/20)
    step_costs: list[dict[str, Any]] = []
    for n in safe_nodes:
        dur = max(0.0, float(n.get("duration_min", 0.0) or 0.0))
        wait = max(0.0, float(n.get("wait_min", 0.0) or 0.0))
        impact_weight = round(dur + wait * 0.5, 2)
        step_costs.append(
            {"node_id": str(n.get("id")), "name": str(n.get("name")), "score": impact_weight}
        )
    step_costs.sort(key=lambda x: x["score"], reverse=True)
    total_w = max(0.01, sum(x["score"] for x in step_costs))
    cum = 0.0
    vital_few: list[dict[str, Any]] = []
    for item in step_costs:
        share = round((item["score"] / total_w) * 100.0, 1)
        cum = round(min(100.0, cum + share), 1)
        entry = {**item, "share_pct": share, "cumulative_pct": cum}
        if len(vital_few) == 0 or (cum - share) < 80.0:
            vital_few.append(entry)
    pareto_80_20 = {"vital_few_steps": vital_few, "total_steps": n_steps}

    # 12. BPMN 2.0 Complexity (McCabe decision branching + rework cycles)
    out_counts: dict[str, int] = {}
    seen_out_edges: set[tuple[str, str]] = set()
    for e in edges:
        s_id = str(e.get("source") or e.get("source_node_id") or "").strip()
        t_id = str(e.get("target") or e.get("target_node_id") or "").strip()
        if s_id and t_id and s_id != t_id and (s_id, t_id) not in seen_out_edges:
            seen_out_edges.add((s_id, t_id))
            out_counts[s_id] = out_counts.get(s_id, 0) + 1
    decision_branches = sum(max(0, cnt - 1) for cnt in out_counts.values())
    cyclomatic = 1 + decision_branches + len(graph_stats["cycles"])
    bpmn_2_0 = {
        "swimlanes": lanes,
        "handoff_count": graph_stats["handoff_count"],
        "rework_cycles_count": len(graph_stats["cycles"]),
        "cyclomatic_complexity": cyclomatic,
        "is_valid_dag": graph_stats["is_dag"],
    }

    # 13. Kaizen / PDCA + Poka-Yoke
    kaizen_pdca = {
        "plan": f"Cut lead time at '{bn_name}' by >=50% and enforce schema validation.",
        "do": "Deploy n8n workflow draft (active=false) + Pydantic Poka-Yoke intake validator.",
        "check": "Track p50/p90 latency & FPY via WF-B1 telemetry for 14 days.",
        "act": "Promote to production after Go/No-Go Release Gate passes and seal SOP 04 report.",
        "poka_yoke_controls": [
            "Strict Pydantic schema validation on intake payload",
            "SHA-256 deduplication preventing duplicate processing",
            "Mandatory PII EgressGuard before any Gemini API call",
        ],
    }

    # 14. BPR Hard Gate ("Never pave broken cowpaths") — predicate matches rule verbatim
    bpr_required = pce_pct < 10.0 and rolled_ca_pct < 50.0
    bpr = {
        "bpr_required": bpr_required,
        "trigger_rule": "PCE < 10% AND Rolled %C&A < 50%",
        "current_var_pct": var_pct,
        "current_pce_pct": pce_pct,
        "current_rolled_ca_pct": rolled_ca_pct,
        "verdict": (
            "REDESIGN REQUIRED BEFORE AUTOMATION: Create ADR & eliminate NVA steps first."
            if bpr_required
            else "Process baseline acceptable for targeted Lean + Automation."
        ),
    }

    # 15. Service Blueprinting — partition strictly by node_id and count actual edge crossings
    frontstage_ids: set[str] = set()
    frontstage: list[str] = []
    backstage: list[str] = []
    for idx_sb, n in enumerate(safe_nodes):
        nid = str(n.get("id") or f"step_{idx_sb}")
        lane_l = str(n.get("role_lane", "")).lower()
        is_front = (
            str(n.get("type", "")).lower() in {"external", "frontend"}
            or any(k in lane_l for k in ("client", "customer", "cliente", "sales", "ventas"))
        )
        if is_front:
            frontstage_ids.add(nid)
            frontstage.append(str(n.get("name", nid)))
        else:
            backstage.append(str(n.get("name", nid)))
    lov_crossings = sum(
        1
        for s_id, t_id in seen_out_edges
        if (s_id in frontstage_ids) != (t_id in frontstage_ids)
    )
    service_blueprinting = {
        "frontstage_touchpoints": frontstage,
        "backstage_operations": backstage,
        "line_of_visibility_handoffs": lov_crossings,
    }

    # 16. Process Mining Lite (empirical percentiles from live TelemetryEvent when >=3 samples)
    clean_latencies = sorted(
        float(ms) for ms in (telemetry_latencies_ms or []) if ms is not None and float(ms) > 0.0
    )
    has_live_telemetry = len(clean_latencies) >= 3
    if has_live_telemetry:
        p50_ms = clean_latencies[int(0.50 * (len(clean_latencies) - 1))]
        p90_ms = clean_latencies[int(0.90 * (len(clean_latencies) - 1))]
        process_mining_lite = {
            "telemetry_mode": "live_api_telemetry",
            "telemetry_samples_count": len(clean_latencies),
            "empirical_p50_ms": round(p50_ms, 1),
            "empirical_p90_ms": round(p90_ms, 1),
            "estimated_p50_min": round(p50_ms / 60_000.0, 4),
            "estimated_p90_min": round(p90_ms / 60_000.0, 4),
            "dcs_recommendation": (
                f"Empirical p50/p90 computed from {len(clean_latencies)} live n8n execution events."
            ),
        }
    else:
        process_mining_lite = {
            "telemetry_mode": "interview_estimate",
            "telemetry_samples_count": len(clean_latencies),
            "estimated_p50_min": round(effective_lead_time * 0.85, 1),
            "estimated_p90_min": round(effective_lead_time * 1.45, 1),
            "dcs_recommendation": (
                "Fewer than 3 live execution telemetry events recorded; showing interview-based "
                "estimates. Wire WF-B1 / execution webhooks to switch to live empirical telemetry."
            ),
        }

    # 17. Automation Readiness Summary (detailed step matrix computed in roi_engine.py)
    automation_readiness = {
        "steps_evaluated": n_steps,
        "bpr_guard_active": bpr_required,
        "primary_constraint_id": primary_bottleneck["node_id"],
    }

    # Sibling Index: OPI-P (Operational Process Index, 0-100 across 4 quadrants x 25 pts)
    balanced_ratio = max(0.0, 1.0 - (len(overloaded_steps) / n_steps))
    takt_pts = round(3.0 + 6.0 * balanced_ratio, 1)
    flow_pct = pce_pct if va_min > 0 else var_pct * 0.5
    q1_flow = round(min(25.0, (min(flow_pct, 50.0) / 50.0) * 16.0 + takt_pts), 1)
    q2_quality = round(
        min(
            25.0,
            (rolled_ca_pct / 100.0) * 13.0
            + (min(sigma_level, 6.0) / 6.0) * 7.0
            + (5.0 if max_rpn < 40 else (2.5 if max_rpn < 80 else 0.0)),
        ),
        1,
    )
    q3_bottleneck = round(
        max(
            0.0,
            25.0
            - (0.0 if graph_stats["is_dag"] else 8.0)
            - min(10.0, len(graph_stats["spof_nodes"]) * 3.0)
            - min(7.0, graph_stats["handoff_count"] * 1.2),
        ),
        1,
    )
    # Q4 earns points strictly from real step automation & live automated deployment
    # (relabeling status as 'to_be_designed' with identical steps gives +0.0 artificial points).
    live_telemetry_bonus = 9.0 if status == "automated" else 0.0
    auto_maturity_pts = round((auto_count / n_steps) * 16.0, 1)
    q4_maturity = round(min(25.0, 6.0 + auto_maturity_pts + live_telemetry_bonus), 1)

    opi_p_score = round(min(100.0, q1_flow + q2_quality + q3_bottleneck + q4_maturity), 1)
    if opi_p_score >= 75.0:
        opi_p_status = "healthy"
    elif opi_p_score >= 50.0:
        opi_p_status = "warning"
    else:
        opi_p_status = "critical"

    return {
        "opi_p": {
            "score": opi_p_score,
            "status": opi_p_status,
            "quadrants": {
                "q1_flow_efficiency": q1_flow,
                "q2_quality_capability": q2_quality,
                "q3_bottleneck_health": q3_bottleneck,
                "q4_telemetry_automation": q4_maturity,
            },
        },
        "graph_analysis": graph_stats,
        "methodologies_executed": [m["slug"] for m in METHODOLOGY_CATALOG],
        "methodologies": {
            "sipoc": sipoc,
            "timwoods": timwoods,
            "vsm": vsm,
            "takt_yamazumi": takt_yamazumi,
            "sigma_copq": sigma_copq,
            "ctq_tree": ctq_tree,
            "pfmea": pfmea,
            "toc": toc,
            "five_whys": five_whys,
            "ishikawa_6m": ishikawa_6m,
            "pareto_80_20": pareto_80_20,
            "bpmn_2_0": bpmn_2_0,
            "kaizen_pdca": kaizen_pdca,
            "bpr": bpr,
            "service_blueprinting": service_blueprinting,
            "process_mining_lite": process_mining_lite,
            "automation_readiness": automation_readiness,
        },
    }
