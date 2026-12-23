from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.privacy.types import EntityType, LanguageOption


class RedactRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=50_000)
    language: LanguageOption = "auto"
    client_blocklist: list[str] = Field(default_factory=list, max_length=200)
    persist_vault: bool = False
    vault_session_id: uuid.UUID | None = None


class RehydrateRequest(BaseModel):
    vault_session_id: uuid.UUID
    text: str = Field(..., min_length=1, max_length=100_000)


class RehydrateResponse(BaseModel):
    vault_session_id: uuid.UUID
    rehydrated_text: str


class DetectionItem(BaseModel):
    entity_type: EntityType
    placeholder: str
    source_layer: str
    start: int
    end: int


class RedactResponse(BaseModel):
    redacted_text: str
    vault_session_id: uuid.UUID | None
    entity_counts: dict[str, int]
    detections: list[DetectionItem]
    languages_used: list[str]
    egress_guard_passed: bool
    processing_ms: int


class TestGeminiRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=25_000)
    instruction: str = Field(
        default=(
            "Summarize the business process bottleneck and propose 2 concrete automation steps "
            "in 3 concise bullet points, keeping all bracketed placeholders intact."
        ),
        min_length=1,
        max_length=2_000,
    )
    language: LanguageOption = "auto"
    client_blocklist: list[str] = Field(default_factory=list, max_length=200)
    rehydrate_response: bool = True
    dry_run: bool = False


class UsageInfo(BaseModel):
    prompt_tokens: int | None
    completion_tokens: int | None
    total_tokens: int | None
    latency_ms: int


class TestGeminiResponse(BaseModel):
    privacy_mode: str
    model: str
    vault_session_id: uuid.UUID | None
    audit_log_id: uuid.UUID
    egress_guard_passed: bool
    redacted_entity_counts: dict[str, int]
    redacted_prompt_sent_to_gemini: str
    gemini_raw_response: str
    rehydrated_response: str
    usage: UsageInfo


class AuditLogItem(BaseModel):
    id: uuid.UUID
    request_id: str
    vault_session_id: uuid.UUID | None
    privacy_mode: str
    provider: str
    model: str
    operation: str
    status: str
    input_chars: int
    redacted_entity_counts: dict[str, int]
    prompt_tokens: int | None
    completion_tokens: int | None
    total_tokens: int | None
    latency_ms: int | None
    payload_sha256: str
    error_code: str | None
    created_at: datetime


class AgentChatRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=4_000)
    client_id: uuid.UUID
    session_id: str = Field(..., min_length=4, max_length=120)
    client_blocklist: list[str] = Field(default_factory=list, max_length=200)
    context_snippets: list[str] = Field(default_factory=list, max_length=20)
    rehydrate_response: bool = True


class AgentChatResponse(BaseModel):
    output: str
    redacted_output: str
    audit_log_id: uuid.UUID
    privacy_mode: str
    model: str
    egress_guard_passed: bool
    pii_redacted_counts: dict[str, int]
    session_id: str


class PrivacyModeUpdateRequest(BaseModel):
    privacy_mode: Literal["hybrid_pii_redacted", "local_only"]


class PrivacyModeResponse(BaseModel):
    privacy_mode: str
    can_toggle: bool
    detail: str
