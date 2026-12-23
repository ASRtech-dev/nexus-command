from __future__ import annotations

import uuid
from contextlib import suppress
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, get_safe_gemini_client, require_roles
from app.api.v1.schemas.intelligence import (
    AdrCriticRequest,
    AdrCriticResponse,
    ApplyCoDesignPatchRequest,
    ApplyCoDesignPatchResponse,
    CoDesignPatchRequest,
    CoDesignPatchResponse,
    CopilotExecuteActionRequest,
    CopilotExecuteActionResponse,
    CopilotQueryRequest,
    CopilotQueryResponse,
    ExecutiveStoryRequest,
    ExecutiveStoryResponse,
    MethodologyCatalogItem,
    N8nExportRequest,
    N8nExportResponse,
    PfmeaAdvisorRequest,
    PfmeaAdvisorResponse,
    PreReleaseAuditRequest,
    PreReleaseAuditResponse,
    ProcessGenerateRequest,
    ProcessGenerateResponse,
    ProcessIntelligenceRunResponse,
    ProcessOptimizeRequest,
    ProcessOptimizeResponse,
    TestN8nWebhookRequest,
    TestN8nWebhookResponse,
)
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import ProcessAnalysisRun, TelemetryEvent
from app.db.session import get_db
from app.infrastructure.llm import SafeGeminiClient
from app.services.compilers import (
    compile_to_bpmn_xml,
    compile_to_mermaid,
    compile_to_n8n_workflow,
    compile_to_nexus_dtos,
    deploy_workflow_to_local_n8n,
    test_fire_n8n_webhook,
)
from app.services.graph_engine import carry_lineage, validate_process_graph
from app.services.methodologies_engine import METHODOLOGY_CATALOG, evaluate_17_methodologies
from app.services.phase2_agents import (
    apply_verified_to_be_patch,
    run_pre_release_go_no_go_audit,
    run_sectoral_pfmea_advisor,
    simulate_to_be_json_patch,
)
from app.services.process_documents import DocumentConflict, generate_process_comparison
from app.services.process_generator import (
    execute_copilot_action,
    generate_to_be_process,
    optimize_existing_process,
    run_copilot_query,
)
from app.services.release_readiness import blocking_release_gates
from app.services.roi_engine import build_automation_recommendations, with_projection
from app.services.verified_agents import (
    generate_multi_audience_story,
    run_adr_devils_advocate,
)

router = APIRouter(tags=["intelligence"])


@router.get("/methodologies/catalog", response_model=list[MethodologyCatalogItem])
async def get_methodologies_catalog(
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
) -> list[MethodologyCatalogItem]:
    """Return the complete 17-methodology Lean Six Sigma & Process Improvement catalog."""
    return [MethodologyCatalogItem(**m) for m in METHODOLOGY_CATALOG]


@router.post(
    "/processes/{process_id}/evaluate-methodologies",
    response_model=ProcessIntelligenceRunResponse,
)
async def evaluate_process_methodologies(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    consultant_hourly_cost: Annotated[float, Query(ge=10.0, le=500.0)] = 65.0,
    scenario_multiplier: Annotated[float, Query(ge=0.5, le=2.0)] = 1.0,
) -> ProcessIntelligenceRunResponse:
    """Execute all 17 deterministic methodologies + OPI-P (0-100) + 6-Tier Automation ROI."""
    actor = principal.actor_name
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    effective_vol = max(1, int(round(proc.volume_per_month * scenario_multiplier)))
    recent_latencies = (
        await db.execute(
            select(TelemetryEvent.latency_ms)
            .where(
                TelemetryEvent.client_id == proc.client_id,
                TelemetryEvent.event_type == "execution_ok",
                TelemetryEvent.latency_ms.is_not(None),
            )
            .order_by(desc(TelemetryEvent.created_at))
            .limit(100)
        )
    ).scalars().all()
    meth_eval = evaluate_17_methodologies(
        process_name=proc.name,
        department=proc.department,
        status=proc.status,
        volume_per_month=effective_vol,
        avg_process_time_min=proc.avg_process_time_min,
        avg_wait_time_min=proc.avg_wait_time_min,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=list(proc.graph_nodes or []),
        edges=list(proc.graph_edges or []),
        telemetry_latencies_ms=[float(x) for x in recent_latencies if x is not None],
    )
    # MATH-001: use the same client retainer as the SOW so client_* figures match.
    # npv_3yr / blended_payback_months stay operational (retainer-free) by design.
    client_retainer = (
        await db.execute(select(Client.monthly_retainer).where(Client.id == proc.client_id))
    ).scalar_one_or_none()
    roi_eval = build_automation_recommendations(
        volume_per_month=proc.volume_per_month,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=list(proc.graph_nodes or []),
        meth_eval=meth_eval,
        consultant_hourly_cost=consultant_hourly_cost,
        scenario_multiplier=scenario_multiplier,
        process_status=proc.status,
        monthly_retainer=float(client_retainer or 0.0),
    )

    proc.last_analysis = carry_lineage(
        proc.last_analysis,
        {**meth_eval["graph_analysis"], "opi_p": meth_eval["opi_p"]},
    )
    proc.automation_tier = roi_eval["summary"]["recommended_dominant_tier"]

    run_row = ProcessAnalysisRun(
        id=uuid.uuid4(),
        process_id=proc.id,
        client_id=proc.client_id,
        opi_p_score=float(meth_eval["opi_p"]["score"]),
        opi_p_status=str(meth_eval["opi_p"]["status"]),
        methodologies_executed=meth_eval["methodologies_executed"],
        methodology_results=meth_eval["methodologies"],
        automation_recommendations=roi_eval,
        total_annual_savings=float(roi_eval["summary"]["total_annual_hard_savings"]),
        total_monthly_hours_saved=float(roi_eval["summary"]["total_monthly_hours_saved"]),
        created_by=actor,
    )
    proc.analysis_requested_at = None
    db.add(run_row)
    db.add(
        AuditEvent(
            workspace_id=proc.client_id,
            entity_type="business_process",
            entity_id=str(proc.id),
            action="evaluated_17_methodologies",
            actor=actor,
            payload={
                "opi_p_score": run_row.opi_p_score,
                "annual_hard_savings": run_row.total_annual_savings,
                "dominant_tier": proc.automation_tier,
            },
        )
    )
    await db.commit()
    await db.refresh(run_row)

    return ProcessIntelligenceRunResponse(
        run_id=run_row.id,
        process_id=proc.id,
        client_id=proc.client_id,
        opi_p=meth_eval["opi_p"],
        graph_analysis=meth_eval["graph_analysis"],
        methodologies_executed=meth_eval["methodologies_executed"],
        methodologies=meth_eval["methodologies"],
        automation_recommendations=roi_eval,
        created_at=run_row.created_at,
    )


@router.get(
    "/processes/{process_id}/latest-run",
    response_model=ProcessIntelligenceRunResponse | None,
)
async def get_latest_process_run(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
) -> ProcessIntelligenceRunResponse | None:
    """Return the latest persisted 17-methodology & ROI evaluation run without re-computing."""
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    run_row = (
        await db.execute(
            select(ProcessAnalysisRun)
            .where(ProcessAnalysisRun.process_id == proc.id)
            .order_by(desc(ProcessAnalysisRun.created_at))
            .limit(1)
        )
    ).scalar_one_or_none()
    if run_row is None:
        return None

    last_analysis = dict(proc.last_analysis or {})
    opi_p = last_analysis.get("opi_p")
    if not isinstance(opi_p, dict) or "quadrants" not in opi_p:
        fresh = evaluate_17_methodologies(
            process_name=proc.name,
            department=proc.department,
            status=proc.status,
            volume_per_month=proc.volume_per_month,
            avg_process_time_min=proc.avg_process_time_min,
            avg_wait_time_min=proc.avg_wait_time_min,
            error_rate_pct=proc.error_rate_pct,
            hourly_rate=proc.hourly_rate,
            nodes=list(proc.graph_nodes or []),
            edges=list(proc.graph_edges or []),
        )
        opi_p = fresh["opi_p"]
        if not last_analysis:
            last_analysis = fresh["graph_analysis"]

    return ProcessIntelligenceRunResponse(
        run_id=run_row.id,
        process_id=proc.id,
        client_id=proc.client_id,
        opi_p=opi_p,
        graph_analysis=last_analysis,
        methodologies_executed=list(run_row.methodologies_executed or []),
        methodologies=dict(run_row.methodology_results or {}),
        automation_recommendations=with_projection(dict(run_row.automation_recommendations or {})),
        created_at=run_row.created_at,
    )


@router.post(
    "/processes/generate",
    response_model=ProcessGenerateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def generate_new_process(
    payload: ProcessGenerateRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> ProcessGenerateResponse:
    """Design a brand-new To-Be process via RAG + PII-redacted Gemini (or deterministic $0)."""
    actor = principal.actor_name
    client = (
        await db.execute(select(Client).where(Client.id == payload.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    res = await generate_to_be_process(
        db,
        client=client,
        goal=payload.goal,
        department=payload.department,
        methodology=payload.methodology,
        volume_per_month=payload.volume_per_month,
        require_pii_firewall=payload.require_pii_firewall,
        hitl_required=payload.hitl_required,
        program_id=payload.program_id,
        actor=actor,
        safe_gemini=safe_gemini,
        settings=settings,
        use_llm=payload.use_llm,
    )
    proc: BusinessProcess = res["process"]
    return ProcessGenerateResponse(
        process_id=proc.id,
        client_id=proc.client_id,
        name=proc.name,
        status=proc.status,
        generation_mode=res["generation_mode"],
        graph_nodes=list(proc.graph_nodes or []),
        graph_edges=list(proc.graph_edges or []),
        last_analysis=proc.last_analysis,
        rag_citations=res["rag_citations"],
        pii_redacted_counts=res["pii_redacted_counts"],
        llm_audit_log_id=res["llm_audit_log_id"],
    )


@router.post(
    "/processes/{process_id}/optimize",
    response_model=ProcessOptimizeResponse,
    status_code=status.HTTP_201_CREATED,
)
async def optimize_process_to_be(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
    payload: ProcessOptimizeRequest | None = None,
) -> ProcessOptimizeResponse:
    """Transform an As-Is process into an optimized To-Be process with Before/After OPI-P delta.

    Optional Gemini step redesign proposes actions + D1..D7 rubrics; the deterministic
    classifier and ROI engine still decide the final tier and every monetary figure.
    """
    actor = principal.actor_name
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    client = (
        await db.execute(select(Client).where(Client.id == proc.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    use_llm = payload.use_llm if payload is not None else True
    res = await optimize_existing_process(
        db,
        as_is=proc,
        client=client,
        actor=actor,
        use_llm=use_llm,
        safe_gemini=safe_gemini,
        settings=settings,
        user_id=principal.user_id,
    )
    to_be: BusinessProcess = res["to_be_process"]
    if payload is not None and use_llm:
        # A concurrent graph edit leaves the saved design available for re-documentation.
        with suppress(DocumentConflict):
            await generate_process_comparison(
                db, to_be, proc, safe_gemini, actor=actor, user_id=principal.user_id
            )
    return ProcessOptimizeResponse(
        as_is_process_id=res["as_is_process_id"],
        to_be_process_id=to_be.id,
        to_be_name=to_be.name,
        eliminated_steps=res["eliminated_steps"],
        before_opi_p=res["before_opi_p"],
        after_opi_p=res["after_opi_p"],
        lead_time_reduction_pct=res["lead_time_reduction_pct"],
        projected_annual_hard_savings=res["projected_annual_hard_savings"],
        projected_monthly_hours_saved=res["projected_monthly_hours_saved"],
        modeled_annual_hard_savings=res["modeled_annual_hard_savings"],
        mode=res["mode"],
        step_redesign=res["step_redesign"],
        llm_audit_log_id=res["llm_audit_log_id"],
    )


@router.post("/processes/{process_id}/compile/nexus")
async def compile_process_to_nexus(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> dict:
    """Compile a BusinessProcess into strict Nexus Command DTOs (Nodes, Edges, ADRs, Risks)."""
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None or (
        principal.company_id is not None and proc.client_id != principal.company_id
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    meth_eval = evaluate_17_methodologies(
        process_name=proc.name,
        department=proc.department,
        status=proc.status,
        volume_per_month=proc.volume_per_month,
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
        process_status=proc.status,
    )
    compiled = compile_to_nexus_dtos(
        process_id=str(proc.id),
        process_name=proc.name,
        department=proc.department,
        nodes=list(proc.graph_nodes or []),
        edges=list(proc.graph_edges or []),
        meth_eval=meth_eval,
        roi_eval=roi_eval,
    )
    return {**compiled, "graph_revision": int(proc.graph_revision or 1)}


@router.post("/processes/{process_id}/export/n8n", response_model=N8nExportResponse)
async def export_process_to_n8n(
    process_id: uuid.UUID,
    payload: N8nExportRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    settings: Annotated[Settings, Depends(get_settings)],
) -> N8nExportResponse:
    """Compile process to allowlisted inactive n8n JSON & optionally deploy to local n8n."""
    query = select(BusinessProcess).where(BusinessProcess.id == process_id)
    if payload.deploy_to_local_n8n:
        query = query.with_for_update()
    proc = (await db.execute(query)).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")
    revision = int(proc.graph_revision or 1)
    if payload.expected_revision is not None and payload.expected_revision != revision:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"To-Be revision changed from {payload.expected_revision} to {revision}. "
            "Review the saved graph before submitting it again.",
        )
    nodes = list(proc.graph_nodes or [])
    edges = list(proc.graph_edges or [])
    if payload.deploy_to_local_n8n and (_principal.is_automation or payload.expected_revision):
        if proc.status != "to_be_designed":
            raise HTTPException(status.HTTP_409_CONFLICT, "WF-E1 only deploys a To-Be draft.")
        if not nodes or validate_process_graph(nodes, edges):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "The To-Be graph is invalid."
            )

    client = (
        await db.execute(select(Client).where(Client.id == proc.client_id))
    ).scalar_one_or_none()
    client_name = client.name if client else "SME Client"

    # Server-side Go/No-Go Release Gate enforcement (A12)
    if payload.deploy_to_local_n8n:
        blocking_gates = await blocking_release_gates(db, proc.client_id, proc.id, revision)
        if blocking_gates:
            gate_names = ", ".join(g.name for g in blocking_gates[:3])
            db.add(
                AuditEvent(
                    workspace_id=proc.client_id,
                    entity_type="business_process",
                    entity_id=str(proc.id),
                    action="deployment_blocked_no_go",
                    actor=_principal.actor_name,
                    payload={"blocking_gates": [str(g.id) for g in blocking_gates]},
                )
            )
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Server Go/No-Go Gate BLOCKED n8n deployment for '{proc.name}': "
                    f"mandatory gate(s) in NO_GO state ({gate_names})."
                ),
            )

    wf_json = compile_to_n8n_workflow(
        process_id=str(proc.id),
        process_name=proc.name,
        client_name=client_name,
        nodes=nodes,
        edges=edges,
    )
    override_key = (request.headers.get("X-N8N-API-Key") or "").strip()
    eff_settings = (
        settings.model_copy(update={"n8n_api_key": override_key}) if override_key else settings
    )
    deployment = (
        await deploy_workflow_to_local_n8n(wf_json, eff_settings)
        if payload.deploy_to_local_n8n
        else {"deployed": False, "reason": "Exported JSON only (deploy_to_local_n8n=false)."}
    )
    if payload.deploy_to_local_n8n:
        deployment["graph_revision"] = revision
        db.add(
            AuditEvent(
                workspace_id=proc.client_id,
                entity_type="n8n_factory",
                entity_id=str(proc.id),
                action="n8n_draft_deployed" if deployment["deployed"] else "n8n_draft_not_deployed",
                actor=_principal.actor_name,
                payload={
                    "graph_revision": revision, "workflow_id": deployment.get("n8n_workflow_id")
                },
            )
        )
        await db.commit()
    return N8nExportResponse(process_id=proc.id, workflow_json=wf_json, deployment=deployment)


@router.get("/processes/{process_id}/export/bpmn")
async def export_process_bpmn(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    fmt: Annotated[Literal["xml", "mermaid"], Query(alias="format")] = "mermaid",
) -> Response:
    """Export process graph as BPMN 2.0 XML or Mermaid swimlane diagram."""
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    if fmt == "xml":
        xml_str = compile_to_bpmn_xml(
            process_id=str(proc.id),
            process_name=proc.name,
            nodes=list(proc.graph_nodes or []),
            edges=list(proc.graph_edges or []),
        )
        return Response(content=xml_str, media_type="application/xml")

    mmd = compile_to_mermaid(
        process_name=proc.name,
        nodes=list(proc.graph_nodes or []),
        edges=list(proc.graph_edges or []),
    )
    return Response(content=mmd, media_type="text/plain; charset=utf-8")


@router.post("/processes/{process_id}/test-n8n-webhook", response_model=TestN8nWebhookResponse)
async def test_fire_compiled_n8n_draft(
    process_id: uuid.UUID,
    payload: TestN8nWebhookRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> TestN8nWebhookResponse:
    """Send a synthetic SME test payload to the compiled n8n draft webhook & log telemetry."""
    actor = principal.actor_name
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    res = await test_fire_n8n_webhook(
        process_name=proc.name,
        process_id=str(proc.id),
        settings=settings,
        sample_payload={
            "process_id": str(proc.id),
            "text": payload.sample_text,
            "priority": payload.priority,
            "triggered_by": actor,
        },
    )
    te = TelemetryEvent(
        id=uuid.uuid4(),
        client_id=proc.client_id,
        workflow_id=f"test-fire:{proc.name[:40]}",
        source="nexus_studio",
        event_type="execution_ok" if res["fired"] else "heartbeat",
        status="ok",
        latency_ms=15.0,
        payload={"webhook_url": res["webhook_url"], "fired": res["fired"]},
    )
    db.add(te)
    await db.commit()
    return TestN8nWebhookResponse(
        process_id=proc.id,
        fired=res["fired"],
        webhook_url=res["webhook_url"],
        http_status=res["http_status"],
        response_excerpt=res["response_excerpt"],
        telemetry_event_id=te.id,
        detail=res["detail"],
    )


@router.post("/copilot/query", response_model=CopilotQueryResponse)
async def query_nexus_copilot(
    payload: CopilotQueryRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> CopilotQueryResponse:
    """Agentic RAG + CRM Telemetry Copilot routed through mandatory PII Firewall or WF-D1."""
    if principal.company_id is not None and payload.client_id not in (None, principal.company_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Select a process in your active company.")
    res = await run_copilot_query(
        db,
        query=payload.query,
        client_id=principal.company_id or payload.client_id,
        process_id=payload.process_id,
        use_n8n_agent=payload.use_n8n_agent and principal.company_id is not None,
        user_id=principal.user_id,
        actor_scope=principal.actor_name,
        safe_gemini=safe_gemini,
        settings=settings,
    )
    return CopilotQueryResponse(**res)


@router.post("/copilot/execute-action", response_model=CopilotExecuteActionResponse)
async def execute_nexus_copilot_action(
    payload: CopilotExecuteActionRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> CopilotExecuteActionResponse:
    """Execute one user-approved HITL action proposed by Nexus AI Agent with SOP 04 audit."""
    actor = principal.actor_name
    override_key = (request.headers.get("X-N8N-API-Key") or "").strip()
    eff_settings = (
        settings.model_copy(update={"n8n_api_key": override_key}) if override_key else settings
    )
    try:
        res = await execute_copilot_action(
            db,
            tool=payload.tool,
            params=payload.params,
            actor=actor,
            settings=eff_settings,
        )
    except ValueError as exc:
        code = (
            status.HTTP_409_CONFLICT
            if "go/no-go" in str(exc).lower() or "blocked" in str(exc).lower()
            else status.HTTP_400_BAD_REQUEST
        )
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    return CopilotExecuteActionResponse(**res)


@router.post("/intelligence/executive-story", response_model=ExecutiveStoryResponse)
async def create_executive_story_draft(
    payload: ExecutiveStoryRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> ExecutiveStoryResponse:
    """Draft CEO / CFO / Operations brief locked to deterministic Python ROI math."""
    try:
        res = await generate_multi_audience_story(
            db,
            process_id=payload.process_id,
            audience=payload.audience,
            consultant_hourly_cost=payload.consultant_hourly_cost,
            scenario_multiplier=payload.scenario_multiplier,
            use_llm=payload.use_llm,
            actor=principal.actor_name,
            user_id=principal.user_id,
            safe_gemini=safe_gemini,
            settings=settings,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return ExecutiveStoryResponse(**res)


@router.post("/intelligence/adr-critic", response_model=AdrCriticResponse)
async def critique_adr_devils_advocate(
    payload: AdrCriticRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AdrCriticResponse:
    """Run ADR Devil's Advocate Pre-Mortem & Alternatives with Strict ID Grounding."""
    res = await run_adr_devils_advocate(
        db,
        title=payload.title,
        context=payload.context,
        decision=payload.decision,
        consequences=payload.consequences,
        tags=payload.tags,
        nodes=payload.nodes,
        risks=payload.risks,
        existing_adrs=payload.existing_adrs,
        use_llm=payload.use_llm,
        user_id=principal.user_id,
        safe_gemini=safe_gemini,
        settings=settings,
    )
    return AdrCriticResponse(**res)


@router.post("/processes/{process_id}/co-design-patch", response_model=CoDesignPatchResponse)
async def simulate_process_co_design_patch(
    process_id: uuid.UUID,
    payload: CoDesignPatchRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> CoDesignPatchResponse:
    """Simulate a To-Be JSON Patch in memory (DAG + OPI-P + Lead Time delta, zero persistence)."""
    try:
        res = await simulate_to_be_json_patch(
            db,
            process_id=process_id,
            use_llm=payload.use_llm,
            consultant_hourly_cost=payload.consultant_hourly_cost,
            user_id=principal.user_id,
            safe_gemini=safe_gemini,
            settings=settings,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return CoDesignPatchResponse(**res)


@router.post(
    "/processes/{process_id}/apply-co-design-patch",
    response_model=ApplyCoDesignPatchResponse,
    status_code=status.HTTP_201_CREATED,
)
async def apply_process_co_design_patch(
    process_id: uuid.UUID,
    payload: ApplyCoDesignPatchRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
) -> ApplyCoDesignPatchResponse:
    """Persist a human-approved (HITL) simulated To-Be JSON Patch as a new BusinessProcess."""
    try:
        row = await apply_verified_to_be_patch(
            db,
            process_id=process_id,
            patched_nodes=payload.patched_nodes,
            patched_edges=payload.patched_edges,
            rationale=payload.rationale,
            actor=principal.actor_name,
        )
    except ValueError as exc:
        code = (
            status.HTTP_404_NOT_FOUND
            if "not found" in str(exc).lower()
            else status.HTTP_400_BAD_REQUEST
        )
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    return ApplyCoDesignPatchResponse(
        to_be_process_id=row.id,
        name=row.name,
        status=row.status,
        node_count=len(row.graph_nodes or []),
    )


@router.post("/intelligence/pfmea-advisor", response_model=PfmeaAdvisorResponse)
async def suggest_sectoral_pfmea_risks(
    payload: PfmeaAdvisorRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PfmeaAdvisorResponse:
    """Suggest stack-specific PFMEA failure modes with RPN = P*I*D computed strictly in Python."""
    res = await run_sectoral_pfmea_advisor(
        db,
        industry=payload.industry,
        tech_stack=payload.tech_stack,
        process_name=payload.process_name,
        existing_risk_titles=payload.existing_risk_titles,
        use_llm=payload.use_llm,
        user_id=principal.user_id,
        safe_gemini=safe_gemini,
        settings=settings,
    )
    return PfmeaAdvisorResponse(**res)


@router.post("/intelligence/pre-release-audit", response_model=PreReleaseAuditResponse)
async def audit_pre_release_readiness(
    payload: PreReleaseAuditRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PreReleaseAuditResponse:
    """Read-only Pre-Release Go/No-Go evidence auditor (never auto-approves gates)."""
    res = await run_pre_release_go_no_go_audit(
        db,
        gate_id=payload.gate_id,
        gate_name=payload.gate_name,
        criteria=payload.criteria,
        use_llm=payload.use_llm,
        user_id=principal.user_id,
        safe_gemini=safe_gemini,
        settings=settings,
    )
    return PreReleaseAuditResponse(**res)
