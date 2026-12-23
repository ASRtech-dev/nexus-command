from __future__ import annotations

import httpx
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    get_egress_guard,
    get_pii_engine,
    get_safe_gemini_client,
    get_vault_service,
)
from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from tests.conftest import FakeGeminiTransport


async def test_privacy_redact_and_test_gemini_and_audit_logs_endpoints(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    fake_transport = FakeGeminiTransport(
        response_template="- [PERSON_1] en [CLIENT_TERM_1] puede automatizar facturación con n8n."
    )
    safe_client = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=10, max_rpd=100),
        transport=fake_transport,
    )

    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_pii_engine] = lambda: pii_engine
    app.dependency_overrides[get_vault_service] = lambda: vault_service
    app.dependency_overrides[get_egress_guard] = lambda: egress_guard
    app.dependency_overrides[get_safe_gemini_client] = lambda: safe_client

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Local redact sandbox
        redact_resp = await client.post(
            "/api/v1/privacy/redact",
            json={
                "text": "Carlos Mendoza (carlos@acmelogistica.example, CIF B12345678, Tel +34 612 345 678) dirige Acme Logística.",
                "language": "es",
                "client_blocklist": ["Acme Logística"],
                "persist_vault": True,
            },
        )
        assert redact_resp.status_code == 200
        redact_body = redact_resp.json()
        assert redact_body["egress_guard_passed"] is True
        assert redact_body["vault_session_id"] is not None
        assert "carlos@acmelogistica.example" not in redact_body["redacted_text"]
        assert "Acme Logística" not in redact_body["redacted_text"]

        # 2. Dry-run test-gemini (0 calls to Gemini transport)
        dry_resp = await client.post(
            "/api/v1/privacy/test-gemini",
            json={
                "text": "Carlos Mendoza de Acme Logística tarda 4h/día conciliando facturas.",
                "language": "es",
                "client_blocklist": ["Acme Logística"],
                "dry_run": True,
            },
        )
        assert dry_resp.status_code == 200
        assert fake_transport.call_count == 0
        assert dry_resp.json()["usage"]["total_tokens"] == 0

        # 3. Mocked live test-gemini (verifies redaction + rehydration)
        live_resp = await client.post(
            "/api/v1/privacy/test-gemini",
            json={
                "text": "Carlos Mendoza (carlos@acmelogistica.example) de Acme Logística tarda 4h/día.",
                "language": "es",
                "client_blocklist": ["Acme Logística"],
                "rehydrate_response": True,
                "dry_run": False,
            },
        )
        assert live_resp.status_code == 200
        assert fake_transport.call_count == 1
        live_body = live_resp.json()
        assert "Carlos Mendoza" not in live_body["redacted_prompt_sent_to_gemini"]
        assert "Carlos Mendoza" in live_body["rehydrated_response"]
        assert "Acme Logística" in live_body["rehydrated_response"]

        # 4. Zero-PII audit log endpoint
        logs_resp = await client.get("/api/v1/privacy/audit-logs?limit=10")
        assert logs_resp.status_code == 200
        logs = logs_resp.json()
        assert len(logs) == 2
        assert {item["status"] for item in logs} == {"dry_run", "success"}

        # 5. Runtime Air-Gap Privacy Mode switch (forbids cloud_unredacted, hard-blocks Gemini)
        bad_mode = await client.put(
            "/api/v1/privacy/mode", json={"privacy_mode": "cloud_unredacted"}
        )
        assert bad_mode.status_code == 422

        airgap = await client.put("/api/v1/privacy/mode", json={"privacy_mode": "local_only"})
        assert airgap.status_code == 200
        assert airgap.json()["privacy_mode"] == "local_only"

        blocked = await client.post(
            "/api/v1/privacy/test-gemini",
            json={"text": "Test blocked while air-gapped", "language": "en", "dry_run": False},
        )
        assert blocked.status_code == 403

        restore = await client.put(
            "/api/v1/privacy/mode", json={"privacy_mode": "hybrid_pii_redacted"}
        )
        assert restore.status_code == 200
        assert restore.json()["privacy_mode"] == "hybrid_pii_redacted"

        # 6. Contextual person-name reinforcement (honorifics & labeled fields)
        names_resp = await client.post(
            "/api/v1/privacy/redact",
            json={
                "text": (
                    "Sr. Javier Morales aprobó el pedido. Contacto: Elena Navarro. "
                    "Herr Markus Weber revisó el contrato. Signed by: Sarah Jenkins. "
                    "Contacto: Operations Team."
                ),
                "language": "auto",
            },
        )
        assert names_resp.status_code == 200
        red = names_resp.json()["redacted_text"]
        assert "Javier Morales" not in red
        assert "Elena Navarro" not in red
        assert "Markus Weber" not in red
        assert "Sarah Jenkins" not in red
        assert "Operations Team" in red
