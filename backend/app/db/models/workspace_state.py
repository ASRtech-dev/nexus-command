from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, utc_now

JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class WorkspaceDocument(Base):
    """Server copy of one governance module store (programs, ADRs, risks...) for one company.

    The UI keeps its stores as ``[id, item]`` entry lists; this table makes them durable and shared
    across browsers. Immutable SOP 04 records never live here (they have their own tables).
    """

    __tablename__ = "workspace_documents"

    client_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("clients.id", ondelete="CASCADE"), primary_key=True
    )
    store_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    entries: Mapped[list] = mapped_column(JSON_TYPE, nullable=False, default=list)
    updated_by: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class ActivityReadReceipt(Base):
    """A user can acknowledge an event without mutating the shared audit trail."""

    __tablename__ = "activity_read_receipts"

    client_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("clients.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    event_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("audit_events.id", ondelete="CASCADE"), primary_key=True
    )
