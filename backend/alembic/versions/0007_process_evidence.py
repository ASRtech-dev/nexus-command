"""Link discovery evidence to company processes."""

import sqlalchemy as sa

from alembic import op

revision = "0007_process_evidence"
down_revision = "0006_company_sessions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "process_evidence",
        sa.Column(
            "process_id",
            sa.Uuid(),
            sa.ForeignKey("business_processes.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "document_id",
            sa.Uuid(),
            sa.ForeignKey("discovery_documents.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "client_id", sa.Uuid(), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("promotion", sa.Boolean(), nullable=True),
        sa.Column("linked_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("document_id", "promotion", name="uq_process_evidence_promotion"),
    )
    op.create_index("ix_process_evidence_client_id", "process_evidence", ["client_id"])


def downgrade() -> None:
    op.drop_table("process_evidence")
