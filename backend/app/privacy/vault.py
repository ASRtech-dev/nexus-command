from __future__ import annotations

import json
import re
import unicodedata
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import VaultSessionExpiredError, VaultSessionNotFoundError
from app.core.security import VaultCipher
from app.db.models.pii_vault import PIIVaultSession
from app.privacy.types import EntityType

_EXISTING_PLACEHOLDER_RE = re.compile(r"\[([A-Z][A-Z0-9_]{1,24})_(\d+)\]")


def normalize_entity_value(raw_value: str) -> str:
    """Canonical key for coreference consistency within a vault session."""
    nfkc = unicodedata.normalize("NFKC", raw_value)
    collapsed = re.sub(r"\s+", " ", nfkc).strip()
    return collapsed.casefold()


@dataclass
class VaultState:
    """In-memory reversible pseudonymization map (never leaves the local backend)."""

    placeholder_to_raw: dict[str, str] = field(default_factory=dict)
    norm_to_placeholder: dict[str, str] = field(default_factory=dict)
    counters: dict[str, int] = field(default_factory=dict)

    def reserve_existing_placeholders(self, text: str) -> None:
        """Advance counters past pre-existing [TYPE_N] tags (e.g. from RAG chunks) that
        do not belong to this vault so newly assigned placeholders never collide with them."""
        if not text:
            return
        for match in _EXISTING_PLACEHOLDER_RE.finditer(text):
            tag = match.group(0)
            if tag in self.placeholder_to_raw:
                continue
            etype = match.group(1)
            idx = int(match.group(2))
            if idx > self.counters.get(etype, 0):
                self.counters[etype] = idx

    def get_or_assign(self, entity_type: EntityType, raw_value: str) -> str:
        norm_key = f"{entity_type}:{normalize_entity_value(raw_value)}"
        existing = self.norm_to_placeholder.get(norm_key)
        if existing is not None:
            return existing
        next_idx = self.counters.get(entity_type, 0) + 1
        self.counters[entity_type] = next_idx
        placeholder = f"[{entity_type}_{next_idx}]"
        self.norm_to_placeholder[norm_key] = placeholder
        self.placeholder_to_raw[placeholder] = raw_value
        return placeholder

    def rehydrate(self, text: str) -> str:
        """Single-pass case-insensitive injection-safe rehydration."""
        if not text or not self.placeholder_to_raw:
            return text
        upper_map = {k.upper(): v for k, v in self.placeholder_to_raw.items()}
        ordered_keys = sorted(upper_map.keys(), key=len, reverse=True)
        pattern = re.compile("|".join(re.escape(k) for k in ordered_keys), re.IGNORECASE)
        return pattern.sub(lambda m: upper_map[m.group(0).upper()], text)

    def to_json_bytes(self) -> bytes:
        payload = {
            "placeholder_to_raw": self.placeholder_to_raw,
            "norm_to_placeholder": self.norm_to_placeholder,
            "counters": self.counters,
        }
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    @classmethod
    def from_json_bytes(cls, data: bytes) -> VaultState:
        payload = json.loads(data.decode("utf-8"))
        return cls(
            placeholder_to_raw=dict(payload.get("placeholder_to_raw", {})),
            norm_to_placeholder=dict(payload.get("norm_to_placeholder", {})),
            counters={k: int(v) for k, v in payload.get("counters", {}).items()},
        )


class ReversibleVaultService:
    """Persists encrypted VaultState rows in PostgreSQL with GDPR TTL enforcement."""

    def __init__(self, cipher: VaultCipher, *, default_ttl_hours: int = 24) -> None:
        self._cipher = cipher
        self._default_ttl_hours = default_ttl_hours

    async def load_session(
        self,
        db: AsyncSession,
        session_id: uuid.UUID,
        *,
        now: datetime | None = None,
        requester_user_id: uuid.UUID | None = None,
        is_admin: bool = False,
    ) -> VaultState:
        stmt = select(PIIVaultSession).where(PIIVaultSession.id == session_id)
        result = await db.execute(stmt)
        record = result.scalar_one_or_none()
        if record is None:
            raise VaultSessionNotFoundError(f"Vault session {session_id} not found.")

        if (
            record.user_id is not None
            and not is_admin
            and requester_user_id is not None
            and record.user_id != requester_user_id
        ):
            raise VaultSessionNotFoundError(f"Vault session {session_id} not found.")

        check_now = now or datetime.now(UTC)
        expires_at = record.expires_at
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=UTC)
        if expires_at <= check_now:
            raise VaultSessionExpiredError(f"Vault session {session_id} has expired.")

        decrypted = self._cipher.decrypt_bytes(record.encrypted_mapping)
        return VaultState.from_json_bytes(decrypted)

    async def save_session(
        self,
        db: AsyncSession,
        state: VaultState,
        *,
        session_id: uuid.UUID | None = None,
        entity_counts: dict[str, int] | None = None,
        scope_type: str = "adhoc",
        scope_id: uuid.UUID | None = None,
        user_id: uuid.UUID | None = None,
        ttl_hours: int | None = None,
        is_admin: bool = False,
    ) -> PIIVaultSession:
        now_utc = datetime.now(UTC)
        await db.execute(delete(PIIVaultSession).where(PIIVaultSession.expires_at <= now_utc))
        encrypted = self._cipher.encrypt_bytes(state.to_json_bytes())
        expires_at = now_utc + timedelta(hours=ttl_hours or self._default_ttl_hours)

        if session_id is not None:
            stmt = select(PIIVaultSession).where(PIIVaultSession.id == session_id)
            result = await db.execute(stmt)
            existing = result.scalar_one_or_none()
            if existing is not None:
                if (
                    existing.user_id is not None
                    and not is_admin
                    and user_id is not None
                    and existing.user_id != user_id
                ):
                    raise VaultSessionNotFoundError(f"Vault session {session_id} not found.")
                existing.encrypted_mapping = encrypted
                existing.entity_counts = entity_counts or state.counters
                existing.expires_at = expires_at
                await db.flush()
                return existing

        record = PIIVaultSession(
            id=session_id or uuid.uuid4(),
            user_id=user_id,
            scope_type=scope_type,
            scope_id=scope_id,
            encrypted_mapping=encrypted,
            entity_counts=entity_counts or dict(state.counters),
            key_version=1,
            expires_at=expires_at,
        )
        db.add(record)
        await db.flush()
        return record
