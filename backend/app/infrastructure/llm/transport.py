"""Provider-neutral contract shared by every LLM transport behind ``SafeGeminiClient``."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Protocol


@dataclass(frozen=True)
class GeminiTransportResponse:
    text: str
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    model_used: str | None = None


class GeminiTransport(Protocol):
    async def generate(
        self,
        *,
        model: str,
        prompt: str,
        system_instruction: str | None,
        response_mime_type: str | None = None,
        response_schema: Any | None = None,
    ) -> GeminiTransportResponse: ...

    async def embed(
        self,
        *,
        model: str,
        texts: list[str],
        task_type: str,
        output_dimensionality: int,
    ) -> list[list[float]]: ...


def l2_normalize(values: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in values))
    if norm <= 1e-12:
        return [float(v) for v in values]
    return [float(v) / norm for v in values]
