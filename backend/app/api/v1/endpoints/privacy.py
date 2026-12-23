from __future__ import annotations

import time
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    AuthPrincipal,
    get_egress_guard,
    get_pii_engine,
    get_safe_gemini_client,
    get_vault_service,
    require_company_access,
    require_roles,
)
from app.api.v1.schemas.intelligence import CopilotQueryResponse
from app.api.v1.schemas.privacy import (
    AgentChatRequest,
    AgentChatResponse,
    AuditLogItem,
    DetectionItem,
    PrivacyModeResponse,
    PrivacyModeUpdateRequest,
    RedactRequest,
    RedactResponse,
    RehydrateRequest,
    RehydrateResponse,
    TestGeminiRequest,
    TestGeminiResponse,
    UsageInfo,
)
from app.core.config import Settings, get_settings
from app.db.models.crm import BusinessProcess, Client, Contact
from app.db.models.immutable_report import AuditEvent
from app.db.models.llm_audit import LLMEgressAuditLog
from app.db.models.user import User
from app.db.session import get_db
from app.infrastructure.llm import GeminiGenerationRequest, SafeGeminiClient
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService, VaultState
from app.services.circuit_breakers import evaluate_seven_circuit_breakers, verify_nexus_signature
from app.services.embeddings import search_knowledge_chunks
from app.services.process_generator import run_copilot_query

router = APIRouter(prefix="/privacy", tags=["privacy"])


class CopilotRelayRequest(BaseModel):
    query: str = Field(min_length=2, max_length=2000)
    client_id: uuid.UUID
    user_id: uuid.UUID
    process_id: uuid.UUID | None = None


@router.post("/copilot-relay", response_model=CopilotQueryResponse, include_in_schema=False)
async def relay_workflow_copilot(
    payload: CopilotRelayRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> CopilotQueryResponse:
    """Run the same scoped Copilot as the app after WF-D1 relays a signed request."""
    secret = settings.nexus_webhook_secret.strip()
    if not secret or secret.startswith("CHANGE_ME_") or not verify_nexus_signature(
        await request.body(), request.headers.get("X-Nexus-Signature", ""), secret
    ):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "A signed workflow request is required.")
    if settings.privacy_mode == "local_only":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Workflow Copilot is unavailable in local mode."
        )
    user = await db.get(User, payload.user_id)
    if user is None or not user.is_active or user.role not in ("admin", "consultant"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "The account cannot use the Copilot.")
    company = await require_company_access(db, user, payload.client_id)
    db.info.update(
        company_id=company.id, company_name=company.name, company_owner=user.role == "admin"
    )
    result = await run_copilot_query(
        db, query=payload.query, client_id=company.id, process_id=payload.process_id,
        user_id=user.id, actor_scope=user.full_name, safe_gemini=gemini, settings=settings,
    )
    return CopilotQueryResponse(**result)


@router.post("/redact", response_model=RedactResponse)
async def redact_text(
    payload: RedactRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    pii_engine: Annotated[PIIAnonymizerEngine, Depends(get_pii_engine)],
    vault_service: Annotated[ReversibleVaultService, Depends(get_vault_service)],
    egress_guard: Annotated[EgressGuard, Depends(get_egress_guard)],
) -> RedactResponse:
    """Interactive local 4-layer PII anonymization sandbox (zero outbound Gemini calls)."""
    t0 = time.perf_counter()
    is_privileged = principal.role in {"admin", "automation"}

    vault_state = (
        await vault_service.load_session(
            db,
            payload.vault_session_id,
            requester_user_id=principal.user_id,
            is_admin=is_privileged,
        )
        if payload.vault_session_id is not None
        else VaultState()
    )

    result = await pii_engine.redact(
        payload.text,
        vault_state=vault_state,
        language=payload.language,
        client_blocklist=payload.client_blocklist,
    )

    leaks = egress_guard.inspect(
        result.redacted_text,
        client_blocklist=payload.client_blocklist,
    )

    saved_session_id: uuid.UUID | None = payload.vault_session_id
    if payload.persist_vault:
        row = await vault_service.save_session(
            db,
            vault_state,
            session_id=payload.vault_session_id,
            entity_counts=result.entity_counts,
            scope_type="redact_sandbox",
            user_id=principal.user_id,
            is_admin=is_privileged,
        )
        await db.commit()
        saved_session_id = row.id

    processing_ms = int((time.perf_counter() - t0) * 1000)

    return RedactResponse(
        redacted_text=result.redacted_text,
        vault_session_id=saved_session_id,
        entity_counts=result.entity_counts,
        detections=[
            DetectionItem(
                entity_type=d.entity_type,
                placeholder=d.placeholder,
                source_layer=d.source_layer,
                start=d.start,
                end=d.end,
            )
            for d in result.detections
        ],
        languages_used=result.languages_used,
        egress_guard_passed=len(leaks) == 0,
        processing_ms=processing_ms,
    )


@router.post("/rehydrate", response_model=RehydrateResponse)
async def rehydrate_text(
    payload: RehydrateRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    vault_service: Annotated[ReversibleVaultService, Depends(get_vault_service)],
) -> RehydrateResponse:
    """Owner-verified local rehydration of bracketed placeholders from encrypted PII Vault."""
    is_privileged = principal.role in {"admin", "automation"}
    vault_state = await vault_service.load_session(
        db,
        payload.vault_session_id,
        requester_user_id=principal.user_id,
        is_admin=is_privileged,
    )
    return RehydrateResponse(
        vault_session_id=payload.vault_session_id,
        rehydrated_text=vault_state.rehydrate(payload.text),
    )


@router.post("/test-gemini", response_model=TestGeminiResponse)
async def test_gemini_with_firewall(
    payload: TestGeminiRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
) -> TestGeminiResponse:
    """End-to-end verification of PII redaction -> EgressGuard -> Gemini -> local rehydration."""
    res = await safe_gemini.generate_text(
        db,
        GeminiGenerationRequest(
            prompt=payload.text,
            system_instruction=payload.instruction,
            operation="privacy_test",
            language=payload.language,
            client_blocklist=tuple(payload.client_blocklist),
            rehydrate_response=payload.rehydrate_response,
            persist_vault=True,
            scope_type="privacy_test",
            user_id=principal.user_id,
            dry_run=payload.dry_run,
        ),
    )

    return TestGeminiResponse(
        privacy_mode=res.privacy_mode,
        model=res.model,
        vault_session_id=res.vault_session_id,
        audit_log_id=res.audit_log_id,
        egress_guard_passed=res.egress_guard_passed,
        redacted_entity_counts=res.redacted_entity_counts,
        redacted_prompt_sent_to_gemini=res.redacted_prompt_sent,
        gemini_raw_response=res.raw_response,
        rehydrated_response=res.rehydrated_response,
        usage=UsageInfo(
            prompt_tokens=res.prompt_tokens,
            completion_tokens=res.completion_tokens,
            total_tokens=res.total_tokens,
            latency_ms=res.latency_ms,
        ),
    )


@router.get("/audit-logs", response_model=list[AuditLogItem])
async def list_egress_audit_logs(
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> list[AuditLogItem]:
    """List recent zero-PII LLM egress audit entries (vault_session_id hidden for non-owners)."""
    stmt = select(LLMEgressAuditLog).order_by(desc(LLMEgressAuditLog.created_at)).limit(limit)
    result = await db.execute(stmt)
    rows = result.scalars().all()
    is_admin = principal.role == "admin"
    return [
        AuditLogItem(
            id=r.id,
            request_id=r.request_id,
            vault_session_id=(
                r.vault_session_id
                if (is_admin or r.user_id is None or r.user_id == principal.user_id)
                else None
            ),
            privacy_mode=r.privacy_mode,
            provider=r.provider,
            model=r.model,
            operation=r.operation,
            status=r.status,
            input_chars=r.input_chars,
            redacted_entity_counts=r.redacted_entity_counts,
            prompt_tokens=r.prompt_tokens,
            completion_tokens=r.completion_tokens,
            total_tokens=r.total_tokens,
            latency_ms=r.latency_ms,
            payload_sha256=r.payload_sha256,
            error_code=r.error_code,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post("/agent-chat", response_model=AgentChatResponse)
async def safe_agent_chat_gateway(
    payload: AgentChatRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AgentChatResponse:
    """PII-Safe LLM gateway for WF-D1: redacts tool context + query via SafeGeminiClient."""
    client = (
        await db.execute(select(Client).where(Client.id == payload.client_id))
    ).scalar_one_or_none()
    if client is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Client not found for scoped agent chat.",
        )

    contacts = (
        await db.execute(select(Contact).where(Contact.client_id == client.id))
    ).scalars().all()
    blocklist: list[str] = [
        client.name,
        *list(client.pii_blocklist or []),
        *payload.client_blocklist,
    ]
    for ct in contacts:
        for fld in (ct.full_name, ct.email, ct.phone):
            if fld and fld.strip():
                blocklist.append(fld.strip())
    dedup_blocklist = tuple(dict.fromkeys(b.strip() for b in blocklist if b and b.strip()))

    rag_hits = await search_knowledge_chunks(
        db,
        query=payload.query,
        client_id=client.id,
        top_k=4,
        settings=settings,
        safe_gemini=safe_gemini,
        client_blocklist=dedup_blocklist,
    )
    processes = (
        await db.execute(
            select(BusinessProcess)
            .where(BusinessProcess.client_id == client.id)
            .order_by(desc(BusinessProcess.updated_at))
            .limit(8)
        )
    ).scalars().all()
    cb_status = await evaluate_seven_circuit_breakers(db, client_id=client.id)

    ctx_parts = [
        f"Session Scope: {payload.session_id}",
        f"Client Industry: {client.industry} (Country: {client.country})",
        (
            f"7 Circuit Breakers: {cb_status['active_breakers_count']}/7 active "
            f"(overall={cb_status['overall_status']})"
        ),
        "Tracked Processes:",
    ]
    for proc in processes:
        lt = (proc.last_analysis or {}).get("vsm_summary", {}).get("lead_time_min", "n/a")
        ctx_parts.append(
            f"- {proc.name} [{proc.status}]: {proc.volume_per_month}/mo, "
            f"err={proc.error_rate_pct}%, LT={lt}m"
        )
    if rag_hits:
        ctx_parts.append("Discovery RAG Evidence:")
        for hit in rag_hits:
            ctx_parts.append(
                f"- [{hit['filename']} {hit['citation']}]: {hit['content'][:220]}"
            )
    if payload.context_snippets:
        ctx_parts.append("Additional Tool Context:")
        for snippet in payload.context_snippets[:10]:
            ctx_parts.append(f"- {snippet[:400]}")

    full_prompt = f"User Question: {payload.query}\n\nGrounded Context:\n" + "\n".join(ctx_parts)
    sys_msg = (
        "You are Nexus Command's Senior Lean Six Sigma & AI Automation Consultant. "
        "Cite exact process metrics and discovery quotes from the Grounded Context. "
        "NEVER invent financial figures, NEVER emit markdown images (![]()), and preserve "
        "all anonymized placeholders like [PERSON_1] or [CLIENT_TERM_1] verbatim."
    )
    res = await safe_gemini.generate_text(
        db,
        GeminiGenerationRequest(
            prompt=full_prompt,
            system_instruction=sys_msg,
            operation="wf_d1_agent_chat",
            client_blocklist=dedup_blocklist,
            rehydrate_response=payload.rehydrate_response,
            persist_vault=True,
            scope_type="wf_d1_agent_chat",
            user_id=principal.user_id,
        ),
    )
    await db.commit()
    return AgentChatResponse(
        output=res.rehydrated_response if payload.rehydrate_response else res.raw_response,
        redacted_output=res.raw_response,
        audit_log_id=res.audit_log_id,
        privacy_mode=res.privacy_mode,
        model=res.model,
        egress_guard_passed=res.egress_guard_passed,
        pii_redacted_counts=dict(res.redacted_entity_counts),
        session_id=payload.session_id,
    )


@router.get("/mode", response_model=PrivacyModeResponse)
async def get_runtime_privacy_mode(
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PrivacyModeResponse:
    """Inspect active runtime privacy mode (hybrid_pii_redacted vs local_only Air-Gap)."""
    detail = (
        "100% Local Air-Gap active: zero bytes leave this machine; all deterministic engines run."
        if settings.privacy_mode == "local_only"
        else "Hybrid PII-Redacted active: 4-Layer PII Firewall + EgressGuard shield all LLM calls."
    )
    return PrivacyModeResponse(
        privacy_mode=settings.privacy_mode,
        can_toggle=principal.role == "admin",
        detail=detail,
    )


@router.put("/mode", response_model=PrivacyModeResponse)
async def update_runtime_privacy_mode(
    payload: PrivacyModeUpdateRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("admin", allow_webhook=False))],
    settings: Annotated[Settings, Depends(get_settings)],
) -> PrivacyModeResponse:
    """Admin-only runtime switch between hybrid_pii_redacted and local_only (never unredacted)."""
    prev_mode = settings.privacy_mode
    settings.privacy_mode = payload.privacy_mode
    db.add(
        AuditEvent(
            entity_type="privacy_policy",
            entity_id="runtime",
            action="privacy_mode_changed",
            actor=principal.actor_name,
            payload={"from": prev_mode, "to": payload.privacy_mode},
        )
    )
    await db.commit()
    detail = (
        "Switched to 100% Local Air-Gap Mode: all outbound Gemini calls are now hard-blocked."
        if payload.privacy_mode == "local_only"
        else "Switched to Hybrid PII-Redacted Mode: 4-Layer PII Firewall + EgressGuard active."
    )
    return PrivacyModeResponse(
        privacy_mode=settings.privacy_mode,
        can_toggle=True,
        detail=detail,
    )
