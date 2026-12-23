from __future__ import annotations

import html
import json
import logging
import re
import uuid
from typing import Any

import httpx
import networkx as nx

from app.core.config import Settings
from app.services.graph_engine import analyze_process_graph

logger = logging.getLogger(__name__)

# Strict enums verified against Nexus Command frontend domain entities
VALID_NODE_TYPES = {"service", "library", "database", "queue", "external", "frontend"}
VALID_EDGE_TYPES = {"sync_call", "async_event", "data_flow", "depends_on"}

# Strict allowlist of real n8n built-in node types (prevents LLM hallucinations)
N8N_NODE_ALLOWLIST: dict[str, dict[str, Any]] = {
    "webhook": {"type": "n8n-nodes-base.webhook", "typeVersion": 2},
    "schedule": {"type": "n8n-nodes-base.scheduleTrigger", "typeVersion": 1.2},
    "if": {"type": "n8n-nodes-base.if", "typeVersion": 2},
    "switch": {"type": "n8n-nodes-base.switch", "typeVersion": 3},
    "http": {"type": "n8n-nodes-base.httpRequest", "typeVersion": 4.2},
    "code": {"type": "n8n-nodes-base.code", "typeVersion": 2},
    "wait": {"type": "n8n-nodes-base.wait", "typeVersion": 1.1},
    "slack": {"type": "n8n-nodes-base.slack", "typeVersion": 2.2},
    "drive": {"type": "n8n-nodes-base.googleDrive", "typeVersion": 3},
    "set": {"type": "n8n-nodes-base.set", "typeVersion": 3.4},
    "sticky": {"type": "n8n-nodes-base.stickyNote", "typeVersion": 1},
}

_IF_WORD_RE = re.compile(r"\bif\b", re.IGNORECASE)


def _safe_slug(val: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]+", "_", val).strip("_")[:48] or "node"


def _process_webhook_slug(process_name: str, process_id: str | None = None) -> str:
    base = _safe_slug(process_name.lower())[:38]
    if process_id:
        pid_short = _safe_slug(process_id.lower())[:8]
        return f"{base}-{pid_short}"
    return base


def _clean_single_line(val: str, max_len: int = 80) -> str:
    return re.sub(r"[\r\n]+", " ", str(val)).strip()[:max_len]


def compile_to_nexus_dtos(
    *,
    process_id: str,
    process_name: str,
    department: str,
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    meth_eval: dict[str, Any],
    roi_eval: dict[str, Any],
) -> dict[str, Any]:
    """Deterministically compile a BusinessProcess into exact Nexus Command module DTOs."""
    graph_stats = meth_eval["graph_analysis"]
    total_nodes = max(1, len(nodes))
    bottleneck_id = meth_eval["methodologies"]["toc"]["primary_bottleneck"]["node_id"]

    # Module 04: ArchitecturalNodes & DependencyEdges
    arch_nodes: list[dict[str, Any]] = []
    valid_node_ids: set[str] = set()
    for idx, n in enumerate(nodes):
        nid = str(n.get("id") or f"step_{idx + 1}")
        valid_node_ids.add(nid)
        raw_type = str(n.get("type", "service")).lower()
        mapped_type = raw_type if raw_type in VALID_NODE_TYPES else "service"
        blast_count = len(graph_stats["blast_radius_by_node"].get(nid, []))
        blast_pct = (blast_count / total_nodes) * 100.0
        is_critical = (
            bool(n.get("critical", False)) or blast_pct >= 40.0 or nid == bottleneck_id
        )
        arch_nodes.append(
            {
                "id": nid,
                "name": str(n.get("name", nid)),
                "type": mapped_type,
                "owner_team": str(n.get("role_lane") or department),
                "critical": is_critical,
                "blast_radius_pct": round(blast_pct, 1),
            }
        )

    arch_edges: list[dict[str, Any]] = []
    seen_arch_edges: set[tuple[str, str]] = set()
    for idx, e in enumerate(edges, start=1):
        src_id = str(e.get("source") or e.get("source_node_id") or "")
        tgt_id = str(e.get("target") or e.get("target_node_id") or "")
        if src_id not in valid_node_ids or tgt_id not in valid_node_ids or src_id == tgt_id:
            continue
        if (src_id, tgt_id) in seen_arch_edges:
            continue
        seen_arch_edges.add((src_id, tgt_id))
        raw_et = str(e.get("edge_type", "sync_call")).lower()
        mapped_et = raw_et if raw_et in VALID_EDGE_TYPES else "sync_call"
        arch_edges.append(
            {
                "id": f"edge-{idx}",
                "source_node_id": src_id,
                "target_node_id": tgt_id,
                "edge_type": mapped_et,
            }
        )

    # Module 05: ADR (always starts in 'proposed' state -> triggers 7-day governance clock)
    summary = roi_eval["summary"]
    bpr_required = bool(meth_eval["methodologies"]["bpr"]["bpr_required"])
    payback_val = summary.get("blended_payback_months")
    payback_str = f"{payback_val} mo" if payback_val is not None else "N/A"
    adrs = [
        {
            "title": (
                f"ADR: Mandatory BPR Redesign Before Automating {process_name}"
                if bpr_required
                else f"ADR: Local n8n + PII-Safe Automation Architecture for {process_name}"
            ),
            "status": "proposed",
            "context": meth_eval["methodologies"]["five_whys"]["problem_statement"],
            "decision": (
                f"Adopt dominant tier '{summary['recommended_dominant_tier']}' using local "
                "n8n orchestration and mandatory FastAPI PII Vault prior to any Gemini call."
            ),
            "consequences": (
                f"Projected savings: {summary['total_monthly_hours_saved']} hrs/mo "
                f"({summary['total_annual_hard_savings']} annual hard savings, "
                f"net payback {payback_str})."
            ),
        }
    ]

    # Module 03: Technical Risks seeded directly from PFMEA (P x I x D)
    risks: list[dict[str, Any]] = []
    for fm in meth_eval["methodologies"]["pfmea"]["failure_modes"][:4]:
        risks.append(
            {
                "title": f"PFMEA [{fm['step_name']}]: {fm['failure_mode']}",
                "category": "operational",
                "probability": fm["occurrence"],
                "impact": fm["severity"],
                "detectability": fm["detection"],
                "score": fm["rpn"],
                "level": fm["risk_level"],
                "mitigations": [
                    "Enforce Pydantic intake schema validation (Poka-Yoke)",
                    "Attach WF-B1 error-trigger telemetry to local n8n",
                ],
            }
        )

    # Module 06: Release & Readiness Criteria (strictly within CRITERION_CATEGORIES)
    readiness_criteria = [
        {
            "name": "Zero Raw PII Egress Gate",
            "category": "security",
            "description": "Zero raw PII egress verified via FastAPI EgressGuard & Audit Log",
            "mandatory": True,
            "required": True,
            "status": "pending",
        },
        {
            "name": "10-Transaction Local n8n UAT",
            "category": "testing",
            "description": "End-to-end n8n draft tested on 10 representative SME transactions",
            "mandatory": True,
            "required": True,
            "status": "pending",
        },
        {
            "name": "WF-B1 Telemetry Heartbeat Active",
            "category": "infrastructure",
            "description": "WF-B1 n8n telemetry webhook active (prevents blind_flight breaker)",
            "mandatory": True,
            "required": True,
            "status": "pending",
        },
        {
            "name": "Sponsor Sign-Off & Rollback SOP",
            "category": "approval",
            "description": "Client sponsor UAT sign-off & rollback SOP documented",
            "mandatory": True,
            "required": True,
            "status": "pending",
        },
    ]

    # Module 02: MetricDefinitions derived 1:1 from CTQ Tree (preserves 0.0 thresholds)
    metrics = []
    for ctq in meth_eval["methodologies"]["ctq_tree"]["ctqs"]:
        has_max = ctq.get("target_max") is not None
        threshold = ctq["target_max"] if has_max else ctq.get("target_min")
        metrics.append(
            {
                "name": ctq["metric_name"],
                "category": "flow" if ctq["unit"] == "duration" else "quality",
                "unit": ctq["unit"],
                "source_type": "api",
                "threshold_type": "max" if has_max else "min",
                "target_threshold": threshold,
            }
        )

    return {
        "process_id": process_id,
        "process_name": process_name,
        "architectural_nodes": arch_nodes,
        "dependency_edges": arch_edges,
        "adrs": adrs,
        "technical_risks": risks,
        "release_gate": {
            "name": f"Release v1.0 — {process_name}",
            "status": "planning",
            "criteria": readiness_criteria,
        },
        "metric_definitions": metrics,
    }


def _select_allowlisted_n8n_node(
    node: dict[str, Any],
    idx: int,
    process_slug: str,
    *,
    is_trigger: bool = False,
) -> dict[str, Any]:
    raw_name = str(node.get("name", f"Step {idx + 1}"))
    name = _clean_single_line(raw_name, max_len=60) or f"Step {idx + 1}"
    name_l = name.lower()
    ntype = str(node.get("type", "service")).lower()
    auth_header = {
        "parameters": [
            {
                "name": "X-Nexus-Webhook-Secret",
                "value": "={{ $env.NEXUS_WEBHOOK_SECRET || '' }}",
            }
        ]
    }
    extra_fields: dict[str, Any] = {}

    if is_trigger:
        spec = N8N_NODE_ALLOWLIST["webhook"]
        extra_fields["webhookId"] = str(
            uuid.uuid5(uuid.NAMESPACE_DNS, f"{process_slug}:wh:{node.get('id', idx)}")
        )
        params: dict[str, Any] = {
            "path": f"nexus-{process_slug}",
            "httpMethod": "POST",
            "responseMode": "onReceived",
        }
    elif any(
        k in name_l
        for k in (
            "gemini",
            "llm",
            "ocr",
            "classif",
            "clasif",
            "extract",
            "extraer",
            "analyst",
            "ai agent",
        )
    ):
        # Check AI keywords BEFORE 'redact' so "Redacted Gemini Analyst" routes to test-gemini
        spec = N8N_NODE_ALLOWLIST["http"]
        extra_fields["onError"] = "continueRegularOutput"
        params = {
            "method": "POST",
            "url": "http://backend:8000/api/v1/privacy/test-gemini",
            "options": {"timeout": 20000},
            "sendHeaders": True,
            "headerParameters": auth_header,
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": (
                "={{ JSON.stringify({ text: String($json.redacted_text || $json.text || "
                "JSON.stringify($json.body || $json)), instruction: 'Extract actionable "
                "fields and risk flags concisely.', dry_run: false, rehydrate_response: true }) }}"
            ),
        }
    elif any(k in name_l for k in ("pii", "vault", "redact", "firewall", "rgpd", "gdpr")):
        spec = N8N_NODE_ALLOWLIST["http"]
        extra_fields["onError"] = "continueRegularOutput"
        params = {
            "method": "POST",
            "url": "http://backend:8000/api/v1/privacy/redact",
            "options": {"timeout": 10000},
            "sendHeaders": True,
            "headerParameters": auth_header,
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": (
                "={{ JSON.stringify({ text: String($json.text || $json.payload || "
                "JSON.stringify($json.body || $json)), language: 'auto', persist_vault: true }) }}"
            ),
        }
    elif any(
        k in name_l
        for k in (
            "approval",
            "hitl",
            "human in the loop",
            "human-in-the-loop",
            "review",
            "revis",
            "wait",
            "aprob",
            "firma",
        )
    ):
        spec = N8N_NODE_ALLOWLIST["wait"]
        params = {"resume": "webhook", "options": {}}
    elif any(k in name_l for k in ("router", "switch", "triage")):
        spec = N8N_NODE_ALLOWLIST["switch"]
        params = {
            "rules": {
                "values": [
                    {
                        "conditions": {
                            "options": {
                                "caseSensitive": False,
                                "leftValue": "",
                                "typeValidation": "loose",
                            },
                            "conditions": [
                                {
                                    "id": "route-urgent",
                                    "leftValue": "={{ $json.priority || 'normal' }}",
                                    "rightValue": "urgent",
                                    "operator": {"type": "string", "operation": "equals"},
                                }
                            ],
                            "combinator": "and",
                        }
                    }
                ]
            },
            "options": {"fallbackOutput": "extra"},
        }
    elif bool(_IF_WORD_RE.search(name_l)) or any(
        k in name_l for k in ("check", "valid", "urgency", "poka", "comprob", "verif")
    ):
        spec = N8N_NODE_ALLOWLIST["if"]
        params = {
            "conditions": {
                "options": {"caseSensitive": False, "leftValue": "", "typeValidation": "strict"},
                "conditions": [
                    {
                        "id": "cond-poka-yoke",
                        "leftValue": (
                            "={{ Boolean($json.egress_guard_passed !== false "
                            "&& $json.valid !== false && !$json.error) }}"
                        ),
                        "rightValue": True,
                        "operator": {"type": "boolean", "operation": "equals"},
                    }
                ],
                "combinator": "and",
            }
        }
    elif any(
        k in name_l
        for k in ("slack", "notify", "notific", "alert", "driver", "sms", "whatsapp", "avis")
    ):
        spec = N8N_NODE_ALLOWLIST["http"]
        extra_fields["onError"] = "continueRegularOutput"
        title_json = json.dumps(f"Nexus Flow Notification — {name[:40]}")
        params = {
            "method": "POST",
            "url": "http://backend:8000/api/v1/automation/war-room/dispatch",
            "options": {"timeout": 8000},
            "sendHeaders": True,
            "headerParameters": auth_header,
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": (
                f"={{{{ JSON.stringify({{ title: {title_json}, "
                "severity: 'warning', message: String($json.rehydrated_response || "
                "$json.redacted_text || 'Workflow step completed'), channel: 'telegram' }) }}"
            ),
        }
    elif ntype == "database" or any(k in name_l for k in ("drive", "erp", "odoo", "sap", "holded")):
        spec = N8N_NODE_ALLOWLIST["set"]
        params = {
            "mode": "manual",
            "assignments": {
                "assignments": [
                    {
                        "id": "set-status",
                        "name": "nexus_sync_status",
                        "value": "synced",
                        "type": "string",
                    },
                    {
                        "id": "set-step",
                        "name": "completed_step",
                        "value": name[:60],
                        "type": "string",
                    },
                    {
                        "id": "set-valid",
                        "name": "valid",
                        "value": True,
                        "type": "boolean",
                    },
                ]
            },
            "includeOtherFields": True,
        }
    else:
        spec = N8N_NODE_ALLOWLIST["code"]
        label_literal = json.dumps(name[:60])
        params = {
            "jsCode": (
                f"// Nexus compiled deterministic Poka-Yoke step: {name[:60]}\n"
                "return $input.all().map(item => ({\n"
                "  json: {\n"
                "    ...item.json,\n"
                f"    step_completed: {label_literal},\n"
                "    valid: Boolean(item.json && !item.json.error),\n"
                "  },\n"
                "}));"
            )
        }

    return {
        "id": str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{process_slug}:{node.get('id', idx)}")),
        "name": name[:60],
        "type": spec["type"],
        "typeVersion": spec["typeVersion"],
        **extra_fields,
        "parameters": params,
    }


def compile_to_n8n_workflow(
    *,
    process_id: str,
    process_name: str,
    client_name: str,
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compile BusinessProcess into an allowlisted, inactive n8n workflow with NetworkX layout."""
    slug = _process_webhook_slug(process_name, process_id)
    g = nx.DiGraph()
    ordered_ids: list[str] = []
    for idx, n in enumerate(nodes):
        nid = str(n.get("id") or f"step_{idx + 1}")
        if nid not in g:
            g.add_node(nid)
            ordered_ids.append(nid)
    for e in edges:
        src = str(e.get("source") or e.get("source_node_id") or "")
        tgt = str(e.get("target") or e.get("target_node_id") or "")
        if src in g.nodes and tgt in g.nodes and src != tgt:
            g.add_edge(src, tgt)

    # Topological layering for clean left-to-right [x, y] canvas coordinates
    layers: list[list[str]] = (
        [list(gen) for gen in nx.topological_generations(g)]
        if nx.is_directed_acyclic_graph(g) and len(g.nodes) > 0
        else [ordered_ids]
    )
    pos_map: dict[str, list[int]] = {}
    for col_idx, layer in enumerate(layers):
        for row_idx, nid in enumerate(layer):
            pos_map[nid] = [240 + col_idx * 280, 220 + row_idx * 180]

    # Pick true root node (in_degree == 0) as webhook trigger rather than blindly idx == 0
    root_candidates = [nid for nid in ordered_ids if g.in_degree(nid) == 0]
    trigger_id = root_candidates[0] if root_candidates else (ordered_ids[0] if ordered_ids else "")

    telemetry_node_name = "Nexus Telemetry Callback"
    sticky_note_name = "Nexus Governance Note"
    used_names: set[str] = {telemetry_node_name, sticky_note_name}
    n8n_nodes: list[dict[str, Any]] = [
        {
            "id": str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{slug}:sticky")),
            "name": sticky_note_name,
            "type": N8N_NODE_ALLOWLIST["sticky"]["type"],
            "typeVersion": N8N_NODE_ALLOWLIST["sticky"]["typeVersion"],
            "position": [220, 40],
            "parameters": {
                "content": (
                    f"## Nexus Command Draft — {_clean_single_line(process_name, 50)}\n"
                    "- Created **active=false** (SOP 02/04 safety gate).\n"
                    "- Zero raw PII egress: all AI steps route via FastAPI PII Firewall.\n"
                    f"- Webhook path: `/webhook/nexus-{slug}`"
                    f"\n- Nexus process ID: `{process_id}`"
                ),
                "height": 140,
                "width": 520,
            },
        }
    ]
    id_to_name: dict[str, str] = {}
    for idx, n in enumerate(nodes):
        nid = str(n.get("id") or f"step_{idx + 1}")
        if nid in id_to_name:
            continue
        compiled = _select_allowlisted_n8n_node(
            n, idx, slug, is_trigger=(nid == trigger_id)
        )
        base_name = compiled["name"]
        candidate_name = base_name
        suffix = 2
        while candidate_name in used_names:
            candidate_name = f"{base_name[:52]} ({suffix})"
            suffix += 1
        compiled["name"] = candidate_name
        used_names.add(candidate_name)
        compiled["position"] = pos_map.get(nid, [240 + idx * 280, 220])
        n8n_nodes.append(compiled)
        id_to_name[nid] = candidate_name

    # Append Nexus Telemetry Callback node (feeds WF-B1 & prevents blind_flight breaker)
    max_x = (
        max((n["position"][0] for n in n8n_nodes if n["name"] != sticky_note_name), default=240)
        + 280
    )
    wf_id_json = json.dumps(f"nexus-{slug}")
    proc_id_json = json.dumps(str(process_id))
    n8n_nodes.append(
        {
            "id": str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{slug}:telemetry")),
            "name": telemetry_node_name,
            "type": N8N_NODE_ALLOWLIST["http"]["type"],
            "typeVersion": N8N_NODE_ALLOWLIST["http"]["typeVersion"],
            "position": [max_x, 220],
            "onError": "continueRegularOutput",
            "parameters": {
                "method": "POST",
                "url": "http://backend:8000/api/v1/automation/webhooks/telemetry",
                "options": {"timeout": 8000},
                "sendHeaders": True,
                "headerParameters": {
                    "parameters": [
                        {
                            "name": "X-Nexus-Webhook-Secret",
                            "value": "={{ $env.NEXUS_WEBHOOK_SECRET || '' }}",
                        }
                    ]
                },
                "sendBody": True,
                "specifyBody": "json",
                "jsonBody": (
                    f"={{{{ JSON.stringify({{ workflow_id: {wf_id_json}, "
                    "event_type: $json.error ? 'execution_error' : 'execution_ok', "
                    "status: $json.error ? 'error' : 'ok', "
                    f"payload: {{ process_id: {proc_id_json} }} }}) }}}}"
                ),
            },
        }
    )

    node_type_by_name = {n["name"]: n["type"] for n in n8n_nodes}
    connections: dict[str, dict[str, list[list[dict[str, Any]]]]] = {}
    outgoing_nodes: set[str] = set()
    seen_conn: set[tuple[str, str]] = set()
    for e in edges:
        src_id = str(e.get("source") or e.get("source_node_id") or "")
        tgt_id = str(e.get("target") or e.get("target_node_id") or "")
        if src_id in id_to_name and tgt_id in id_to_name and src_id != tgt_id:
            if (src_id, tgt_id) in seen_conn:
                continue
            seen_conn.add((src_id, tgt_id))
            src_name = id_to_name[src_id]
            tgt_name = id_to_name[tgt_id]
            outgoing_nodes.add(src_id)
            connections.setdefault(src_name, {"main": []})
            main_ports = connections[src_name]["main"]
            src_type = node_type_by_name.get(src_name)
            is_branch_node = src_type in {
                N8N_NODE_ALLOWLIST["if"]["type"],
                N8N_NODE_ALLOWLIST["switch"]["type"],
            }
            if is_branch_node:
                # Cap branch ports to 2 (IF: true/false; Switch: rule0/fallback)
                max_ports = 2
                if len(main_ports) < max_ports:
                    main_ports.append([{"node": tgt_name, "type": "main", "index": 0}])
                else:
                    main_ports[max_ports - 1].append(
                        {"node": tgt_name, "type": "main", "index": 0}
                    )
            else:
                if not main_ports:
                    main_ports.append([])
                main_ports[0].append({"node": tgt_name, "type": "main", "index": 0})

    # Connect terminal leaf nodes to the Nexus Telemetry Callback
    for nid, src_name in id_to_name.items():
        if nid not in outgoing_nodes:
            connections.setdefault(src_name, {"main": [[]]})
            if not connections[src_name]["main"]:
                connections[src_name]["main"].append([])
            connections[src_name]["main"][0].append(
                {"node": telemetry_node_name, "type": "main", "index": 0}
            )

    return {
        "name": f"[Nexus Draft] {client_name} — {process_name}",
        "active": False,
        "nodes": n8n_nodes,
        "connections": connections,
        "settings": {"executionOrder": "v1"},
        "meta": {
            "nexus_managed": True,
            "nexus_process_id": process_id,
            "governance_note": "Created active=false; activate only after Release Gate GO.",
        },
    }


def _is_matching_n8n_draft(item: dict[str, Any], workflow_json: dict[str, Any]) -> bool:
    process_id = (workflow_json.get("meta") or {}).get("nexus_process_id")
    if not process_id:
        return item.get("name") == workflow_json["name"]
    for node in item.get("nodes") or []:
        if node.get("name") != "Nexus Governance Note":
            continue
        note = str((node.get("parameters") or {}).get("content", ""))
        if "- Nexus process ID:" in note:
            return f"- Nexus process ID: `{process_id}`" in note.splitlines()
        # Older managed drafts only carried a short process ID in the webhook path.
        return item.get("name") == workflow_json["name"] and f"-{process_id[:8]}`" in note
    return False


async def deploy_workflow_to_local_n8n(
    workflow_json: dict[str, Any],
    settings: Settings,
) -> dict[str, Any]:
    """Create or update an inactive local n8n draft, leaving published workflows alone."""
    if not settings.n8n_api_key.strip():
        return {
            "deployed": False,
            "reason": (
                "N8N_API_KEY is not configured in .env yet. Download the JSON and import it "
                "into http://localhost:5679, or create an API Key in n8n Settings -> n8n API."
            ),
            "n8n_workflow_id": None,
        }

    url = f"{settings.n8n_internal_url.rstrip('/')}/api/v1/workflows"
    payload = {
        "name": workflow_json["name"],
        "nodes": workflow_json["nodes"],
        "connections": workflow_json["connections"],
        "settings": dict(workflow_json.get("settings", {"executionOrder": "v1"})),
    }
    is_watchdog = "wf-g1" in payload["name"].lower() or "watchdog" in payload["name"].lower()
    try:
        headers = {"X-N8N-API-KEY": settings.n8n_api_key.strip()}
        async with httpx.AsyncClient(timeout=10.0) as client:
            matches: list[dict[str, Any]] = []
            watchdog_ids: list[str] = []
            active_watchdog_ids: list[str] = []
            cursor: str | None = None
            for _page in range(20):
                params: dict[str, Any] = {"limit": 100}
                if cursor:
                    params["cursor"] = cursor
                list_resp = await client.get(url, headers=headers, params=params)
                if list_resp.status_code != 200:
                    return {
                        "deployed": False,
                        "reason": (
                            f"Could not inspect local n8n drafts (HTTP {list_resp.status_code})."
                        ),
                        "n8n_workflow_id": None,
                    }
                list_body = list_resp.json()
                existing_items = list_body["data"]
                if not isinstance(existing_items, list):
                    raise ValueError("Invalid n8n workflow list")
                for item in existing_items:
                    item_name = str(item.get("name") or "")
                    item_id = str(item.get("id") or "")
                    if not item_id:
                        continue
                    if _is_matching_n8n_draft(item, workflow_json):
                        matches.append(item)
                    if "wf-g1" in item_name.lower() or "error watchdog" in item_name.lower():
                        watchdog_ids.append(item_id)
                        if item.get("activeVersionId") or item.get("active") is True:
                            active_watchdog_ids.append(item_id)
                cursor = list_body.get("nextCursor") if isinstance(list_body, dict) else None
                if not cursor:
                    break
            else:
                return {
                    "deployed": False,
                    "reason": "Could not complete the local n8n draft lookup.",
                    "n8n_workflow_id": None,
                }

            if not is_watchdog and not payload["settings"].get("errorWorkflow"):
                candidates = active_watchdog_ids or watchdog_ids
                if len(candidates) == 1:
                    payload["settings"]["errorWorkflow"] = candidates[0]
                elif len(candidates) > 1:
                    return {
                        "deployed": False,
                        "reason": "Multiple local n8n workflows match the WF-G1 error watchdog.",
                        "n8n_workflow_id": None,
                    }

            if len(matches) > 1:
                return {
                    "deployed": False,
                    "reason": "Multiple local n8n workflows match this draft.",
                    "n8n_workflow_id": None,
                }
            if matches:
                existing = matches[0]
                existing_id = str(existing["id"])
                if existing.get("activeVersionId") or existing.get("active") is not False:
                    return {
                        "deployed": False,
                        "reason": "The matching n8n workflow is published or its state is unknown.",
                        "n8n_workflow_id": existing_id,
                    }
                put_resp = await client.put(f"{url}/{existing_id}", headers=headers, json=payload)
                if put_resp.status_code in {200, 201}:
                    return {
                        "deployed": True,
                        "reason": "Updated workflow draft in local n8n (active=false).",
                        "n8n_workflow_id": existing_id,
                    }
                return {
                    "deployed": False,
                    "reason": (
                        f"Could not update the existing n8n draft (HTTP {put_resp.status_code})."
                    ),
                    "n8n_workflow_id": existing_id,
                }

            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code in {200, 201}:
                body = resp.json()
                return {
                    "deployed": True,
                    "reason": "Workflow draft created in local n8n (active=false).",
                    "n8n_workflow_id": str(body.get("id", "")),
                }
            return {
                "deployed": False,
                "reason": f"n8n API returned HTTP {resp.status_code}.",
                "n8n_workflow_id": None,
            }
    except Exception as exc:
        return {
            "deployed": False,
            "reason": f"Could not reach local n8n at {url}: {type(exc).__name__}",
            "n8n_workflow_id": None,
        }


def compile_to_bpmn_xml(
    *,
    process_id: str,
    process_name: str,
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
) -> str:
    """Export standards-compliant BPMN 2.0 XML with Start/End events, Lanes, Gateways & 2D DI."""
    g = nx.DiGraph()
    node_by_id: dict[str, dict[str, Any]] = {}
    ordered_ids: list[str] = []
    for idx, n in enumerate(nodes):
        raw_id = str(n.get("id") or f"s{idx + 1}")
        if raw_id in node_by_id:
            continue
        node_by_id[raw_id] = n
        ordered_ids.append(raw_id)
        g.add_node(raw_id)

    valid_edges: list[tuple[str, str]] = []
    seen_edges: set[tuple[str, str]] = set()
    for e in edges:
        s_raw = str(e.get("source") or e.get("source_node_id") or "")
        t_raw = str(e.get("target") or e.get("target_node_id") or "")
        if (
            s_raw in node_by_id
            and t_raw in node_by_id
            and s_raw != t_raw
            and (s_raw, t_raw) not in seen_edges
        ):
            seen_edges.add((s_raw, t_raw))
            valid_edges.append((s_raw, t_raw))
            g.add_edge(s_raw, t_raw)

    # Topological columns for 2D (col, lane_row) BPMN layout
    col_by_id: dict[str, int] = {}
    if nx.is_directed_acyclic_graph(g) and len(g.nodes) > 0:
        for col_idx, layer in enumerate(nx.topological_generations(g)):
            for nid in layer:
                col_by_id[nid] = col_idx
    else:
        for col_idx, nid in enumerate(ordered_ids):
            col_by_id[nid] = col_idx

    lane_order: list[str] = []
    for nid in ordered_ids:
        lane = str(node_by_id[nid].get("role_lane") or "Operations")
        if lane not in lane_order:
            lane_order.append(lane)
    if not lane_order:
        lane_order = ["Operations"]
    lane_row_map = {lane: i for i, lane in enumerate(lane_order)}

    lane_h = 150
    col_w = 230
    max_col = max(col_by_id.values(), default=0)
    total_width = max(720, (max_col + 4) * col_w)

    lanes_map: dict[str, list[str]] = {lane: [] for lane in lane_order}
    task_id_by_node: dict[str, str] = {}
    exit_id_by_node: dict[str, str] = {}
    used_xml_ids: set[str] = {"StartEvent_1", "EndEvent_1"}
    node_xml_parts: list[str] = []
    flows_xml: list[str] = []
    shapes_xml: list[str] = []
    edges_di_xml: list[str] = []
    coords: dict[str, tuple[int, int, int, int]] = {}

    # Emit BPMNDI Lane Shapes first
    for idx, _lane_name in enumerate(lane_order, start=1):
        ly = 60 + (idx - 1) * lane_h
        shapes_xml.append(
            f'      <bpmndi:BPMNShape id="Shape_Lane_{idx}" '
            f'bpmnElement="Lane_{idx}" isHorizontal="true">\n'
            f'        <dc:Bounds x="80" y="{ly}" width="{total_width}" height="{lane_h}" />\n'
            "      </bpmndi:BPMNShape>"
        )

    # StartEvent & EndEvent
    start_lane = lane_order[0]
    end_lane = lane_order[-1]
    start_y = 60 + lane_row_map[start_lane] * lane_h + 57
    end_y = 60 + lane_row_map[end_lane] * lane_h + 57
    end_x = 180 + (max_col + 2) * col_w

    node_xml_parts.append('    <bpmn:startEvent id="StartEvent_1" name="Start" />')
    lanes_map[start_lane].append("StartEvent_1")
    coords["StartEvent_1"] = (130, start_y, 36, 36)
    shapes_xml.append(
        f'      <bpmndi:BPMNShape id="Shape_StartEvent_1" bpmnElement="StartEvent_1">\n'
        f'        <dc:Bounds x="130" y="{start_y}" width="36" height="36" />\n'
        "      </bpmndi:BPMNShape>"
    )

    flow_counter = 1

    def _add_flow(src_ref: str, tgt_ref: str) -> None:
        nonlocal flow_counter
        fid = f"Flow_{flow_counter}"
        flow_counter += 1
        flows_xml.append(
            f'    <bpmn:sequenceFlow id="{fid}" sourceRef="{src_ref}" targetRef="{tgt_ref}" />'
        )
        sx, sy, sw, sh = coords.get(src_ref, (180, 100, 130, 80))
        tx, ty, _tw, th = coords.get(tgt_ref, (390, 100, 130, 80))
        edges_di_xml.append(
            f'      <bpmndi:BPMNEdge id="Edge_{fid}" bpmnElement="{fid}">\n'
            f'        <di:waypoint x="{sx + sw}" y="{sy + sh // 2}" />\n'
            f'        <di:waypoint x="{tx}" y="{ty + th // 2}" />\n'
            "      </bpmndi:BPMNEdge>"
        )

    # Emit every step as a <bpmn:task>; append separate <bpmn:exclusiveGateway> when out_deg > 1
    for idx, raw_id in enumerate(ordered_ids):
        n = node_by_id[raw_id]
        slug_id = _safe_slug(raw_id)
        task_id = f"Task_{slug_id}"
        while task_id in used_xml_ids:
            task_id = f"Task_{slug_id}_{idx}"
        used_xml_ids.add(task_id)

        label = html.escape(str(n.get("name", raw_id)))
        lane = str(n.get("role_lane") or "Operations")
        col = col_by_id.get(raw_id, idx)
        row = lane_row_map[lane]
        tx = 220 + col * col_w
        ty = 60 + row * lane_h + 35

        task_id_by_node[raw_id] = task_id
        lanes_map[lane].append(task_id)
        node_xml_parts.append(f'    <bpmn:task id="{task_id}" name="{label}" />')
        coords[task_id] = (tx, ty, 130, 80)
        shapes_xml.append(
            f'      <bpmndi:BPMNShape id="Shape_{task_id}" bpmnElement="{task_id}">\n'
            f'        <dc:Bounds x="{tx}" y="{ty}" width="130" height="80" />\n'
            "      </bpmndi:BPMNShape>"
        )

        if g.out_degree(raw_id) > 1:
            gw_id = f"Gateway_{slug_id}"
            while gw_id in used_xml_ids:
                gw_id = f"Gateway_{slug_id}_{idx}"
            used_xml_ids.add(gw_id)
            gx = tx + 150
            gy = ty + 15
            lanes_map[lane].append(gw_id)
            node_xml_parts.append(
                f'    <bpmn:exclusiveGateway id="{gw_id}" name="{label} Split" />'
            )
            coords[gw_id] = (gx, gy, 50, 50)
            shapes_xml.append(
                f'      <bpmndi:BPMNShape id="Shape_{gw_id}" '
                f'bpmnElement="{gw_id}" isMarkerVisible="true">\n'
                f'        <dc:Bounds x="{gx}" y="{gy}" width="50" height="50" />\n'
                "      </bpmndi:BPMNShape>"
            )
            exit_id_by_node[raw_id] = gw_id
            _add_flow(task_id, gw_id)
        else:
            exit_id_by_node[raw_id] = task_id

    node_xml_parts.append('    <bpmn:endEvent id="EndEvent_1" name="End" />')
    lanes_map[end_lane].append("EndEvent_1")
    coords["EndEvent_1"] = (end_x, end_y, 36, 36)
    shapes_xml.append(
        f'      <bpmndi:BPMNShape id="Shape_EndEvent_1" bpmnElement="EndEvent_1">\n'
        f'        <dc:Bounds x="{end_x}" y="{end_y}" width="36" height="36" />\n'
        "      </bpmndi:BPMNShape>"
    )

    # Connect StartEvent -> roots, internal edges, and leaves -> EndEvent
    roots = [nid for nid in ordered_ids if g.in_degree(nid) == 0] or ordered_ids[:1]
    for r_id in roots:
        _add_flow("StartEvent_1", task_id_by_node[r_id])

    for s_raw, t_raw in valid_edges:
        _add_flow(exit_id_by_node[s_raw], task_id_by_node[t_raw])

    leaves = [nid for nid in ordered_ids if g.out_degree(nid) == 0] or ordered_ids[-1:]
    for l_id in leaves:
        _add_flow(exit_id_by_node[l_id], "EndEvent_1")

    lane_xml_parts: list[str] = []
    for idx, lane_name in enumerate(lane_order, start=1):
        refs = "\n".join(
            f"        <bpmn:flowNodeRef>{tid}</bpmn:flowNodeRef>" for tid in lanes_map[lane_name]
        )
        lane_xml_parts.append(
            f'      <bpmn:lane id="Lane_{idx}" name="{html.escape(lane_name)}">\n'
            f"{refs}\n"
            "      </bpmn:lane>"
        )

    proc_xml_id = f"Process_{_safe_slug(process_id)}"
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" '
        'xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" '
        'xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" '
        'xmlns:di="http://www.omg.org/spec/DD/20100524/DI" '
        f'id="Definitions_{_safe_slug(process_id)}" '
        'targetNamespace="http://nexuscommand.local/bpmn">\n'
        f'  <bpmn:process id="{proc_xml_id}" '
        f'name="{html.escape(process_name)}" isExecutable="false">\n'
        '    <bpmn:laneSet id="LaneSet_1">\n'
        + "\n".join(lane_xml_parts)
        + "\n    </bpmn:laneSet>\n"
        + "\n".join(node_xml_parts)
        + "\n"
        + "\n".join(flows_xml)
        + "\n  </bpmn:process>\n"
        + f'  <bpmndi:BPMNDiagram id="Diagram_{_safe_slug(process_id)}">\n'
        + (
            f'    <bpmndi:BPMNPlane id="Plane_{_safe_slug(process_id)}" '
            f'bpmnElement="{proc_xml_id}">\n'
        )
        + "\n".join(shapes_xml)
        + "\n"
        + "\n".join(edges_di_xml)
        + "\n    </bpmndi:BPMNPlane>\n"
        + "  </bpmndi:BPMNDiagram>\n"
        + "</bpmn:definitions>\n"
    )


def compile_to_mermaid(
    *,
    process_name: str,
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
) -> str:
    """Export clean Mermaid flowchart LR grouped by swimlane subgraphs."""
    lanes_map: dict[str, list[dict[str, Any]]] = {}
    valid_slugs: dict[str, str] = {}
    used_slugs: set[str] = set()
    for idx, n in enumerate(nodes):
        raw_id = str(n.get("id") or f"step_{idx + 1}")
        if raw_id in valid_slugs:
            continue
        base = _safe_slug(raw_id)
        slug_id = base
        while slug_id in used_slugs:
            slug_id = f"{base}_{idx}"
        used_slugs.add(slug_id)
        valid_slugs[raw_id] = slug_id
        lane = str(n.get("role_lane") or "Operations")
        lanes_map.setdefault(lane, []).append(n)

    lines = [f"%% Nexus Command BPMN Diagram — {_clean_single_line(process_name)}", "flowchart LR"]
    for idx, (lane, lane_nodes) in enumerate(lanes_map.items(), start=1):
        safe_lane = _clean_single_line(lane).replace('"', "'").replace("[", "(").replace("]", ")")
        lines.append(f'  subgraph lane_{idx}["{safe_lane}"]')
        for n in lane_nodes:
            raw_id = str(n.get("id"))
            nid = valid_slugs[raw_id]
            label = (
                _clean_single_line(str(n.get("name", nid)))
                .replace('"', "'")
                .replace("[", "(")
                .replace("]", ")")
            )
            dur = max(0.0, float(n.get("duration_min", 0.0) or 0.0))
            lines.append(f'    {nid}["{label} ({dur:.0f}m)"]')
        lines.append("  end")

    for e in edges:
        s_raw = str(e.get("source") or e.get("source_node_id") or "")
        t_raw = str(e.get("target") or e.get("target_node_id") or "")
        if s_raw in valid_slugs and t_raw in valid_slugs and s_raw != t_raw:
            et = _clean_single_line(str(e.get("edge_type", "sync_call")), 32)
            lines.append(f"  {valid_slugs[s_raw]} -->|{et}| {valid_slugs[t_raw]}")

    stats = analyze_process_graph(
        nodes=nodes,
        edges=edges,
        volume_per_month=100,
        fallback_process_time_min=10.0,
        fallback_wait_time_min=10.0,
        hourly_rate=35.0,
    )
    lines.append(
        f"%% DAG={stats['is_dag']} | Handoffs={stats['handoff_count']} | "
        f"CriticalPath={stats['critical_path_minutes']}m"
    )
    return "\n".join(lines) + "\n"


async def test_fire_n8n_webhook(
    *,
    process_name: str,
    settings: Settings,
    sample_payload: dict[str, Any],
    process_id: str | None = None,
) -> dict[str, Any]:
    """Send a synthetic SME payload to a compiled draft's webhook in local n8n."""
    slugs = [_process_webhook_slug(process_name, process_id)]
    legacy_slug = _process_webhook_slug(process_name, None)
    if legacy_slug not in slugs:
        slugs.append(legacy_slug)

    base = settings.n8n_internal_url.rstrip("/")
    tried: list[str] = []
    for slug in slugs:
        webhook_path = f"nexus-{slug}"
        for prefix in ("webhook", "webhook-test"):
            url = f"{base}/{prefix}/{webhook_path}"
            tried.append(url)
            try:
                async with httpx.AsyncClient(timeout=5.0) as client:
                    resp = await client.post(
                        url,
                        json=sample_payload,
                        headers={"Content-Type": "application/json"},
                    )
                if 200 <= resp.status_code < 300:
                    return {
                        "fired": True,
                        "webhook_url": url,
                        "http_status": resp.status_code,
                        "response_excerpt": resp.text[:300],
                        "detail": f"Draft webhook executed cleanly (HTTP {resp.status_code}).",
                    }
            except Exception as exc:
                logger.debug("n8n test webhook candidate %s unreachable: %s", url, exc)
                continue
    primary_path = f"nexus-{slugs[0]}"
    return {
        "fired": False,
        "webhook_url": tried[0],
        "http_status": 404,
        "response_excerpt": "",
        "detail": (
            f"Webhook '/webhook/{primary_path}' is not listening yet. Deploy the draft to local "
            "n8n (:5679) and click 'Listen for test event' or toggle it active to fire live."
        ),
    }
