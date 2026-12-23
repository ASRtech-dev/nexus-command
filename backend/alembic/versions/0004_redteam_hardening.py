"""Red-Team Hardening: TRUNCATE triggers, append-only llm_egress_audit_logs,
ON DELETE RESTRICT on immutable_exec_reports.program_id, and UNIQUE discovery deduplication.

Revision ID: 0004_redteam_hardening
Revises: 0003_phase3_intelligence
Create Date: 2026-12-03
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0004_redteam_hardening"
down_revision: str | None = "0003_phase3_intelligence"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 1. Statement-level TRUNCATE prohibition on SOP 04 immutable tables
    op.execute(
        """
        CREATE TRIGGER trg_immutable_exec_reports_no_truncate
        BEFORE TRUNCATE ON immutable_exec_reports
        FOR EACH STATEMENT EXECUTE FUNCTION enforce_append_only_table();
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_audit_events_no_truncate
        BEFORE TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION enforce_append_only_table();
        """
    )

    # 2. Drop SET NULL FKs on llm_egress_audit_logs so deleting users/vaults never conflicts
    #    with strict append-only immutability on LLM egress audit records
    op.execute(
        """
        DO $$
        DECLARE
            fk RECORD;
        BEGIN
            FOR fk IN
                SELECT conname
                FROM pg_constraint
                WHERE conrelid = 'llm_egress_audit_logs'::regclass AND contype = 'f'
            LOOP
                EXECUTE format('ALTER TABLE llm_egress_audit_logs DROP CONSTRAINT IF EXISTS %I', fk.conname);
            END LOOP;
        END $$;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_llm_egress_audit_logs_append_only
        BEFORE UPDATE OR DELETE ON llm_egress_audit_logs
        FOR EACH ROW EXECUTE FUNCTION enforce_append_only_table();
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_llm_egress_audit_logs_no_truncate
        BEFORE TRUNCATE ON llm_egress_audit_logs
        FOR EACH STATEMENT EXECUTE FUNCTION enforce_append_only_table();
        """
    )

    # 3. Enforce ON DELETE RESTRICT on immutable_exec_reports.program_id (SOP 04 retention)
    op.execute(
        """
        DO $$
        DECLARE
            fk_name TEXT;
        BEGIN
            SELECT conname INTO fk_name
            FROM pg_constraint
            WHERE conrelid = 'immutable_exec_reports'::regclass
              AND contype = 'f'
              AND confrelid = 'programs'::regclass
            LIMIT 1;
            IF fk_name IS NOT NULL THEN
                EXECUTE format('ALTER TABLE immutable_exec_reports DROP CONSTRAINT %I', fk_name);
            END IF;
        END $$;
        """
    )
    op.create_foreign_key(
        "fk_immutable_exec_reports_program_id_restrict",
        "immutable_exec_reports",
        "programs",
        ["program_id"],
        ["id"],
        ondelete="RESTRICT",
    )

    # 4. Prevent concurrent upload duplicates on discovery_documents (client_id, sha256_hash)
    op.create_unique_constraint(
        "uq_discovery_documents_client_sha256",
        "discovery_documents",
        ["client_id", "sha256_hash"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_discovery_documents_client_sha256", "discovery_documents", type_="unique"
    )
    op.drop_constraint(
        "fk_immutable_exec_reports_program_id_restrict",
        "immutable_exec_reports",
        type_="foreignkey",
    )
    op.create_foreign_key(
        "immutable_exec_reports_program_id_fkey",
        "immutable_exec_reports",
        "programs",
        ["program_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.execute("DROP TRIGGER IF EXISTS trg_llm_egress_audit_logs_no_truncate ON llm_egress_audit_logs;")
    op.execute("DROP TRIGGER IF EXISTS trg_llm_egress_audit_logs_append_only ON llm_egress_audit_logs;")
    op.execute("DROP TRIGGER IF EXISTS trg_audit_events_no_truncate ON audit_events;")
    op.execute(
        "DROP TRIGGER IF EXISTS trg_immutable_exec_reports_no_truncate ON immutable_exec_reports;"
    )
