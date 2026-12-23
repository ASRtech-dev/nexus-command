"""Add server-side release_gates table for PostgreSQL Go/No-Go enforcement (A12).

Revision ID: 0005_release_gates_server_side
Revises: 0004_redteam_hardening
Create Date: 2026-12-03
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005_release_gates_server_side"
down_revision: str | None = "0004_redteam_hardening"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "release_gates",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "client_id",
            sa.Uuid(),
            sa.ForeignKey("clients.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "process_id",
            sa.Uuid(),
            sa.ForeignKey("business_processes.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("version", sa.String(length=40), nullable=False, server_default="v1.0.0"),
        sa.Column("is_mandatory", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="planning"),
        sa.Column(
            "go_no_go_result",
            sa.String(length=16),
            nullable=False,
            server_default="NO_GO",
        ),
        sa.Column(
            "criteria_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("updated_by", sa.String(length=120), nullable=False, server_default="system"),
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
        sa.CheckConstraint(
            "status IN ('planning', 'in_progress', 'ready', 'released', 'cancelled')",
            name="ck_release_gates_status",
        ),
        sa.CheckConstraint(
            "go_no_go_result IN ('GO', 'NO_GO', 'CONDITIONAL')",
            name="ck_release_gates_result",
        ),
    )
    op.create_index("ix_release_gates_client_id", "release_gates", ["client_id"])
    op.create_index("ix_release_gates_process_id", "release_gates", ["process_id"])


def downgrade() -> None:
    op.drop_index("ix_release_gates_process_id", table_name="release_gates")
    op.drop_index("ix_release_gates_client_id", table_name="release_gates")
    op.drop_table("release_gates")
