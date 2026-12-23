from __future__ import annotations

import logging
import re

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){11,30}\b", re.IGNORECASE)
_BEARER_RE = re.compile(
    r"Bearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+",
    re.IGNORECASE,
)
_PHONE_RE = re.compile(r"\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}")
_DNI_RE = re.compile(r"\b(?:[0-9]{8}|[XYZ]\d{7})[- ]?[A-Z]\b", re.IGNORECASE)


def _scrub_str(text: str) -> str:
    cleaned = _BEARER_RE.sub("Bearer [REDACTED_JWT]", text)
    cleaned = _EMAIL_RE.sub("[REDACTED_EMAIL]", cleaned)
    cleaned = _IBAN_RE.sub("[REDACTED_IBAN]", cleaned)
    cleaned = _PHONE_RE.sub("[REDACTED_PHONE]", cleaned)
    cleaned = _DNI_RE.sub("[REDACTED_ID]", cleaned)
    return cleaned


class PIISafeLogFilter(logging.Filter):
    """Defense-in-depth filter redacting emails, IBANs, phones, IDs and JWTs from logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = _scrub_str(record.msg)
        if record.args:
            if isinstance(record.args, dict):
                record.args = {
                    k: _scrub_str(v) if isinstance(v, str) else v
                    for k, v in record.args.items()
                }
            elif isinstance(record.args, tuple):
                record.args = tuple(
                    _scrub_str(v) if isinstance(v, str) else v for v in record.args
                )
        if isinstance(record.exc_text, str):
            record.exc_text = _scrub_str(record.exc_text)
        return True


def configure_logging() -> None:
    root = logging.getLogger()
    if not root.handlers:
        logging.basicConfig(
            level=logging.INFO,
            format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
        )
    pii_filter = PIISafeLogFilter()
    for handler in root.handlers:
        if not any(isinstance(f, PIISafeLogFilter) for f in handler.filters):
            handler.addFilter(pii_filter)
