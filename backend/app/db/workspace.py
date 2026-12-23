"""Apply the authenticated company scope to ORM reads and writes for this request."""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import event, inspect, or_, select
from sqlalchemy.orm import ORMExecuteState, Session, with_loader_criteria

from app.db.models import (
    ActivityReadReceipt,
    AuditEvent,
    BusinessProcess,
    Client,
    Contact,
    DiscoveryDocument,
    ImmutableExecReport,
    KnowledgeChunk,
    LLMEgressAuditLog,
    PIIVaultSession,
    ProcessAnalysisRun,
    ProcessEvidence,
    Program,
    ReleaseGate,
    ReviewAssignment,
    TelemetryEvent,
    WorkspaceDocument,
)

COMPANY_MODELS = (
    ActivityReadReceipt,
    Contact,
    Program,
    BusinessProcess,
    DiscoveryDocument,
    KnowledgeChunk,
    ProcessAnalysisRun,
    ProcessEvidence,
    TelemetryEvent,
    ImmutableExecReport,
    ReleaseGate,
    WorkspaceDocument,
    ReviewAssignment,
)
WORKSPACE_MODELS = (AuditEvent, LLMEgressAuditLog, PIIVaultSession)
REFERENCES = {
    "program_id": Program,
    "process_id": BusinessProcess,
    "source_process_id": BusinessProcess,
    "document_id": DiscoveryDocument,
    "previous_report_id": ImmutableExecReport,
    "vault_session_id": PIIVaultSession,
}


@event.listens_for(Session, "do_orm_execute")
def scope_company_queries(state: ORMExecuteState) -> None:
    company = state.session.info.get("company_id")
    if company is None:
        return
    if not state.is_orm_statement:
        raise HTTPException(403, "This operation is unavailable in a company session.")
    if state.is_insert or state.is_update:
        raise HTTPException(403, "Use company-scoped records for this operation.")
    if not (state.is_select or state.is_delete):
        return
    criteria = [with_loader_criteria(Client, Client.id == company, include_aliases=True)]
    criteria.extend(
        with_loader_criteria(model, model.client_id == company, include_aliases=True)
        for model in COMPANY_MODELS
        if model is not TelemetryEvent
    )
    # Platform telemetry (n8n heartbeats, watchdog errors) has no company; every company
    # session must still see it, otherwise circuit breakers report a false blind flight.
    criteria.append(
        with_loader_criteria(
            TelemetryEvent,
            or_(TelemetryEvent.client_id == company, TelemetryEvent.client_id.is_(None)),
            include_aliases=True,
        )
    )
    criteria.extend(
        with_loader_criteria(model, model.workspace_id == company, include_aliases=True)
        for model in WORKSPACE_MODELS
    )
    state.statement = state.statement.options(*criteria)


@event.listens_for(Session, "before_flush")
def scope_company_writes(session: Session, _flush_context, _instances) -> None:
    company: UUID | None = session.info.get("company_id")
    if company is None:
        return
    for row in session.new.union(session.dirty).union(session.deleted):
        if isinstance(row, Client) and row.id != company:
            if row in session.new and session.info.get("company_owner"):
                continue
            raise HTTPException(403, "This company is outside the current session.")
        if isinstance(row, WORKSPACE_MODELS) and row in session.new:
            row.workspace_id = company
        if isinstance(row, COMPANY_MODELS) and row.client_id != company:
            raise HTTPException(403, "This record is outside the current company.")
        if isinstance(row, WORKSPACE_MODELS) and row.workspace_id != company:
            raise HTTPException(403, "This record is outside the current company.")
        if not isinstance(row, COMPANY_MODELS + WORKSPACE_MODELS) or row in session.deleted:
            continue
        row_state = inspect(row)
        for field, model in REFERENCES.items():
            ref = getattr(row, field, None)
            if ref is None:
                continue
            if row not in session.new and not row_state.attrs[field].history.has_changes():
                continue
            if any(isinstance(pending, model) and pending.id == ref for pending in session.new):
                continue
            if session.scalar(select(model.id).where(model.id == ref)) is None:
                raise HTTPException(403, "A linked record is outside the current company.")
