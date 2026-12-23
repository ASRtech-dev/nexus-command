"""Durable As-Is -> To-Be lineage column and To-Be graph revision counter."""

import sqlalchemy as sa

from alembic import op

revision = "0010_process_lineage_revision"
down_revision = "0009_review_assignments"
branch_labels = None
depends_on = None

_UUID_RE = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"


def upgrade() -> None:
    op.add_column(
        "business_processes",
        sa.Column(
            "source_process_id",
            sa.Uuid(),
            sa.ForeignKey(
                "business_processes.id",
                name="fk_business_processes_source_process_id",
                ondelete="SET NULL",
            ),
            nullable=True,
        ),
    )
    op.create_index(
        "ix_business_processes_source_process_id",
        "business_processes",
        ["source_process_id"],
    )
    op.add_column(
        "business_processes",
        sa.Column("graph_revision", sa.Integer(), nullable=False, server_default="1"),
    )

    if op.get_bind().dialect.name != "postgresql":
        return

    # 1) Backfill from the (fragile) last_analysis.lineage snapshot when it is still present.
    op.execute(
        sa.text(
            """
            UPDATE business_processes AS bp
            SET source_process_id = (bp.last_analysis -> 'lineage' ->> 'source_process_id')::uuid
            WHERE bp.source_process_id IS NULL
              AND (bp.last_analysis -> 'lineage' ->> 'source_process_id') ~ :uuid_re
              AND EXISTS (
                  SELECT 1 FROM business_processes src
                  WHERE src.id = (bp.last_analysis -> 'lineage' ->> 'source_process_id')::uuid
                    AND src.id <> bp.id
              )
            """
        ).bindparams(uuid_re=_UUID_RE)
    )
    # 2) Fallback: append-only audit trail of the optimizer / co-design apply (read-only use).
    op.execute(
        sa.text(
            """
            UPDATE business_processes AS bp
            SET source_process_id = sub.src_id
            FROM (
                SELECT DISTINCT ON (ae.entity_id)
                       ae.entity_id,
                       (ae.payload ->> 'source_process_id')::uuid AS src_id
                FROM audit_events ae
                WHERE ae.entity_type = 'business_process'
                  AND ae.action IN ('optimized_from_as_is', 'applied_co_design_patch')
                  AND (ae.payload ->> 'source_process_id') ~ :uuid_re
                ORDER BY ae.entity_id, ae.created_at ASC
            ) AS sub
            WHERE bp.source_process_id IS NULL
              AND bp.id::text = sub.entity_id
              AND sub.src_id <> bp.id
              AND EXISTS (SELECT 1 FROM business_processes src WHERE src.id = sub.src_id)
            """
        ).bindparams(uuid_re=_UUID_RE)
    )


def downgrade() -> None:
    op.drop_column("business_processes", "graph_revision")
    op.drop_index("ix_business_processes_source_process_id", table_name="business_processes")
    op.drop_constraint(
        "fk_business_processes_source_process_id", "business_processes", type_="foreignkey"
    )
    op.drop_column("business_processes", "source_process_id")
