"""Phase 2: Consulting CRM entities (clients, contacts, programs, business_processes) and PostgreSQL append-only immutable reports & audit events.

Revision ID: 0002_phase2_crm_immutable
Revises: 0001_phase1_foundation
Create Date: 2026-11-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0002_phase2_crm_immutable"
down_revision: str | None = "0001_phase1_foundation"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "clients",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("industry", sa.String(length=120), nullable=False, server_default="General SME"),
        sa.Column("company_size", sa.String(length=64), nullable=False, server_default="10-50"),
        sa.Column("country", sa.String(length=64), nullable=False, server_default="ES"),
        sa.Column("lifecycle_stage", sa.String(length=32), nullable=False, server_default="discovery"),
        sa.Column("hourly_rate_baseline", sa.Float(), nullable=False, server_default="35.0"),
        sa.Column("monthly_retainer", sa.Float(), nullable=False, server_default="0.0"),
        sa.Column("tech_stack", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("pii_blocklist", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.CheckConstraint(
            "lifecycle_stage IN ('lead', 'discovery', 'proposal', 'active', 'retainer', 'churned')",
            name="ck_clients_lifecycle_stage",
        ),
    )
    op.create_index("ix_clients_name", "clients", ["name"])

    op.create_table(
        "contacts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("full_name", sa.String(length=200), nullable=False),
        sa.Column("title", sa.String(length=150), nullable=False, server_default=""),
        sa.Column("stakeholder_role", sa.String(length=32), nullable=False, server_default="champion"),
        sa.Column("email", sa.String(length=320), nullable=False, server_default=""),
        sa.Column("phone", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.CheckConstraint(
            "stakeholder_role IN ('sponsor', 'champion', 'technical_owner', 'end_user', 'blocker')",
            name="ck_contacts_stakeholder_role",
        ),
    )
    op.create_index("ix_contacts_client_id", "contacts", ["client_id"])

    op.create_table(
        "programs",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(length=220), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("start_date", sa.String(length=16), nullable=False),
        sa.Column("end_date", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.CheckConstraint(
            "status IN ('planned', 'active', 'pending_launch', 'completed', 'on_hold')",
            name="ck_programs_status",
        ),
    )
    op.create_index("ix_programs_client_id", "programs", ["client_id"])

    op.create_table(
        "business_processes",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("program_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("programs.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(length=220), nullable=False),
        sa.Column("department", sa.String(length=120), nullable=False, server_default="Operations"),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="as_is"),
        sa.Column("volume_per_month", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("avg_process_time_min", sa.Float(), nullable=False, server_default="15.0"),
        sa.Column("avg_wait_time_min", sa.Float(), nullable=False, server_default="60.0"),
        sa.Column("error_rate_pct", sa.Float(), nullable=False, server_default="5.0"),
        sa.Column("hourly_rate", sa.Float(), nullable=False, server_default="35.0"),
        sa.Column("automation_tier", sa.String(length=48), nullable=False, server_default="unclassified"),
        sa.Column("graph_nodes", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("graph_edges", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("last_analysis", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
        sa.CheckConstraint(
            "status IN ('as_is', 'analyzing', 'to_be_designed', 'automated')",
            name="ck_business_processes_status",
        ),
    )
    op.create_index("ix_business_processes_client_id", "business_processes", ["client_id"])
    op.create_index("ix_business_processes_program_id", "business_processes", ["program_id"])

    op.create_table(
        "immutable_exec_reports",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("client_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("clients.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("program_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("programs.id", ondelete="SET NULL"), nullable=True),
        sa.Column("title", sa.String(length=240), nullable=False),
        sa.Column("report_type", sa.String(length=64), nullable=False, server_default="program_status"),
        sa.Column("content_markdown", sa.Text(), nullable=False),
        sa.Column("opi_snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("snapshot_hash", sa.String(length=64), nullable=False),
        sa.Column("previous_report_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("immutable_exec_reports.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("adjustment_reason", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(length=200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_immutable_exec_reports_client_id", "immutable_exec_reports", ["client_id"])
    op.create_index("ix_immutable_exec_reports_program_id", "immutable_exec_reports", ["program_id"])
    op.create_index("ix_immutable_exec_reports_snapshot_hash", "immutable_exec_reports", ["snapshot_hash"])
    op.create_index("ix_immutable_exec_reports_created_at", "immutable_exec_reports", ["created_at"])

    op.create_table(
        "audit_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("entity_type", sa.String(length=64), nullable=False),
        sa.Column("entity_id", sa.String(length=64), nullable=False),
        sa.Column("action", sa.String(length=64), nullable=False),
        sa.Column("actor", sa.String(length=200), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("NOW()")),
    )
    op.create_index("ix_audit_events_entity", "audit_events", ["entity_type", "entity_id"])
    op.create_index("ix_audit_events_created_at", "audit_events", ["created_at"])

    # SOP 04: True PostgreSQL DB-level Append-Only Immutability Enforcement
    op.execute(
        """
        CREATE OR REPLACE FUNCTION enforce_append_only_table()
        RETURNS TRIGGER AS $$
        BEGIN
            RAISE EXCEPTION '[IMMUTABILITY VIOLATION] Table % is strictly append-only; % is prohibited (SOP 04).',
                TG_TABLE_NAME, TG_OP;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_immutable_exec_reports_append_only
        BEFORE UPDATE OR DELETE ON immutable_exec_reports
        FOR EACH ROW EXECUTE FUNCTION enforce_append_only_table();
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_audit_events_append_only
        BEFORE UPDATE OR DELETE ON audit_events
        FOR EACH ROW EXECUTE FUNCTION enforce_append_only_table();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_audit_events_append_only ON audit_events;")
    op.execute("DROP TRIGGER IF EXISTS trg_immutable_exec_reports_append_only ON immutable_exec_reports;")
    op.execute("DROP FUNCTION IF EXISTS enforce_append_only_table();")
    op.drop_table("audit_events")
    op.drop_table("immutable_exec_reports")
    op.drop_table("business_processes")
    op.drop_table("programs")
    op.drop_table("contacts")
    op.drop_table("clients")
