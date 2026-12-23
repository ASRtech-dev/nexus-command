from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    Uuid,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, TimestampMixin, UUIDPrimaryKeyMixin

JSON_TYPE = JSON().with_variant(JSONB(), "postgresql")


class Client(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Top-level Consulting CRM Account (SME / PyME client)."""

    __tablename__ = "clients"
    __table_args__ = (
        CheckConstraint(
            "lifecycle_stage IN ('lead', 'discovery', 'proposal', 'active', 'retainer', 'churned')",
            name="ck_clients_lifecycle_stage",
        ),
    )

    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    industry: Mapped[str] = mapped_column(String(120), default="General SME", nullable=False)
    company_size: Mapped[str] = mapped_column(String(64), default="10-50", nullable=False)
    country: Mapped[str] = mapped_column(String(64), default="ES", nullable=False)
    lifecycle_stage: Mapped[str] = mapped_column(String(32), default="discovery", nullable=False)
    hourly_rate_baseline: Mapped[float] = mapped_column(Float, default=35.0, nullable=False)
    monthly_retainer: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    tech_stack: Mapped[list[str]] = mapped_column(JSON_TYPE, default=list, nullable=False)
    pii_blocklist: Mapped[list[str]] = mapped_column(JSON_TYPE, default=list, nullable=False)
    notes: Mapped[str] = mapped_column(Text, default="", nullable=False)

    contacts: Mapped[list[Contact]] = relationship(
        back_populates="client", cascade="all, delete-orphan"
    )
    programs: Mapped[list[Program]] = relationship(
        back_populates="client", cascade="all, delete-orphan"
    )
    processes: Mapped[list[BusinessProcess]] = relationship(
        back_populates="client", cascade="all, delete-orphan"
    )


class Contact(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Structured CRM stakeholder contact attached to a Client."""

    __tablename__ = "contacts"
    __table_args__ = (
        CheckConstraint(
            "stakeholder_role IN ('sponsor', 'champion', 'technical_owner', 'end_user', 'blocker')",
            name="ck_contacts_stakeholder_role",
        ),
    )

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    full_name: Mapped[str] = mapped_column(String(200), nullable=False)
    title: Mapped[str] = mapped_column(String(150), default="", nullable=False)
    stakeholder_role: Mapped[str] = mapped_column(String(32), default="champion", nullable=False)
    email: Mapped[str] = mapped_column(String(320), default="", nullable=False)
    phone: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    notes: Mapped[str] = mapped_column(Text, default="", nullable=False)

    client: Mapped[Client] = relationship(back_populates="contacts")


class Program(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Consulting transformation program scoped under a Client."""

    __tablename__ = "programs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('planned', 'active', 'pending_launch', 'completed', 'on_hold')",
            name="ck_programs_status",
        ),
    )

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(220), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    start_date: Mapped[str] = mapped_column(String(16), nullable=False)
    end_date: Mapped[str] = mapped_column(String(16), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="active", nullable=False)

    client: Mapped[Client] = relationship(back_populates="programs")


class BusinessProcess(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """As-Is / To-Be Business Process with embedded graph JSONB for NetworkX + ReactFlow."""

    __tablename__ = "business_processes"
    __table_args__ = (
        CheckConstraint(
            "status IN ('as_is', 'analyzing', 'to_be_designed', 'automated')",
            name="ck_business_processes_status",
        ),
    )

    client_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("clients.id", ondelete="CASCADE"),
        index=True,
        nullable=False,
    )
    program_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("programs.id", ondelete="SET NULL"),
        index=True,
        nullable=True,
    )
    name: Mapped[str] = mapped_column(String(220), nullable=False)
    department: Mapped[str] = mapped_column(String(120), default="Operations", nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="as_is", nullable=False)
    volume_per_month: Mapped[int] = mapped_column(Integer, default=100, nullable=False)
    avg_process_time_min: Mapped[float] = mapped_column(Float, default=15.0, nullable=False)
    avg_wait_time_min: Mapped[float] = mapped_column(Float, default=60.0, nullable=False)
    error_rate_pct: Mapped[float] = mapped_column(Float, default=5.0, nullable=False)
    hourly_rate: Mapped[float] = mapped_column(Float, default=35.0, nullable=False)
    automation_tier: Mapped[str] = mapped_column(String(48), default="unclassified", nullable=False)
    graph_nodes: Mapped[list[dict]] = mapped_column(JSON_TYPE, default=list, nullable=False)
    graph_edges: Mapped[list[dict]] = mapped_column(JSON_TYPE, default=list, nullable=False)
    last_analysis: Mapped[dict | None] = mapped_column(JSON_TYPE, nullable=True)
    analysis_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Durable As-Is -> To-Be lineage (survives last_analysis overwrites) and optimistic lock
    source_process_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("business_processes.id", ondelete="SET NULL"),
        index=True,
        nullable=True,
    )
    graph_revision: Mapped[int] = mapped_column(
        Integer, default=1, server_default="1", nullable=False
    )

    client: Mapped[Client] = relationship(back_populates="processes")
