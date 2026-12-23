"""Create sop_distributions table for WF-K1 controlled SOP rollout & CB-6 adoption tracking."""

import sqlalchemy as sa

from alembic import op

revision = "0013_sop_distributions"
down_revision = "0012_review_reminders"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "sop_distributions",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "client_id",
            sa.Uuid(),
            sa.ForeignKey("clients.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "process_id",
            sa.Uuid(),
            sa.ForeignKey("business_processes.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "contact_id",
            sa.Uuid(),
            sa.ForeignKey("contacts.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("sop_version", sa.Integer(), nullable=False),
        sa.Column("sop_document_number", sa.String(80), nullable=False),
        sa.Column("sop_sha256", sa.String(64), nullable=False),
        sa.Column("recipient_name", sa.String(200), nullable=False),
        sa.Column("recipient_email", sa.String(320), nullable=False),
        sa.Column("recipient_role", sa.String(150), server_default="", nullable=False),
        sa.Column("status", sa.String(24), server_default="dispatched", nullable=False),
        sa.Column("delivery_detail", sa.Text(), server_default="", nullable=False),
        sa.Column("token_sha256", sa.String(64), nullable=True),
        sa.Column("token_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("acknowledged_by_name", sa.String(200), server_default="", nullable=False),
        sa.Column("acknowledgment_note", sa.Text(), server_default="", nullable=False),
        sa.Column("dispatched_by", sa.String(200), nullable=False),
        sa.UniqueConstraint("token_sha256", name="uq_sop_distributions_token_sha256"),
    )
    op.create_index("ix_sop_distributions_client_id", "sop_distributions", ["client_id"])
    op.create_index("ix_sop_distributions_process_id", "sop_distributions", ["process_id"])


def downgrade() -> None:
    op.drop_index("ix_sop_distributions_process_id", table_name="sop_distributions")
    op.drop_index("ix_sop_distributions_client_id", table_name="sop_distributions")
    op.drop_table("sop_distributions")
