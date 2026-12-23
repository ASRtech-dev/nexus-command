from __future__ import annotations

import hmac
import json
import logging
import re
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    AuthPrincipal,
    get_current_user,
    get_safe_gemini_client,
    require_roles,
)
from app.api.v1.schemas.intelligence import (
    CircuitBreakerStatusResponse,
    DeliveryCallbackRequest,
    FactoryTriggerRequest,
    FactoryTriggerResponse,
    SowDispatchRequest,
    SowDispatchResponse,
    SowDraftNarrativeRequest,
    SowDraftNarrativeResponse,
    SowPreviewResponse,
    TelemetryWebhookRequest,
    TelemetryWebhookResponse,
    WarRoomDispatchRequest,
    WarRoomDispatchResponse,
    WorkflowCatalogItem,
)
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client, Contact
from app.db.models.immutable_report import AuditEvent, ImmutableExecReport
from app.db.models.intelligence import TelemetryEvent
from app.db.session import get_db
from app.infrastructure.llm import GeminiGenerationRequest, SafeGeminiClient
from app.services.circuit_breakers import (
    encode_webhook_body,
    evaluate_seven_circuit_breakers,
    sign_nexus_payload,
    verify_nexus_signature,
)
from app.services.compilers import deploy_workflow_to_local_n8n
from app.services.methodologies_engine import evaluate_17_methodologies
from app.services.release_readiness import blocking_release_gates
from app.services.report_pdf import compute_report_hash
from app.services.roi_engine import build_automation_recommendations
from app.services.sow_guard import (
    apply_sow_numeric_lock,
    build_sow_placeholder_map,
    find_unverified_numbers,
)
from app.services.to_be_revisions import GRAPH_APPROVAL_ACTION, approval_matches_current_graph

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/automation", tags=["automation"])
_optional_bearer = HTTPBearer(auto_error=False)
_N8N_WEBHOOK_PATH_RE = re.compile(r"^webhook(?:-test)?/nexus-[a-z0-9-]+$")
_EXTERNAL_MD_IMG_RE = re.compile(r"!\[[^\]]*\]\(\s*https?://", re.IGNORECASE)

_WORKFLOW_ROLES: dict[str, str] = {
    "WF-A1": "Multimodal Discovery Inbox (/data/intake -> PII Firewall -> RAG + Auto As-Is)",
    "WF-B1": "Telemetry & 7 Circuit Breakers Feeder (Schedule + Outage Fallback -> HMAC)",
    "WF-C1": "War-Room Executive Dispatcher (Breaker Alert -> Discord/Slack/Telegram -> Callback)",
    "WF-D1": (
        "PII-Safe AI Agent Concierge (Chat/Webhook -> SafeGeminiClient Firewall + Scoped Memory)"
    ),
    "WF-E1": "Process Factory Loop (Nexus To-Be -> Local n8n Draft active=false)",
    "WF-F1": (
        "Commercial SOW Proposal Drafter (Deterministic ROI -> Numeric-Locked Prose -> Review)"
    ),
    "WF-G1": (
        "Global n8n Error Watchdog (errorTrigger -> Telemetry Failure Log + Direct War-Room Alert)"
    ),
    "WF-H1": (
        "Role-Based Review & Sign-Off Dispatcher (Sealed PDF + Single-Use Link + Hourly Reminders)"
    ),
    "WF-J1": (
        "Weekly & On-Demand Executive Briefing (Deterministic KPIs + Numeric-Locked Prose -> SMTP)"
    ),
    "WF-K1": (
        "Controlled SOP Distribution & Adoption Receipt "
        "(Approved SOP PDF -> Single-Use Ack -> CB-6)"
    ),
}


def _resolve_workflows_dir(settings: Settings) -> Path:
    configured = Path(settings.n8n_workflows_dir)
    if configured.is_dir():
        return configured
    # Fallback relative to repository root during local pytest runs
    repo_fallback = Path(__file__).resolve().parents[5] / "infra" / "n8n" / "workflows"
    return repo_fallback


def _load_workflow_by_key(settings: Settings, workflow_key: str) -> tuple[Path, dict]:
    wf_dir = _resolve_workflows_dir(settings)
    if not wf_dir.is_dir():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workflow catalog directory not found.",
        )
    key_upper = workflow_key.upper()
    for p in sorted(wf_dir.glob("*.json")):
        if p.name.upper().startswith(f"{key_upper}_"):
            return p, json.loads(p.read_text(encoding="utf-8"))
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"Workflow '{workflow_key}' not found.",
    )


def _verify_webhook_request(raw_body: bytes, request: Request, settings: Settings) -> bool:
    """Require valid HMAC signature or webhook secret; fail closed outside explicit test mode."""
    wh_secret = settings.nexus_webhook_secret.strip()
    if not wh_secret or wh_secret.startswith("CHANGE_ME_"):
        if settings.app_env == "test":
            return False
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="NEXUS_WEBHOOK_SECRET is not configured on backend.",
        )
    sig = request.headers.get("X-Nexus-Signature")
    if sig and verify_nexus_signature(raw_body, sig, wh_secret):
        return True
    hdr_secret = (request.headers.get("X-Nexus-Webhook-Secret") or "").strip()
    if hdr_secret and hmac.compare_digest(hdr_secret, wh_secret):
        return True
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Missing or invalid X-Nexus-Signature HMAC header.",
    )


@router.get("/workflows", response_model=list[WorkflowCatalogItem])
async def list_wbs_workflows(
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
    settings: Annotated[Settings, Depends(get_settings)],
) -> list[WorkflowCatalogItem]:
    """List the importable local n8n workflows (WF-A1 through WF-F1)."""
    wf_dir = _resolve_workflows_dir(settings)
    if not wf_dir.is_dir():
        return []
    items: list[WorkflowCatalogItem] = []
    for p in sorted(wf_dir.glob("*.json")):
        data = json.loads(p.read_text(encoding="utf-8"))
        key = p.name.split("_")[0].upper()
        items.append(
            WorkflowCatalogItem(
                key=key,
                filename=p.name,
                name=str(data.get("name", p.stem)),
                role=_WORKFLOW_ROLES.get(key, "Nexus Local n8n Workflow"),
                node_count=len(data.get("nodes", [])),
                active=bool(data.get("active", False)),
            )
        )
    return items


@router.get("/workflows/{workflow_key}")
async def download_wbs_workflow(
    workflow_key: str,
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict:
    """Return the raw importable n8n JSON definition for WF-A1..WF-F1."""
    _path, data = _load_workflow_by_key(settings, workflow_key)
    return data


@router.post("/workflows/{workflow_key}/deploy")
async def deploy_wbs_workflow(
    workflow_key: str,
    request: Request,
    _principal: Annotated[AuthPrincipal, Depends(require_roles("admin", allow_webhook=False))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict:
    """Admin-only deploy of a workflow draft into local n8n via X-N8N-API-KEY (active=false)."""
    _path, data = _load_workflow_by_key(settings, workflow_key)
    override_key = (request.headers.get("X-N8N-API-Key") or "").strip()
    eff_settings = (
        settings.model_copy(update={"n8n_api_key": override_key}) if override_key else settings
    )
    return await deploy_workflow_to_local_n8n(data, eff_settings)


@router.post("/webhooks/telemetry", response_model=TelemetryWebhookResponse)
async def ingest_n8n_telemetry(
    payload: TelemetryWebhookRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_optional_bearer)] = None,
) -> TelemetryWebhookResponse:
    """WF-B1 & UI Heartbeat endpoint: accepts Bearer JWT OR HMAC-verified n8n webhook."""
    if credentials is not None and credentials.credentials:
        await get_current_user(credentials, db, settings)
        sig_verified = True
    else:
        raw_body = await request.body()
        sig_verified = _verify_webhook_request(raw_body, request, settings)

    row = TelemetryEvent(
        id=uuid.uuid4(),
        client_id=payload.client_id,
        workflow_id=payload.workflow_id.strip(),
        source=payload.source.strip(),
        event_type=payload.event_type.strip(),
        status=payload.status.strip(),
        latency_ms=payload.latency_ms,
        payload=payload.payload,
    )
    db.add(row)
    await db.commit()

    cb = await evaluate_seven_circuit_breakers(db)
    return TelemetryWebhookResponse(
        event_id=row.id,
        recorded=True,
        signature_verified=sig_verified,
        active_breakers_count=cb["active_breakers_count"],
        overall_status=cb["overall_status"],
    )


@router.post("/webhooks/delivery-callback")
async def record_delivery_callback(
    payload: DeliveryCallbackRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict:
    """WF-C1 callback: marks a dispatched War-Room notification as 'delivered' in audit trail."""
    raw_body = await request.body()
    _verify_webhook_request(raw_body, request, settings)
    db.add(
        AuditEvent(
            entity_type="war_room_dispatch",
            entity_id=payload.dispatch_id,
            action=f"delivery_{payload.status}",
            actor="n8n:wf-c1",
            payload={"channel": payload.channel, "details": payload.details},
        )
    )
    await db.commit()
    return {"dispatch_id": payload.dispatch_id, "status": payload.status, "recorded": True}


@router.get("/circuit-breakers", response_model=CircuitBreakerStatusResponse)
async def get_circuit_breakers_status(
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
    client_id: uuid.UUID | None = None,
) -> CircuitBreakerStatusResponse:
    """Return deterministic evaluation of all 7 Nexus v3.0 Circuit Breakers (global or client)."""
    res = await evaluate_seven_circuit_breakers(db, client_id=client_id)
    return CircuitBreakerStatusResponse(**res)


class WorkflowStatusEvent(BaseModel):
    workflow: str
    status: str
    occurred_at: datetime


class SystemWorkflowStatus(BaseModel):
    circuit_breakers: CircuitBreakerStatusResponse
    last_heartbeat: datetime | None
    recent_errors: list[WorkflowStatusEvent]


@router.get("/system-status", response_model=SystemWorkflowStatus)
async def get_system_workflow_status(
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("admin"))],
) -> SystemWorkflowStatus:
    """Return sanitized workflow diagnostics for an authenticated administrator."""
    heartbeat = await db.scalar(
        select(TelemetryEvent.created_at)
        .where(
            TelemetryEvent.workflow_id == "WF-B1",
            TelemetryEvent.event_type == "heartbeat",
        )
        .order_by(TelemetryEvent.created_at.desc())
        .limit(1)
    )
    errors = await db.execute(
        select(TelemetryEvent.workflow_id, TelemetryEvent.status, TelemetryEvent.created_at)
        .where(TelemetryEvent.status == "error")
        .order_by(TelemetryEvent.created_at.desc())
        .limit(15)
    )
    breakers = await evaluate_seven_circuit_breakers(db, client_id=principal.company_id)
    return SystemWorkflowStatus(
        circuit_breakers=CircuitBreakerStatusResponse(**breakers),
        last_heartbeat=heartbeat,
        recent_errors=[
            WorkflowStatusEvent(workflow=workflow, status=state, occurred_at=occurred_at)
            for workflow, state, occurred_at in errors
        ],
    )


@router.post("/war-room/dispatch", response_model=WarRoomDispatchResponse)
async def dispatch_war_room_alert(
    payload: WarRoomDispatchRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    settings: Annotated[Settings, Depends(get_settings)],
) -> WarRoomDispatchResponse:
    """Trigger WF-C1 War-Room webhook in local n8n with HMAC-SHA256 signature + audit log."""
    actor = principal.actor_name
    dispatch_id = f"wr-{uuid.uuid4().hex[:10]}"
    outbound = {
        "dispatch_id": dispatch_id,
        "title": payload.title,
        "severity": payload.severity,
        "message": payload.message,
        "channel": payload.channel,
        "actor": actor,
    }
    raw_bytes = encode_webhook_body(outbound)
    signature = sign_nexus_payload(raw_bytes, settings.nexus_webhook_secret)

    clean_path = payload.n8n_webhook_path.strip().lstrip("/")
    if not _N8N_WEBHOOK_PATH_RE.fullmatch(clean_path):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid n8n_webhook_path. Expected 'webhook/nexus-<slug>'.",
        )
    target_url = f"{settings.n8n_internal_url.rstrip('/')}/{clean_path}"
    forwarded = False
    detail = "Logged locally; import & activate WF-C1 in local n8n (:5679) to deliver externally."
    try:
        outbound_headers = {
            "Content-Type": "application/json",
            "X-Nexus-Signature": f"sha256={signature}",
        }
        if settings.nexus_webhook_secret.strip():
            outbound_headers["X-Nexus-Webhook-Secret"] = settings.nexus_webhook_secret.strip()
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.post(
                target_url,
                content=raw_bytes,
                headers=outbound_headers,
            )
            if 200 <= resp.status_code < 300:
                forwarded = True
                detail = f"Forwarded to local n8n WF-C1 (HTTP {resp.status_code})."
            else:
                detail = f"n8n webhook returned HTTP {resp.status_code} (workflow may be inactive)."
    except Exception as exc:
        detail = f"Local n8n webhook unreachable ({type(exc).__name__}); audit recorded."

    db.add(
        AuditEvent(
            entity_type="war_room_dispatch",
            entity_id=dispatch_id,
            action="dispatched" if forwarded else "queued_local",
            actor=actor,
            payload={"title": payload.title, "severity": payload.severity, "forwarded": forwarded},
        )
    )
    await db.commit()

    return WarRoomDispatchResponse(
        dispatch_id=dispatch_id,
        status="dispatched" if forwarded else "queued_local",
        n8n_forwarded=forwarded,
        detail=detail,
    )


@router.post("/factory/trigger", response_model=FactoryTriggerResponse)
async def trigger_process_factory_workflow(
    payload: FactoryTriggerRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> FactoryTriggerResponse:
    """Trigger WF-E1 Process Factory webhook in local n8n for a BusinessProcess."""
    actor = principal.actor_name
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == payload.process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    if proc.status != "to_be_designed":
        raise HTTPException(status.HTTP_409_CONFLICT, "Select a To-Be before starting WF-E1.")
    revision = int(proc.graph_revision or 1)
    if payload.expected_revision not in (None, revision):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "The To-Be changed. Reload it before deploying."
        )
    body = {"process_id": str(proc.id), "expected_revision": revision}
    raw_bytes = encode_webhook_body(body)
    secret = settings.nexus_webhook_secret.strip()
    if not secret or secret.startswith("CHANGE_ME_"):
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "WF-E1 signing is unavailable.")
    signature = sign_nexus_payload(raw_bytes, secret)
    target_url = f"{settings.n8n_internal_url.rstrip('/')}/webhook/nexus-factory"
    forwarded = False
    detail = "WF-E1 webhook inactive; activate WF-E1 in local n8n (:5679) to run factory loop."
    # Security (A7): never forward X-N8N-API-Key into n8n workflow headers/execution history.
    # WF-E1 calls back into FastAPI /export/n8n which reads N8N_API_KEY from backend settings.
    _ = request
    try:
        factory_headers = {
            "Content-Type": "application/json",
            "X-Nexus-Signature": f"sha256={signature}",
            "X-Nexus-Webhook-Secret": secret,
        }
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.post(
                target_url,
                content=raw_bytes,
                headers=factory_headers,
            )
            if 200 <= resp.status_code < 300:
                forwarded = True
                detail = (
                    f"WF-E1 accepted To-Be revision {revision} (HTTP {resp.status_code}). "
                    "See workflow telemetry for the draft deployment result."
                )
            else:
                detail = f"WF-E1 returned HTTP {resp.status_code} (ensure WF-E1 is active in n8n)."
    except Exception as exc:
        detail = f"Local n8n WF-E1 unreachable ({type(exc).__name__})."

    db.add(
        AuditEvent(
            workspace_id=proc.client_id,
            entity_type="n8n_factory",
            entity_id=str(proc.id),
            action="triggered_wf_e1" if forwarded else "wf_e1_queued",
            actor=actor,
            payload={"process_name": proc.name, "graph_revision": revision, "forwarded": forwarded},
        )
    )
    await db.commit()
    return FactoryTriggerResponse(
        process_id=proc.id,
        triggered=True,
        n8n_forwarded=forwarded,
        detail=detail,
    )


class FactoryBlockingGate(BaseModel):
    id: str
    name: str


class FactoryStepSummary(BaseModel):
    total_steps: int
    automated_steps: int
    hitl_steps: int
    manual_steps: int


class FactoryHistoryEvent(BaseModel):
    action: str
    status: str
    actor: str
    graph_revision: int | None = None
    workflow_id: str | None = None
    reason: str | None = None
    created_at: datetime


class FactoryImplementationStatusResponse(BaseModel):
    process_id: uuid.UUID
    process_name: str
    process_status: str
    graph_revision: int
    revision_approved: bool
    approved_by: str | None = None
    approved_at: datetime | None = None
    blocking_gates: list[FactoryBlockingGate]
    step_summary: FactoryStepSummary
    latest_status: str
    latest_workflow_id: str | None = None
    latest_reason: str | None = None
    latest_revision: int | None = None
    latest_actor: str | None = None
    latest_at: datetime | None = None
    history: list[FactoryHistoryEvent]


@router.get(
    "/factory/status/{process_id}",
    response_model=FactoryImplementationStatusResponse,
)
async def get_factory_implementation_status(
    process_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> FactoryImplementationStatusResponse:
    """Return real implementation readiness, Go/No-Go gate status, and WF-E1 draft history."""
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == process_id))
    ).scalar_one_or_none()
    if proc is None or (
        principal.company_id is not None and proc.client_id != principal.company_id
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    revision = int(proc.graph_revision or 1)
    pid_str = str(proc.id)

    # 1. Blocking mandatory Release Gates (same rule as /export/n8n)
    blocking_rows = await blocking_release_gates(
        db, proc.client_id, proc.id, int(proc.graph_revision or 1),
    )
    blocking_gates = [FactoryBlockingGate(id=str(g.id), name=g.name) for g in blocking_rows]

    # 2. Current revision approval check
    approval_rows = (
        await db.execute(
            select(AuditEvent)
            .where(
                AuditEvent.workspace_id == proc.client_id,
                AuditEvent.entity_type == "business_process",
                AuditEvent.entity_id == pid_str,
                AuditEvent.action == GRAPH_APPROVAL_ACTION,
            )
            .order_by(AuditEvent.created_at.desc())
            .limit(10)
        )
    ).scalars().all()
    approved_ev = (
        next(
            (ev for ev in approval_rows if approval_matches_current_graph(ev.payload, proc)),
            None,
        )
        if proc.status == "to_be_designed"
        else None
    )

    # 3. Deterministic step breakdown
    nodes = list(proc.graph_nodes or [])
    automated_steps = 0
    hitl_steps = 0
    for n in nodes:
        if not isinstance(n, dict):
            continue
        action_val = str(n.get("lean_action") or "").upper()
        name_l = str(n.get("name") or "").lower()
        if action_val == "HUMAN_IN_THE_LOOP" or "human in the loop" in name_l or "hitl" in name_l:
            hitl_steps += 1
        elif bool(n.get("automated")) or action_val.startswith("AUTOMATE"):
            automated_steps += 1
    manual_steps = max(0, len(nodes) - automated_steps - hitl_steps)

    # 4. Recent WF-E1 / n8n_factory audit events + WF-E1 telemetry fallback reason
    audit_rows = (
        await db.execute(
            select(AuditEvent)
            .where(
                AuditEvent.entity_id == pid_str,
                or_(
                    AuditEvent.entity_type == "n8n_factory",
                    (AuditEvent.entity_type == "business_process")
                    & (AuditEvent.action == "deployment_blocked_no_go"),
                ),
            )
            .order_by(AuditEvent.created_at.desc())
            .limit(12)
        )
    ).scalars().all()

    telemetry_rows = (
        await db.execute(
            select(TelemetryEvent)
            .where(TelemetryEvent.workflow_id == "WF-E1")
            .order_by(TelemetryEvent.created_at.desc())
            .limit(25)
        )
    ).scalars().all()
    latest_wf_e1_tel = next(
        (t for t in telemetry_rows if str((t.payload or {}).get("process_id") or "") == pid_str),
        None,
    )

    action_status_map = {
        "n8n_draft_deployed": "deployed",
        "deployment_blocked_no_go": "blocked_no_go",
        "n8n_draft_not_deployed": "not_deployed",
        "triggered_wf_e1": "pending",
        "wf_e1_queued": "queued_offline",
    }

    history: list[FactoryHistoryEvent] = []
    for ev in audit_rows:
        p = ev.payload or {}
        event_revision = p.get("graph_revision")
        reason_text: str | None = None
        if ev.action == "deployment_blocked_no_go":
            reason_text = "Blocked by mandatory Go/No-Go Release Gate."
        elif ev.action == "n8n_draft_not_deployed" and latest_wf_e1_tel:
            tel_reason = str((latest_wf_e1_tel.payload or {}).get("reason") or "").strip()
            if tel_reason:
                reason_text = tel_reason
        history.append(
            FactoryHistoryEvent(
                action=ev.action,
                status=action_status_map.get(ev.action, ev.action),
                actor=ev.actor,
                graph_revision=event_revision if isinstance(event_revision, int) else None,
                workflow_id=str(p["workflow_id"]) if p.get("workflow_id") else None,
                reason=reason_text,
                created_at=ev.created_at,
            )
        )

    latest_status = "idle"
    latest_workflow_id: str | None = None
    latest_reason: str | None = None
    latest_revision: int | None = None
    latest_actor: str | None = None
    latest_at: datetime | None = None

    if history:
        top = history[0]
        latest_status = top.status
        latest_workflow_id = top.workflow_id
        latest_reason = top.reason
        latest_revision = top.graph_revision
        latest_actor = top.actor
        latest_at = top.created_at

    # If WF-E1 telemetry arrived newer than the last trigger event with an explicit error/reason
    telemetry_is_newer = latest_wf_e1_tel is not None and (
        latest_at is None or latest_wf_e1_tel.created_at >= latest_at
    )
    if latest_wf_e1_tel is not None and telemetry_is_newer:
        tp = latest_wf_e1_tel.payload or {}
        tel_reason = str(tp.get("reason") or "").strip() or None
        tel_http = tp.get("http_status")
        if tp.get("deployed") is True:
            latest_status = "deployed"
            if latest_reason is None:
                latest_reason = tel_reason
        elif latest_wf_e1_tel.status == "error":
            latest_status = "blocked_no_go" if tel_http == 409 else "not_deployed"
            latest_reason = tel_reason or latest_reason

    return FactoryImplementationStatusResponse(
        process_id=proc.id,
        process_name=proc.name,
        process_status=proc.status,
        graph_revision=revision,
        revision_approved=approved_ev is not None,
        approved_by=approved_ev.actor if approved_ev else None,
        approved_at=approved_ev.created_at if approved_ev else None,
        blocking_gates=blocking_gates,
        step_summary=FactoryStepSummary(
            total_steps=len(nodes),
            automated_steps=automated_steps,
            hitl_steps=hitl_steps,
            manual_steps=manual_steps,
        ),
        latest_status=latest_status,
        latest_workflow_id=latest_workflow_id,
        latest_reason=latest_reason,
        latest_revision=latest_revision,
        latest_actor=latest_actor,
        latest_at=latest_at,
        history=history[:8],
    )


@router.post("/sow/draft-narrative", response_model=SowDraftNarrativeResponse)
async def draft_sow_narrative_prose(
    payload: SowDraftNarrativeRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    gemini_client: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> SowDraftNarrativeResponse:
    """Dedicated PII-safe Gemini endpoint for WF-F1 executive SOW prose with locked placeholders."""
    if settings.privacy_mode == "local_only":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="LLM SOW drafting is disabled while PRIVACY_MODE=local_only.",
        )
    allowed_tokens = payload.placeholders or [
        "{{ANNUAL_SAVINGS}}",
        "{{NPV_3YR}}",
        "{{IMPL_COST}}",
        "{{PAYBACK}}",
        "{{MONTHLY_RETAINER}}",
        "{{HOURS_SAVED}}",
        "{{OPI_P}}",
    ]
    token_list = ", ".join(allowed_tokens)
    sys_instruction = (
        "You are a Principal AI & Lean Six Sigma Consulting Partner drafting a concise "
        "executive cover narrative for a Statement of Work (SOW). "
        "STRICT RULES: "
        f"1) Reference financial/KPI metrics ONLY using these exact placeholders: {token_list}. "
        "2) NEVER invent, round, estimate, or write raw currency amounts, percentages, or KPIs. "
        "3) NEVER emit markdown images (![]()) or raw HTML tags. "
        "4) Preserve all anonymized PII tags like [CLIENT_TERM_1] or [PERSON_1] verbatim."
    )
    gen = await gemini_client.generate_text(
        db,
        GeminiGenerationRequest(
            prompt=(
                f"Write a crisp 2-section executive summary (Business Imperative + "
                f"Governance & Privacy Assurance) using ONLY the placeholders {token_list}.\n\n"
                f"BRIEF:\n{payload.sow_brief}"
            ),
            system_instruction=sys_instruction,
            operation="sow_narrative_draft",
            client_blocklist=tuple(payload.client_blocklist),
            rehydrate_response=True,
            persist_vault=True,
            scope_type="sow_narrative_draft",
            user_id=principal.user_id,
        ),
    )
    await db.commit()
    return SowDraftNarrativeResponse(
        drafted_prose=gen.rehydrated_response,
        audit_log_id=str(gen.audit_log_id) if gen.audit_log_id else None,
        privacy_mode=settings.privacy_mode,
        model=gen.model,
    )


async def _build_sow_draft_bundle(
    *,
    payload: SowDispatchRequest,
    actor: str,
    db: AsyncSession,
    settings: Settings,
) -> dict[str, Any]:
    """Compute deterministic SOW math and optionally enrich with numeric-locked WF-F1 prose."""
    proc = (
        await db.execute(select(BusinessProcess).where(BusinessProcess.id == payload.process_id))
    ).scalar_one_or_none()
    if proc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Process not found.")

    client = (
        await db.execute(select(Client).where(Client.id == proc.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    eff_vol = max(1, int(round(proc.volume_per_month * payload.scenario_multiplier)))
    meth_eval = evaluate_17_methodologies(
        process_name=proc.name,
        department=proc.department,
        status=proc.status,
        volume_per_month=eff_vol,
        avg_process_time_min=proc.avg_process_time_min,
        avg_wait_time_min=proc.avg_wait_time_min,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=list(proc.graph_nodes or []),
        edges=list(proc.graph_edges or []),
    )
    retainer = (
        payload.monthly_retainer_override
        if payload.monthly_retainer_override is not None
        else client.monthly_retainer
    )
    roi_eval = build_automation_recommendations(
        volume_per_month=proc.volume_per_month,
        error_rate_pct=proc.error_rate_pct,
        hourly_rate=proc.hourly_rate,
        nodes=list(proc.graph_nodes or []),
        meth_eval=meth_eval,
        consultant_hourly_cost=payload.consultant_hourly_cost,
        scenario_multiplier=payload.scenario_multiplier,
        process_status=proc.status,
        monthly_retainer=retainer,
    )
    summary = roi_eval["summary"]
    currency = "USD" if client.country.upper() in {"US", "MX"} else "EUR"
    actionable = [
        r for r in roi_eval["step_recommendations"] if r["quadrant"] != "DEFER_AVOID"
    ][:6]
    scope_rows = "\n".join(
        f"| {r['step_name']} | `{r['recommended_tier']}` | {r['implementation_hours']}h | "
        f"{r['annual_hard_savings']:,.0f} {currency}/yr | "
        f"{str(r['payback_months']) + ' mo' if r['payback_months'] is not None else 'N/A'} |"
        for r in actionable
    )

    title = f"Commercial Proposal & SOW — {client.name} ({proc.name})"
    fallback_row = (
        "| Process Standardization & Quick-Win Automation | `SIMPLIFY` | 16h | TBD | <6 mo |"
    )
    blended_pb = (
        f"{summary['blended_payback_months']} months"
        if summary.get("blended_payback_months") is not None
        else "N/A (non-viable net savings)"
    )
    client_pb = (
        f"{summary['client_payback_months']} months"
        if summary.get("client_payback_months") is not None
        else "N/A (retainer exceeds gross operational savings)"
    )
    privacy_line = (
        "- **Privacy Architecture & Controls:** Air-Gap kill-switch enabled at drafting time "
        "(cloud LLM calls are blocked while it is on; it is an in-memory setting, not a local "
        "LLM runtime) + `active: false` n8n drafts (explicit human approval required before "
        "activation)."
        if settings.privacy_mode == "local_only"
        else "- **Privacy Architecture & Controls:** Local PII firewall applying reversible "
        # No digits here: the SOW numeric guard whitelists deterministic figures only.
        "pseudonymization and data minimisation (GDPR) + EgressGuard checks "
        "on structured identifiers prior to optional cloud LLM calls + `active: false` n8n "
        "drafts (explicit human approval required before activation)."
    )
    sow_markdown = "\n".join(
        [
            "# Commercial Proposal & Statement of Work (SOW)",
            f"**Prepared for:** {client.name} ({client.industry}) · **Prepared by:** {actor}",
            f"**Scenario:** {payload.scenario_multiplier:.2f}x volume · "
            f"**Consulting Rate:** {payload.consultant_hourly_cost:,.0f} {currency}/h",
            "",
            "## 1. Executive Business Case (Deterministic Python Math)",
            f"- **Annual Hard Savings (Labor + COPQ):** "
            f"**{summary['total_annual_hard_savings']:,.0f} {currency}/yr**",
            f"- **Operational Net Savings (after 15% OPEX):** "
            f"**{summary['net_annual_savings']:,.0f} {currency}/yr** "
            f"(3Y NPV: **{summary['npv_3yr']:,.0f} {currency}**, Payback: **{blended_pb}**)",
            f"- **Client Net Savings (after 15% OPEX + Annual Retainer):** "
            f"**{summary['client_net_annual_savings']:,.0f} {currency}/yr** "
            f"(Client 3Y NPV: **{summary['client_npv_3yr']:,.0f} {currency}**, "
            f"Client Payback: **{client_pb}**)",
            f"- **Monthly Active Hours Unlocked:** "
            f"**{summary['total_monthly_hours_saved']} hrs/mo**"
            f" · **Queue Wait Exposure (non-monetized Lead-Time):** "
            f"**{summary['monthly_wait_hours_exposed']} hrs/mo**",
            "",
            "## 2. Investment & Governance Retainer",
            f"- **One-Time Implementation Fee:** "
            f"**{summary['total_implementation_cost']:,.0f} {currency}**",
            f"- **Monthly SLA & 7 Circuit Breakers Governance Retainer:** "
            f"**{retainer:,.0f} {currency}/mo** "
            f"({summary['annual_retainer_cost']:,.0f} {currency}/yr)",
            privacy_line,
            "",
            "## 3. Phased Delivery Scope (Lean-First Actionable Milestones)",
            "| Milestone / Step | Automation Tier | Effort | Annual Savings | Payback |",
            "| :--- | :--- | :---: | ---: | :---: |",
            scope_rows or fallback_row,
            "",
            "## 4. Client Sign-Off (Go / No-Go Acceptance)",
            "- [ ] Scope, ROI assumptions, and RGPD/PII boundaries reviewed & approved.",
            "- [ ] Client Sponsor Signature: _________________________ · Date: ____________",
        ]
    )

    placeholders, allowed_numbers = build_sow_placeholder_map(
        summary=summary,
        meth_eval=meth_eval,
        retainer=retainer,
        currency=currency,
    )

    n8n_forwarded = False
    llm_narrative_used = False
    llm_rejected = False
    rejection_reasons: list[str] = []
    final_sow_markdown = sow_markdown

    if payload.use_n8n_workflow and settings.privacy_mode != "local_only":
        contacts = (
            await db.execute(select(Contact).where(Contact.client_id == client.id))
        ).scalars().all()
        client_blocklist = [client.name]
        for ct in contacts:
            for fld in (ct.full_name, ct.email, ct.phone):
                if fld and fld.strip():
                    client_blocklist.append(fld.strip())
        bottleneck_name = meth_eval["methodologies"]["toc"]["primary_bottleneck"]["name"]
        wf_body = {
            "client_id": str(client.id),
            "title": title,
            "client_blocklist": client_blocklist,
            "placeholders": list(placeholders.keys()),
            "sow_brief": (
                f"Client industry: {client.industry}. Process: {proc.name} "
                f"(Department: {proc.department}). Primary TOC constraint: {bottleneck_name}. "
                "Use ONLY the locked placeholders ({{ANNUAL_SAVINGS}}, {{NPV_3YR}}, "
                "{{IMPL_COST}}, {{PAYBACK}}, {{MONTHLY_RETAINER}}, {{HOURS_SAVED}}, {{OPI_P}}) "
                "when referencing figures. Do not invent raw numbers."
            ),
            "fallback_markdown": sow_markdown,
        }
        wf_raw = encode_webhook_body(wf_body)
        wf_sig = sign_nexus_payload(wf_raw, settings.nexus_webhook_secret)
        wf_headers = {
            "Content-Type": "application/json",
            "X-Nexus-Signature": f"sha256={wf_sig}",
        }
        if settings.nexus_webhook_secret.strip():
            wf_headers["X-Nexus-Webhook-Secret"] = settings.nexus_webhook_secret.strip()
        try:
            async with httpx.AsyncClient(timeout=25.0) as hclient:
                resp = await hclient.post(
                    f"{settings.n8n_internal_url.rstrip('/')}/webhook/nexus-sow-drafter",
                    content=wf_raw,
                    headers=wf_headers,
                )
                if 200 <= resp.status_code < 300:
                    n8n_forwarded = True
                    try:
                        wf_json = resp.json()
                        if isinstance(wf_json, list) and wf_json:
                            wf_json = wf_json[0]
                        if isinstance(wf_json, dict) and wf_json.get("llm_used", True):
                            drafted = str(
                                wf_json.get("drafted_prose")
                                or wf_json.get("drafted_markdown")
                                or ""
                            ).strip()
                            if drafted and drafted != sow_markdown:
                                verified_md, reasons = apply_sow_numeric_lock(
                                    drafted,
                                    placeholders=placeholders,
                                    allowed_numbers=allowed_numbers,
                                    deterministic_appendix_md=sow_markdown,
                                )
                                if verified_md is not None:
                                    final_sow_markdown = verified_md
                                    llm_narrative_used = True
                                else:
                                    llm_rejected = True
                                    rejection_reasons = reasons
                                    db.add(
                                        AuditEvent(
                                            entity_type="sow_draft",
                                            entity_id=str(proc.id),
                                            action="llm_rejected",
                                            actor=actor,
                                            payload={
                                                "source": "WF-F1",
                                                "rejection_reasons": reasons,
                                            },
                                        )
                                    )
                    except Exception as exc:
                        logger.warning("WF-F1 response parsing failed: %s", exc)
        except Exception as exc:
            logger.debug("WF-F1 webhook unreachable: %s", exc)
            n8n_forwarded = False

    opi_snap = {
        "opi_p": meth_eval["opi_p"]["score"],
        "annual_hard_savings": summary["total_annual_hard_savings"],
        "npv_3yr": summary["npv_3yr"],
        "implementation_cost": summary["total_implementation_cost"],
        "monthly_retainer": retainer,
        "consultant_hourly_cost": payload.consultant_hourly_cost,
        "scenario_multiplier": payload.scenario_multiplier,
        "client_name": client.name,
        "process_name": proc.name,
        "llm_narrative_used": llm_narrative_used,
        "llm_rejected": llm_rejected,
    }
    if llm_rejected:
        detail = (
            "WF-F1 LLM prose failed numeric lock validation and was rejected "
            f"({', '.join(rejection_reasons[:3])}); deterministic Python SOW preserved."
        )
    elif n8n_forwarded and llm_narrative_used:
        detail = "WF-F1 executive prose passed numeric lock & placeholder substitution."
    elif n8n_forwarded:
        detail = "WF-F1 ran with 100% deterministic Python SOW."
    elif settings.privacy_mode == "local_only":
        detail = "Deterministic Python SOW generated locally (local_only privacy mode respected)."
    else:
        detail = "Deterministic Python SOW ready for review (activate WF-F1 in n8n for LLM prose)."

    return {
        "proc": proc,
        "client": client,
        "title": title,
        "content_markdown": final_sow_markdown,
        "opi_snapshot": opi_snap,
        "allowed_numbers": allowed_numbers,
        "n8n_forwarded": n8n_forwarded,
        "llm_narrative_used": llm_narrative_used,
        "llm_rejected": llm_rejected,
        "rejection_reasons": rejection_reasons,
        "detail": detail,
    }


@router.post("/sow/preview", response_model=SowPreviewResponse)
async def preview_commercial_sow_proposal(
    payload: SowDispatchRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> SowPreviewResponse:
    """Draft & numeric-verify a commercial SOW for human review (pending_review) without sealing."""
    actor = principal.actor_name
    bundle = await _build_sow_draft_bundle(
        payload=payload,
        actor=actor,
        db=db,
        settings=settings,
    )
    if bundle["llm_rejected"]:
        await db.commit()
    return SowPreviewResponse(
        process_id=bundle["proc"].id,
        client_id=bundle["client"].id,
        title=bundle["title"],
        content_markdown=bundle["content_markdown"],
        opi_snapshot=bundle["opi_snapshot"],
        n8n_forwarded=bundle["n8n_forwarded"],
        llm_narrative_used=bundle["llm_narrative_used"],
        llm_rejected=bundle["llm_rejected"],
        rejection_reasons=bundle["rejection_reasons"],
        status="pending_review",
        detail=bundle["detail"],
    )


@router.post("/sow/dispatch", response_model=SowDispatchResponse)
async def dispatch_commercial_sow_proposal(
    payload: SowDispatchRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> SowDispatchResponse:
    """Seal a human-reviewed or numeric-locked commercial SOW with SHA-256."""
    actor = principal.actor_name
    human_reviewed = bool(payload.approved_markdown and payload.approved_markdown.strip())
    effective_payload = (
        payload.model_copy(update={"use_n8n_workflow": False})
        if human_reviewed
        else payload
    )
    bundle = await _build_sow_draft_bundle(
        payload=effective_payload,
        actor=actor,
        db=db,
        settings=settings,
    )
    proc = bundle["proc"]
    client = bundle["client"]
    title = bundle["title"]
    opi_snap = dict(bundle["opi_snapshot"])
    final_sow_markdown = bundle["content_markdown"]

    if human_reviewed:
        candidate = payload.approved_markdown.strip() if payload.approved_markdown else ""
        if _EXTERNAL_MD_IMG_RE.search(candidate):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="External markdown image URLs are blocked in sealed SOW reports.",
            )
        manual_overrides = find_unverified_numbers(candidate, bundle["allowed_numbers"])
        final_sow_markdown = candidate
        opi_snap["human_reviewed"] = True
        if manual_overrides:
            opi_snap["manual_numeric_overrides"] = manual_overrides

    snap_hash = compute_report_hash(
        client_id=str(client.id),
        title=title,
        report_type="roi_summary",
        content_markdown=final_sow_markdown,
        opi_snapshot=opi_snap,
        previous_report_id=None,
        adjustment_reason=None,
    )
    report_row = ImmutableExecReport(
        id=uuid.uuid4(),
        client_id=client.id,
        program_id=proc.program_id,
        title=title,
        report_type="roi_summary",
        content_markdown=final_sow_markdown,
        opi_snapshot=opi_snap,
        snapshot_hash=snap_hash,
        created_by=actor,
    )
    db.add(report_row)
    db.add(
        AuditEvent(
            entity_type="immutable_exec_report",
            entity_id=str(report_row.id),
            action="sealed_commercial_sow",
            actor=actor,
            payload={
                "snapshot_hash": snap_hash,
                "wf_f1_forwarded": bundle["n8n_forwarded"],
                "llm_narrative_used": bundle["llm_narrative_used"],
                "llm_rejected": bundle["llm_rejected"],
                "human_reviewed": human_reviewed,
            },
        )
    )
    await db.commit()
    seal_detail = (
        "Human-reviewed Commercial SOW sealed once with SHA-256."
        if human_reviewed
        else f"{bundle['detail']} Sealed once with SHA-256."
    )
    return SowDispatchResponse(
        report_id=report_row.id,
        snapshot_hash=snap_hash,
        n8n_forwarded=bundle["n8n_forwarded"],
        llm_narrative_used=bundle["llm_narrative_used"],
        llm_rejected=bundle["llm_rejected"],
        detail=seal_detail,
    )
