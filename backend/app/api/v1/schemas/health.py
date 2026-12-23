from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


class DatabaseCheck(BaseModel):
    status: Literal["ok", "error"]
    latency_ms: int | None = None
    detail: str | None = None


class PgVectorCheck(BaseModel):
    status: Literal["ok", "error"]
    version: str | None = None


class PIIEngineCheck(BaseModel):
    status: Literal["ok", "degraded"]
    loaded_models: list[str]


class N8nCheck(BaseModel):
    status: Literal["ok", "degraded"]
    url: str


class GeminiCheck(BaseModel):
    api_key_configured: bool
    provider: str = "gemini"
    rag_embeddings: str = "local"
    default_model: str
    max_rpm: int
    available_rpm_tokens: int


class HealthChecks(BaseModel):
    database: DatabaseCheck
    pgvector: PgVectorCheck
    pii_engine: PIIEngineCheck
    n8n: N8nCheck
    gemini: GeminiCheck


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded", "error"]
    version: str
    privacy_mode: str
    checks: HealthChecks
