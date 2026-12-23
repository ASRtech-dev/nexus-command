"""Persist WF-H1 reminder attempts and independent single-use links."""

import sqlalchemy as sa

from alembic import op

revision = "0012_review_reminders"
down_revision = "0011_process_activity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "review_assignments", sa.Column("reminder_token_sha256", sa.String(64), nullable=True)
    )
    op.create_unique_constraint(
        "uq_review_assignments_reminder_token", "review_assignments", ["reminder_token_sha256"]
    )
    for column in ("reminder_expires_at", "reminder_attempted_at", "reminder_delivered_at"):
        op.add_column(
            "review_assignments", sa.Column(column, sa.DateTime(timezone=True), nullable=True)
        )


def downgrade() -> None:
    op.drop_constraint(
        "uq_review_assignments_reminder_token", "review_assignments", type_="unique"
    )
    for column in (
        "reminder_token_sha256",
        "reminder_expires_at",
        "reminder_attempted_at",
        "reminder_delivered_at",
    ):
        op.drop_column("review_assignments", column)
