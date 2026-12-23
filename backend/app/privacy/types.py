from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Protocol

EntityType = Literal[
    "CLIENT_TERM",
    "EMAIL",
    "IBAN",
    "TAX_ID",
    "CREDIT_CARD",
    "PHONE",
    "URL_HOST",
    "ADDRESS",
    "PERSON",
    "ORG",
    "LOCATION",
]

LanguageOption = Literal["auto", "es", "en", "de", "multi"]


@dataclass(frozen=True)
class PIISpan:
    start: int
    end: int
    entity_type: EntityType
    raw_value: str
    priority: int
    source_layer: str


@dataclass(frozen=True)
class DetectionRecord:
    entity_type: EntityType
    placeholder: str
    source_layer: str
    start: int
    end: int


@dataclass
class RedactionResult:
    redacted_text: str
    entity_counts: dict[str, int] = field(default_factory=dict)
    detections: list[DetectionRecord] = field(default_factory=list)
    languages_used: list[str] = field(default_factory=list)


class PIIDetector(Protocol):
    def detect(
        self,
        text: str,
        *,
        languages: tuple[str, ...],
        blocklist: tuple[str, ...],
    ) -> list[PIISpan]: ...
