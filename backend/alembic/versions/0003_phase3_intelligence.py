"""Phase 3: Multimodal discovery documents, pgvector RAG chunks, 17-methodology runs, and n8n telemetry.

Revision ID: 0003_phase3_intelligence
Revises: 0002_phase2_crm_immutable
Create Date: 2026-11-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from pgvector.sqlalchemy import Vector
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0003_phase3_intelligence"
down_revision: str | None = "0002_phase2_crm_immutable"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "discovery_documents",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("program_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("programs.id", ondelete="SET NULL"), nullable=True),
        sa.Column("source_type", sa.String(length=32), nullable=False, server_default="text"),
        sa.Column("filename", sa.String(length=260), nullable=False),
        sa.Column("sha256_hash", sa.String(length=64), nullable=False),
        sa.Column("privacy_mode", sa.String(length=32), nullable=False, server_default="hybrid_pii_redacted"),
        sa.Column("transcript_raw", sa.Text(), nullable=False, server_default=""),
        sa.Column("transcript_redacted", sa.Text(), nullable=False, server_default=""),
        sa.Column("pii_entity_counts", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("extracted_profile", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="completed"),
        sa.Column("created_by", sa.String(length=200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_discovery_documents_client_id", "discovery_documents", ["client_id"])
    op.create_index("ix_discovery_documents_sha256", "discovery_documents", ["sha256_hash"])
    op.create_index("ix_discovery_documents_created_at", "discovery_documents", ["created_at"])

    op.create_table(
        "knowledge_chunks",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("discovery_documents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("chunk_index", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("citation", sa.String(length=120), nullable=False, server_default=""),
        sa.Column("embedding", Vector(256), nullable=False),
        sa.Column("chunk_metadata", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_knowledge_chunks_document_id", "knowledge_chunks", ["document_id"])
    op.create_index("ix_knowledge_chunks_client_id", "knowledge_chunks", ["client_id"])
    op.execute(
        """
        CREATE INDEX ix_knowledge_chunks_embedding_hnsw
        ON knowledge_chunks
        USING hnsw (embedding vector_cosine_ops);
        """
    )

    op.create_table(
        "process_analysis_runs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("process_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("business_processes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("opi_p_score", sa.Float(), nullable=False),
        sa.Column("opi_p_status", sa.String(length=32), nullable=False),
        sa.Column("methodologies_executed", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("methodology_results", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("automation_recommendations", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("total_annual_savings", sa.Float(), nullable=False, server_default="0.0"),
        sa.Column("total_monthly_hours_saved", sa.Float(), nullable=False, server_default="0.0"),
        sa.Column("created_by", sa.String(length=200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_process_analysis_runs_process_id", "process_analysis_runs", ["process_id"])
    op.create_index("ix_process_analysis_runs_client_id", "process_analysis_runs", ["client_id"])
    op.create_index("ix_process_analysis_runs_created_at", "process_analysis_runs", ["created_at"])

    op.create_table(
        "telemetry_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="SET NULL"), nullable=True),
        sa.Column("workflow_id", sa.String(length=120), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False, server_default="n8n"),
        sa.Column("event_type", sa.String(length=48), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="ok"),
        sa.Column("latency_ms", sa.Float(), nullable=True),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_telemetry_events_client_id", "telemetry_events", ["client_id"])
    op.create_index("ix_telemetry_events_workflow_id", "telemetry_events", ["workflow_id"])
    op.create_index("ix_telemetry_events_event_type", "telemetry_events", ["event_type"])
    op.create_index("ix_telemetry_events_created_at", "telemetry_events", ["created_at"])


def downgrade() -> None:
    op.drop_table("telemetry_events")
    op.drop_table("process_analysis_runs")
    op.execute("DROP INDEX IF EXISTS ix_knowledge_chunks_embedding_hnsw;")
    op.drop_table("knowledge_chunks")
    op.drop_table("discovery_documents")
