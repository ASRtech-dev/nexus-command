"""Bring-your-own-model transport for any server that speaks the OpenAI HTTP API.

Covers local runtimes (Ollama, LM Studio, vLLM) and hosted ones (OpenAI, Mistral, OpenRouter...).
It is only ever driven by ``SafeGeminiClient``, so pseudonymization, EgressGuard, rate limits,
the Air-Gap switch and the audit log apply exactly as they do for Gemini.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from typing import Any

import httpx
from pydantic import BaseModel

from app.core.exceptions import GeminiConfigurationError, GeminiProviderError
from app.infrastructure.llm.transport import GeminiTransportResponse, l2_normalize

logger = logging.getLogger(__name__)

_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_FENCE_RE = re.compile(r"^```[a-zA-Z]*\s*\n(.*?)\n?```$", re.DOTALL)
_RETRYABLE_STATUS = frozenset({500, 502, 503, 504})


def clean_model_text(text: str, *, expects_json: bool) -> str:
    """Drop reasoning blocks and, for JSON answers, the code fence many local models add."""
    cleaned = _THINK_RE.sub("", text or "").strip()
    if expects_json:
        fenced = _FENCE_RE.match(cleaned)
        if fenced:
            cleaned = fenced.group(1).strip()
    return cleaned


def fit_dimensions(values: list[float], dim: int) -> list[float]:
    """Map a vector of any size to the fixed pgvector width, preserving cosine similarity.

    Longer vectors go through a deterministic signed projection (count sketch), because simply
    truncating is only valid for models trained for it. Shorter vectors are zero-padded.
    """
    if len(values) == dim:
        return l2_normalize(values)
    if len(values) < dim:
        return l2_normalize([*values, *([0.0] * (dim - len(values)))])
    projected = [0.0] * dim
    for index, value in enumerate(values):
        digest = hashlib.sha256(f"nexus-embed:{index}".encode()).digest()
        bucket = int.from_bytes(digest[:4], "big") % dim
        projected[bucket] += value if digest[4] & 1 else -value
    return l2_normalize(projected)


def _error_for_status(status: int) -> GeminiProviderError:
    if status in (401, 403):
        return GeminiProviderError(
            "The AI provider rejected the credentials (check LLM_API_KEY).",
            status_code=502,
            error_code="llm_auth_failed",
        )
    if status == 404:
        return GeminiProviderError(
            "The AI provider does not know this model or URL (check LLM_MODEL and LLM_BASE_URL).",
            status_code=502,
            error_code="llm_model_not_found",
        )
    if status == 429:
        return GeminiProviderError(
            "AI provider rate limit or quota exceeded.",
            status_code=429,
            error_code="gemini_upstream_rate_limit",
        )
    if status == 503:
        return GeminiProviderError(
            "AI provider temporarily overloaded (HTTP 503).",
            status_code=503,
            error_code="gemini_upstream_unavailable",
        )
    if status in _RETRYABLE_STATUS:
        return GeminiProviderError(
            f"AI provider temporary server error (HTTP {status}).",
            status_code=502,
            error_code="gemini_upstream_server_error",
        )
    return GeminiProviderError(f"AI provider error (HTTP {status}).", status_code=502)


class OpenAICompatibleTransport:
    """``GeminiTransport`` implementation over ``/chat/completions`` and ``/embeddings``."""

    def __init__(
        self,
        base_url: str,
        api_key: str = "",
        *,
        timeout_seconds: int = 120,
        max_retries: int = 2,
        retry_base_delay: float = 0.8,
        http_transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.strip().rstrip("/")
        self._headers = {"Content-Type": "application/json"}
        if api_key.strip():
            self._headers["Authorization"] = f"Bearer {api_key.strip()}"
        self._timeout_seconds = max(5, timeout_seconds)
        self._max_retries = max(0, max_retries)
        self._retry_base_delay = max(0.0, retry_base_delay)
        self._http_transport = http_transport

    async def _post(self, path: str, body: dict[str, Any]) -> tuple[int, Any]:
        """POST with retries on transient failures. Returns (status, json) for 2xx and 400/422."""
        if not self._base_url:
            raise GeminiConfigurationError(
                "LLM_BASE_URL is not configured in local .env. Run the setup wizard."
            )
        error = GeminiProviderError("AI provider unreachable.")
        for attempt in range(self._max_retries + 1):
            if attempt:
                await asyncio.sleep(self._retry_base_delay * (2 ** (attempt - 1)))
            try:
                async with httpx.AsyncClient(
                    timeout=float(self._timeout_seconds), transport=self._http_transport
                ) as client:
                    resp = await client.post(
                        f"{self._base_url}{path}", json=body, headers=self._headers
                    )
            except httpx.TimeoutException:
                error = GeminiProviderError(
                    f"AI provider request timed out after {self._timeout_seconds}s.",
                    status_code=504,
                    error_code="gemini_timeout",
                )
                continue
            except httpx.HTTPError as exc:
                error = GeminiProviderError(
                    f"AI provider unreachable at LLM_BASE_URL ({type(exc).__name__}).",
                    status_code=503,
                    error_code="gemini_upstream_unavailable",
                )
                continue
            if resp.is_success:
                try:
                    return resp.status_code, resp.json()
                except ValueError as exc:
                    raise GeminiProviderError(
                        "AI provider returned a non-JSON response (check LLM_BASE_URL)."
                    ) from exc
            if resp.status_code in (400, 422):
                return resp.status_code, None
            error = _error_for_status(resp.status_code)
            if resp.status_code not in _RETRYABLE_STATUS:
                break
            logger.warning("AI provider returned HTTP %s on %s", resp.status_code, path)
        raise error

    async def generate(
        self,
        *,
        model: str,
        prompt: str,
        system_instruction: str | None,
        response_mime_type: str | None = None,
        response_schema: Any | None = None,
    ) -> GeminiTransportResponse:
        expects_json = response_mime_type == "application/json" or response_schema is not None
        system_parts = [system_instruction] if system_instruction else []
        if isinstance(response_schema, type) and issubclass(response_schema, BaseModel):
            schema = json.dumps(response_schema.model_json_schema(), ensure_ascii=False)
            system_parts.append(
                "Answer with one JSON object only, without commentary or code fences. "
                f"It must follow this JSON Schema:\n{schema}"
            )
        elif expects_json:
            system_parts.append("Answer with valid JSON only, without commentary or code fences.")

        messages = [{"role": "user", "content": prompt}]
        if system_parts:
            messages.insert(0, {"role": "system", "content": "\n\n".join(system_parts)})
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": False}

        if expects_json:
            status, data = await self._post(
                "/chat/completions", {**body, "response_format": {"type": "json_object"}}
            )
            if data is None:  # Some servers reject response_format; the prompt still asks for JSON.
                status, data = await self._post("/chat/completions", body)
        else:
            status, data = await self._post("/chat/completions", body)
        if data is None:
            raise _error_for_status(status)

        try:
            content = data["choices"][0]["message"].get("content") or ""
        except (KeyError, IndexError, TypeError, AttributeError) as exc:
            raise GeminiProviderError("AI provider returned an unexpected response shape.") from exc
        usage = data.get("usage") or {}
        return GeminiTransportResponse(
            text=clean_model_text(str(content), expects_json=expects_json),
            prompt_tokens=usage.get("prompt_tokens"),
            completion_tokens=usage.get("completion_tokens"),
            total_tokens=usage.get("total_tokens"),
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
        del task_type  # Gemini-only hint
        body: dict[str, Any] = {"model": model, "input": list(texts)}
        # The native size is requested on purpose: asking for `dimensions` is honoured by some
        # servers and ignored by others, which would silently mix two spaces under one name.
        status, data = await self._post("/embeddings", body)
        if data is None:
            raise _error_for_status(status)
        try:
            rows = sorted(data["data"], key=lambda row: row.get("index", 0))
            vectors = [[float(v) for v in row["embedding"]] for row in rows]
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise GeminiProviderError("AI provider returned an unexpected response shape.") from exc
        if len(vectors) != len(texts) or any(not vec for vec in vectors):
            raise GeminiProviderError(
                "Embedding response size mismatch.",
                status_code=502,
                error_code="gemini_embedding_mismatch",
            )
        return [fit_dimensions(vec, output_dimensionality) for vec in vectors]
