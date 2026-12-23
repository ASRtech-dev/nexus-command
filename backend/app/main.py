from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select, text

from app.api.deps import get_pii_engine
from app.api.v1.endpoints.clients import prepare_company_intake_folders
from app.api.v1.router import api_router
from app.core.config import get_settings
from app.core.exceptions import NexusBackendError, RateLimitExceededError
from app.core.logging import configure_logging
from app.db.models.intelligence import TelemetryEvent
from app.db.seed import seed_initial_data
from app.db.session import dispose_engine, get_session_factory

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    configure_logging()
    settings = get_settings()
    settings.validate_runtime_secrets()

    engine = get_pii_engine()
    loaded = engine.preload()
    logger.info("Nexus Command API started. Loaded spaCy PII models: %s", loaded)

    # Seed demo portfolio ONLY in explicit development mode (never auto-seed in production)
    if settings.app_env == "development":
        try:
            factory = get_session_factory()
            async with factory() as session:
                try:
                    await session.execute(text("SELECT pg_advisory_xact_lock(72839104)"))
                except Exception as exc:
                    logger.debug("PostgreSQL advisory lock skipped: %s", exc)
                await seed_initial_data(session)
                await prepare_company_intake_folders(session, settings.shared_intake_dir)
                has_tel = (
                    await session.execute(select(TelemetryEvent.id).limit(1))
                ).scalar_one_or_none()
                if has_tel is None:
                    session.add(
                        TelemetryEvent(
                            workflow_id="system-boot",
                            source="fastapi",
                            event_type="heartbeat",
                            status="ok",
                            latency_ms=4.2,
                            payload={"boot": True},
                        )
                    )
                    await session.commit()
        except Exception as exc:
            logger.warning(
                "Startup seed skipped (run alembic upgrade head first): %s",
                type(exc).__name__,
            )

    yield
    await dispose_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description=(
            "Privacy-first Python backend for Nexus Command Consulting CRM "
            "(mandatory local PII anonymization firewall, NetworkX process graph intelligence, "
            "and SOP 04 SHA-256 append-only PDF executive reports)."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(NexusBackendError)
    async def nexus_error_handler(_request: Request, exc: NexusBackendError) -> JSONResponse:
        headers: dict[str, str] = {}
        if isinstance(exc, RateLimitExceededError):
            headers["Retry-After"] = str(exc.retry_after_seconds)
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error_code": exc.error_code,
                "message": exc.message,
                "details": exc.details,
            },
            headers=headers,
        )

    app.include_router(api_router)
    return app


app = create_app()
