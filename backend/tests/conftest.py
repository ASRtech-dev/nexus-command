from __future__ import annotations

from collections.abc import AsyncIterator

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import Settings
from app.core.security import VaultCipher
from app.db.base import Base
from app.infrastructure.llm import GeminiTransportResponse
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService


@pytest.fixture(scope="session")
def test_fernet_key() -> str:
    return Fernet.generate_key().decode("utf-8")


@pytest.fixture(scope="session")
def pii_engine() -> PIIAnonymizerEngine:
    engine = PIIAnonymizerEngine()
    engine.preload()
    return engine


@pytest.fixture
def test_settings(test_fernet_key: str) -> Settings:
    return Settings(
        app_env="test",
        database_url="sqlite+aiosqlite:///:memory:",
        jwt_secret_key="test-jwt-secret-key-at-least-32-bytes-long",
        pii_vault_encryption_key=test_fernet_key,
        pii_vault_default_ttl_hours=24,
        privacy_mode="hybrid_pii_redacted",
        allow_unredacted_egress=False,
        gemini_api_key="fake-test-key",
        gemini_default_model="gemini-2.5-flash",
        gemini_max_rpm=5,
        gemini_max_rpd=50,
    )


@pytest.fixture
def vault_service(test_fernet_key: str) -> ReversibleVaultService:
    return ReversibleVaultService(VaultCipher(test_fernet_key), default_ttl_hours=24)


@pytest.fixture
def egress_guard() -> EgressGuard:
    return EgressGuard()


@pytest.fixture
async def db_session() -> AsyncIterator[AsyncSession]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", future=True)

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_sqlite_fks(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as session:
        yield session

    await engine.dispose()


class FakeGeminiTransport:
    """Offline mock transport recording exact outbound payloads sent to Gemini."""

    def __init__(self, response_template: str | None = None) -> None:
        self.calls: list[dict[str, str | None]] = []
        self._response_template = response_template

    @property
    def call_count(self) -> int:
        return len(self.calls)

    async def generate(
        self,
        *,
        model: str,
        prompt: str,
        system_instruction: str | None,
        response_mime_type: str | None = None,
        response_schema: object | None = None,
    ) -> GeminiTransportResponse:
        del response_schema
        self.calls.append(
            {
                "model": model,
                "prompt": prompt,
                "system_instruction": system_instruction,
                "response_mime_type": response_mime_type,
            }
        )
        text = self._response_template or f"Automation summary for: {prompt}"
        return GeminiTransportResponse(
            text=text,
            prompt_tokens=42,
            completion_tokens=28,
            total_tokens=70,
        )

    async def embed(
        self,
        *,
        model: str,
        texts: list[str],
        task_type: str,
        output_dimensionality: int,
    ) -> list[list[float]]:
        """Deterministic offline embeddings (feature hashing) recording outbound texts."""
        from app.services.embeddings import compute_local_embedding

        self.embed_calls.append(
            {"model": model, "texts": list(texts), "task_type": task_type}
        )
        return [compute_local_embedding(t, dim=output_dimensionality) for t in texts]

    @property
    def embed_calls(self) -> list[dict[str, object]]:
        if not hasattr(self, "_embed_calls"):
            self._embed_calls: list[dict[str, object]] = []
        return self._embed_calls
