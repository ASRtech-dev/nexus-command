from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, CheckConstraint, DateTime, ForeignKey, Integer, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, UUIDPrimaryKeyMixin, utc_now

JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class LLMEgressAuditLog(UUIDPrimaryKeyMixin, Base):
    """Zero-PII audit log of every outbound LLM call or block event."""

    __tablename__ = "llm_egress_audit_logs"
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True, nullable=True)
    __table_args__ = (
        CheckConstraint(
            "status IN ('success', 'dry_run', 'blocked_pii_leak', 'blocked_local_only', "
            "'rate_limited', 'provider_error')",
            name="ck_llm_egress_audit_logs_status",
        ),
    )

    request_id: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    vault_session_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("pii_vault_sessions.id", ondelete="SET NULL"),
        nullable=True,
    )
    privacy_mode: Mapped[str] = mapped_column(String(32), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), default="gemini", nullable=False)
    model: Mapped[str] = mapped_column(String(100), nullable=False)
    operation: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    input_chars: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    redacted_entity_counts: Mapped[dict[str, int]] = mapped_column(
        JSON_TYPE, default=dict, nullable=False
    )
    prompt_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    completion_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    total_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    payload_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, index=True, nullable=False
    )
