"""Per-user read receipts for company activity."""

import sqlalchemy as sa

from alembic import op

revision = "0011_process_activity"
down_revision = "0010_process_lineage_revision"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "business_processes", sa.Column("analysis_requested_at", sa.DateTime(timezone=True))
    )
    op.create_table(
        "activity_read_receipts",
        sa.Column(
            "client_id",
            sa.Uuid(),
            sa.ForeignKey("clients.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column(
            "event_id",
            sa.Uuid(),
            sa.ForeignKey("audit_events.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_index(
        "ix_audit_events_workspace_activity",
        "audit_events",
        ["workspace_id", "entity_type", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_audit_events_workspace_activity", table_name="audit_events")
    op.drop_table("activity_read_receipts")
    op.drop_column("business_processes", "analysis_requested_at")
