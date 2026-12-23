from __future__ import annotations

import logging
import re
import threading

import spacy
from spacy.language import Language

from app.privacy.types import EntityType, PIISpan

logger = logging.getLogger(__name__)

_MODEL_MAP: dict[str, str] = {
    "es": "es_core_news_sm",
    "en": "en_core_web_sm",
    "de": "de_core_news_sm",
}

_LABEL_TO_ENTITY: dict[str, tuple[EntityType, int]] = {
    "PER": ("PERSON", 70),
    "PERSON": ("PERSON", 70),
    "ORG": ("ORG", 60),
    "LOC": ("LOCATION", 50),
    "GPE": ("LOCATION", 50),
}

_PLACEHOLDER_RE = re.compile(r"^\[[A-Z_]+_\d+\]$")

# Technical, process-methodology, and architecture vocabulary that MUST NOT be redacted
SAFE_DOMAIN_TERMS: frozenset[str] = frozenset(
    {
        "fastapi",
        "postgresql",
        "postgres",
        "pgvector",
        "sqlite",
        "n8n",
        "docker",
        "docker compose",
        "react",
        "react flow",
        "typescript",
        "javascript",
        "python",
        "vite",
        "uvicorn",
        "pydantic",
        "sqlalchemy",
        "alembic",
        "langgraph",
        "pydanticai",
        "ollama",
        "whisper",
        "faster-whisper",
        "gemini",
        "gemini flash",
        "gemini pro",
        "google ai studio",
        "whatsapp",
        "slack",
        "telegram",
        "discord",
        "gmail",
        "google drive",
        "google calendar",
        "notion",
        "hubspot",
        "salesforce",
        "sap",
        "jira",
        "trello",
        "github",
        "make",
        "make.com",
        "twilio",
        "crm",
        "erp",
        "kpi",
        "kpis",
        "sla",
        "slas",
        "opi",
        "opi-t",
        "opi-p",
        "dcs",
        "rpn",
        "adr",
        "adrs",
        "gdpr",
        "rgpd",
        "lfpdppp",
        "iso 27001",
        "api",
        "apis",
        "rest",
        "rest api",
        "json",
        "jsonb",
        "webhook",
        "webhooks",
        "ocr",
        "rag",
        "llm",
        "llms",
        "pii",
        "iban",
        "cif",
        "nif",
        "dni",
        "nie",
        "rfc",
        "curp",
        "vat",
        "lean",
        "six sigma",
        "lean six sigma",
        "dmaic",
        "dmadv",
        "sipoc",
        "vsm",
        "pfmea",
        "fmea",
        "bpmn",
        "kaizen",
        "pdca",
        "toc",
        "bpr",
        "roi",
        "sme",
        "pyme",
        "pymes",
        "b2b",
        "uat",
        "nexus command",
        "nexus",
        "odoo",
        "holded",
        "factorial",
        "sage",
        "a3erp",
        "contasol",
        "teams",
        "outlook",
        "stripe",
        "excel",
        "power bi",
        "zapier",
    }
)


# Narrow subset safe for ORG substring suppression (excludes common SME words like pyme/sage/make/erp/crm)
_ORG_SUBSTRING_SAFE_TERMS: frozenset[str] = frozenset(
    {
        "fastapi",
        "postgresql",
        "postgres",
        "pgvector",
        "sqlite",
        "n8n",
        "docker",
        "docker compose",
        "react",
        "react flow",
        "typescript",
        "javascript",
        "python",
        "vite",
        "uvicorn",
        "pydantic",
        "sqlalchemy",
        "alembic",
        "langgraph",
        "pydanticai",
        "ollama",
        "whisper",
        "faster-whisper",
        "gemini",
        "gemini flash",
        "gemini pro",
        "google ai studio",
        "whatsapp",
        "slack",
        "telegram",
        "discord",
        "gmail",
        "google drive",
        "google calendar",
        "hubspot",
        "salesforce",
        "jira",
        "trello",
        "github",
        "twilio",
        "json",
        "jsonb",
        "webhook",
        "webhooks",
        "lean six sigma",
        "dmaic",
        "dmadv",
        "pfmea",
        "bpmn",
        "nexus command",
        "odoo",
        "holded",
        "factorial",
        "a3erp",
        "contasol",
        "outlook",
        "stripe",
        "excel",
        "power bi",
        "zapier",
    }
)

_SAFE_TERM_PATTERN = re.compile(
    r"(?<!\w)(?:"
    + "|".join(re.escape(term) for term in sorted(_ORG_SUBSTRING_SAFE_TERMS, key=len, reverse=True))
    + r")(?!\w)",
    re.IGNORECASE,
)

_SPACY_CHUNK_CHARS = 4000


class SpacyNERDetector:
    """Layer 4 (Priority 70-50): offline multi-language spaCy NER with thread-safe lazy loading."""

    def __init__(self, preload: bool = False) -> None:
        self._models: dict[str, Language] = {}
        self._lock = threading.Lock()
        if preload:
            self.preload_all()

    def preload_all(self) -> list[str]:
        with self._lock:
            for lang, model_name in _MODEL_MAP.items():
                if lang not in self._models:
                    try:
                        self._models[lang] = spacy.load(
                            model_name, disable=["parser", "lemmatizer", "attribute_ruler"]
                        )
                    except OSError:
                        logger.warning(
                            "spaCy model %s is not installed; skipping lang=%s", model_name, lang
                        )
            return sorted(self._models.keys())

    @property
    def loaded_languages(self) -> list[str]:
        with self._lock:
            return sorted(self._models.keys())

    def _get_model(self, lang: str) -> Language | None:
        with self._lock:
            if lang in self._models:
                return self._models[lang]
            model_name = _MODEL_MAP.get(lang)
            if not model_name:
                return None
            try:
                self._models[lang] = spacy.load(
                    model_name, disable=["parser", "lemmatizer", "attribute_ruler"]
                )
                return self._models[lang]
            except OSError:
                logger.warning("spaCy model %s unavailable at runtime", model_name)
                return None

    def _iter_chunks(self, text: str) -> list[tuple[int, str]]:
        if len(text) <= _SPACY_CHUNK_CHARS:
            return [(0, text)]
        chunks: list[tuple[int, str]] = []
        pos = 0
        n = len(text)
        while pos < n:
            end = min(n, pos + _SPACY_CHUNK_CHARS)
            if end < n:
                nl = text.rfind("\n", pos + _SPACY_CHUNK_CHARS // 2, end)
                sp = text.rfind(" ", pos + _SPACY_CHUNK_CHARS // 2, end)
                split_at = nl if nl != -1 else sp
                if split_at != -1:
                    end = split_at + 1
            chunks.append((pos, text[pos:end]))
            pos = end
        return chunks

    def detect(
        self,
        text: str,
        *,
        languages: tuple[str, ...],
        blocklist: tuple[str, ...],
    ) -> list[PIISpan]:
        del blocklist
        if not text:
            return []

        spans: list[PIISpan] = []
        chunks = self._iter_chunks(text)
        for lang in languages:
            nlp = self._get_model(lang)
            if nlp is None:
                continue
            for offset, chunk in chunks:
                doc = nlp(chunk)
                for ent in doc.ents:
                    mapped = _LABEL_TO_ENTITY.get(ent.label_)
                    if mapped is None:
                        continue
                    raw = ent.text.strip(" \t\n\r.,;:()[]{}\"'")
                    if len(raw) < 2:
                        continue
                    if _PLACEHOLDER_RE.match(raw):
                        continue
                    if raw.casefold() in SAFE_DOMAIN_TERMS:
                        continue
                    entity_type, priority = mapped
                    # Only suppress ORG spans containing strict technical product names
                    if entity_type == "ORG" and _SAFE_TERM_PATTERN.search(raw):
                        continue
                    lead_trim = len(ent.text) - len(ent.text.lstrip(" \t\n\r.,;:()[]{}\"'"))
                    start = offset + ent.start_char + lead_trim
                    end = start + len(raw)
                    spans.append(
                        PIISpan(
                            start=start,
                            end=end,
                            entity_type=entity_type,
                            raw_value=text[start:end],
                            priority=priority,
                            source_layer=f"spacy_ner:{lang}",
                        )
                    )
        return spans
