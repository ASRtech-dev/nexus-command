from __future__ import annotations

import itertools
import math
from typing import Any

import networkx as nx


def _safe_nonneg_float(value: Any, default: float = 0.0) -> float:
    """Safely coerce any numeric-like field into a finite non-negative float."""
    if value is None or isinstance(value, bool):
        return default
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(num):
        return default
    return max(0.0, num)


def analyze_process_graph(
    *,
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    volume_per_month: int,
    fallback_process_time_min: float,
    fallback_wait_time_min: float,
    hourly_rate: float,
) -> dict[str, Any]:
    """Deterministic NetworkX engine for process DAG analysis, Blast Radius, SPOFs & VSM."""
    graph = nx.DiGraph()

    node_meta: dict[str, dict[str, Any]] = {}
    has_explicit_pt = False
    has_explicit_wt = False
    for idx, n in enumerate(nodes):
        if not isinstance(n, dict):
            continue
        node_id = str(n.get("id") or f"step_{idx + 1}").strip()
        if not node_id:
            continue
        if n.get("duration_min") is not None:
            has_explicit_pt = True
        if n.get("wait_min") is not None:
            has_explicit_wt = True
        duration_min = _safe_nonneg_float(n.get("duration_min"), 0.0)
        wait_min = _safe_nonneg_float(n.get("wait_min"), 0.0)
        role_lane = str(n.get("role_lane") or n.get("team") or "Unassigned")
        node_meta[node_id] = {
            "id": node_id,
            "name": str(n.get("name", node_id)),
            "type": str(n.get("type", "service")),
            "role_lane": role_lane,
            "duration_min": duration_min,
            "wait_min": wait_min,
            "critical": bool(n.get("critical", False)),
        }
        graph.add_node(node_id, **node_meta[node_id])

    handoff_count = 0
    valid_edge_count = 0
    seen_edges: set[tuple[str, str]] = set()
    for e in edges:
        if not isinstance(e, dict):
            continue
        src = str(e.get("source") or e.get("source_node_id") or "").strip()
        tgt = str(e.get("target") or e.get("target_node_id") or "").strip()
        if src in node_meta and tgt in node_meta and src != tgt and (src, tgt) not in seen_edges:
            seen_edges.add((src, tgt))
            weight = node_meta[tgt]["duration_min"] + node_meta[tgt]["wait_min"]
            graph.add_edge(
                src,
                tgt,
                weight=max(0.0, weight),
                edge_type=str(e.get("edge_type", "sync_call")),
            )
            valid_edge_count += 1
            if node_meta[src]["role_lane"] != node_meta[tgt]["role_lane"]:
                handoff_count += 1

    is_dag = nx.is_directed_acyclic_graph(graph)
    # Lazily cap simple cycle enumeration to prevent exponential blowup on cyclic graphs
    cycles: list[list[str]] = (
        [] if is_dag else [list(c) for c in itertools.islice(nx.simple_cycles(graph), 10)]
    )

    # Blast radius: transitive downstream descendants for every node
    blast_radius_by_node: dict[str, list[str]] = {}
    for node_id in graph.nodes:
        blast_radius_by_node[node_id] = sorted(nx.descendants(graph, node_id))

    # Critical path (longest weighted path on DAG including root node durations)
    critical_path_nodes: list[str] = []
    critical_path_minutes = 0.0
    if is_dag and len(graph.nodes) > 0:
        virtual_start = "__nexus_virtual_start__"
        dag_for_path = nx.DiGraph()
        dag_for_path.add_node(virtual_start)
        for nid, meta in node_meta.items():
            dag_for_path.add_node(nid)
            if graph.in_degree(nid) == 0:
                root_w = meta["duration_min"] + meta["wait_min"]
                dag_for_path.add_edge(virtual_start, nid, weight=max(0.0, root_w))
        for u, v in graph.edges:
            edge_w = node_meta[v]["duration_min"] + node_meta[v]["wait_min"]
            dag_for_path.add_edge(u, v, weight=max(0.0, edge_w))

        raw_path = nx.dag_longest_path(dag_for_path, weight="weight")
        critical_path_nodes = [nid for nid in raw_path if nid != virtual_start]
        critical_path_minutes = round(
            sum(
                node_meta[nid]["duration_min"] + node_meta[nid]["wait_min"]
                for nid in critical_path_nodes
            ),
            2,
        )

    # Single Points of Failure (SPOFs): avoid flagging every node in simple linear chains
    centrality = (
        nx.betweenness_centrality(graph)
        if len(graph.nodes) >= 3
        else dict.fromkeys(graph.nodes, 0.0)
    )
    total_nodes = max(1, len(graph.nodes))
    spof_nodes: list[dict[str, Any]] = []
    for nid, meta in node_meta.items():
        descendants_count = len(blast_radius_by_node.get(nid, []))
        blast_pct = round((descendants_count / total_nodes) * 100.0, 1)
        bc = round(float(centrality.get(nid, 0.0)), 4)
        in_deg = graph.in_degree(nid)
        out_deg = graph.out_degree(nid)
        is_hub = in_deg >= 2 and out_deg >= 2
        is_fanout_spof = out_deg >= 2 and total_nodes >= 3 and blast_pct >= 40.0
        is_central_chokepoint = (
            len(graph.nodes) >= 4 and bc >= 0.35 and (in_deg >= 1 and out_deg >= 1)
        )
        if meta["critical"] or is_hub or is_fanout_spof or is_central_chokepoint:
            spof_nodes.append(
                {
                    "id": nid,
                    "name": meta["name"],
                    "betweenness_centrality": bc,
                    "blast_radius_count": descendants_count,
                    "blast_radius_pct": blast_pct,
                    "flagged_critical": meta["critical"],
                }
            )
    spof_nodes.sort(
        key=lambda item: (-item["blast_radius_count"], -item["betweenness_centrality"])
    )

    # VSM deterministic roll-up: respect explicit zero wait_min/duration_min when provided
    node_pt_sum = sum(m["duration_min"] for m in node_meta.values())
    node_wt_sum = sum(m["wait_min"] for m in node_meta.values())
    safe_fb_pt = _safe_nonneg_float(fallback_process_time_min, 0.0)
    safe_fb_wt = _safe_nonneg_float(fallback_wait_time_min, 0.0)
    total_pt = round(node_pt_sum if (node_meta and has_explicit_pt) else safe_fb_pt, 2)
    total_wt = round(node_wt_sum if (node_meta and has_explicit_wt) else safe_fb_wt, 2)
    lead_time = round(total_pt + total_wt, 2)
    var_pct = round((total_pt / lead_time) * 100.0, 2) if lead_time > 0 else 0.0
    safe_vol = max(0, int(volume_per_month or 0))
    safe_rate = _safe_nonneg_float(hourly_rate, 0.0)
    monthly_hours = round((safe_vol * total_pt) / 60.0, 2)
    annual_labor_cost = round(monthly_hours * 12.0 * safe_rate, 2)

    return {
        "is_dag": is_dag,
        "cycles": cycles,
        "node_count": len(graph.nodes),
        "edge_count": valid_edge_count,
        "handoff_count": handoff_count,
        "critical_path_nodes": critical_path_nodes,
        "critical_path_minutes": critical_path_minutes,
        "spof_nodes": spof_nodes,
        "blast_radius_by_node": blast_radius_by_node,
        "vsm_summary": {
            "total_process_time_min": total_pt,
            "total_wait_time_min": total_wt,
            "lead_time_min": lead_time,
            "critical_path_lead_time_min": (
                critical_path_minutes if (is_dag and valid_edge_count > 0) else lead_time
            ),
            "value_add_ratio_pct": var_pct,
            "estimated_monthly_hours": monthly_hours,
            "estimated_annual_labor_cost": annual_labor_cost,
        },
    }


def carry_lineage(
    old_analysis: dict[str, Any] | None, new_analysis: dict[str, Any]
) -> dict[str, Any]:
    """Preserve the As-Is -> To-Be ``lineage`` block when ``last_analysis`` is recomputed."""
    if not isinstance(old_analysis, dict):
        return new_analysis
    lineage = old_analysis.get("lineage")
    if isinstance(lineage, dict) and "lineage" not in new_analysis:
        return {**new_analysis, "lineage": dict(lineage)}
    return new_analysis


def validate_process_graph(
    nodes: list[dict[str, Any]], edges: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Deterministic structural validation of a process graph.

    Returns ``{code, node_id?, edge?}`` errors; an empty list means a valid DAG.
    Codes: missing_node_id, duplicate_node_id, dangling_edge, self_loop, duplicate_edge, cycle.
    """
    errors: list[dict[str, Any]] = []
    graph = nx.DiGraph()
    for n in nodes:
        node_id = str(n.get("id") or "").strip() if isinstance(n, dict) else ""
        if not node_id:
            errors.append({"code": "missing_node_id"})
            continue
        if node_id in graph:
            errors.append({"code": "duplicate_node_id", "node_id": node_id})
            continue
        graph.add_node(node_id)

    seen: set[tuple[str, str]] = set()
    for e in edges:
        if not isinstance(e, dict):
            continue
        src = str(e.get("source") or e.get("source_node_id") or "").strip()
        tgt = str(e.get("target") or e.get("target_node_id") or "").strip()
        edge_ref = {"source": src, "target": tgt}
        if src not in graph or tgt not in graph:
            errors.append({"code": "dangling_edge", "edge": edge_ref})
            continue
        if src == tgt:
            errors.append({"code": "self_loop", "node_id": src, "edge": edge_ref})
            continue
        if (src, tgt) in seen:
            errors.append({"code": "duplicate_edge", "edge": edge_ref})
            continue
        seen.add((src, tgt))
        graph.add_edge(src, tgt)

    if not nx.is_directed_acyclic_graph(graph):
        for cycle in itertools.islice(nx.simple_cycles(graph), 5):
            errors.append({"code": "cycle", "node_id": str(cycle[0]), "cycle": list(cycle)})
    return errors
