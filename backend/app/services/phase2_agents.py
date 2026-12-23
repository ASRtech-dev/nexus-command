from __future__ import annotations

import copy
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models.crm import BusinessProcess, Client
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import TelemetryEvent
from app.db.models.llm_audit import LLMEgressAuditLog
from app.db.models.release_gate import ReleaseGate
from app.infrastructure.llm import GeminiGenerationRequest, SafeGeminiClient
from app.services.circuit_breakers import evaluate_seven_circuit_breakers
from app.services.compilers import N8N_NODE_ALLOWLIST, VALID_NODE_TYPES
from app.services.graph_engine import analyze_process_graph, validate_process_graph
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.roi_engine import build_automation_recommendations

logger = logging.getLogger(__name__)


# ==================== PYDANTIC SCHEMAS ====================


class _AddedControlNode(BaseModel):
    id: str = Field(..., min_length=2, max_length=40, pattern=r"^[a-zA-Z0-9_-]+$")
    name: str = Field(..., min_length=3, max_length=120)
    type: Literal["service", "library", "database", "queue", "external", "frontend"] = "service"
    role_lane: str = Field(default="Privacy / Automation", max_length=80)
    duration_min: float = Field(default=1.0, ge=0.5, le=120.0)
    wait_min: float = Field(default=0.0, ge=0.0, le=240.0)
    insert_after_node_id: str | None = Field(default=None, max_length=60)
    n8n_node_type: str = Field(default="http", max_length=40)


class ToBePatchLLMSchema(BaseModel):
    rationale: str = Field(..., min_length=10, max_length=600)
    eliminate_node_ids: list[str] = Field(default_factory=list, max_length=12)
    automate_node_ids: list[str] = Field(default_factory=list, max_length=15)
    add_controls: list[_AddedControlNode] = Field(default_factory=list, max_length=4)


class _PfmeaSuggestionItem(BaseModel):
    title: str = Field(..., min_length=5, max_length=180)
    description: str = Field(..., min_length=8, max_length=500)
    category: Literal["technical", "operational", "security", "compliance", "integration"] = (
        "operational"
    )
    probability: int = Field(..., ge=1, le=5)
    impact: int = Field(..., ge=1, le=5)
    detectability: int = Field(..., ge=1, le=5)
    stack_component: str = Field(default="General SME Stack", max_length=80)
    mitigations: list[str] = Field(default_factory=list, max_length=3)


class PfmeaAdvisorLLMSchema(BaseModel):
    suggestions: list[_PfmeaSuggestionItem] = Field(default_factory=list, max_length=6)


# ==================== 1. CO-DESIGNER TO-BE JSON PATCH SIMULATOR ====================


def _apply_patch_in_memory(
    source_nodes: list[dict[str, Any]],
    source_edges: list[dict[str, Any]],
    *,
    eliminate_ids: set[str],
    automate_ids: set[str],
    add_controls: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    """Apply a To-Be graph patch on a deep copy, bridging edges cleanly around eliminated nodes."""
    valid_ids = {str(n.get("id", "")) for n in source_nodes if n.get("id")}
    # Never eliminate ALL nodes — keep at least 2 steps
    safe_elim = {nid for nid in eliminate_ids if nid in valid_ids}
    if len(valid_ids - safe_elim) < 2:
        safe_elim = set()

    patched_nodes: list[dict[str, Any]] = []
    for n in source_nodes:
        nid = str(n.get("id", ""))
        if nid in safe_elim:
            continue
        nc = copy.deepcopy(n)
        if nid in automate_ids:
            nc["automated"] = True
            orig_d = float(nc.get("duration_min", 10.0) or 10.0)
            orig_w = float(nc.get("wait_min", 10.0) or 10.0)
            nc["duration_min"] = round(max(0.5, orig_d * 0.2), 1)
            nc["wait_min"] = round(max(0.0, orig_w * 0.15), 1)
        patched_nodes.append(nc)

    # Rewire edges bridging any eliminated node (predecessor -> successor)
    incoming_map: dict[str, list[str]] = {}
    outgoing_map: dict[str, list[tuple[str, str]]] = {}
    for e in source_edges:
        s = str(e.get("source") or e.get("source_node_id") or "")
        t = str(e.get("target") or e.get("target_node_id") or "")
        et = str(e.get("edge_type") or "data_flow")
        if not s or not t or s == t:
            continue
        incoming_map.setdefault(t, []).append(s)
        outgoing_map.setdefault(s, []).append((t, et))

    def _next_kept(start_id: str) -> list[tuple[str, str]]:
        seen: set[str] = {start_id}
        stack = list(outgoing_map.get(start_id, []))
        targets: list[tuple[str, str]] = []
        while stack:
            cur, et = stack.pop(0)
            if cur in seen:
                continue
            seen.add(cur)
            if cur in safe_elim:
                stack.extend(outgoing_map.get(cur, []))
            elif cur in valid_ids:
                targets.append((cur, et))
        return targets

    kept_ids = {str(n["id"]) for n in patched_nodes}
    seen_edge_pairs: set[tuple[str, str]] = set()
    patched_edges: list[dict[str, Any]] = []
    for nid in kept_ids:
        for tgt, et in _next_kept(nid):
            if tgt in kept_ids and tgt != nid and (nid, tgt) not in seen_edge_pairs:
                seen_edge_pairs.add((nid, tgt))
                patched_edges.append({"source": nid, "target": tgt, "edge_type": et})

    # Insert validated control nodes (PII Firewall / HITL / Poka-Yoke)
    added_ids: list[str] = []
    for ctrl in add_controls[:4]:
        cid = str(ctrl.get("id", "")).strip()
        if not cid or cid in kept_ids:
            cid = f"ctrl_{uuid.uuid4().hex[:6]}"
        n_type = str(ctrl.get("type", "service"))
        if n_type not in VALID_NODE_TYPES:
            n_type = "service"
        n8n_key = str(ctrl.get("n8n_node_type", "http"))
        if n8n_key not in N8N_NODE_ALLOWLIST:
            n8n_key = "http"

        new_node = {
            "id": cid,
            "name": str(ctrl.get("name", "Automated Control Gate"))[:120],
            "type": n_type,
            "role_lane": str(ctrl.get("role_lane", "Privacy / Automation"))[:80],
            "duration_min": round(max(0.5, float(ctrl.get("duration_min", 1.0) or 1.0)), 1),
            "wait_min": round(max(0.0, float(ctrl.get("wait_min", 0.0) or 0.0)), 1),
            "automated": True,
            "n8n_node_type": n8n_key,
        }
        patched_nodes.append(new_node)
        kept_ids.add(cid)
        added_ids.append(cid)

        anchor = str(ctrl.get("insert_after_node_id") or "")
        if anchor in kept_ids and anchor != cid:
            # Splice control between anchor and its first outgoing edge if one exists
            existing_out = [e for e in patched_edges if e["source"] == anchor]
            if existing_out:
                first_edge = existing_out[0]
                old_target = first_edge["target"]
                first_edge["target"] = cid
                if (cid, old_target) not in seen_edge_pairs and cid != old_target:
                    seen_edge_pairs.add((cid, old_target))
                    patched_edges.append(
                        {"source": cid, "target": old_target, "edge_type": "data_flow"}
                    )
            else:
                patched_edges.append({"source": anchor, "target": cid, "edge_type": "data_flow"})
        elif len(patched_nodes) >= 2:
            prev_id = str(patched_nodes[0]["id"])
            if prev_id != cid:
                patched_edges.append({"source": prev_id, "target": cid, "edge_type": "data_flow"})

    return patched_nodes, patched_edges, added_ids


def _validate_dag(nodes: list[dict[str, Any]], edges: list[dict[str, Any]]) -> bool:
    """Lenient co-design check: only cycles reject (dangling/duplicate/self edges are ignored)."""
    errors = validate_process_graph(nodes, edges)
    return not any(err["code"] == "cycle" for err in errors)


async def simulate_to_be_json_patch(
    db: AsyncSession,
    *,
    process_id: uuid.UUID,
    use_llm: bool,
    consultant_hourly_cost: float,
    user_id: uuid.UUID | None,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
) -> dict[str, Any]:
    """Propose & deterministically simulate a To-Be JSON Patch without persisting (HITL)."""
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

    src_nodes = list(proc.graph_nodes or [])
    src_edges = list(proc.graph_edges or [])
    if not src_nodes:
        raise ValueError("Process has no graph nodes to co-design.")

    before_meth = evaluate_17_methodologies(
        process_name=proc.name,
        department=proc.department,
        status=proc.status,
        volume_per_month=proc.volume_per_month,
        avg_process_time_min=proc.avg_process_time_min,
        avg_wait_time_min=proc.avg_wait_time_min,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=src_nodes,
        edges=src_edges,
    )
    before_roi = build_automation_recommendations(
        volume_per_month=proc.volume_per_month,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=src_nodes,
        meth_eval=before_meth,
        consultant_hourly_cost=consultant_hourly_cost,
        process_status=proc.status,
    )

    # Deterministic Lean-first baseline patch
    elim_ids: set[str] = set()
    auto_ids: set[str] = set()
    for rec in before_roi["step_recommendations"]:
        nid = str(rec["node_id"])
        tier = str(rec["recommended_tier"])
        if tier == "ELIMINATE":
            elim_ids.add(nid)
        elif tier in {"AUTOMATE_DETERMINISTIC", "AUTOMATE_AI_AGENT", "HUMAN_IN_THE_LOOP"}:
            auto_ids.add(nid)

    has_pii_node = any(
        "pii" in str(n.get("name", "")).lower() or "privacy" in str(n.get("role_lane", "")).lower()
        for n in src_nodes
    )
    add_controls: list[dict[str, Any]] = []
    if not has_pii_node and src_nodes:
        add_controls.append(
            {
                "id": "ctrl_pii_firewall",
                "name": "Local 4-Layer PII Firewall Gate",
                "type": "service",
                "role_lane": "Privacy / Governance",
                "duration_min": 0.5,
                "wait_min": 0.0,
                "insert_after_node_id": str(src_nodes[0].get("id", "")),
                "n8n_node_type": "http",
            }
        )

    rationale = (
        f"Deterministic Lean-First Patch: removes {len(elim_ids)} NVA step(s), "
        f"automates {len(auto_ids)} candidate step(s), and inserts "
        f"{len(add_controls)} governance control(s)."
    )
    verification_mode = "deterministic_simulated"
    valid_node_ids = {str(n.get("id", "")) for n in src_nodes if n.get("id")}

    if (
        use_llm
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        node_summary = [
            f"- id={n.get('id')} | name={n.get('name')} | lane={n.get('role_lane')} "
            f"| dur={n.get('duration_min')}m | wait={n.get('wait_min')}m"
            for n in src_nodes
        ]
        stack_str = ", ".join(client.tech_stack[:6])
        try:
            gen = await safe_gemini.generate_text(
                db,
                GeminiGenerationRequest(
                    prompt=(
                        f"Design a To-Be Lean & n8n JSON Patch for '{proc.name}' "
                        f"(Industry: {client.industry}, Stack: {stack_str}).\n"
                        f"CURRENT NODES:\n{chr(10).join(node_summary)}\n\n"
                        "RULES: Only cite existing node IDs in eliminate_node_ids and "
                        "automate_node_ids. Keep at least 2 nodes. Only use allowlisted "
                        f"n8n_node_type values: {', '.join(sorted(N8N_NODE_ALLOWLIST.keys()))}."
                    ),
                    system_instruction=(
                        "You are a Lean Six Sigma To-Be Process Co-Designer. Return strict JSON "
                        "patch matching schema. Never invent node IDs."
                    ),
                    operation="to_be_codesign_patch",
                    client_blocklist=tuple([client.name, *list(client.pii_blocklist or [])]),
                    rehydrate_response=True,
                    persist_vault=False,
                    user_id=user_id,
                    response_mime_type="application/json",
                    response_schema=ToBePatchLLMSchema,
                ),
            )
            parsed = ToBePatchLLMSchema.model_validate_json(gen.rehydrated_response)
            cand_elim = {nid for nid in parsed.eliminate_node_ids if nid in valid_node_ids}
            cand_auto = {nid for nid in parsed.automate_node_ids if nid in valid_node_ids}
            cand_ctrls = [c.model_dump() for c in parsed.add_controls]
            test_nodes, test_edges, _ = _apply_patch_in_memory(
                src_nodes,
                src_edges,
                eliminate_ids=cand_elim,
                automate_ids=cand_auto,
                add_controls=cand_ctrls,
            )
            if len(test_nodes) >= 2 and _validate_dag(test_nodes, test_edges):
                elim_ids = cand_elim
                auto_ids = cand_auto
                add_controls = cand_ctrls
                rationale = parsed.rationale
                verification_mode = "gemini_patch_verified"
        except Exception as exc:
            logger.warning("To-Be Co-Designer patch fell back to deterministic patch: %s", exc)

    patched_nodes, patched_edges, added_ids = _apply_patch_in_memory(
        src_nodes,
        src_edges,
        eliminate_ids=elim_ids,
        automate_ids=auto_ids,
        add_controls=add_controls,
    )
    is_dag = _validate_dag(patched_nodes, patched_edges)
    after_analysis = analyze_process_graph(
        nodes=patched_nodes,
        edges=patched_edges,
        volume_per_month=proc.volume_per_month,
        fallback_process_time_min=max(1.0, proc.avg_process_time_min * 0.35),
        fallback_wait_time_min=max(0.0, proc.avg_wait_time_min * 0.2),
        hourly_rate=proc.hourly_rate,
    )
    after_vsm = after_analysis["vsm_summary"]
    after_error = round(min(proc.error_rate_pct, max(0.2, proc.error_rate_pct * 0.25)), 2)
    after_meth = evaluate_17_methodologies(
        process_name=f"{proc.name} (To-Be Patch Preview)",
        department=proc.department,
        status="to_be_designed",
        volume_per_month=proc.volume_per_month,
        avg_process_time_min=after_vsm["total_process_time_min"],
        avg_wait_time_min=after_vsm["total_wait_time_min"],
        error_rate_pct=after_error,
        hourly_rate=proc.hourly_rate,
        nodes=patched_nodes,
        edges=patched_edges,
    )

    lt_before = float(before_meth["graph_analysis"]["vsm_summary"]["critical_path_lead_time_min"])
    lt_after = float(after_vsm["critical_path_lead_time_min"])
    lt_red_pct = round(((lt_before - lt_after) / lt_before) * 100.0, 1) if lt_before > 0 else 0.0

    return {
        "source_process_id": str(proc.id),
        "source_process_name": proc.name,
        "verification_mode": verification_mode,
        "dag_valid": is_dag,
        "rationale": rationale,
        "eliminated_node_ids": sorted(elim_ids),
        "automated_node_ids": sorted(auto_ids),
        "added_control_ids": added_ids,
        "before_opi_p": float(before_meth["opi_p"]["score"]),
        "after_opi_p": float(after_meth["opi_p"]["score"]),
        "lead_time_before_min": round(lt_before, 1),
        "lead_time_after_min": round(lt_after, 1),
        "lead_time_reduction_pct": lt_red_pct,
        # Headline figure uses the conservative projection; the full model is the ceiling.
        "projected_annual_hard_savings": float(
            before_roi["summary"]["projection"]["annual_hard_savings"]
        ),
        "modeled_annual_hard_savings": float(before_roi["summary"]["total_annual_hard_savings"]),
        "patched_nodes": patched_nodes,
        "patched_edges": patched_edges,
    }


async def apply_verified_to_be_patch(
    db: AsyncSession,
    *,
    process_id: uuid.UUID,
    patched_nodes: list[dict[str, Any]],
    patched_edges: list[dict[str, Any]],
    rationale: str,
    actor: str,
) -> BusinessProcess:
    """Persist a human-approved (HITL) simulated To-Be patch as a new BusinessProcess."""
    as_is = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if as_is is None:
        raise ValueError("Source process not found.")
    if len(patched_nodes) < 2:
        raise ValueError("Patched To-Be process must retain at least 2 nodes.")
    if not _validate_dag(patched_nodes, patched_edges):
        raise ValueError("Patched graph contains a cycle; DAG validation rejected persistence.")

    after_analysis = analyze_process_graph(
        nodes=patched_nodes,
        edges=patched_edges,
        volume_per_month=as_is.volume_per_month,
        fallback_process_time_min=max(1.0, as_is.avg_process_time_min * 0.35),
        fallback_wait_time_min=max(0.0, as_is.avg_wait_time_min * 0.2),
        hourly_rate=as_is.hourly_rate,
    )
    after_vsm = after_analysis["vsm_summary"]
    after_analysis["lineage"] = {
        "source_process_id": str(as_is.id),
        "source_process_name": as_is.name,
        "applied_via": "co_design_json_patch_hitl",
    }
    after_error = round(min(as_is.error_rate_pct, max(0.2, as_is.error_rate_pct * 0.25)), 2)

    row = BusinessProcess(
        id=uuid.uuid4(),
        client_id=as_is.client_id,
        program_id=as_is.program_id,
        name=f"{as_is.name.replace('(As-Is)', '').strip()} (To-Be Co-Designed)",
        department=as_is.department,
        description=f"HITL-approved To-Be Patch from '{as_is.name}': {rationale[:300]}",
        status="to_be_designed",
        volume_per_month=as_is.volume_per_month,
        avg_process_time_min=after_vsm["total_process_time_min"],
        avg_wait_time_min=after_vsm["total_wait_time_min"],
        error_rate_pct=after_error,
        hourly_rate=as_is.hourly_rate,
        automation_tier="automate_deterministic",
        graph_nodes=patched_nodes,
        graph_edges=patched_edges,
        last_analysis=after_analysis,
        source_process_id=as_is.id,
    )
    db.add(row)
    db.add(
        AuditEvent(
            workspace_id=row.client_id,
            entity_type="business_process",
            entity_id=str(row.id),
            action="applied_co_design_patch",
            actor=actor,
            payload={"source_process_id": str(as_is.id), "node_count": len(patched_nodes)},
        )
    )
    await db.commit()
    await db.refresh(row)
    return row


# ==================== 2. SECTORAL PFMEA ADVISOR (PYTHON RPN MATH) ====================


_STACK_PFMEA_CATALOG: dict[str, dict[str, Any]] = {
    "excel": {
        "title": "Silent Spreadsheet Formula / Schema Drift",
        "description": (
            "Manual column renames or broken VLOOKUP formulas in shared Excel files corrupt "
            "downstream ERP postings."
        ),
        "category": "operational",
        "probability": 4,
        "impact": 4,
        "detectability": 4,
        "mitigations": [
            "Enforce Pydantic JSON/CSV schema validation before n8n ingestion",
            "Replace manual copy-paste with locked API/webhook intake",
        ],
    },
    "whatsapp": {
        "title": "Unstructured WhatsApp Intake & PII Leakage",
        "description": (
            "Customer IDs, IBANs, or order edits arrive via free-text chat/voice notes without "
            "structured validation or RGPD redaction."
        ),
        "category": "compliance",
        "probability": 4,
        "impact": 5,
        "detectability": 3,
        "mitigations": [
            "Route all messages through local 4-Layer PII Firewall before AI parsing",
            "Require HITL confirmation card for financial/order changes",
        ],
    },
    "odoo": {
        "title": "Odoo XML-RPC / REST Duplicate Record Posting",
        "description": (
            "Network retries without idempotency keys create duplicate invoices or sales orders "
            "inside Odoo."
        ),
        "category": "integration",
        "probability": 3,
        "impact": 5,
        "detectability": 3,
        "mitigations": [
            "Attach deterministic SHA-256 idempotency key per external document",
            "Verify record existence before create via n8n IF node",
        ],
    },
    "sap": {
        "title": "SAP / ERP Batch Lockout & Rate-Limit Timeout",
        "description": (
            "Synchronous high-volume API calls lock accounting tables or time out during month-end."
        ),
        "category": "technical",
        "probability": 3,
        "impact": 5,
        "detectability": 3,
        "mitigations": [
            "Decouple writes through async queue with exponential retryOnFail",
            "Alert War-Room via WF-G1 Error Watchdog on consecutive timeouts",
        ],
    },
    "n8n": {
        "title": "Silent n8n Workflow Failure / Blind Flight",
        "description": (
            "Workflow exceptions swallowed without Error Workflow leave queues stalled unnoticed."
        ),
        "category": "technical",
        "probability": 3,
        "impact": 4,
        "detectability": 4,
        "mitigations": [
            "Bind global WF-G1 Error Watchdog with direct WAR_ROOM_WEBHOOK_URL bypass",
            "Maintain 15-minute WF-B1 heartbeat telemetry to clear CB-1 Blind Flight",
        ],
    },
    "email": {
        "title": "Unattended Shared Inbox Queue Overflow",
        "description": (
            "Attachments and urgent requests pile up in shared email threads without SLA routing."
        ),
        "category": "operational",
        "probability": 4,
        "impact": 3,
        "detectability": 3,
        "mitigations": [
            "Auto-triage attachments through WF-A1 Discovery/Intake with SHA-256 deduplication",
            "Trigger SLA breach alert before 24h queue threshold",
        ],
    },
}


async def run_sectoral_pfmea_advisor(
    db: AsyncSession,
    *,
    industry: str,
    tech_stack: list[str],
    process_name: str,
    existing_risk_titles: list[str],
    use_llm: bool,
    user_id: uuid.UUID | None,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
) -> dict[str, Any]:
    """Generate stack-specific PFMEA failure modes; RPN = P*I*D is ALWAYS computed in Python."""
    existing_norm = {t.strip().lower() for t in existing_risk_titles if t.strip()}
    stack_lower = " ".join(tech_stack).lower() + " " + process_name.lower()

    suggestions: list[dict[str, Any]] = []
    for key, tpl in _STACK_PFMEA_CATALOG.items():
        if key in stack_lower and tpl["title"].lower() not in existing_norm:
            p = int(tpl["probability"])
            imp = int(tpl["impact"])
            d = int(tpl["detectability"])
            suggestions.append(
                {
                    **tpl,
                    "stack_component": key.upper(),
                    "rpn": p * imp * d,
                }
            )

    if not suggestions:
        for fallback_key in ("n8n", "excel", "email"):
            tpl = _STACK_PFMEA_CATALOG[fallback_key]
            if tpl["title"].lower() not in existing_norm:
                p = int(tpl["probability"])
                imp = int(tpl["impact"])
                d = int(tpl["detectability"])
                suggestions.append(
                    {**tpl, "stack_component": fallback_key.upper(), "rpn": p * imp * d}
                )

    verification_mode = "deterministic_catalog"

    if (
        use_llm
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        try:
            stack_str = ", ".join(tech_stack) or "ERP/Email/n8n"
            existing_str = ", ".join(existing_risk_titles[:10]) or "none"
            gen = await safe_gemini.generate_text(
                db,
                GeminiGenerationRequest(
                    prompt=(
                        f"Propose 3 concrete PFMEA failure modes for an SME in '{industry}' "
                        f"running '{process_name}' on tech stack: {stack_str}.\n"
                        f"Avoid duplicating existing risks: {existing_str}."
                    ),
                    system_instruction=(
                        "You are a Lean Six Sigma PFMEA specialist. Return strict JSON with "
                        "probability, impact, detectability integers between 1 and 5, plus "
                        "actionable technical mitigations."
                    ),
                    operation="pfmea_sectoral_advisor",
                    rehydrate_response=True,
                    persist_vault=False,
                    user_id=user_id,
                    response_mime_type="application/json",
                    response_schema=PfmeaAdvisorLLMSchema,
                ),
            )
            parsed = PfmeaAdvisorLLMSchema.model_validate_json(gen.rehydrated_response)
            for item in parsed.suggestions:
                if item.title.strip().lower() in existing_norm:
                    continue
                # Deterministic Zona Roja math: RPN = P * I * D computed strictly in Python!
                p = max(1, min(5, int(item.probability)))
                imp = max(1, min(5, int(item.impact)))
                d = max(1, min(5, int(item.detectability)))
                suggestions.append(
                    {
                        "title": item.title.strip(),
                        "description": item.description.strip(),
                        "category": item.category,
                        "probability": p,
                        "impact": imp,
                        "detectability": d,
                        "rpn": p * imp * d,
                        "stack_component": item.stack_component,
                        "mitigations": list(item.mitigations),
                    }
                )
            verification_mode = "gemini_rpn_verified"
        except Exception as exc:
            logger.warning("PFMEA Advisor fell back to deterministic stack catalog: %s", exc)

    suggestions.sort(key=lambda s: int(s["rpn"]), reverse=True)
    return {
        "verification_mode": verification_mode,
        "industry": industry,
        "suggestions": suggestions[:6],
    }


# ==================== 3. PRE-RELEASE GO/NO-GO EVIDENCE AUDITOR ====================


async def run_pre_release_go_no_go_audit(
    db: AsyncSession,
    *,
    gate_id: uuid.UUID | None,
    gate_name: str,
    criteria: list[dict[str, Any]],
    use_llm: bool,
    user_id: uuid.UUID | None,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
) -> dict[str, Any]:
    """Collect real PostgreSQL telemetry/PII evidence & explain blockers (NEVER auto-passes)."""
    effective_criteria = list(criteria)
    effective_name = gate_name

    if gate_id is not None:
        gate_row = (
            await db.execute(select(ReleaseGate).where(ReleaseGate.id == gate_id))
        ).scalar_one_or_none()
        if gate_row is not None:
            effective_name = gate_row.name
            if not effective_criteria:
                effective_criteria = list(gate_row.criteria_json or [])

    # 1. Deterministic Go/No-Go evaluation (Zona Roja — read-only, never mutates criteria!)
    blocking_items: list[str] = []
    conditional_items: list[str] = []
    if not effective_criteria:
        verdict = "NO_GO"
        blocking_items.append("No readiness criteria defined yet.")
    else:
        for c in effective_criteria:
            c_name = str(c.get("name") or "Unnamed criterion")
            req = bool(c.get("required", True))
            res = str(c.get("result") or "not_evaluated").lower()
            if req and res in {"fail", "not_evaluated", "partial"}:
                blocking_items.append(f"{c_name} ({res})")
            elif res in {"fail", "partial"}:
                conditional_items.append(f"{c_name} ({res})")
        verdict = "NO_GO" if blocking_items else ("CONDITIONAL" if conditional_items else "GO")

    # 2. Collect real PostgreSQL operational evidence
    cutoff_7d = datetime.now(UTC) - timedelta(days=7)
    pii_logs = (
        await db.execute(
            select(LLMEgressAuditLog)
            .where(LLMEgressAuditLog.created_at >= cutoff_7d)
            .order_by(desc(LLMEgressAuditLog.created_at))
            .limit(50)
        )
    ).scalars().all()
    pii_leaks = sum(1 for lg in pii_logs if lg.status == "blocked_pii_leak")

    latest_tel = (
        await db.execute(
            select(TelemetryEvent).order_by(desc(TelemetryEvent.created_at)).limit(1)
        )
    ).scalar_one_or_none()
    cb = await evaluate_seven_circuit_breakers(db)

    evidence = [
        {
            "check": "Zero-PII EgressGuard (7d)",
            "status": "pass" if pii_leaks == 0 else "fail",
            "detail": (
                f"{len(pii_logs)} audited LLM call(s), {pii_leaks} blocked PII leak(s) in 7d."
            ),
        },
        {
            "check": "7 Circuit Breakers Status",
            "status": "pass" if cb["active_breakers_count"] == 0 else "fail",
            "detail": (
                f"{cb['active_breakers_count']}/7 active breakers "
                f"(overall={cb['overall_status']})."
            ),
        },
        {
            "check": "Live n8n / Backend Heartbeat",
            "status": "pass" if latest_tel is not None else "warn",
            "detail": (
                f"Latest telemetry from '{latest_tel.workflow_id}' ({latest_tel.event_type})."
                if latest_tel
                else "No telemetry heartbeat logged yet — trigger WF-B1 before launch."
            ),
        },
    ]

    summary = (
        f"Gate '{effective_name}' evaluates to {verdict}. "
        f"Blocking mandatory criteria: {len(blocking_items)}. "
        f"Active circuit breakers: {cb['active_breakers_count']}/7."
    )
    verification_mode = "deterministic_evidence"

    if (
        use_llm
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        try:
            ev_lines = [f"- {e['check']}: {e['status']} ({e['detail']})" for e in evidence]
            gen = await safe_gemini.generate_text(
                db,
                GeminiGenerationRequest(
                    prompt=(
                        f"Summarize in 3 concise bullet points what the team must finish to move "
                        f"release gate '{effective_name}' (current verdict: {verdict}) to GO.\n"
                        f"BLOCKING CRITERIA: {', '.join(blocking_items) or 'none'}\n"
                        f"REAL TELEMETRY EVIDENCE:\n{chr(10).join(ev_lines)}\n"
                        "RULE: Never claim the release is approved if verdict is NO_GO."
                    ),
                    system_instruction=(
                        "You are a Release Readiness Auditor. Never approve a NO_GO gate or "
                        "fabricate evidence."
                    ),
                    operation="pre_release_auditor",
                    rehydrate_response=True,
                    persist_vault=False,
                    user_id=user_id,
                ),
            )
            if gen.rehydrated_response.strip():
                summary = gen.rehydrated_response.strip()[:1200]
                verification_mode = "gemini_evidence_grounded"
        except Exception as exc:
            logger.warning("Pre-release auditor fell back to deterministic summary: %s", exc)

    return {
        "gate_name": effective_name,
        "computed_verdict": verdict,
        "can_auto_approve": False,
        "verification_mode": verification_mode,
        "blocking_criteria": blocking_items,
        "conditional_criteria": conditional_items,
        "evidence": evidence,
        "remediation_summary": summary,
    }
