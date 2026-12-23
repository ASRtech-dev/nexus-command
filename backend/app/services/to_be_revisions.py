"""Deterministic helpers for HITL To-Be graph revisions and As-Is baseline comparison.

No LLM is involved: every figure here is computed in plain Python (CONTRIBUTING.md, rule 2).
"""

from __future__ import annotations

import hashlib
import json
import uuid
from typing import Any

from app.db.models.crm import BusinessProcess
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.roi_engine import (
    build_automation_recommendations,
    compute_npv_3yr,
    conservative_projection_from,
)

AUTOMATE_TIERS = frozenset({"AUTOMATE_DETERMINISTIC", "AUTOMATE_AI_AGENT"})

# Audit action and payload keys written by POST /processes/{id}/graph-approval.
GRAPH_APPROVAL_ACTION = "approved"


def to_be_graph_sha256(row: BusinessProcess) -> str:
    """SHA-256 of the canonical To-Be graph that a human approval is bound to."""
    canonical = json.dumps(
        {"nodes": row.graph_nodes, "edges": row.graph_edges},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode()).hexdigest()


def approval_matches_current_graph(payload: dict[str, Any] | None, row: BusinessProcess) -> bool:
    """True when an approval event covers the row's current revision and exact graph."""
    data = payload or {}
    return data.get("revision") == int(row.graph_revision or 1) and data.get(
        "graph_sha256"
    ) == to_be_graph_sha256(row)


def build_revised_nodes(
    previous_nodes: list[dict[str, Any]], incoming_nodes: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Merge edited nodes over their previous version (keeps unedited metadata such as RACI).

    ``lean_action`` drives ``automated`` (both AUTOMATE tiers => True, any other tier => False)
    and forces ``lane_type='ai_agent'`` for AUTOMATE_AI_AGENT.
    """
    prev_by_id = {
        str(n.get("id")): n for n in previous_nodes if isinstance(n, dict) and n.get("id")
    }
    revised: list[dict[str, Any]] = []
    for node in incoming_nodes:
        node_id = str(node["id"]).strip()
        merged: dict[str, Any] = dict(prev_by_id.get(node_id, {}))
        for key, val in node.items():
            if val is None:
                continue
            merged[key] = val.strip() if isinstance(val, str) else val
        merged["id"] = node_id
        lean_action = node.get("lean_action")
        if lean_action is None:
            merged.pop("lean_action", None)
        else:
            merged["automated"] = lean_action in AUTOMATE_TIERS
            if lean_action == "AUTOMATE_AI_AGENT":
                merged["lane_type"] = "ai_agent"
        revised.append(merged)
    return revised


def build_revised_edges(incoming_edges: list[dict[str, Any]]) -> list[dict[str, Any]]:
    edges: list[dict[str, Any]] = []
    for e in incoming_edges:
        item: dict[str, Any] = {
            "source": str(e["source"]).strip(),
            "target": str(e["target"]).strip(),
            "edge_type": e.get("edge_type") or "async_event",
        }
        if e.get("decision_condition"):
            item["decision_condition"] = str(e["decision_condition"]).strip()
        if e.get("is_rework") is not None:
            item["is_rework"] = bool(e["is_rework"])
        edges.append(item)
    return edges


def lineage_source_id(row: BusinessProcess) -> uuid.UUID | None:
    """Durable column first, then the legacy ``last_analysis.lineage`` snapshot."""
    if row.source_process_id is not None:
        return row.source_process_id
    lineage = (row.last_analysis or {}).get("lineage") if row.last_analysis else None
    raw = lineage.get("source_process_id") if isinstance(lineage, dict) else None
    if not raw:
        return None
    try:
        return uuid.UUID(str(raw))
    except ValueError:
        return None


def _side(row: BusinessProcess) -> tuple[dict[str, Any], dict[str, Any]]:
    meth = evaluate_17_methodologies(
        process_name=row.name,
        department=row.department,
        status=row.status,
        volume_per_month=row.volume_per_month,
        avg_process_time_min=row.avg_process_time_min,
        avg_wait_time_min=row.avg_wait_time_min,
        error_rate_pct=row.error_rate_pct,
        hourly_rate=row.hourly_rate,
        nodes=list(row.graph_nodes or []),
        edges=list(row.graph_edges or []),
    )
    graph = meth["graph_analysis"]
    vsm = graph["vsm_summary"]
    side = {
        "process_id": row.id,
        "name": row.name,
        "status": row.status,
        "opi_p": float(meth["opi_p"]["score"]),
        "lead_time_min": float(vsm["lead_time_min"]),
        "touch_time_min": float(vsm["total_process_time_min"]),
        "wait_time_min": float(vsm["total_wait_time_min"]),
        "handoffs": int(graph["handoff_count"]),
        "annual_labor_cost": float(vsm["estimated_annual_labor_cost"]),
        "annual_copq": float(meth["methodologies"]["sigma_copq"]["annual_copq"]),
    }
    return side, meth


def compute_baseline_comparison(
    as_is: BusinessProcess,
    to_be: BusinessProcess,
    *,
    consultant_hourly_cost: float = 65.0,
) -> dict[str, Any]:
    """Read-only deterministic As-Is vs. To-Be comparison (no persistence, no LLM)."""
    as_is_side, as_is_meth = _side(as_is)
    to_be_side, _ = _side(to_be)

    # Investment basis: the ROI engine's build estimate for the As-Is recommendation set.
    as_is_roi = build_automation_recommendations(
        volume_per_month=as_is.volume_per_month,
        error_rate_pct=as_is.error_rate_pct,
        hourly_rate=as_is.hourly_rate,
        nodes=list(as_is.graph_nodes or []),
        meth_eval=as_is_meth,
        consultant_hourly_cost=consultant_hourly_cost,
        process_status=as_is.status,
    )
    impl_cost = float(as_is_roi["summary"]["total_implementation_cost"])
    opex = float(as_is_roi["summary"]["annual_maintenance_opex"])

    hard_savings = round(
        (as_is_side["annual_labor_cost"] + as_is_side["annual_copq"])
        - (to_be_side["annual_labor_cost"] + to_be_side["annual_copq"]),
        2,
    )
    net_annual = round(hard_savings - opex, 2)
    payback: float | None = None
    if net_annual > 0.0:
        payback = 0.0 if impl_cost == 0.0 else round(impl_cost / (net_annual / 12.0), 1)
    lt_before = as_is_side["lead_time_min"]
    lt_after = to_be_side["lead_time_min"]
    return {
        "as_is": as_is_side,
        "to_be": to_be_side,
        "deltas": {
            "lead_time_delta_pct": (
                round(((lt_after - lt_before) / lt_before) * 100.0, 1) if lt_before > 0 else 0.0
            ),
            "annual_hard_savings": hard_savings,
            "implementation_cost": round(impl_cost, 2),
            "annual_maintenance_opex": round(opex, 2),
            "net_annual_savings": net_annual,
            "npv_3yr": compute_npv_3yr(net_annual, impl_cost),
            "payback_months": payback,
            "implementation_cost_basis": "as_is_roi_engine_estimate",
            "projection": conservative_projection_from(hard_savings, opex, impl_cost),
        },
        "to_be_graph_revision": int(to_be.graph_revision or 1),
        "computed_by": "deterministic_python",
    }



def conservative_projection(as_is: BusinessProcess, to_be: BusinessProcess) -> dict[str, Any]:
    """Deterministic, conservative savings projection for an approved To-Be design."""
    return dict(compute_baseline_comparison(as_is, to_be)["deltas"]["projection"])
