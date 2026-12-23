"""Schemas for HITL To-Be graph revisions and the deterministic As-Is baseline comparison."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

LeanAction = Literal[
    "ELIMINATE",
    "SIMPLIFY_STANDARDIZE",
    "KEEP_MANUAL",
    "HUMAN_IN_THE_LOOP",
    "AUTOMATE_DETERMINISTIC",
    "AUTOMATE_AI_AGENT",
]
LaneType = Literal["human", "system", "ai_agent", "external"]


class GraphNodeIn(BaseModel):
    id: str = Field(..., min_length=1, max_length=80)
    name: str = Field(..., min_length=1, max_length=220)
    type: str = Field(default="service", min_length=1, max_length=40)
    role_lane: str = Field(..., min_length=1, max_length=120)
    lane_type: LaneType | None = None
    system: str | None = Field(default=None, max_length=120)
    lean_action: LeanAction | None = None
    duration_min: float = Field(..., ge=0, le=100_000)
    wait_min: float = Field(default=0.0, ge=0, le=100_000)
    critical: bool | None = None
    automated: bool | None = None
    source_step_id: str | None = Field(default=None, max_length=80)


class GraphEdgeIn(BaseModel):
    source: str = Field(..., min_length=1, max_length=80)
    target: str = Field(..., min_length=1, max_length=80)
    edge_type: str | None = Field(default=None, max_length=40)
    decision_condition: str | None = Field(default=None, max_length=200)
    is_rework: bool | None = None


class ProcessGraphUpdate(BaseModel):
    expected_revision: int = Field(..., ge=1)
    change_note: str = Field(..., min_length=3, max_length=500)
    nodes: list[GraphNodeIn] = Field(..., min_length=2, max_length=150)
    edges: list[GraphEdgeIn] = Field(default_factory=list, max_length=300)


class GraphRevisionItem(BaseModel):
    revision: int
    actor: str
    created_at: datetime
    change_note: str
    previous_graph: dict[str, Any] | None = None


class BaselineSide(BaseModel):
    process_id: uuid.UUID
    name: str
    status: str
    opi_p: float
    lead_time_min: float
    touch_time_min: float
    wait_time_min: float
    handoffs: int
    annual_labor_cost: float
    annual_copq: float


class ConservativeProjection(BaseModel):
    """Headline projection: capture rate applied to modeled savings (see roi_engine)."""

    capture_rate: float
    annual_hard_savings: float
    implementation_cost: float
    net_annual_savings: float
    npv_3yr: float
    payback_months: float | None


class BaselineDeltas(BaseModel):
    lead_time_delta_pct: float
    annual_hard_savings: float
    implementation_cost: float
    annual_maintenance_opex: float
    net_annual_savings: float
    npv_3yr: float
    payback_months: float | None
    implementation_cost_basis: str
    projection: ConservativeProjection


class BaselineComparisonResponse(BaseModel):
    as_is: BaselineSide
    to_be: BaselineSide
    deltas: BaselineDeltas
    to_be_graph_revision: int
    computed_by: str = "deterministic_python"
