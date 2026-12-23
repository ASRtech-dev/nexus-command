from __future__ import annotations

from app.services.graph_engine import analyze_process_graph, validate_process_graph


def test_networkx_dag_critical_path_blast_radius_spof_and_vsm() -> None:
    nodes = [
        {"id": "intake", "name": "Intake", "type": "external", "role_lane": "FrontDesk", "duration_min": 5, "wait_min": 10},
        {"id": "router", "name": "n8n Router", "type": "service", "role_lane": "Automation", "duration_min": 2, "wait_min": 0, "critical": True},
        {"id": "fast_branch", "name": "Archive", "type": "database", "role_lane": "Storage", "duration_min": 3, "wait_min": 5},
        {"id": "slow_branch", "name": "Manual Review", "type": "frontend", "role_lane": "Legal", "duration_min": 30, "wait_min": 60},
        {"id": "notify", "name": "Client Notify", "type": "external", "role_lane": "Comms", "duration_min": 2, "wait_min": 5},
    ]
    edges = [
        {"source": "intake", "target": "router", "edge_type": "async_event"},
        {"source": "router", "target": "fast_branch", "edge_type": "sync_call"},
        {"source": "router", "target": "slow_branch", "edge_type": "sync_call"},
        {"source": "slow_branch", "target": "notify", "edge_type": "async_event"},
    ]

    result = analyze_process_graph(
        nodes=nodes,
        edges=edges,
        volume_per_month=200,
        fallback_process_time_min=10,
        fallback_wait_time_min=10,
        hourly_rate=40.0,
    )

    assert result["is_dag"] is True
    assert result["cycles"] == []
    assert result["node_count"] == 5
    assert result["edge_count"] == 4
    assert result["handoff_count"] == 4
    # Longest path must follow slow_branch -> notify: (5+10)+(2+0)+(30+60)+(2+5) = 114 min
    assert result["critical_path_nodes"] == ["intake", "router", "slow_branch", "notify"]
    assert result["critical_path_minutes"] == 114.0
    # Blast radius of router hits fast_branch, slow_branch, notify (3 nodes)
    assert result["blast_radius_by_node"]["router"] == ["fast_branch", "notify", "slow_branch"]
    assert any(s["id"] == "router" for s in result["spof_nodes"])

    vsm = result["vsm_summary"]
    assert vsm["total_process_time_min"] == 42.0
    assert vsm["total_wait_time_min"] == 80.0
    assert vsm["lead_time_min"] == 122.0
    assert vsm["estimated_monthly_hours"] == 140.0
    assert vsm["estimated_annual_labor_cost"] == 67200.0


def test_networkx_detects_rework_cycles() -> None:
    nodes = [
        {"id": "draft", "name": "Draft Invoice", "role_lane": "Finance", "duration_min": 10},
        {"id": "review", "name": "Review Invoice", "role_lane": "Manager", "duration_min": 15},
    ]
    edges = [
        {"source": "draft", "target": "review"},
        {"source": "review", "target": "draft"},
    ]

    result = analyze_process_graph(
        nodes=nodes,
        edges=edges,
        volume_per_month=100,
        fallback_process_time_min=25,
        fallback_wait_time_min=30,
        hourly_rate=30.0,
    )

    assert result["is_dag"] is False
    assert len(result["cycles"]) == 1
    assert set(result["cycles"][0]) == {"draft", "review"}


def test_networkx_critical_path_includes_root_node_duration() -> None:
    nodes = [
        {"id": "heavy_root", "name": "Heavy Intake", "role_lane": "Ops", "duration_min": 50, "wait_min": 0},
        {"id": "tiny_leaf", "name": "Done", "role_lane": "Ops", "duration_min": 1, "wait_min": 0},
        {"id": "light_root", "name": "Light Intake", "role_lane": "Ops", "duration_min": 1, "wait_min": 0},
        {"id": "medium_leaf", "name": "Medium Done", "role_lane": "Ops", "duration_min": 10, "wait_min": 0},
    ]
    edges = [
        {"source": "heavy_root", "target": "tiny_leaf"},
        {"source": "light_root", "target": "medium_leaf"},
    ]

    result = analyze_process_graph(
        nodes=nodes,
        edges=edges,
        volume_per_month=50,
        fallback_process_time_min=10,
        fallback_wait_time_min=0,
        hourly_rate=30.0,
    )

    assert result["is_dag"] is True
    assert result["critical_path_nodes"] == ["heavy_root", "tiny_leaf"]
    assert result["critical_path_minutes"] == 51.0


def test_validate_process_graph_reports_structured_errors() -> None:
    nodes = [{"id": "a"}, {"id": "b"}, {"id": "c"}, {"id": "a"}]
    edges = [
        {"source": "a", "target": "b"},
        {"source": "a", "target": "b"},
        {"source": "b", "target": "b"},
        {"source": "b", "target": "zz"},
        {"source": "b", "target": "c"},
        {"source": "c", "target": "a"},
    ]
    codes = [err["code"] for err in validate_process_graph(nodes, edges)]
    assert codes.count("duplicate_node_id") == 1
    assert {"duplicate_edge", "self_loop", "dangling_edge", "cycle"} <= set(codes)
    ok_edges = [{"source": "a", "target": "b"}]
    assert validate_process_graph([{"id": "a"}, {"id": "b"}], ok_edges) == []
