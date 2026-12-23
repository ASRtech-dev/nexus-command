from __future__ import annotations

from typing import Any

import httpx
import pytest
from httpx import ASGITransport

from app.api.deps import get_pii_engine, get_rate_limiter
from app.api.v1.endpoints import health as health_endpoint
from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter
from app.main import create_app
from app.privacy.engine import PIIAnonymizerEngine


class _FakeScalarResult:
    def __init__(self, value: Any) -> None:
        self._value = value

    def scalar_one_or_none(self) -> Any:
        return self._value


class _FakeDB:
    def __init__(self, *, fail_db: bool = False, pgvector_version: str | None = "0.8.0") -> None:
        self._fail_db = fail_db
        self._pgvector_version = pgvector_version

    async def execute(self, statement: Any) -> _FakeScalarResult:
        if self._fail_db:
            raise ConnectionError("db unreachable")
        sql = str(statement)
        if "pg_extension" in sql:
            return _FakeScalarResult(self._pgvector_version)
        return _FakeScalarResult(1)


async def _call_health(
    *,
    monkeypatch: pytest.MonkeyPatch,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    fail_db: bool = False,
    pgvector_version: str | None = "0.8.0",
    n8n_ok: bool = True,
) -> httpx.Response:
    app = create_app()

    async def _override_db():
        yield _FakeDB(fail_db=fail_db, pgvector_version=pgvector_version)

    async def _fake_n8n(_url: str) -> bool:
        return n8n_ok

    monkeypatch.setattr(health_endpoint, "_check_n8n_reachable", _fake_n8n)
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_pii_engine] = lambda: pii_engine
    app.dependency_overrides[get_rate_limiter] = lambda: AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=200)

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.get("/api/v1/health")


async def test_health_ok(
    monkeypatch: pytest.MonkeyPatch,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
) -> None:
    resp = await _call_health(monkeypatch=monkeypatch, test_settings=test_settings, pii_engine=pii_engine)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["checks"]["database"]["status"] == "ok"
    assert body["checks"]["pgvector"]["version"] == "0.8.0"
    assert body["checks"]["gemini"]["api_key_configured"] is True


async def test_health_degraded_when_n8n_down(
    monkeypatch: pytest.MonkeyPatch,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
) -> None:
    resp = await _call_health(
        monkeypatch=monkeypatch,
        test_settings=test_settings,
        pii_engine=pii_engine,
        n8n_ok=False,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "degraded"
    assert body["checks"]["n8n"]["status"] == "degraded"


async def test_health_503_when_database_down(
    monkeypatch: pytest.MonkeyPatch,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
) -> None:
    resp = await _call_health(
        monkeypatch=monkeypatch,
        test_settings=test_settings,
        pii_engine=pii_engine,
        fail_db=True,
    )
    assert resp.status_code == 503
    assert resp.json()["status"] == "error"
