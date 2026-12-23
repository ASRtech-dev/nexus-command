from __future__ import annotations

import re
import unicodedata

from app.privacy.types import PIISpan


def _fold_with_index_map(text: str) -> tuple[str, list[int]]:
    """Return diacritic-stripped lowercase text and a map from folded index -> original index."""
    folded_chars: list[str] = []
    index_map: list[int] = []
    for orig_idx, ch in enumerate(text):
        decomposed = unicodedata.normalize("NFD", ch)
        for sub in decomposed:
            if unicodedata.category(sub) == "Mn":
                continue
            folded_chars.append(sub.lower())
            index_map.append(orig_idx)
    return "".join(folded_chars), index_map


def _fold_term(term: str) -> str:
    decomposed = unicodedata.normalize("NFD", term.strip())
    return "".join(ch.lower() for ch in decomposed if unicodedata.category(ch) != "Mn")


class BlocklistDetector:
    """Layer 1 (Priority 100): exact client company names, project codenames, and aliases."""

    PRIORITY = 100

    def detect(
        self,
        text: str,
        *,
        languages: tuple[str, ...],
        blocklist: tuple[str, ...],
    ) -> list[PIISpan]:
        del languages
        if not blocklist or not text:
            return []

        folded_text, index_map = _fold_with_index_map(text)
        if not folded_text:
            return []

        spans: list[PIISpan] = []
        unique_terms = sorted(
            {t for t in (_fold_term(item) for item in blocklist) if len(t) >= 2},
            key=len,
            reverse=True,
        )
        for term in unique_terms:
            parts = [re.escape(p) for p in re.split(r"[\s_-]+", term) if p]
            if not parts:
                continue
            expr = r"[\s_-]+".join(parts)
            pattern = re.compile(rf"(?<!\w){expr}(?!\w)")
            for match in pattern.finditer(folded_text):
                orig_start = index_map[match.start()]
                orig_end = index_map[match.end() - 1] + 1
                spans.append(
                    PIISpan(
                        start=orig_start,
                        end=orig_end,
                        entity_type="CLIENT_TERM",
                        raw_value=text[orig_start:orig_end],
                        priority=self.PRIORITY,
                        source_layer="blocklist",
                    )
                )
        return spans
