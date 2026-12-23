from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import VaultSessionExpiredError
from app.core.security import VaultCipher
from app.db.models.pii_vault import PIIVaultSession
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService, VaultState


def test_round_trip_reversibility_and_coreference(pii_engine: PIIAnonymizerEngine) -> None:
    raw = (
        "Carlos Mendoza (carlos@acmelogistica.example, IBAN ES91 2100 0418 4502 0005 1332) "
        "trabaja en Acme Logística. Más tarde, Carlos Mendoza envió un correo a "
        "maria@acmelogistica.example sobre Acme Logística."
    )
    state = VaultState()
    res = pii_engine.redact_sync(raw, vault_state=state, language="es", client_blocklist=["Acme Logística"])

    # Same person and same company get consistent coreference placeholders
    assert res.redacted_text.count("[PERSON_1]") == 2
    assert res.redacted_text.count("[CLIENT_TERM_1]") == 2
    assert "[EMAIL_1]" in res.redacted_text
    assert "[EMAIL_2]" in res.redacted_text
    assert "Carlos Mendoza" not in res.redacted_text
    assert "Acme Logística" not in res.redacted_text

    # Exact local round-trip
    assert state.rehydrate(res.redacted_text) == raw


def test_single_pass_rehydration_is_injection_safe() -> None:
    state = VaultState()
    p1 = state.get_or_assign("CLIENT_TERM", "EvilCorp [EMAIL_1]")
    p2 = state.get_or_assign("EMAIL", "ceo@secret.com")

    # Rehydrating p1 must NOT recursively expand the literal "[EMAIL_1]" inside p1's raw value
    rehydrated = state.rehydrate(f"Client is {p1} and email is {p2}.")
    assert rehydrated == "Client is EvilCorp [EMAIL_1] and email is ceo@secret.com."


async def test_vault_encryption_at_rest_multiturn_and_ttl(
    db_session: AsyncSession,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
) -> None:
    state1 = VaultState()
    r1 = await pii_engine.redact(
        "Carlos Mendoza envió factura a carlos@acmelogistica.example.",
        vault_state=state1,
        language="es",
    )
    row = await vault_service.save_session(db_session, state1, entity_counts=r1.entity_counts)
    await db_session.commit()

    # Stored bytes in DB must NEVER contain plaintext PII
    stored = (
        await db_session.execute(select(PIIVaultSession).where(PIIVaultSession.id == row.id))
    ).scalar_one()
    assert b"Carlos Mendoza" not in stored.encrypted_mapping
    assert b"carlos@acmelogistica.example" not in stored.encrypted_mapping

    # Wrong Fernet key must fail decryption
    wrong_service = ReversibleVaultService(VaultCipher(Fernet.generate_key().decode("utf-8")))
    with pytest.raises(ValueError, match="Unable to decrypt"):
        await wrong_service.load_session(db_session, row.id)

    # Multi-turn continuity reuses existing placeholders
    loaded = await vault_service.load_session(db_session, row.id)
    r2 = await pii_engine.redact(
        "Confirmación de Carlos Mendoza con correo nuevo@acmelogistica.example.",
        vault_state=loaded,
        language="es",
    )
    assert "[PERSON_1]" in r2.redacted_text
    assert "[EMAIL_2]" in r2.redacted_text

    # Expired TTL raises VaultSessionExpiredError (HTTP 410)
    future = datetime.now(UTC) + timedelta(hours=48)
    with pytest.raises(VaultSessionExpiredError):
        await vault_service.load_session(db_session, row.id, now=future)
