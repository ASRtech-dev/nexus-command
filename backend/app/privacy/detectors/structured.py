from __future__ import annotations

import re

from app.privacy.types import PIISpan
from app.privacy.validators import (
    is_valid_es_cif,
    is_valid_es_dni_nie,
    is_valid_iban,
    is_valid_luhn,
    is_valid_mx_curp,
    is_valid_mx_rfc,
)

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){11,30}\b", re.IGNORECASE)
_ES_DNI_NIE_RE = re.compile(
    r"\b(?:[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}|[XYZKLM][- .]?[0-9]{1,2}\.?[0-9]{3}\.?[0-9]{2,3})[- ]?[A-Z]\b",
    re.IGNORECASE,
)
_ES_CIF_RE = re.compile(
    r"\b[ABCDEFGHJNPQRSUVW][- .]?\d{2}\.?\d{3}\.?\d{2}[- .]?[0-9A-J]\b",
    re.IGNORECASE,
)
_LABELED_CIF_RE = re.compile(
    r"\b(?:CIF|NIF)\s*[:#-]?\s*([ABCDEFGHJNPQRSUVW][- .]?\d{2}\.?\d{3}\.?\d{2}[- .]?[0-9A-J])\b",
    re.IGNORECASE,
)
_MX_CURP_RE = re.compile(r"\b[A-Z][AEIOUX][A-Z]{2}\d{6}[HM][A-Z]{5}[0-9A-Z]\d\b", re.IGNORECASE)
_MX_RFC_RE = re.compile(r"\b[A-Z&Ñ]{3,4}\d{6}[A-Z0-9]{3}\b", re.IGNORECASE)
_EU_VAT_RE = re.compile(
    r"\b(?:"
    r"DE\d{9}|"
    r"ES[A-Z0-9]\d{7}[A-Z0-9]|"
    r"FR[A-Z0-9]{2}\d{9}|"
    r"IT\d{11}|"
    r"NL\d{9}B\d{2}|"
    r"ATU\d{8}|"
    r"BE0?\d{9}|"
    r"PT\d{9}|"
    r"PL\d{10}|"
    r"CHE-\d{3}\.\d{3}\.\d{3}"
    r")\b",
    re.IGNORECASE,
)
_DE_STEUER_RE = re.compile(
    r"\b(?:Steuer-?ID|IdNr|Steuernummer)\s*[:#-]?\s*(\d[\d\s/-]{9,13}\d)\b",
    re.IGNORECASE,
)
_CREDIT_CARD_RE = re.compile(r"(?<!\+)\b(?:\d[\s-]?){13,19}\b")
_URL_RE = re.compile(r"https?://[^\s<>\"')\]\}]+", re.IGNORECASE)
_INTERNAL_HOST_RE = re.compile(
    r"\b[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:internal|local|corp|lan)\b",
    re.IGNORECASE,
)
_IPV4_RE = re.compile(
    r"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b"
)
_ADDRESS_PATTERNS = [
    # Spanish / Mexican street addresses
    re.compile(
        r"\b(?:Calle|C/|Avda?\.|Avenida|Plaza|Paseo|Blvd\.|Boulevard)\s+"
        r"[A-ZÁÉÍÓÚÑÜ][\wáéíóúñüÁÉÍÓÚÑÜ\s.\-]{1,45}?\s+\d{1,5}"
        r"(?:,\s*(?:C\.?P\.?\s*)?\d{5}(?:\s+[A-ZÁÉÍÓÚÑÜ][\wáéíóúñü\s\-]{1,25})?)?",
        re.IGNORECASE,
    ),
    # German street addresses (Straße / Str. / Platz / Weg / Allee)
    re.compile(
        r"\b[A-ZÄÖÜ][a-zäöüßA-ZÄÖÜ\-]{2,35}(?:straße|strasse|str\.|platz|weg|allee)\s+\d{1,5}[a-zA-Z]?"
        r"(?:,\s*\d{5}\s+[A-ZÄÖÜ][a-zäöüßA-ZÄÖÜ\-]{2,25})?",
        re.IGNORECASE,
    ),
    # English street addresses
    re.compile(
        r"\b\d{1,5}\s+[A-Z][\w\s.\-]{1,35}\s+(?:Street|St\.|Avenue|Ave\.|Road|Rd\.|Boulevard|Blvd\.|Lane|Ln\.|Drive|Dr\.)"
        r"(?:,\s*[A-Z][\w\s]{1,25})?",
        re.IGNORECASE,
    ),
]

_NAME_PART = r"[A-ZÁÉÍÓÚÑÜÄÖÜ][a-záéíóúñüäöüß]{1,24}"
_NAME_SEQ = (
    rf"({_NAME_PART}"
    rf"(?:\s+(?:(?:de|del|la|los|las|van|von)\s+)?{_NAME_PART}){{1,3}})"
)
_HONORIFIC_PERSON_RE = re.compile(
    rf"\b(?:Sr\.?|Sra\.?|Srta\.?|D\.|Dña\.?|Dr\.?|Dra\.?|Mr\.?|Mrs\.?|Ms\.?|Herr|Frau)\s+{_NAME_SEQ}"
)
_LABELED_PERSON_RE = re.compile(
    rf"\b(?:Contacto|Firmado|Atentamente|Responsable|Solicitante|Entrevistado|"
    rf"Contact|Signed\s+by|Prepared\s+by|Ansprechpartner)\s*[:\-]\s*{_NAME_SEQ}"
)
_NON_PERSON_CONTEXT_WORDS = frozenset(
    {
        "operations",
        "finance",
        "sales",
        "admin",
        "department",
        "team",
        "manager",
        "director",
        "system",
        "process",
        "support",
        "customer",
        "erp",
        "crm",
        "sap",
        "odoo",
        "excel",
        "n8n",
        "gemini",
        "fastapi",
    }
)


class StructuredDetector:
    """Layer 2 (Priority 95-75): checksum-validated structured identifiers, URLs, and addresses."""

    def detect(
        self,
        text: str,
        *,
        languages: tuple[str, ...],
        blocklist: tuple[str, ...],
    ) -> list[PIISpan]:
        del languages, blocklist
        spans: list[PIISpan] = []

        # Email (95)
        for m in _EMAIL_RE.finditer(text):
            spans.append(PIISpan(m.start(), m.end(), "EMAIL", m.group(0), 95, "structured"))

        # IBAN with Mod-97 checksum (95)
        for m in _IBAN_RE.finditer(text):
            val = m.group(0).strip()
            if is_valid_iban(val):
                spans.append(PIISpan(m.start(), m.end(), "IBAN", val, 95, "structured"))

        # Spanish DNI / NIE with Mod-23 checksum (90)
        for m in _ES_DNI_NIE_RE.finditer(text):
            if is_valid_es_dni_nie(m.group(0)):
                spans.append(PIISpan(m.start(), m.end(), "TAX_ID", m.group(0), 90, "structured"))

        # Spanish CIF (strict checksum OR explicit CIF/NIF label) (90)
        for m in _ES_CIF_RE.finditer(text):
            if is_valid_es_cif(m.group(0)):
                spans.append(PIISpan(m.start(), m.end(), "TAX_ID", m.group(0), 90, "structured"))
        for m in _LABELED_CIF_RE.finditer(text):
            start, end = m.span(1)
            spans.append(PIISpan(start, end, "TAX_ID", m.group(1), 90, "structured"))

        # Mexican CURP & RFC (90)
        for m in _MX_CURP_RE.finditer(text):
            if is_valid_mx_curp(m.group(0)):
                spans.append(PIISpan(m.start(), m.end(), "TAX_ID", m.group(0), 90, "structured"))
        for m in _MX_RFC_RE.finditer(text):
            if is_valid_mx_rfc(m.group(0)):
                spans.append(PIISpan(m.start(), m.end(), "TAX_ID", m.group(0), 90, "structured"))

        # EU/DE VAT & German Steuer-ID (90)
        for m in _EU_VAT_RE.finditer(text):
            spans.append(PIISpan(m.start(), m.end(), "TAX_ID", m.group(0), 90, "structured"))
        for m in _DE_STEUER_RE.finditer(text):
            start, end = m.span(1)
            spans.append(PIISpan(start, end, "TAX_ID", m.group(1), 90, "structured"))

        # Credit Card with Luhn check (90)
        for m in _CREDIT_CARD_RE.finditer(text):
            val = m.group(0).strip()
            if is_valid_luhn(val):
                spans.append(
                    PIISpan(m.start(), m.start() + len(val), "CREDIT_CARD", val, 90, "structured")
                )

        # URLs, internal hosts, IPv4 (80)
        for m in _URL_RE.finditer(text):
            raw = m.group(0).rstrip(".,;:")
            spans.append(PIISpan(m.start(), m.start() + len(raw), "URL_HOST", raw, 80, "structured"))
        for m in _INTERNAL_HOST_RE.finditer(text):
            spans.append(PIISpan(m.start(), m.end(), "URL_HOST", m.group(0), 80, "structured"))
        for m in _IPV4_RE.finditer(text):
            spans.append(PIISpan(m.start(), m.end(), "URL_HOST", m.group(0), 80, "structured"))

        # Contextual person-name reinforcement (honorifics & labeled fields, priority 78)
        for person_re in (_HONORIFIC_PERSON_RE, _LABELED_PERSON_RE):
            for m in person_re.finditer(text):
                raw_name = m.group(1).strip()
                words_lower = [w.lower() for w in raw_name.split()]
                if any(w in _NON_PERSON_CONTEXT_WORDS for w in words_lower):
                    continue
                start, end = m.span(1)
                spans.append(
                    PIISpan(start, end, "PERSON", raw_name, 78, "structured_person")
                )

        # Postal addresses (75)
        for addr_re in _ADDRESS_PATTERNS:
            for m in addr_re.finditer(text):
                raw = m.group(0).rstrip(".,;:")
                spans.append(
                    PIISpan(m.start(), m.start() + len(raw), "ADDRESS", raw, 75, "structured")
                )

        return spans
