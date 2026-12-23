from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, LargeBinary, SmallInteger, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, UUIDPrimaryKeyMixin

JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class PIIVaultSession(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "pii_vault_sessions"

    workspace_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True, nullable=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    scope_type: Mapped[str] = mapped_column(String(64), default="adhoc", nullable=False)
    scope_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), nullable=True)
    encrypted_mapping: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    entity_counts: Mapped[dict[str, int]] = mapped_column(JSON_TYPE, default=dict, nullable=False)
    key_version: Mapped[int] = mapped_column(SmallInteger, default=1, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), index=True, nullable=False
    )
