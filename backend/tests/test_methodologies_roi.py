from __future__ import annotations

import xml.etree.ElementTree as ET

from app.services.compilers import (
    N8N_NODE_ALLOWLIST,
    VALID_EDGE_TYPES,
    VALID_NODE_TYPES,
    compile_to_bpmn_xml,
    compile_to_mermaid,
    compile_to_n8n_workflow,
    compile_to_nexus_dtos,
)
from app.services.methodologies_engine import METHODOLOGY_CATALOG, evaluate_17_methodologies
from app.services.roi_engine import build_automation_recommendations


def test_all_17_methodologies_opi_p_and_bpr_gate() -> None:
    assert len(METHODOLOGY_CATALOG) == 17

    broken_nodes = [
        {"id": "n1", "name": "Manual Email Copy", "type": "external", "role_lane": "Sales", "duration_min": 5, "wait_min": 180},
        {"id": "n2", "name": "Manual Excel Re-key", "type": "frontend", "role_lane": "Admin", "duration_min": 10, "wait_min": 240, "critical": True},
        {"id": "n3", "name": "Manual Bank Reconciliation", "type": "service", "role_lane": "Finance", "duration_min": 15, "wait_min": 300},
    ]
    broken_edges = [
        {"source": "n1", "target": "n2", "edge_type": "data_flow"},
        {"source": "n2", "target": "n3", "edge_type": "sync_call"},
    ]

    res = evaluate_17_methodologies(
        process_name="Broken Manual Invoicing",
        department="Finance",
        status="as_is",
        volume_per_month=300,
        avg_process_time_min=30.0,
        avg_wait_time_min=720.0,
        error_rate_pct=55.0,
        hourly_rate=35.0,
        nodes=broken_nodes,
        edges=broken_edges,
    )

    assert len(res["methodologies_executed"]) == 17
    assert set(res["methodologies"].keys()) == {m["slug"] for m in METHODOLOGY_CATALOG}
    assert 0.0 <= res["opi_p"]["score"] <= 100.0
    # VAR = 30 / 750 = 4% (<10%) AND Rolled %C&A = 45% (<50%) -> BPR gate MUST trigger!
    assert res["methodologies"]["bpr"]["bpr_required"] is True
    assert res["methodologies"]["sigma_copq"]["annual_copq"] > 0
    assert res["methodologies"]["pfmea"]["max_rpn"] >= 40


def test_6_tier_roi_classifier_and_deterministic_compilers() -> None:
    nodes = [
        {"id": "s1", "name": "Manual Copy Excel Trash", "type": "frontend", "role_lane": "Ops", "duration_min": 12, "wait_min": 30},
        {"id": "s2", "name": "ERP Dispatch Router", "type": "service", "role_lane": "Automation", "duration_min": 4, "wait_min": 2, "critical": True},
        {"id": "s3", "name": "Legal PII Finance Review", "type": "service", "role_lane": "Finance", "duration_min": 15, "wait_min": 45},
        {"id": "s4", "name": "Customer Negotiation Escalation", "type": "external", "role_lane": "Account", "duration_min": 20, "wait_min": 10},
    ]
    edges = [
        {"source": "s1", "target": "s2", "edge_type": "data_flow"},
        {"source": "s2", "target": "s3", "edge_type": "sync_call"},
        {"source": "s3", "target": "s4", "edge_type": "async_event"},
    ]

    meth = evaluate_17_methodologies(
        process_name="Order Fulfillment",
        department="Operations",
        status="as_is",
        volume_per_month=400,
        avg_process_time_min=51.0,
        avg_wait_time_min=87.0,
        error_rate_pct=8.0,
        hourly_rate=32.0,
        nodes=nodes,
        edges=edges,
    )
    roi = build_automation_recommendations(
        volume_per_month=400,
        error_rate_pct=8.0,
        hourly_rate=32.0,
        nodes=nodes,
        meth_eval=meth,
    )

    by_id = {r["node_id"]: r for r in roi["step_recommendations"]}
    assert by_id["s1"]["recommended_tier"] == "ELIMINATE"
    assert by_id["s3"]["recommended_tier"] == "HUMAN_IN_THE_LOOP"
    assert by_id["s4"]["recommended_tier"] == "KEEP_MANUAL"
    assert roi["summary"]["total_annual_hard_savings"] > 10000.0
    assert "npv_3yr" in roi["summary"]
    assert meth["methodologies"]["sigma_copq"]["rolled_throughput_yield_pct"] <= (
        meth["methodologies"]["sigma_copq"]["first_pass_yield_pct"]
    )

    # Nexus DTO compiler respects strict enums
    nexus_dto = compile_to_nexus_dtos(
        process_id="proc-1",
        process_name="Order Fulfillment",
        department="Operations",
        nodes=nodes,
        edges=edges,
        meth_eval=meth,
        roi_eval=roi,
    )
    assert all(n["type"] in VALID_NODE_TYPES for n in nexus_dto["architectural_nodes"])
    assert all(e["edge_type"] in VALID_EDGE_TYPES for e in nexus_dto["dependency_edges"])
    assert nexus_dto["adrs"][0]["status"] == "proposed"
    assert len(nexus_dto["release_gate"]["criteria"]) >= 4

    # n8n compiler uses ONLY allowlisted node types & ALWAYS active=False
    wf = compile_to_n8n_workflow(
        process_id="proc-1",
        process_name="Order Fulfillment",
        client_name="TransNorte PyME",
        nodes=nodes,
        edges=edges,
    )
    assert wf["active"] is False
    allowed_types = {spec["type"] for spec in N8N_NODE_ALLOWLIST.values()}
    assert all(n["type"] in allowed_types for n in wf["nodes"])
    assert any(n["name"] == "Nexus Telemetry Callback" for n in wf["nodes"])

    # BPMN 2.0 XML parses cleanly + Mermaid contains swimlanes
    xml_out = compile_to_bpmn_xml(
        process_id="proc-1",
        process_name="Order Fulfillment",
        nodes=nodes,
        edges=edges,
    )
    root = ET.fromstring(xml_out)  # noqa: S314
    assert root.tag.endswith("definitions")
    assert "BPMNDiagram" in xml_out

    mmd_out = compile_to_mermaid(process_name="Order Fulfillment", nodes=nodes, edges=edges)
    assert "flowchart LR" in mmd_out
    assert "subgraph lane_" in mmd_out
