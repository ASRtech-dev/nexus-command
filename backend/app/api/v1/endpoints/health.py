from __future__ import annotations

import time
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_pii_engine, get_rate_limiter
from app.api.v1.schemas.health import (
    DatabaseCheck,
    GeminiCheck,
    HealthChecks,
    HealthResponse,
    N8nCheck,
    PgVectorCheck,
    PIIEngineCheck,
)
from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter
from app.privacy.engine import PIIAnonymizerEngine

router = APIRouter(tags=["health"])


async def _check_n8n_reachable(url: str) -> bool:
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(f"{url.rstrip('/')}/healthz")
            return resp.status_code == 200
    except Exception:
        return False


@router.get("/health", response_model=HealthResponse)
async def health_check(
    request: Request,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    pii_engine: Annotated[PIIAnonymizerEngine, Depends(get_pii_engine)],
    rate_limiter: Annotated[AsyncTokenBucketRateLimiter, Depends(get_rate_limiter)],
) -> HealthResponse:
    is_privileged = settings.app_env == "test" or bool(request.headers.get("Authorization"))
    # 1. Database + pgvector check
    db_check: DatabaseCheck
    pgvector_check: PgVectorCheck
    t0 = time.perf_counter()
    try:
        await db.execute(text("SELECT 1"))
        db_latency = int((time.perf_counter() - t0) * 1000)
        db_check = DatabaseCheck(status="ok", latency_ms=db_latency)

        try:
            ext_res = await db.execute(
                text("SELECT extversion FROM pg_extension WHERE extname = 'vector'")
            )
            version = ext_res.scalar_one_or_none()
            if version:
                pgvector_check = PgVectorCheck(status="ok", version=str(version))
            else:
                pgvector_check = PgVectorCheck(status="error", version=None)
        except Exception:
            pgvector_check = PgVectorCheck(status="error", version=None)
    except Exception as exc:
        db_check = DatabaseCheck(status="error", detail=type(exc).__name__)
        pgvector_check = PgVectorCheck(status="error", version=None)

    # 2. PII spaCy engine status
    loaded = pii_engine.loaded_models
    pii_check = PIIEngineCheck(
        status="ok" if len(loaded) >= 1 else "degraded",
        loaded_models=loaded,
    )

    # 3. Local n8n reachability (non-fatal degraded status; hide internal hostname publicly)
    n8n_ok = await _check_n8n_reachable(settings.n8n_internal_url)
    n8n_check = N8nCheck(
        status="ok" if n8n_ok else "degraded",
        url=settings.n8n_internal_url if is_privileged else "local-n8n",
    )

    # 4. Gemini readiness WITHOUT making an external call
    gemini_check = GeminiCheck(
        api_key_configured=settings.llm_configured,
        provider=settings.llm_provider,
        rag_embeddings=(
            settings.active_embedding_model
            if settings.llm_configured
            and settings.active_embedding_model
            and settings.rag_embedding_provider == settings.llm_provider
            else "local"
        ),
        default_model=settings.active_llm_model,
        max_rpm=rate_limiter.max_rpm,
        available_rpm_tokens=rate_limiter.available_rpm_tokens,
    )

    if db_check.status == "error" or pgvector_check.status == "error":
        overall = "error"
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    elif n8n_check.status == "degraded" or pii_check.status == "degraded":
        overall = "degraded"
        response.status_code = status.HTTP_200_OK
    else:
        overall = "ok"
        response.status_code = status.HTTP_200_OK

    return HealthResponse(
        status=overall,
        version=settings.app_version,
        privacy_mode=settings.privacy_mode,
        checks=HealthChecks(
            database=db_check,
            pgvector=pgvector_check,
            pii_engine=pii_check,
            n8n=n8n_check,
            gemini=gemini_check,
        ),
    )
