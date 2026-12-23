"""Add company access grants and scope metadata for audit records."""

import sqlalchemy as sa

from alembic import op

revision = "0006_company_sessions"
down_revision = "0005_release_gates_server_side"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "company_access",
        sa.Column(
            "user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column(
            "client_id",
            sa.Uuid(),
            sa.ForeignKey("clients.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    for table in ("audit_events", "llm_egress_audit_logs", "pii_vault_sessions"):
        op.add_column(table, sa.Column("workspace_id", sa.Uuid(), nullable=True))
        op.create_index(f"ix_{table}_workspace_id", table, ["workspace_id"])


def downgrade() -> None:
    for table in ("pii_vault_sessions", "llm_egress_audit_logs", "audit_events"):
        op.drop_index(f"ix_{table}_workspace_id", table_name=table)
        op.drop_column(table, "workspace_id")
    op.drop_table("company_access")
