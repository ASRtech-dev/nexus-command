from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, UUIDPrimaryKeyMixin


class SopDistribution(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One employee's controlled SOP distribution & read-acknowledgment record (WF-K1).

    Operational staff do not need a Nexus Command account: n8n WF-K1 emails the approved
    SOP PDF and a personal single-use link (/sop-ack/<token>). Acknowledgment is strictly
    human-recorded via that link and feeds Circuit Breaker CB-6 (Adoption).
    """

    __tablename__ = "sop_distributions"

    client_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("clients.id", ondelete="CASCADE"), index=True, nullable=False
    )
    process_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("business_processes.id", ondelete="CASCADE"), index=True, nullable=False
    )
    contact_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True
    )
    sop_version: Mapped[int] = mapped_column(Integer, nullable=False)
    sop_document_number: Mapped[str] = mapped_column(String(80), nullable=False)
    sop_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    recipient_name: Mapped[str] = mapped_column(String(200), nullable=False)
    recipient_email: Mapped[str] = mapped_column(String(320), nullable=False)
    recipient_role: Mapped[str] = mapped_column(String(150), default="", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="dispatched", nullable=False)
    delivery_detail: Mapped[str] = mapped_column(Text, default="", nullable=False)
    token_sha256: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    token_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    acknowledged_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    acknowledged_by_name: Mapped[str] = mapped_column(String(200), default="", nullable=False)
    acknowledgment_note: Mapped[str] = mapped_column(Text, default="", nullable=False)
    dispatched_by: Mapped[str] = mapped_column(String(200), nullable=False)
