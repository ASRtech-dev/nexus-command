"""Role-based review assignments for sealed reports (analyse, modify, validate, accept)."""

import sqlalchemy as sa

from alembic import op

revision = "0009_review_assignments"
down_revision = "0008_workspace_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "review_assignments",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "client_id", sa.Uuid(), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column(
            "report_id",
            sa.Uuid(),
            sa.ForeignKey("immutable_exec_reports.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "process_id",
            sa.Uuid(),
            sa.ForeignKey("business_processes.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "contact_id",
            sa.Uuid(),
            sa.ForeignKey("contacts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("round_id", sa.Uuid(), nullable=False),
        sa.Column("task_type", sa.String(16), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="draft"),
        sa.Column("delivery_detail", sa.Text(), nullable=False, server_default=""),
        sa.Column("decision", sa.String(24), nullable=True),
        sa.Column("decision_comment", sa.Text(), nullable=False, server_default=""),
        sa.Column("decided_by_name", sa.String(200), nullable=False, server_default=""),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cover_message", sa.Text(), nullable=False, server_default=""),
        sa.Column("cover_source", sa.String(24), nullable=False, server_default="template"),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("token_sha256", sa.String(64), nullable=True, unique=True),
        sa.Column("token_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("report_snapshot_hash", sa.String(64), nullable=False),
        sa.Column("created_by", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "task_type IN ('analyse','modify','validate','accept')", name="ck_review_task_type"
        ),
        sa.CheckConstraint(
            "decision IS NULL OR decision IN "
            "('approved','changes_requested','rejected','signed_off')",
            name="ck_review_decision",
        ),
    )
    op.create_index("ix_review_assignments_client_id", "review_assignments", ["client_id"])
    op.create_index("ix_review_assignments_report_id", "review_assignments", ["report_id"])
    op.create_index("ix_review_assignments_round_id", "review_assignments", ["round_id"])


def downgrade() -> None:
    op.drop_table("review_assignments")
