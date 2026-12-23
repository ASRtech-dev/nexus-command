from __future__ import annotations

import json
import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, field_validator

MAX_OPI_SNAPSHOT_BYTES = 64 * 1024


def ensure_snapshot_size(value: dict[str, Any] | None) -> dict[str, Any] | None:
    """Reject oversized sealed snapshots (serialized UTF-8 JSON above 64 KB)."""
    if value is None:
        return value
    try:
        serialized = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
        size = len(serialized.encode("utf-8"))
    except (TypeError, ValueError) as exc:
        raise ValueError("opi_snapshot must be JSON-serializable.") from exc
    if size > MAX_OPI_SNAPSHOT_BYTES:
        raise ValueError(
            f"opi_snapshot is {size} bytes; the maximum is {MAX_OPI_SNAPSHOT_BYTES} bytes."
        )
    return value


class SealedReportCreate(BaseModel):
    client_id: uuid.UUID
    program_id: uuid.UUID | None = None
    title: str = Field(..., min_length=3, max_length=240)
    report_type: str = Field(
        default="program_status",
        max_length=64,
        pattern=r"^[a-z0-9_-]{2,64}$",
    )
    content_markdown: str = Field(..., min_length=1, max_length=250_000)
    opi_snapshot: dict[str, Any] = Field(default_factory=dict)

    _snapshot_size = field_validator("opi_snapshot")(ensure_snapshot_size)


class CompensationReportCreate(BaseModel):
    title: str | None = Field(default=None, min_length=3, max_length=240)
    content_markdown: str = Field(..., min_length=1, max_length=250_000)
    opi_snapshot: dict[str, Any] | None = None
    adjustment_reason: str = Field(..., min_length=5, max_length=2000)

    _snapshot_size = field_validator("opi_snapshot")(ensure_snapshot_size)


class SealedReportResponse(BaseModel):
    id: uuid.UUID
    client_id: uuid.UUID
    program_id: uuid.UUID | None
    title: str
    report_type: str
    content_markdown: str
    opi_snapshot: dict[str, Any]
    snapshot_hash: str
    previous_report_id: uuid.UUID | None
    adjustment_reason: str | None
    created_by: str
    created_at: datetime
    report_type_label: str
    pdf_renderer_version: str


class DossierPreviewRequest(BaseModel):
    process_id: uuid.UUID


class DossierSealRequest(BaseModel):
    process_id: uuid.UUID
    confirm: bool = Field(
        ..., description="Must be true: explicit human confirmation before sealing (HITL)."
    )
    preview_digest: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{64}$",
        description="Digest returned by the preview; sealing fails with 409 if content changed.",
    )


class DossierPreviewResponse(BaseModel):
    client_id: uuid.UUID
    process_id: uuid.UUID
    title: str
    report_type: str
    report_type_label: str
    content_markdown: str
    opi_snapshot: dict[str, Any]
    preview_digest: str


class IntegrityVerificationResponse(BaseModel):
    report_id: uuid.UUID
    stored_hash: str
    recomputed_hash: str
    integrity_valid: bool
    tampering_detected: bool


class AuditEventResponse(BaseModel):
    id: uuid.UUID
    entity_type: str
    entity_id: str
    action: str
    actor: str
    payload: dict[str, Any]
    created_at: datetime
