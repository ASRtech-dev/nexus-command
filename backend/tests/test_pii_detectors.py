from __future__ import annotations

from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.validators import (
    is_valid_es_cif,
    is_valid_es_dni_nie,
    is_valid_iban,
    is_valid_luhn,
    is_valid_mx_curp,
    is_valid_mx_rfc,
)


def test_checksum_validators_accept_valid_and_reject_invalid() -> None:
    # Valid checksums
    assert is_valid_iban("ES91 2100 0418 4502 0005 1332")
    assert is_valid_iban("DE89 3704 0044 0532 0130 00")
    assert is_valid_es_dni_nie("12345678Z")
    assert is_valid_es_dni_nie("X1234567L")
    assert is_valid_es_cif("A28015865")
    assert is_valid_mx_curp("MELM830528HDFRLR09")
    assert is_valid_mx_rfc("AME980512AB3")
    assert is_valid_mx_rfc("MELM8305281H0")
    assert is_valid_luhn("4532 0151 1283 0366")

    # Invalid checksums must be rejected
    assert not is_valid_iban("ES00 2100 0418 4502 0005 1332")
    assert not is_valid_es_dni_nie("12345678A")
    assert not is_valid_es_cif("A28015860")
    assert not is_valid_luhn("4532 0151 1283 0367")


def test_detects_spain_entities(pii_engine: PIIAnonymizerEngine) -> None:
    text = (
        "Carlos Mendoza (DNI 12345678Z, NIE X1234567L, CIF B12345678, A28015865, "
        "IBAN ES91 2100 0418 4502 0005 1332, Tel +34 612 345 678, "
        "carlos@acmelogistica.example) trabaja en Calle Gran Vía 42, 28013 Madrid."
    )
    res = pii_engine.redact_sync(text, language="es")
    for raw in (
        "12345678Z",
        "X1234567L",
        "B12345678",
        "A28015865",
        "ES91 2100 0418 4502 0005 1332",
        "+34 612 345 678",
        "carlos@acmelogistica.example",
        "Calle Gran Vía 42",
        "Carlos Mendoza",
    ):
        assert raw not in res.redacted_text, f"Raw PII leaked: {raw}"


def test_detects_mexico_entities(pii_engine: PIIAnonymizerEngine) -> None:
    text = (
        "Cliente con RFC AME980512AB3, representante RFC MELM8305281H0 y "
        "CURP MELM830528HDFRLR09, contacto +52 55 1234 5678."
    )
    res = pii_engine.redact_sync(text, language="es")
    for raw in ("AME980512AB3", "MELM8305281H0", "MELM830528HDFRLR09", "+52 55 1234 5678"):
        assert raw not in res.redacted_text
    assert res.entity_counts.get("TAX_ID", 0) >= 3
    assert res.entity_counts.get("PHONE", 0) >= 1


def test_detects_germany_and_eu_entities(pii_engine: PIIAnonymizerEngine) -> None:
    text = (
        "Hans Müller (IBAN DE89 3704 0044 0532 0130 00, USt-IdNr DE123456789, "
        "Steuer-ID: 12 345 678 901, VAT FR12345678901, NL123456789B01, "
        "Tel +49 30 901820) wohnt in der Friedrichstraße 123, 10117 Berlin."
    )
    res = pii_engine.redact_sync(text, language="de")
    for raw in (
        "Hans Müller",
        "DE89 3704 0044 0532 0130 00",
        "DE123456789",
        "12 345 678 901",
        "FR12345678901",
        "NL123456789B01",
        "+49 30 901820",
        "Friedrichstraße 123",
    ):
        assert raw not in res.redacted_text, f"German/EU PII leaked: {raw}"


def test_detects_english_internal_hosts_and_client_blocklist(pii_engine: PIIAnonymizerEngine) -> None:
    text = (
        "Sarah Connor at acme logistica (Proyecto Fenix) calls https://erp.acme.internal/api "
        "from 192.168.10.45 and phone +44 20 7946 0958 / +1 415 555 0199."
    )
    res = pii_engine.redact_sync(
        text,
        language="en",
        client_blocklist=["Acme Logística", "Proyecto Fénix"],
    )
    for raw in (
        "Sarah Connor",
        "acme logistica",
        "Proyecto Fenix",
        "https://erp.acme.internal/api",
        "192.168.10.45",
        "+44 20 7946 0958",
        "+1 415 555 0199",
    ):
        assert raw not in res.redacted_text
    assert "[CLIENT_TERM_1]" in res.redacted_text
    assert "[CLIENT_TERM_2]" in res.redacted_text


def test_preserves_safe_technical_domain_terms(pii_engine: PIIAnonymizerEngine) -> None:
    text = (
        "La arquitectura usa FastAPI, PostgreSQL, pgvector, n8n, Docker, WhatsApp, "
        "CRM, ERP, OPI-T, GDPR, RGPD y Lean Six Sigma."
    )
    res = pii_engine.redact_sync(text, language="multi")
    for term in (
        "FastAPI",
        "PostgreSQL",
        "pgvector",
        "n8n",
        "Docker",
        "WhatsApp",
        "CRM",
        "ERP",
        "GDPR",
        "RGPD",
    ):
        assert term in res.redacted_text, f"Technical term wrongly redacted: {term}"
