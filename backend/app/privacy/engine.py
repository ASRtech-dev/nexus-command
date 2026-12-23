from __future__ import annotations

import asyncio
import re
from collections import Counter

from app.privacy.detectors.blocklist import BlocklistDetector
from app.privacy.detectors.phone import PhoneDetector
from app.privacy.detectors.spacy_ner import SpacyNERDetector
from app.privacy.types import (
    DetectionRecord,
    LanguageOption,
    PIIDetector,
    PIISpan,
    RedactionResult,
)
from app.privacy.vault import _EXISTING_PLACEHOLDER_RE, VaultState

_ES_MARKERS = re.compile(r"\b(?:el|la|los|las|de|del|para|con|que|una|empresa|proceso|facturaci[oó]n|cliente|pyme)\b|[áéíóúñ¿¡]", re.IGNORECASE)
_DE_MARKERS = re.compile(r"\b(?:der|die|das|und|für|mit|von|ist|nicht|prozess|unternehmen|rechnung|gmbh)\b|[äöüß]", re.IGNORECASE)
_EN_MARKERS = re.compile(r"\b(?:the|and|for|with|from|process|workflow|client|invoice|company|manager)\b", re.IGNORECASE)


def resolve_languages(text: str, language: LanguageOption) -> tuple[str, ...]:
    if language == "multi":
        return ("es", "en", "de")
    if language in ("es", "en", "de"):
        return (language,)

    scores = {
        "es": len(_ES_MARKERS.findall(text)),
        "de": len(_DE_MARKERS.findall(text)),
        "en": len(_EN_MARKERS.findall(text)),
    }
    max_score = max(scores.values())
    if max_score == 0:
        return ("es", "en")

    # Include primary language + any secondary language with >=30% of top markers (mixed-language notes)
    threshold = max(2, int(max_score * 0.3))
    selected = tuple(
        lang for lang, sc in sorted(scores.items(), key=lambda kv: -kv[1]) if sc >= threshold
    )
    return selected or ("es", "en")


def resolve_overlapping_spans(spans: list[PIISpan]) -> list[PIISpan]:
    """Deterministic conflict resolution: higher priority wins, then longer span, then earlier start."""
    ordered = sorted(spans, key=lambda s: (-s.priority, -(s.end - s.start), s.start))
    accepted: list[PIISpan] = []
    for candidate in ordered:
        if candidate.start >= candidate.end:
            continue
        overlaps = any(
            not (candidate.end <= existing.start or candidate.start >= existing.end)
            for existing in accepted
        )
        if not overlaps:
            accepted.append(candidate)
    return sorted(accepted, key=lambda s: s.start)


class PIIAnonymizerEngine:
    """Unified 4-layer deterministic + NER PII anonymization engine."""

    def __init__(
        self,
        *,
        detectors: list[PIIDetector] | None = None,
        spacy_detector: SpacyNERDetector | None = None,
    ) -> None:
        self.spacy_detector = spacy_detector or SpacyNERDetector(preload=False)
        self._detectors: list[PIIDetector] = detectors or [
            BlocklistDetector(),
            # Imported lazily to keep constructor clean
            _make_structured_detector(),
            PhoneDetector(),
            self.spacy_detector,
        ]

    def preload(self) -> list[str]:
        return self.spacy_detector.preload_all()

    @property
    def loaded_models(self) -> list[str]:
        return self.spacy_detector.loaded_languages

    def redact_sync(
        self,
        text: str,
        *,
        vault_state: VaultState | None = None,
        language: LanguageOption = "auto",
        client_blocklist: list[str] | tuple[str, ...] = (),
    ) -> RedactionResult:
        if not text:
            return RedactionResult(redacted_text="", entity_counts={}, detections=[], languages_used=[])

        state = vault_state if vault_state is not None else VaultState()
        # Prevent placeholder collisions with pre-existing [TYPE_N] tags from earlier RAG vaults
        state.reserve_existing_placeholders(text)
        protected_ranges = [
            (m.start(), m.end()) for m in _EXISTING_PLACEHOLDER_RE.finditer(text)
        ]

        languages = resolve_languages(text, language)
        blocklist_tuple = tuple(b.strip() for b in client_blocklist if b and b.strip())

        raw_spans: list[PIISpan] = []
        for detector in self._detectors:
            raw_spans.extend(
                detector.detect(text, languages=languages, blocklist=blocklist_tuple)
            )

        if protected_ranges:
            raw_spans = [
                sp
                for sp in raw_spans
                if not any(
                    not (sp.end <= p_start or sp.start >= p_end)
                    for p_start, p_end in protected_ranges
                )
            ]

        accepted = resolve_overlapping_spans(raw_spans)
        if not accepted:
            return RedactionResult(
                redacted_text=text,
                entity_counts={},
                detections=[],
                languages_used=list(languages),
            )

        # Assign placeholders in left-to-right reading order for intuitive numbering ([PERSON_1], [PERSON_2])
        assignments: list[tuple[PIISpan, str]] = []
        counts: Counter[str] = Counter()
        detections: list[DetectionRecord] = []

        for span in accepted:
            placeholder = state.get_or_assign(span.entity_type, span.raw_value)
            assignments.append((span, placeholder))
            counts[span.entity_type] += 1
            detections.append(
                DetectionRecord(
                    entity_type=span.entity_type,
                    placeholder=placeholder,
                    source_layer=span.source_layer,
                    start=span.start,
                    end=span.end,
                )
            )

        # Apply replacements strictly right-to-left so character offsets never drift
        redacted = text
        for span, placeholder in reversed(assignments):
            redacted = redacted[: span.start] + placeholder + redacted[span.end :]

        return RedactionResult(
            redacted_text=redacted,
            entity_counts=dict(counts),
            detections=detections,
            languages_used=list(languages),
        )

    async def redact(
        self,
        text: str,
        *,
        vault_state: VaultState | None = None,
        language: LanguageOption = "auto",
        client_blocklist: list[str] | tuple[str, ...] = (),
    ) -> RedactionResult:
        return await asyncio.to_thread(
            self.redact_sync,
            text,
            vault_state=vault_state,
            language=language,
            client_blocklist=client_blocklist,
        )


def _make_structured_detector() -> PIIDetector:
    from app.privacy.detectors.structured import StructuredDetector

    return StructuredDetector()
