from __future__ import annotations

import re
import unicodedata
from collections import Counter

from app.privacy.validators import (
    is_valid_es_cif,
    is_valid_es_dni_nie,
    is_valid_iban,
    is_valid_luhn,
    is_valid_mx_curp,
    is_valid_mx_rfc,
)

_RAW_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_RAW_IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){11,30}\b", re.IGNORECASE)
_RAW_DNI_RE = re.compile(
    r"\b(?:[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}|[XYZKLM][- .]?[0-9]{1,2}\.?[0-9]{3}\.?[0-9]{2,3})[- ]?[A-Z]\b",
    re.IGNORECASE,
)
_RAW_CIF_RE = re.compile(
    r"\b[ABCDEFGHJNPQRSUVW][- .]?\d{2}\.?\d{3}\.?\d{2}[- .]?[0-9A-J]\b",
    re.IGNORECASE,
)
_RAW_CURP_RE = re.compile(r"\b[A-Z][AEIOUX][A-Z]{2}\d{6}[HM][A-Z]{5}[0-9A-Z]\d\b", re.IGNORECASE)
_RAW_RFC_RE = re.compile(r"\b[A-Z&Ñ]{3,4}\d{6}[A-Z0-9]{3}\b", re.IGNORECASE)
_RAW_EU_VAT_RE = re.compile(
    r"\b(?:DE\d{9}|ES[A-Z0-9]\d{7}[A-Z0-9]|FR[A-Z0-9]{2}\d{9}|IT\d{11}|"
    r"NL\d{9}B\d{2}|ATU\d{8}|BE0?\d{9}|PT\d{9}|PL\d{10}|CHE-\d{3}\.\d{3}\.\d{3})\b",
    re.IGNORECASE,
)
_RAW_CREDIT_CARD_RE = re.compile(r"(?<!\+)\b(?:\d[\s-]?){13,19}\b")
_RAW_MX_CLABE_RE = re.compile(r"\b(?:CLABE\s*[:#-]?\s*)(\d{18})\b", re.IGNORECASE)
_RAW_US_SSN_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
_RAW_E164_PHONE_RE = re.compile(r"\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}")
_RAW_ES_NAT_PHONE_RE = re.compile(r"\b(?:tel(?:[eé]fono)?|m[oó]vil|tlf\.?)\s*[:#-]?\s*[6789]\d{2}[\s.-]?\d{3}[\s.-]?\d{3}\b", re.IGNORECASE)


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFD", text)
    return "".join(ch.lower() for ch in decomposed if unicodedata.category(ch) != "Mn")


class EgressGuard:
    """Defense-in-depth zero-NLP assertion gate run immediately before outbound LLM HTTP egress."""

    def inspect(
        self,
        serialized_payload: str,
        *,
        client_blocklist: list[str] | tuple[str, ...] = (),
    ) -> dict[str, int]:
        """Return counts of surviving PII entity types (empty dict == safe to send)."""
        leaks: Counter[str] = Counter()

        emails = _RAW_EMAIL_RE.findall(serialized_payload)
        if emails:
            leaks["EMAIL"] += len(emails)

        for m in _RAW_IBAN_RE.finditer(serialized_payload):
            if is_valid_iban(m.group(0)):
                leaks["IBAN"] += 1

        for m in _RAW_DNI_RE.finditer(serialized_payload):
            if is_valid_es_dni_nie(m.group(0)):
                leaks["TAX_ID"] += 1

        for m in _RAW_CIF_RE.finditer(serialized_payload):
            if is_valid_es_cif(m.group(0)):
                leaks["TAX_ID"] += 1

        for m in _RAW_CURP_RE.finditer(serialized_payload):
            if is_valid_mx_curp(m.group(0)):
                leaks["TAX_ID"] += 1

        for m in _RAW_RFC_RE.finditer(serialized_payload):
            if is_valid_mx_rfc(m.group(0)):
                leaks["TAX_ID"] += 1

        eu_vats = _RAW_EU_VAT_RE.findall(serialized_payload)
        if eu_vats:
            leaks["TAX_ID"] += len(eu_vats)

        for m in _RAW_CREDIT_CARD_RE.finditer(serialized_payload):
            if is_valid_luhn(m.group(0).strip()):
                leaks["CREDIT_CARD"] += 1

        clabes = _RAW_MX_CLABE_RE.findall(serialized_payload)
        if clabes:
            leaks["IBAN"] += len(clabes)

        ssns = _RAW_US_SSN_RE.findall(serialized_payload)
        if ssns:
            leaks["TAX_ID"] += len(ssns)

        phones = _RAW_E164_PHONE_RE.findall(serialized_payload)
        if phones:
            leaks["PHONE"] += len(phones)

        nat_phones = _RAW_ES_NAT_PHONE_RE.findall(serialized_payload)
        if nat_phones:
            leaks["PHONE"] += len(nat_phones)

        if client_blocklist:
            folded_payload = _fold(serialized_payload)
            for term in client_blocklist:
                cleaned = _fold(term.strip())
                if len(cleaned) < 2:
                    continue
                parts = [re.escape(p) for p in re.split(r"[\s_-]+", cleaned) if p]
                if not parts:
                    continue
                expr = r"[\s_-]+".join(parts)
                matches = re.findall(rf"(?<!\w){expr}(?!\w)", folded_payload)
                if matches:
                    leaks["CLIENT_TERM"] += len(matches)

        return dict(leaks)
