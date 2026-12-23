from __future__ import annotations

import asyncio
import time
from collections import deque

from app.core.exceptions import RateLimitExceededError


class AsyncTokenBucketRateLimiter:
    """Sliding-window RPM + rolling 24h RPD limiter protecting Gemini Free Tier quotas."""

    def __init__(self, *, max_rpm: int = 10, max_rpd: int = 200) -> None:
        self.max_rpm = max(1, max_rpm)
        self.max_rpd = max(1, max_rpd)
        self._minute_calls: deque[float] = deque()
        self._day_calls: deque[float] = deque()
        self._lock = asyncio.Lock()

    def _prune(self, now: float) -> None:
        minute_cutoff = now - 60.0
        while self._minute_calls and self._minute_calls[0] <= minute_cutoff:
            self._minute_calls.popleft()

        day_cutoff = now - 86_400.0
        while self._day_calls and self._day_calls[0] <= day_cutoff:
            self._day_calls.popleft()

    @property
    def available_rpm_tokens(self) -> int:
        self._prune(time.monotonic())
        return max(0, self.max_rpm - len(self._minute_calls))

    @property
    def available_rpd_tokens(self) -> int:
        self._prune(time.monotonic())
        return max(0, self.max_rpd - len(self._day_calls))

    async def acquire(self) -> None:
        async with self._lock:
            now = time.monotonic()
            self._prune(now)

            if len(self._day_calls) >= self.max_rpd:
                retry_after = max(1, int(86_400.0 - (now - self._day_calls[0])))
                raise RateLimitExceededError(
                    f"Daily Gemini Free Tier safety cap reached ({self.max_rpd} RPD).",
                    retry_after_seconds=retry_after,
                )

            if len(self._minute_calls) >= self.max_rpm:
                retry_after = max(1, int(60.0 - (now - self._minute_calls[0])))
                raise RateLimitExceededError(
                    f"Per-minute Gemini Free Tier safety cap reached ({self.max_rpm} RPM).",
                    retry_after_seconds=retry_after,
                )

            self._minute_calls.append(now)
            self._day_calls.append(now)
