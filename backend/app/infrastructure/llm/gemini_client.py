from __future__ import annotations

import asyncio
import hashlib
import logging
import time
import types as types_mod
import uuid
from dataclasses import dataclass, field
from typing import Any, Union, get_args, get_origin

from google import genai
from google.genai import types
from pydantic import BaseModel, create_model
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import PrivacyMode, Settings
from app.core.exceptions import (
    ExternalEgressBlockedError,
    GeminiConfigurationError,
    GeminiProviderError,
    NexusBackendError,
    PIIEgressViolationError,
    RateLimitExceededError,
)
from app.db.models.llm_audit import LLMEgressAuditLog
from app.infrastructure.llm.openai_compatible import OpenAICompatibleTransport
from app.infrastructure.llm.rate_limiter import AsyncTokenBucketRateLimiter
from app.infrastructure.llm.transport import (
    GeminiTransport,
    GeminiTransportResponse,
)
from app.infrastructure.llm.transport import l2_normalize as _l2_normalize
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine, resolve_languages
from app.privacy.types import LanguageOption
from app.privacy.vault import ReversibleVaultService, VaultState

logger = logging.getLogger(__name__)

_PLACEHOLDER_PRESERVATION_NOTE = (
    "IMPORTANT PRIVACY INSTRUCTION: Preserve all bracketed placeholders such as "
    "[PERSON_1], [CLIENT_TERM_1], [EMAIL_1], [TAX_ID_1], [IBAN_1], [PHONE_1] verbatim "
    "in your output without altering, guessing, or inventing personal data."
)
EMBED_BATCH_SIZE = 100


_LOOSE_MODELS: dict[type, type] = {}


def _loosen_annotation(annotation: Any) -> Any:
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return _serving_schema(annotation)
    origin = get_origin(annotation)
    if origin is None:
        return annotation
    args = tuple(_loosen_annotation(a) for a in get_args(annotation))
    if origin in (types_mod.UnionType, Union):
        return Union[args]  # noqa: UP007 - rebuilt dynamically
    if origin is list:
        return list[args[0]]
    return annotation


def _serving_schema(schema: Any) -> Any:
    """Same shape as a Pydantic response model, without length/range/count constraints.

    Gemini rejects schemas whose bounds make the decoding automaton too large
    ("too many states for serving"). Callers still validate the answer with the
    strict model, so dropping bounds here never loosens what the app accepts.
    """
    if not (isinstance(schema, type) and issubclass(schema, BaseModel)):
        return schema
    cached = _LOOSE_MODELS.get(schema)
    if cached is not None:
        return cached
    fields: dict[str, Any] = {}
    for name, info in schema.model_fields.items():
        annotation = _loosen_annotation(info.annotation)
        fields[name] = (annotation, ...) if info.is_required() else (annotation, None)
    loose = create_model(f"{schema.__name__}Serving", **fields)
    _LOOSE_MODELS[schema] = loose
    return loose


_TRANSIENT_PROVIDER_CODES = frozenset(
    {
        "gemini_upstream_unavailable",
        "gemini_upstream_server_error",
        "gemini_timeout",
    }
)
_FALLBACK_MODEL_ELIGIBLE_CODES = _TRANSIENT_PROVIDER_CODES | frozenset(
    {"gemini_upstream_rate_limit"}
)


def _map_provider_exception(exc: Exception) -> GeminiProviderError:
    if isinstance(exc, GeminiProviderError):
        return exc
    err_str = str(exc).lower()
    if any(k in err_str for k in ("429", "quota", "resource_exhausted", "rate")):
        return GeminiProviderError(
            "Upstream Gemini rate limit or free-tier quota exceeded.",
            status_code=429,
            error_code="gemini_upstream_rate_limit",
        )
    if "503" in err_str or "unavailable" in err_str or "overloaded" in err_str:
        return GeminiProviderError(
            "Upstream Gemini model temporarily overloaded (HTTP 503).",
            status_code=503,
            error_code="gemini_upstream_unavailable",
        )
    if (
        "500" in err_str
        or "502" in err_str
        or "504" in err_str
        or "internal" in err_str
        or type(exc).__name__ == "ServerError"
    ):
        return GeminiProviderError(
            f"Upstream Gemini temporary server error ({type(exc).__name__}).",
            status_code=502,
            error_code="gemini_upstream_server_error",
        )
    return GeminiProviderError(
        f"Upstream Gemini provider error ({type(exc).__name__}).",
        status_code=502,
        error_code="gemini_provider_error",
    )


class GoogleGenAITransport:
    """Official google-genai async transport (ONLY module permitted to import google.genai)."""

    def __init__(
        self,
        api_key: str,
        *,
        timeout_seconds: int = 30,
        max_retries: int = 2,
        retry_base_delay: float = 0.8,
    ) -> None:
        self._api_key = api_key
        self._timeout_seconds = max(5, timeout_seconds)
        self._max_retries = max(0, max_retries)
        self._retry_base_delay = max(0.0, retry_base_delay)
        self._client = genai.Client(api_key=api_key) if api_key else None

    async def generate(
        self,
        *,
        model: str,
        prompt: str,
        system_instruction: str | None,
        response_mime_type: str | None = None,
        response_schema: Any | None = None,
    ) -> GeminiTransportResponse:
        if self._client is None:
            raise GeminiConfigurationError(
                "GEMINI_API_KEY is not configured in local .env. Add your key and restart backend."
            )

        config_kwargs: dict[str, object] = {}
        if system_instruction:
            config_kwargs["system_instruction"] = system_instruction
        if response_mime_type:
            config_kwargs["response_mime_type"] = response_mime_type
        if response_schema is not None:
            config_kwargs["response_schema"] = _serving_schema(response_schema)
        config = types.GenerateContentConfig(**config_kwargs) if config_kwargs else None

        response: Any = None
        for attempt in range(self._max_retries + 1):
            try:
                response = await asyncio.wait_for(
                    self._client.aio.models.generate_content(
                        model=model,
                        contents=prompt,
                        config=config,
                    ),
                    timeout=float(self._timeout_seconds),
                )
                break
            except TimeoutError as exc:
                mapped = GeminiProviderError(
                    f"Gemini request timed out after {self._timeout_seconds}s.",
                    status_code=504,
                    error_code="gemini_timeout",
                )
                if attempt < self._max_retries:
                    delay = self._retry_base_delay * (2**attempt)
                    logger.warning(
                        "Gemini generate(%s) timed out; retrying %d/%d in %.1fs",
                        model,
                        attempt + 1,
                        self._max_retries,
                        delay,
                    )
                    if delay > 0:
                        await asyncio.sleep(delay)
                    continue
                raise mapped from exc
            except GeminiConfigurationError:
                raise
            except Exception as exc:
                mapped = _map_provider_exception(exc)
                if mapped.error_code in _TRANSIENT_PROVIDER_CODES and attempt < self._max_retries:
                    delay = self._retry_base_delay * (2**attempt)
                    logger.warning(
                        "Gemini generate(%s) transient %s; retrying %d/%d in %.1fs",
                        model,
                        mapped.error_code,
                        attempt + 1,
                        self._max_retries,
                        delay,
                    )
                    if delay > 0:
                        await asyncio.sleep(delay)
                    continue
                raise mapped from exc

        text = getattr(response, "text", None) or ""
        usage = getattr(response, "usage_metadata", None)
        prompt_tokens = getattr(usage, "prompt_token_count", None) if usage else None
        completion_tokens = getattr(usage, "candidates_token_count", None) if usage else None
        total_tokens = getattr(usage, "total_token_count", None) if usage else None
        return GeminiTransportResponse(
            text=text,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            model_used=model,
        )

    async def embed(
        self,
        *,
        model: str,
        texts: list[str],
        task_type: str,
        output_dimensionality: int,
    ) -> list[list[float]]:
        if self._client is None:
            raise GeminiConfigurationError(
                "GEMINI_API_KEY is not configured in local .env. Add your key and restart backend."
            )
        config = types.EmbedContentConfig(
            task_type=task_type,
            output_dimensionality=output_dimensionality,
        )
        response: Any = None
        for attempt in range(self._max_retries + 1):
            try:
                response = await asyncio.wait_for(
                    self._client.aio.models.embed_content(
                        model=model,
                        contents=list(texts),
                        config=config,
                    ),
                    timeout=float(self._timeout_seconds),
                )
                break
            except TimeoutError as exc:
                mapped = GeminiProviderError(
                    f"Gemini embedding request timed out after {self._timeout_seconds}s.",
                    status_code=504,
                    error_code="gemini_timeout",
                )
                if attempt < self._max_retries:
                    delay = self._retry_base_delay * (2**attempt)
                    logger.warning(
                        "Gemini embed(%s) timed out; retrying %d/%d in %.1fs",
                        model,
                        attempt + 1,
                        self._max_retries,
                        delay,
                    )
                    if delay > 0:
                        await asyncio.sleep(delay)
                    continue
                raise mapped from exc
            except GeminiConfigurationError:
                raise
            except Exception as exc:
                mapped = _map_provider_exception(exc)
                if mapped.error_code in _TRANSIENT_PROVIDER_CODES and attempt < self._max_retries:
                    delay = self._retry_base_delay * (2**attempt)
                    logger.warning(
                        "Gemini embed(%s) transient %s; retrying %d/%d in %.1fs",
                        model,
                        mapped.error_code,
                        attempt + 1,
                        self._max_retries,
                        delay,
                    )
                    if delay > 0:
                        await asyncio.sleep(delay)
                    continue
                raise mapped from exc
        embeddings = list(getattr(response, "embeddings", None) or [])
        if len(embeddings) != len(texts):
            raise GeminiProviderError(
                "Gemini embedding response size mismatch.",
                status_code=502,
                error_code="gemini_embedding_mismatch",
            )
        vectors: list[list[float]] = []
        for emb in embeddings:
            values = [float(v) for v in (getattr(emb, "values", None) or [])]
            if len(values) != output_dimensionality:
                raise GeminiProviderError(
                    "Gemini embedding dimensionality mismatch.",
                    status_code=502,
                    error_code="gemini_embedding_dim_mismatch",
                )
            vectors.append(_l2_normalize(values))
        return vectors


def build_transport(settings: Settings) -> GeminiTransport:
    """Return the transport for the configured provider (LLM_PROVIDER)."""
    if settings.llm_provider == "openai_compatible":
        return OpenAICompatibleTransport(
            settings.llm_base_url,
            settings.llm_api_key,
            timeout_seconds=settings.llm_timeout_seconds,
            max_retries=settings.gemini_max_retries,
        )
    return GoogleGenAITransport(
        settings.gemini_api_key.strip(),
        timeout_seconds=settings.gemini_timeout_seconds,
        max_retries=settings.gemini_max_retries,
    )


@dataclass(frozen=True)
class GeminiEmbeddingResult:
    vectors: list[list[float]]
    model: str
    audit_log_ids: list[uuid.UUID]
    redacted_entity_counts: dict[str, int]
    latency_ms: int


@dataclass(frozen=True)
class GeminiGenerationRequest:
    prompt: str
    system_instruction: str | None = None
    model: str | None = None
    operation: str = "general"
    language: LanguageOption = "auto"
    client_blocklist: tuple[str, ...] = ()
    rehydrate_response: bool = True
    persist_vault: bool = True
    vault_session_id: uuid.UUID | None = None
    scope_type: str = "adhoc"
    scope_id: uuid.UUID | None = None
    user_id: uuid.UUID | None = None
    dry_run: bool = False
    response_mime_type: str | None = None
    response_schema: Any | None = None
    request_id: str = field(default_factory=lambda: uuid.uuid4().hex)


@dataclass(frozen=True)
class GeminiGenerationResult:
    privacy_mode: PrivacyMode
    model: str
    vault_session_id: uuid.UUID | None
    audit_log_id: uuid.UUID
    egress_guard_passed: bool
    redacted_entity_counts: dict[str, int]
    redacted_prompt_sent: str
    raw_response: str
    rehydrated_response: str
    prompt_tokens: int | None
    completion_tokens: int | None
    total_tokens: int | None
    latency_ms: int


class SafeGeminiClient:
    """Mandatory privacy firewall enforcing PII redaction, EgressGuard, limits, and auditing."""

    def __init__(
        self,
        *,
        settings: Settings,
        pii_engine: PIIAnonymizerEngine,
        vault_service: ReversibleVaultService,
        egress_guard: EgressGuard,
        rate_limiter: AsyncTokenBucketRateLimiter,
        transport: GeminiTransport | None = None,
    ) -> None:
        self._settings = settings
        self._pii_engine = pii_engine
        self._vault_service = vault_service
        self._egress_guard = egress_guard
        self._rate_limiter = rate_limiter
        self._transport: GeminiTransport = transport or build_transport(settings)

    @property
    def rate_limiter(self) -> AsyncTokenBucketRateLimiter:
        return self._rate_limiter

    async def generate_text(
        self,
        db: AsyncSession,
        req: GeminiGenerationRequest,
    ) -> GeminiGenerationResult:
        mode = self._settings.privacy_mode
        model = req.model or self._settings.active_llm_model
        start_ts = time.perf_counter()

        # 1. Privacy Mode Policy Gate
        if mode == "local_only":
            await self._write_audit_log(
                db,
                req=req,
                mode=mode,
                model=model,
                status="blocked_local_only",
                vault_session_id=None,
                redacted_entity_counts={},
                redacted_payload="",
                error_code="external_egress_blocked",
            )
            await db.commit()
            raise ExternalEgressBlockedError(
                "Outbound AI calls are blocked while PRIVACY_MODE=local_only."
            )

        if mode == "cloud_unredacted" and not self._settings.allow_unredacted_egress:
            await self._write_audit_log(
                db,
                req=req,
                mode=mode,
                model=model,
                status="blocked_local_only",
                vault_session_id=None,
                redacted_entity_counts={},
                redacted_payload="",
                error_code="unredacted_egress_disabled",
            )
            await db.commit()
            raise ExternalEgressBlockedError(
                "cloud_unredacted mode is rejected unless ALLOW_UNREDACTED_EGRESS=true."
            )

        # 2. Load or initialize local Reversible Vault session (with owner check)
        vault_state = (
            await self._vault_service.load_session(
                db,
                req.vault_session_id,
                requester_user_id=req.user_id,
            )
            if req.vault_session_id is not None
            else VaultState()
        )

        # 3. Fail-closed check: in hybrid_pii_redacted mode, require EVERY needed language model
        if mode == "hybrid_pii_redacted":
            required_langs = set(resolve_languages(req.prompt, req.language))
            if req.system_instruction:
                required_langs.update(resolve_languages(req.system_instruction, req.language))
            loaded_set = set(self._pii_engine.loaded_models)
            missing_langs = sorted(required_langs - loaded_set)
            if missing_langs or not loaded_set:
                self._pii_engine.preload()
                loaded_set = set(self._pii_engine.loaded_models)
                missing_langs = sorted(required_langs - loaded_set)
            if missing_langs or not loaded_set:
                await self._write_audit_log(
                    db,
                    req=req,
                    mode=mode,
                    model=model,
                    status="blocked_pii_leak",
                    vault_session_id=None,
                    redacted_entity_counts={},
                    redacted_payload="",
                    error_code="spacy_models_unavailable",
                )
                await db.commit()
                missing_str = ", ".join(missing_langs) if missing_langs else "all"
                raise PIIEgressViolationError(
                    f"Required local spaCy NER model(s) unavailable ({missing_str}); "
                    "refusing un-NER'd outbound Gemini call."
                )

        # 4. Run 4-layer PII Anonymization on BOTH prompt and system instruction
        combined_counts: dict[str, int] = {}
        if mode == "hybrid_pii_redacted":
            # Reserve all pre-existing [TYPE_N] tags across both prompt and system_instruction
            # before assigning any new placeholders so cross-vault collisions are impossible.
            vault_state.reserve_existing_placeholders(req.prompt)
            if req.system_instruction:
                vault_state.reserve_existing_placeholders(req.system_instruction)
            prompt_res = await self._pii_engine.redact(
                req.prompt,
                vault_state=vault_state,
                language=req.language,
                client_blocklist=req.client_blocklist,
            )
            redacted_prompt = prompt_res.redacted_text
            for k, v in prompt_res.entity_counts.items():
                combined_counts[k] = combined_counts.get(k, 0) + v

            if req.system_instruction:
                sys_res = await self._pii_engine.redact(
                    req.system_instruction,
                    vault_state=vault_state,
                    language=req.language,
                    client_blocklist=req.client_blocklist,
                )
                redacted_system = f"{sys_res.redacted_text}\n\n{_PLACEHOLDER_PRESERVATION_NOTE}"
                for k, v in sys_res.entity_counts.items():
                    combined_counts[k] = combined_counts.get(k, 0) + v
            else:
                redacted_system = _PLACEHOLDER_PRESERVATION_NOTE
        else:
            redacted_prompt = req.prompt
            redacted_system = req.system_instruction

        serialized_outbound = f"{redacted_system or ''}\n{redacted_prompt}"

        # 4. Defense-in-depth EgressGuard Assertion (zero-NLP regex + checksum scan before egress)
        if mode == "hybrid_pii_redacted":
            leaks = self._egress_guard.inspect(
                serialized_outbound,
                client_blocklist=req.client_blocklist,
            )
            if leaks:
                await self._write_audit_log(
                    db,
                    req=req,
                    mode=mode,
                    model=model,
                    status="blocked_pii_leak",
                    vault_session_id=None,
                    redacted_entity_counts=leaks,
                    redacted_payload="",
                    error_code="pii_egress_violation",
                )
                await db.commit()
                raise PIIEgressViolationError(
                    "Outbound payload rejected by EgressGuard: unredacted PII detected.",
                    details={"leaked_entity_types": leaks},
                )

        # 5. Persist encrypted local vault mapping (NEVER sent to Gemini)
        saved_vault_id: uuid.UUID | None = None
        if req.persist_vault and vault_state.placeholder_to_raw:
            vault_row = await self._vault_service.save_session(
                db,
                vault_state,
                session_id=req.vault_session_id,
                entity_counts=combined_counts,
                scope_type=req.scope_type,
                scope_id=req.scope_id,
                user_id=req.user_id,
                ttl_hours=1 if req.operation == "privacy_test" else None,
            )
            saved_vault_id = vault_row.id

        # 6. Dry-run support (verifies full redaction + EgressGuard + vault with 0 LLM tokens)
        if req.dry_run:
            latency_ms = int((time.perf_counter() - start_ts) * 1000)
            audit_row = await self._write_audit_log(
                db,
                req=req,
                mode=mode,
                model=model,
                status="dry_run",
                vault_session_id=saved_vault_id,
                redacted_entity_counts=combined_counts,
                redacted_payload=serialized_outbound,
                latency_ms=latency_ms,
            )
            await db.commit()
            dry_output = (
                "[DRY RUN — NO CLOUD CALL MADE] Redacted payload verified safe:\n"
                f"{redacted_prompt}"
            )
            return GeminiGenerationResult(
                privacy_mode=mode,
                model=model,
                vault_session_id=saved_vault_id,
                audit_log_id=audit_row.id,
                egress_guard_passed=True,
                redacted_entity_counts=combined_counts,
                redacted_prompt_sent=redacted_prompt,
                raw_response=dry_output,
                rehydrated_response=(
                    vault_state.rehydrate(dry_output) if req.rehydrate_response else dry_output
                ),
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                latency_ms=latency_ms,
            )

        # 7. Free Tier RPM/RPD Rate Limiter
        try:
            await self._rate_limiter.acquire()
        except RateLimitExceededError:
            await self._write_audit_log(
                db,
                req=req,
                mode=mode,
                model=model,
                status="rate_limited",
                vault_session_id=saved_vault_id,
                redacted_entity_counts=combined_counts,
                redacted_payload=serialized_outbound,
                error_code="rate_limit_exceeded",
            )
            await db.commit()
            raise

        # 8. Execute Gemini call via isolated transport (with fallback model on transient 503/429)
        effective_model = model
        try:
            try:
                transport_res = await self._transport.generate(
                    model=model,
                    prompt=redacted_prompt,
                    system_instruction=redacted_system,
                    response_mime_type=req.response_mime_type,
                    response_schema=req.response_schema,
                )
            except GeminiProviderError as primary_exc:
                fallback_model = self._settings.active_fallback_model
                if (
                    primary_exc.error_code in _FALLBACK_MODEL_ELIGIBLE_CODES
                    and fallback_model
                    and fallback_model != model
                ):
                    logger.warning(
                        "Primary model %s failed (%s); falling back to %s",
                        model,
                        primary_exc.error_code,
                        fallback_model,
                    )
                    effective_model = fallback_model
                    transport_res = await self._transport.generate(
                        model=fallback_model,
                        prompt=redacted_prompt,
                        system_instruction=redacted_system,
                        response_mime_type=req.response_mime_type,
                        response_schema=req.response_schema,
                    )
                else:
                    raise
        except Exception as exc:
            latency_ms = int((time.perf_counter() - start_ts) * 1000)
            recorded_code = str(getattr(exc, "error_code", None) or type(exc).__name__)[:64]
            audit_row = await self._write_audit_log(
                db,
                req=req,
                mode=mode,
                model=effective_model,
                status="provider_error",
                vault_session_id=saved_vault_id,
                redacted_entity_counts=combined_counts,
                redacted_payload=serialized_outbound,
                latency_ms=latency_ms,
                error_code=recorded_code,
            )
            await db.commit()
            if isinstance(exc, NexusBackendError):
                exc.details["audit_log_id"] = str(audit_row.id)
            raise

        effective_model = transport_res.model_used or effective_model
        latency_ms = int((time.perf_counter() - start_ts) * 1000)
        audit_row = await self._write_audit_log(
            db,
            req=req,
            mode=mode,
            model=effective_model,
            status="success",
            vault_session_id=saved_vault_id,
            redacted_entity_counts=combined_counts,
            redacted_payload=serialized_outbound,
            prompt_tokens=transport_res.prompt_tokens,
            completion_tokens=transport_res.completion_tokens,
            total_tokens=transport_res.total_tokens,
            latency_ms=latency_ms,
        )
        await db.commit()

        rehydrated = (
            vault_state.rehydrate(transport_res.text)
            if req.rehydrate_response
            else transport_res.text
        )

        return GeminiGenerationResult(
            privacy_mode=mode,
            model=effective_model,
            vault_session_id=saved_vault_id,
            audit_log_id=audit_row.id,
            egress_guard_passed=True,
            redacted_entity_counts=combined_counts,
            redacted_prompt_sent=redacted_prompt,
            raw_response=transport_res.text,
            rehydrated_response=rehydrated,
            prompt_tokens=transport_res.prompt_tokens,
            completion_tokens=transport_res.completion_tokens,
            total_tokens=transport_res.total_tokens,
            latency_ms=latency_ms,
        )

    async def embed_texts(
        self,
        db: AsyncSession,
        texts: list[str],
        *,
        task_type: str,
        client_blocklist: tuple[str, ...] = (),
        operation: str = "rag_embedding",
        user_id: uuid.UUID | None = None,
        language: LanguageOption = "auto",
        output_dimensionality: int = 256,
        model: str | None = None,
    ) -> GeminiEmbeddingResult:
        """Embed texts through the same firewall as generate_text (no vault persistence).

        Gates: local_only block, cloud_unredacted guard, spaCy fail-closed, placeholder
        reservation + 4-layer pseudonymization, EgressGuard, per-batch rate limiting and a
        zero-PII audit row per batch. Vectors are never rehydrated (nothing to rehydrate).
        """
        mode = self._settings.privacy_mode
        model_name = model or self._settings.active_embedding_model
        start_ts = time.perf_counter()
        clean_texts = [str(t or "") for t in texts]
        if not clean_texts:
            return GeminiEmbeddingResult(
                vectors=[],
                model=model_name,
                audit_log_ids=[],
                redacted_entity_counts={},
                latency_ms=0,
            )

        def _audit_req(prompt: str) -> GeminiGenerationRequest:
            return GeminiGenerationRequest(
                prompt=prompt,
                model=model_name,
                operation=operation,
                language=language,
                client_blocklist=client_blocklist,
                rehydrate_response=False,
                persist_vault=False,
                user_id=user_id,
            )

        whole_req = _audit_req("\n".join(clean_texts))

        if mode == "local_only" or (
            mode == "cloud_unredacted" and not self._settings.allow_unredacted_egress
        ):
            await self._write_audit_log(
                db,
                req=whole_req,
                mode=mode,
                model=model_name,
                status="blocked_local_only",
                vault_session_id=None,
                redacted_entity_counts={},
                redacted_payload="",
                error_code=(
                    "external_egress_blocked"
                    if mode == "local_only"
                    else "unredacted_egress_disabled"
                ),
            )
            await db.commit()
            raise ExternalEgressBlockedError(
                "Outbound AI embedding calls are blocked by the current privacy mode."
            )

        combined_counts: dict[str, int] = {}
        if mode == "hybrid_pii_redacted":
            required_langs: set[str] = set()
            for text in clean_texts:
                required_langs.update(resolve_languages(text, language))
            loaded_set = set(self._pii_engine.loaded_models)
            missing_langs = sorted(required_langs - loaded_set)
            if missing_langs or not loaded_set:
                self._pii_engine.preload()
                loaded_set = set(self._pii_engine.loaded_models)
                missing_langs = sorted(required_langs - loaded_set)
            if missing_langs or not loaded_set:
                await self._write_audit_log(
                    db,
                    req=whole_req,
                    mode=mode,
                    model=model_name,
                    status="blocked_pii_leak",
                    vault_session_id=None,
                    redacted_entity_counts={},
                    redacted_payload="",
                    error_code="spacy_models_unavailable",
                )
                await db.commit()
                missing_str = ", ".join(missing_langs) if missing_langs else "all"
                raise PIIEgressViolationError(
                    f"Required local spaCy NER model(s) unavailable ({missing_str}); "
                    "refusing un-NER'd outbound Gemini embedding call."
                )

            vault_state = VaultState()
            for text in clean_texts:
                vault_state.reserve_existing_placeholders(text)
            redacted_texts: list[str] = []
            for text in clean_texts:
                res = await self._pii_engine.redact(
                    text,
                    vault_state=vault_state,
                    language=language,
                    client_blocklist=client_blocklist,
                )
                redacted_texts.append(res.redacted_text)
                for k, v in res.entity_counts.items():
                    combined_counts[k] = combined_counts.get(k, 0) + v

            leaks: dict[str, int] = {}
            for red_text in redacted_texts:
                for k, v in self._egress_guard.inspect(
                    red_text, client_blocklist=client_blocklist
                ).items():
                    leaks[k] = leaks.get(k, 0) + v
            if leaks:
                await self._write_audit_log(
                    db,
                    req=whole_req,
                    mode=mode,
                    model=model_name,
                    status="blocked_pii_leak",
                    vault_session_id=None,
                    redacted_entity_counts=leaks,
                    redacted_payload="",
                    error_code="pii_egress_violation",
                )
                await db.commit()
                raise PIIEgressViolationError(
                    "Outbound embedding payload rejected by EgressGuard: unredacted PII detected.",
                    details={"leaked_entity_types": leaks},
                )
        else:
            redacted_texts = clean_texts

        vectors: list[list[float]] = []
        audit_ids: list[uuid.UUID] = []
        for offset in range(0, len(redacted_texts), EMBED_BATCH_SIZE):
            batch = redacted_texts[offset : offset + EMBED_BATCH_SIZE]
            batch_payload = "\n".join(batch)
            batch_req = _audit_req("\n".join(clean_texts[offset : offset + EMBED_BATCH_SIZE]))
            try:
                await self._rate_limiter.acquire()
            except RateLimitExceededError:
                await self._write_audit_log(
                    db,
                    req=batch_req,
                    mode=mode,
                    model=model_name,
                    status="rate_limited",
                    vault_session_id=None,
                    redacted_entity_counts=combined_counts,
                    redacted_payload=batch_payload,
                    error_code="rate_limit_exceeded",
                )
                await db.commit()
                raise
            batch_start = time.perf_counter()
            try:
                batch_vectors = await self._transport.embed(
                    model=model_name,
                    texts=batch,
                    task_type=task_type,
                    output_dimensionality=output_dimensionality,
                )
                if len(batch_vectors) != len(batch) or any(
                    len(vec) != output_dimensionality for vec in batch_vectors
                ):
                    raise GeminiProviderError(
                        "Gemini embedding response shape mismatch.",
                        status_code=502,
                        error_code="gemini_embedding_mismatch",
                    )
            except Exception as exc:
                recorded_code = str(getattr(exc, "error_code", None) or type(exc).__name__)[:64]
                await self._write_audit_log(
                    db,
                    req=batch_req,
                    mode=mode,
                    model=model_name,
                    status="provider_error",
                    vault_session_id=None,
                    redacted_entity_counts=combined_counts,
                    redacted_payload=batch_payload,
                    latency_ms=int((time.perf_counter() - batch_start) * 1000),
                    error_code=recorded_code,
                )
                await db.commit()
                raise
            audit_row = await self._write_audit_log(
                db,
                req=batch_req,
                mode=mode,
                model=model_name,
                status="success",
                vault_session_id=None,
                redacted_entity_counts=combined_counts,
                redacted_payload=batch_payload,
                latency_ms=int((time.perf_counter() - batch_start) * 1000),
            )
            await db.commit()
            audit_ids.append(audit_row.id)
            vectors.extend(_l2_normalize([float(x) for x in vec]) for vec in batch_vectors)

        return GeminiEmbeddingResult(
            vectors=vectors,
            model=model_name,
            audit_log_ids=audit_ids,
            redacted_entity_counts=combined_counts,
            latency_ms=int((time.perf_counter() - start_ts) * 1000),
        )

    async def _write_audit_log(
        self,
        db: AsyncSession,
        *,
        req: GeminiGenerationRequest,
        mode: PrivacyMode,
        model: str,
        status: str,
        vault_session_id: uuid.UUID | None,
        redacted_entity_counts: dict[str, int],
        redacted_payload: str,
        prompt_tokens: int | None = None,
        completion_tokens: int | None = None,
        total_tokens: int | None = None,
        latency_ms: int | None = None,
        error_code: str | None = None,
    ) -> LLMEgressAuditLog:
        payload_hash = hashlib.sha256(redacted_payload.encode("utf-8")).hexdigest()
        row = LLMEgressAuditLog(
            id=uuid.uuid4(),
            request_id=req.request_id,
            user_id=req.user_id,
            vault_session_id=vault_session_id,
            privacy_mode=mode,
            provider=self._settings.llm_provider,
            model=model[:100],
            operation=req.operation,
            status=status,
            input_chars=len(req.prompt),
            redacted_entity_counts=dict(redacted_entity_counts),
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            latency_ms=latency_ms,
            payload_sha256=payload_hash,
            error_code=error_code,
        )
        db.add(row)
        await db.flush()
        return row
