"""Persist governance module stores per company on the server."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0008_workspace_documents"
down_revision = "0007_process_evidence"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workspace_documents",
        sa.Column(
            "client_id",
            sa.Uuid(),
            sa.ForeignKey("clients.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("store_key", sa.String(64), primary_key=True),
        sa.Column(
            "entries",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False,
        ),
        sa.Column("updated_by", sa.String(255), nullable=False, server_default=""),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("workspace_documents")
