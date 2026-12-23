from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, UUIDPrimaryKeyMixin

REVIEW_TASKS = ("analyse", "modify", "validate", "accept")
TASK_SEQUENCE = {"analyse": 1, "modify": 2, "validate": 3, "accept": 4}
TASK_DECISIONS = {
    "analyse": ("approved", "changes_requested"),
    "modify": ("approved", "changes_requested"),
    "validate": ("approved", "changes_requested", "rejected"),
    "accept": ("signed_off", "rejected"),
}


class ReviewAssignment(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """One person's task (analyse, modify, validate, accept) on one sealed report.

    Decisions are always recorded by the assignee through a signed single-use link (HITL);
    n8n only delivers the email and reports delivery status.
    """

    __tablename__ = "review_assignments"

    client_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("clients.id", ondelete="CASCADE"), index=True, nullable=False
    )
    report_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("immutable_exec_reports.id", ondelete="RESTRICT"), index=True, nullable=False
    )
    process_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("business_processes.id", ondelete="SET NULL"), nullable=True
    )
    contact_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("contacts.id", ondelete="CASCADE"), nullable=False
    )
    round_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), index=True, nullable=False)
    task_type: Mapped[str] = mapped_column(String(16), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="draft", nullable=False)
    delivery_detail: Mapped[str] = mapped_column(Text, default="", nullable=False)
    decision: Mapped[str | None] = mapped_column(String(24), nullable=True)
    decision_comment: Mapped[str] = mapped_column(Text, default="", nullable=False)
    decided_by_name: Mapped[str] = mapped_column(String(200), default="", nullable=False)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cover_message: Mapped[str] = mapped_column(Text, default="", nullable=False)
    cover_source: Mapped[str] = mapped_column(String(24), default="template", nullable=False)
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    token_sha256: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    token_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    reminder_token_sha256: Mapped[str | None] = mapped_column(
        String(64), unique=True, nullable=True
    )
    reminder_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    reminder_attempted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    reminder_delivered_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    report_snapshot_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_by: Mapped[str] = mapped_column(String(200), nullable=False)
