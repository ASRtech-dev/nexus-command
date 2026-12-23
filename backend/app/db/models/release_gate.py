from __future__ import annotations

import uuid

from sqlalchemy import JSON, Boolean, CheckConstraint, ForeignKey, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, UUIDPrimaryKeyMixin

JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class ReleaseGate(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Server-side Go/No-Go Release Readiness Gate persisted in PostgreSQL (A12)."""

    __tablename__ = "release_gates"
    __table_args__ = (
        CheckConstraint(
            "status IN ('planning', 'in_progress', 'ready', 'released', 'cancelled')",
            name="ck_release_gates_status",
        ),
        CheckConstraint(
            "go_no_go_result IN ('GO', 'NO_GO', 'CONDITIONAL')",
            name="ck_release_gates_result",
        ),
    )

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    process_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("business_processes.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    version: Mapped[str] = mapped_column(String(40), default="v1.0.0", nullable=False)
    is_mandatory: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="planning", nullable=False)
    go_no_go_result: Mapped[str] = mapped_column(String(16), default="NO_GO", nullable=False)
    criteria_json: Mapped[list[dict]] = mapped_column(JSON_TYPE, default=list, nullable=False)
    updated_by: Mapped[str] = mapped_column(String(120), default="system", nullable=False)
