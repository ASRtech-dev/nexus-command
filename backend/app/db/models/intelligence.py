from __future__ import annotations

import uuid
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, UUIDPrimaryKeyMixin, utc_now

EMBEDDING_DIM = 256
JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")
VECTOR_TYPE = JSON().with_variant(Vector(EMBEDDING_DIM), "postgresql")


class DiscoveryDocument(UUIDPrimaryKeyMixin, Base):
    """Ingested audio, PDF, DOCX, email, or chat discovery artifact per SME client."""

    __tablename__ = "discovery_documents"
    __table_args__ = (
        UniqueConstraint("client_id", "sha256_hash", name="uq_discovery_documents_client_sha256"),
    )

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    program_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("programs.id", ondelete="SET NULL"),
        index=True,
        nullable=True,
    )
    source_type: Mapped[str] = mapped_column(String(32), default="text", nullable=False)
    filename: Mapped[str] = mapped_column(String(260), nullable=False)
    sha256_hash: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    privacy_mode: Mapped[str] = mapped_column(
        String(32), default="hybrid_pii_redacted", nullable=False
    )
    transcript_raw: Mapped[str] = mapped_column(Text, default="", nullable=False)
    transcript_redacted: Mapped[str] = mapped_column(Text, default="", nullable=False)
    pii_entity_counts: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False)
    extracted_profile: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="completed", nullable=False)
    created_by: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, index=True, nullable=False
    )


class ProcessEvidence(Base):
    """A document can support several processes and originate at most one Discovery promotion."""

    __tablename__ = "process_evidence"
    __table_args__ = (
        UniqueConstraint("document_id", "promotion", name="uq_process_evidence_promotion"),
    )

    process_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("business_processes.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("discovery_documents.id", ondelete="CASCADE"), primary_key=True
    )
    client_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("clients.id", ondelete="CASCADE"), index=True, nullable=False
    )
    promotion: Mapped[bool | None] = mapped_column(Boolean, default=None)
    linked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class KnowledgeChunk(UUIDPrimaryKeyMixin, Base):
    """PII-redacted semantic RAG chunk indexed with pgvector HNSW per SME client."""

    __tablename__ = "knowledge_chunks"

    document_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("discovery_documents.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    chunk_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    citation: Mapped[str] = mapped_column(String(120), default="", nullable=False)
    embedding: Mapped[list[float]] = mapped_column(VECTOR_TYPE, nullable=False)
    chunk_metadata: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class ProcessAnalysisRun(UUIDPrimaryKeyMixin, Base):
    """Persisted deterministic 17-methodology Lean Six Sigma, OPI-P & ROI evaluation."""

    __tablename__ = "process_analysis_runs"

    process_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("business_processes.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    opi_p_score: Mapped[float] = mapped_column(Float, nullable=False)
    opi_p_status: Mapped[str] = mapped_column(String(32), nullable=False)
    methodologies_executed: Mapped[list[str]] = mapped_column(
        JSON_TYPE, default=list, nullable=False
    )
    methodology_results: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False)
    automation_recommendations: Mapped[dict] = mapped_column(
        JSON_TYPE, default=dict, nullable=False
    )
    total_annual_savings: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    total_monthly_hours_saved: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    created_by: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, index=True, nullable=False
    )


class TelemetryEvent(UUIDPrimaryKeyMixin, Base):
    """Live n8n & webhook execution telemetry feeding the 7 Circuit Breakers."""

    __tablename__ = "telemetry_events"

    client_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="SET NULL"),
        index=True,
        nullable=True,
    )
    workflow_id: Mapped[str] = mapped_column(String(120), index=True, nullable=False)
    source: Mapped[str] = mapped_column(String(32), default="n8n", nullable=False)
    event_type: Mapped[str] = mapped_column(String(48), index=True, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="ok", nullable=False)
    latency_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    payload: Mapped[dict] = mapped_column(JSON_TYPE, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, index=True, nullable=False
    )
