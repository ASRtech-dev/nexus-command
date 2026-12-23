from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

LifecycleStage = Literal["lead", "discovery", "proposal", "active", "retainer", "churned"]
StakeholderRole = Literal["sponsor", "champion", "technical_owner", "end_user", "blocker"]
ProgramStatus = Literal["planned", "active", "pending_launch", "completed", "on_hold"]
ProcessStatus = Literal["as_is", "analyzing", "to_be_designed", "automated"]


class ClientCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    industry: str = Field(default="General SME", max_length=120)
    company_size: str = Field(default="10-50", max_length=64)
    country: str = Field(default="ES", max_length=64)
    lifecycle_stage: LifecycleStage = "discovery"
    hourly_rate_baseline: float = Field(default=35.0, ge=0)
    monthly_retainer: float = Field(default=0.0, ge=0)
    tech_stack: list[str] = Field(default_factory=list, max_length=100)
    pii_blocklist: list[str] = Field(default_factory=list, max_length=200)
    notes: str = Field(default="", max_length=20_000)


class ClientUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    industry: str | None = Field(default=None, max_length=120)
    company_size: str | None = Field(default=None, max_length=64)
    country: str | None = Field(default=None, max_length=64)
    lifecycle_stage: LifecycleStage | None = None
    hourly_rate_baseline: float | None = Field(default=None, ge=0)
    monthly_retainer: float | None = Field(default=None, ge=0)
    tech_stack: list[str] | None = None
    pii_blocklist: list[str] | None = None
    notes: str | None = None


class ClientResponse(BaseModel):
    id: uuid.UUID
    name: str
    industry: str
    company_size: str
    country: str
    lifecycle_stage: str
    hourly_rate_baseline: float
    monthly_retainer: float
    tech_stack: list[str]
    pii_blocklist: list[str]
    notes: str
    created_at: datetime
    updated_at: datetime


class ContactCreate(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=200)
    title: str = Field(default="", max_length=150)
    stakeholder_role: StakeholderRole = "champion"
    email: str = Field(default="", max_length=320)
    phone: str = Field(default="", max_length=64)
    notes: str = ""


class ContactResponse(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    full_name: str
    title: str
    stakeholder_role: str
    email: str
    phone: str
    notes: str
    created_at: datetime


class ProgramCreate(BaseModel):
    client_id: uuid.UUID
    name: str = Field(..., min_length=2, max_length=220)
    description: str = ""
    start_date: str = Field(..., min_length=8, max_length=16)
    end_date: str = Field(..., min_length=8, max_length=16)
    status: ProgramStatus = "active"


class ProgramUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=220)
    description: str | None = None
    start_date: str | None = Field(default=None, min_length=8, max_length=16)
    end_date: str | None = Field(default=None, min_length=8, max_length=16)
    status: ProgramStatus | None = None


class ProgramResponse(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    name: str
    description: str
    start_date: str
    end_date: str
    status: str
    created_at: datetime
    updated_at: datetime


class ProcessCreate(BaseModel):
    client_id: uuid.UUID
    program_id: uuid.UUID | None = None
    source_document_id: uuid.UUID | None = None
    name: str = Field(..., min_length=2, max_length=220)
    department: str = Field(default="Operations", max_length=120)
    description: str = ""
    status: ProcessStatus = "as_is"
    volume_per_month: int = Field(default=100, ge=0)
    avg_process_time_min: float = Field(default=15.0, ge=0)
    avg_wait_time_min: float = Field(default=60.0, ge=0)
    error_rate_pct: float = Field(default=5.0, ge=0, le=100)
    hourly_rate: float = Field(default=35.0, ge=0)
    automation_tier: str = Field(default="unclassified", max_length=48)
    graph_nodes: list[dict[str, Any]] = Field(default_factory=list, max_length=150)
    graph_edges: list[dict[str, Any]] = Field(default_factory=list, max_length=300)


class ProcessUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=220)
    department: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=20_000)
    status: ProcessStatus | None = None
    volume_per_month: int | None = Field(default=None, ge=0)
    avg_process_time_min: float | None = Field(default=None, ge=0)
    avg_wait_time_min: float | None = Field(default=None, ge=0)
    error_rate_pct: float | None = Field(default=None, ge=0, le=100)
    hourly_rate: float | None = Field(default=None, ge=0)
    automation_tier: str | None = Field(default=None, max_length=48)
    graph_nodes: list[dict[str, Any]] | None = Field(default=None, max_length=150)
    graph_edges: list[dict[str, Any]] | None = Field(default=None, max_length=300)
    # Where a new As-Is map comes from (recorded on its map version; not a process field).
    graph_change_source: Literal["ai_draft", "manual"] | None = None


class ProcessResponse(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    program_id: uuid.UUID | None
    name: str
    department: str
    description: str
    status: str
    volume_per_month: int
    avg_process_time_min: float
    avg_wait_time_min: float
    error_rate_pct: float
    hourly_rate: float
    automation_tier: str
    graph_nodes: list[dict[str, Any]]
    graph_edges: list[dict[str, Any]]
    last_analysis: dict[str, Any] | None
    source_process_id: uuid.UUID | None = None
    graph_revision: int = 1
    approved_at: datetime | None = None
    approved_by: str | None = None
    # Go-live (To-Be now in use) and, for an As-Is, the To-Be that replaced it.
    rolled_out_at: datetime | None = None
    rolled_out_by: str | None = None
    replaced_by_id: uuid.UUID | None = None
    evidence_count: int = 0
    created_at: datetime
    updated_at: datetime


class ProcessHistoryItem(BaseModel):
    """One entry of a process timeline, read from the append-only audit trail."""

    id: uuid.UUID
    at: datetime
    entity_type: str
    action: str
    actor: str
    # "this": the selected process; "as_is": its source As-Is (shown on a To-Be timeline).
    scope: str
    detail: str = ""


class ProcessEvidenceResponse(BaseModel):
    document_id: uuid.UUID
    filename: str
    source_type: str
    linked_at: datetime


class ProcessAnalysisResponse(BaseModel):
    process_id: uuid.UUID
    is_dag: bool
    cycles: list[list[str]]
    node_count: int
    edge_count: int
    handoff_count: int
    critical_path_nodes: list[str]
    critical_path_minutes: float
    spof_nodes: list[dict[str, Any]]
    blast_radius_by_node: dict[str, list[str]]
    vsm_summary: dict[str, float]
