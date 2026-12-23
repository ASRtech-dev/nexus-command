from __future__ import annotations

import phonenumbers

from app.privacy.types import PIISpan

_REGIONS: tuple[str | None, ...] = (None, "ES", "MX", "DE", "GB", "US")


class PhoneDetector:
    """Layer 3 (Priority 85): international E.164 and regional phone number extraction."""

    PRIORITY = 85

    def detect(
        self,
        text: str,
        *,
        languages: tuple[str, ...],
        blocklist: tuple[str, ...],
    ) -> list[PIISpan]:
        del languages, blocklist
        if not text:
            return []

        seen_spans: set[tuple[int, int]] = set()
        spans: list[PIISpan] = []

        for region in _REGIONS:
            for match in phonenumbers.PhoneNumberMatcher(text, region):
                if not phonenumbers.is_possible_number(match.number):
                    continue
                if region is not None and not phonenumbers.is_valid_number(match.number):
                    continue
                key = (match.start, match.end)
                if key in seen_spans:
                    continue
                seen_spans.add(key)
                spans.append(
                    PIISpan(
                        start=match.start,
                        end=match.end,
                        entity_type="PHONE",
                        raw_value=match.raw_string,
                        priority=self.PRIORITY,
                        source_layer="phonenumbers",
                    )
                )

        return spans
