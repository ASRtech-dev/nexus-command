from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

# ==================== DISCOVERY INGESTION & RAG ====================


class DiscoveryDocumentResponse(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    program_id: uuid.UUID | None
    source_type: str
    filename: str
    sha256_hash: str
    privacy_mode: str
    transcript_redacted: str
    pii_entity_counts: dict[str, int]
    extracted_profile: dict[str, Any]
    status: str
    deduplicated: bool = False
    chunks_indexed: int = 0
    created_by: str
    created_at: datetime


class IntakeFileRequest(BaseModel):
    client_id: uuid.UUID | None = None
    client_slug: str | None = Field(default=None, max_length=120)
    filename: str = Field(..., min_length=1, max_length=255)
    program_id: uuid.UUID | None = None
    use_llm: bool = False
    auto_create_process: bool = False


class RAGSearchHit(BaseModel):
    chunk_id: str
    document_id: str
    client_id: str
    filename: str
    citation: str
    content: str
    similarity: float
    metadata: dict[str, Any]
    embedding_space: str = "local-hash-v1"
    lexical_score: float = 0.0
    hybrid_score: float = 0.0


class RAGSearchResponse(BaseModel):
    query: str
    hits: list[RAGSearchHit]


class RAGReindexResponse(BaseModel):
    client_id: str
    chunks_reindexed: int
    embedding_space: str | None
    provider: str


# ==================== 17 METHODOLOGIES, OPI-P & ROI ====================


class MethodologyCatalogItem(BaseModel):
    slug: str
    name: str
    family: str
    cycle: str
    nexus_mapping: str
    description: str


class ProcessIntelligenceRunResponse(BaseModel):
    run_id: uuid.UUID
    process_id: uuid.UUID
    client_id: uuid.UUID
    opi_p: dict[str, Any]
    graph_analysis: dict[str, Any]
    methodologies_executed: list[str]
    methodologies: dict[str, Any]
    automation_recommendations: dict[str, Any]
    created_at: datetime


# ==================== PROCESS GENERATOR, OPTIMIZER & COMPILERS ====================


class ProcessGenerateRequest(BaseModel):
    client_id: uuid.UUID
    program_id: uuid.UUID | None = None
    goal: str = Field(..., min_length=8, max_length=2000)
    department: str = Field(default="Operations", max_length=120)
    methodology: Literal["lean_six_sigma", "bpmn_2_0", "sipoc", "bpr"] = "lean_six_sigma"
    volume_per_month: int = Field(default=250, ge=1)
    require_pii_firewall: bool = True
    hitl_required: bool = True
    use_llm: bool = True


class ProcessGenerateResponse(BaseModel):
    process_id: uuid.UUID
    client_id: uuid.UUID
    name: str
    status: str
    generation_mode: str
    graph_nodes: list[dict[str, Any]]
    graph_edges: list[dict[str, Any]]
    last_analysis: dict[str, Any] | None
    rag_citations: list[dict[str, Any]]
    pii_redacted_counts: dict[str, int]
    llm_audit_log_id: str | None


class StepRedesignItem(BaseModel):
    node_id: str
    step_name: str
    llm_proposed_action: str | None = None
    final_tier: str
    rationale: str = ""
    agreed: bool


class ProcessOptimizeResponse(BaseModel):
    as_is_process_id: str
    to_be_process_id: uuid.UUID
    to_be_name: str
    eliminated_steps: list[str]
    before_opi_p: float
    after_opi_p: float
    lead_time_reduction_pct: float
    projected_annual_hard_savings: float
    modeled_annual_hard_savings: float | None = None
    projected_monthly_hours_saved: float
    mode: str = "deterministic"
    step_redesign: list[StepRedesignItem] = Field(default_factory=list)
    llm_audit_log_id: str | None = None


class ProcessOptimizeRequest(BaseModel):
    use_llm: bool = True


# ==================== AI AS-IS SYNTHESIS (DRAFT, NO WRITES) ====================


class AsIsDraftRequest(BaseModel):
    use_llm: bool = True


class AsIsDraftResponse(BaseModel):
    process_id: str
    mode: str
    draft: dict[str, Any]
    validation: dict[str, Any]
    source_documents: list[dict[str, Any]] = Field(default_factory=list)
    llm_audit_log_id: str | None = None


class N8nExportRequest(BaseModel):
    deploy_to_local_n8n: bool = False
    expected_revision: int | None = Field(default=None, ge=1)


class N8nExportResponse(BaseModel):
    process_id: uuid.UUID
    workflow_json: dict[str, Any]
    deployment: dict[str, Any]


class TestN8nWebhookRequest(BaseModel):
    sample_text: str = Field(
        default=(
            "Synthetic test order from Carlos Mendoza (carlos@demo-pyme.example, "
            "IBAN ES91 2100 0418 4502 0005 1332) for 120 units in Odoo."
        ),
        max_length=2000,
    )
    priority: Literal["normal", "urgent"] = "normal"


class TestN8nWebhookResponse(BaseModel):
    process_id: uuid.UUID
    fired: bool
    webhook_url: str
    http_status: int
    response_excerpt: str
    telemetry_event_id: uuid.UUID
    detail: str


# ==================== AGENTIC RAG COPILOT (HITL TOOLS) ====================


class CopilotActionItem(BaseModel):
    tool: Literal[
        "evaluate_process",
        "optimize_process",
        "deploy_n8n_draft",
        "seal_roi_report",
        "dispatch_war_room",
    ]
    label: str
    description: str
    params: dict[str, Any] = Field(default_factory=dict)


class CopilotQueryRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=2000)
    client_id: uuid.UUID | None = None
    process_id: uuid.UUID | None = None
    use_n8n_agent: bool = False


class CopilotQueryResponse(BaseModel):
    mode: str
    answer_markdown: str
    citations: list[dict[str, Any]]
    grounding: dict[str, Any] = Field(default_factory=dict)
    pii_redacted_counts: dict[str, int]
    llm_audit_log_id: str | None
    agent_trace: list[dict[str, Any]] = Field(default_factory=list)
    proposed_actions: list[CopilotActionItem] = Field(default_factory=list)


class CopilotExecuteActionRequest(BaseModel):
    tool: Literal[
        "evaluate_process",
        "optimize_process",
        "deploy_n8n_draft",
        "seal_roi_report",
        "dispatch_war_room",
    ]
    params: dict[str, Any] = Field(default_factory=dict)


class CopilotExecuteActionResponse(BaseModel):
    tool: str
    status: str
    summary: str
    result: dict[str, Any] = Field(default_factory=dict)


# ==================== AUTOMATION, TELEMETRY & 7 CIRCUIT BREAKERS ====================


class TelemetryWebhookRequest(BaseModel):
    client_id: uuid.UUID | None = None
    workflow_id: str = Field(..., min_length=1, max_length=120)
    source: str = Field(default="n8n", max_length=32)
    event_type: str = Field(default="execution_ok", max_length=48)
    status: str = Field(default="ok", max_length=32)
    latency_ms: float | None = None
    payload: dict[str, Any] = Field(default_factory=dict)


class TelemetryWebhookResponse(BaseModel):
    event_id: uuid.UUID
    recorded: bool
    signature_verified: bool
    active_breakers_count: int
    overall_status: str


class DeliveryCallbackRequest(BaseModel):
    dispatch_id: str = Field(..., min_length=1, max_length=120)
    channel: str = Field(default="telegram", max_length=64)
    status: Literal["delivered", "failed", "skipped_unconfigured"] = "delivered"
    details: str = ""


class WarRoomDispatchRequest(BaseModel):
    title: str = Field(..., min_length=3, max_length=200)
    severity: Literal["warning", "critical"] = "critical"
    message: str = Field(..., min_length=5, max_length=2000)
    channel: str = Field(default="telegram", max_length=64)
    n8n_webhook_path: str = Field(
        default="webhook/nexus-war-room",
        max_length=200,
        pattern=r"^webhook(?:-test)?/nexus-[a-z0-9-]+$",
    )


class WarRoomDispatchResponse(BaseModel):
    dispatch_id: str
    status: str
    n8n_forwarded: bool
    detail: str


class CircuitBreakerStatusResponse(BaseModel):
    evaluated_at: str
    active_breakers_count: int
    overall_status: str
    telemetry_events_24h: int
    breakers: list[dict[str, Any]]


class WorkflowCatalogItem(BaseModel):
    key: str
    filename: str
    name: str
    role: str
    node_count: int
    active: bool


class FactoryTriggerRequest(BaseModel):
    process_id: uuid.UUID
    expected_revision: int | None = Field(default=None, ge=1)


class FactoryTriggerResponse(BaseModel):
    process_id: uuid.UUID
    triggered: bool
    n8n_forwarded: bool
    detail: str


class SowDraftNarrativeRequest(BaseModel):
    sow_brief: str = Field(..., min_length=10, max_length=8000)
    client_blocklist: list[str] = Field(default_factory=list, max_length=200)
    placeholders: list[str] = Field(default_factory=list, max_length=32)


class SowDraftNarrativeResponse(BaseModel):
    drafted_prose: str
    audit_log_id: str | None
    privacy_mode: str
    model: str


class SowPreviewResponse(BaseModel):
    process_id: uuid.UUID
    client_id: uuid.UUID
    title: str
    content_markdown: str
    opi_snapshot: dict[str, Any]
    n8n_forwarded: bool
    llm_narrative_used: bool
    llm_rejected: bool = False
    rejection_reasons: list[str] = Field(default_factory=list)
    status: Literal["pending_review"] = "pending_review"
    detail: str


class SowDispatchRequest(BaseModel):
    process_id: uuid.UUID
    consultant_hourly_cost: float = Field(default=65.0, ge=10.0, le=500.0)
    scenario_multiplier: float = Field(default=1.0, ge=0.5, le=2.0)
    monthly_retainer_override: float | None = Field(default=None, ge=0.0)
    use_n8n_workflow: bool = True
    approved_markdown: str | None = Field(default=None, max_length=100_000)


class SowDispatchResponse(BaseModel):
    report_id: uuid.UUID
    snapshot_hash: str
    n8n_forwarded: bool
    llm_narrative_used: bool = False
    llm_rejected: bool = False
    detail: str


# ==================== PHASE 1B VERIFIED AGENTS ====================


class ExecutiveStoryRequest(BaseModel):
    process_id: uuid.UUID
    audience: Literal["ceo", "cfo", "operations"] = "ceo"
    consultant_hourly_cost: float = Field(default=65.0, ge=10.0, le=500.0)
    scenario_multiplier: float = Field(default=1.0, ge=0.5, le=2.0)
    use_llm: bool = True


class ExecutiveStoryResponse(BaseModel):
    process_id: str
    audience: Literal["ceo", "cfo", "operations"]
    title: str
    content_markdown: str
    verification_mode: str
    numeric_lock_passed: bool
    llm_rejected: bool = False
    rejection_reasons: list[str] = Field(default_factory=list)
    kpi_snapshot: dict[str, Any] = Field(default_factory=dict)


class GapHunterRequest(BaseModel):
    client_id: uuid.UUID
    use_llm: bool = True
    process_id: uuid.UUID | None = None


class GapHunterResponse(BaseModel):
    client_id: str
    process_id: str | None = None
    status: Literal["ok", "insufficient_evidence"]
    verification_mode: str
    documents_analyzed: int
    contradictions: list[dict[str, Any]] = Field(default_factory=list)
    missing_data_gaps: list[str] = Field(default_factory=list)
    followup_questions: list[dict[str, Any]] = Field(default_factory=list)
    discarded_unanchored_quotes: int = 0


class AdrCriticRequest(BaseModel):
    title: str = Field(..., min_length=3, max_length=240)
    context: str = Field(default="", max_length=4000)
    decision: str = Field(default="", max_length=4000)
    consequences: str = Field(default="", max_length=4000)
    tags: list[str] = Field(default_factory=list, max_length=30)
    nodes: list[dict[str, Any]] = Field(default_factory=list, max_length=80)
    risks: list[dict[str, Any]] = Field(default_factory=list, max_length=80)
    existing_adrs: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    use_llm: bool = True


class AdrCriticResponse(BaseModel):
    verification_mode: str
    verdict_summary: str
    pre_mortem_scenarios: list[dict[str, Any]] = Field(default_factory=list)
    alternatives: list[dict[str, Any]] = Field(default_factory=list)
    blind_spots: list[str] = Field(default_factory=list)
    referenced_nodes: list[dict[str, str]] = Field(default_factory=list)
    referenced_risk_ids: list[str] = Field(default_factory=list)
    referenced_adr_ids: list[str] = Field(default_factory=list)
    stripped_invalid_ids: list[str] = Field(default_factory=list)


# ==================== PHASE 2B VERIFIED AGENTS ====================


class CoDesignPatchRequest(BaseModel):
    use_llm: bool = True
    consultant_hourly_cost: float = Field(default=65.0, ge=10.0, le=500.0)


class CoDesignPatchResponse(BaseModel):
    source_process_id: str
    source_process_name: str
    verification_mode: str
    dag_valid: bool
    rationale: str
    eliminated_node_ids: list[str] = Field(default_factory=list)
    automated_node_ids: list[str] = Field(default_factory=list)
    added_control_ids: list[str] = Field(default_factory=list)
    before_opi_p: float
    after_opi_p: float
    lead_time_before_min: float
    lead_time_after_min: float
    lead_time_reduction_pct: float
    projected_annual_hard_savings: float
    modeled_annual_hard_savings: float | None = None
    patched_nodes: list[dict[str, Any]] = Field(default_factory=list)
    patched_edges: list[dict[str, Any]] = Field(default_factory=list)


class ApplyCoDesignPatchRequest(BaseModel):
    patched_nodes: list[dict[str, Any]] = Field(..., min_length=2, max_length=80)
    patched_edges: list[dict[str, Any]] = Field(default_factory=list, max_length=200)
    rationale: str = Field(default="", max_length=800)


class ApplyCoDesignPatchResponse(BaseModel):
    to_be_process_id: uuid.UUID
    name: str
    status: str
    node_count: int


class PfmeaAdvisorRequest(BaseModel):
    industry: str = Field(default="SME Operations", min_length=2, max_length=120)
    tech_stack: list[str] = Field(default_factory=list, max_length=30)
    process_name: str = Field(default="Core Operations", min_length=2, max_length=200)
    existing_risk_titles: list[str] = Field(default_factory=list, max_length=80)
    use_llm: bool = True


class PfmeaAdvisorResponse(BaseModel):
    verification_mode: str
    industry: str
    suggestions: list[dict[str, Any]] = Field(default_factory=list)


class PreReleaseAuditRequest(BaseModel):
    gate_id: uuid.UUID | None = None
    gate_name: str = Field(default="Release Gate", min_length=2, max_length=200)
    criteria: list[dict[str, Any]] = Field(default_factory=list, max_length=80)
    use_llm: bool = True


class PreReleaseAuditResponse(BaseModel):
    gate_name: str
    computed_verdict: Literal["GO", "CONDITIONAL", "NO_GO"]
    can_auto_approve: bool = False
    verification_mode: str
    blocking_criteria: list[str] = Field(default_factory=list)
    conditional_criteria: list[str] = Field(default_factory=list)
    evidence: list[dict[str, Any]] = Field(default_factory=list)
    remediation_summary: str
