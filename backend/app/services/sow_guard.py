from __future__ import annotations

import re
from typing import Any

# Numeric tokens that carry financial/KPI meaning (currency amounts, percentages,
# decimals, or numbers >= 10, while ignoring harmless markdown headings/list ordinals
# like "1.", "2.", "3." or fixed standard tags like "SOP 04", "SHA-256", "3Y", "10%").
_NUMBER_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9_/-])"
    r"(?:"
    r"(?:€|\$|EUR|USD)\s*(\d+(?:[.,]\d+)?)"
    r"|(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+[.,]\d+|\d{2,})\s*(?:%|€|\$|EUR|USD|h|hrs|hr|mo|m|months|meses|σ)?"
    r"|(\d)\s*(?:%|€|\$|EUR|USD)"
    r")"
    r"(?![A-Za-z0-9_/-])",
    re.IGNORECASE,
)

# Static structural tokens legitimately present in Nexus SOW prose/standards
_BENIGN_CONSTANTS = {
    0.0,
    1.0,
    2.0,
    3.0,
    4.0,
    5.0,
    6.0,
    10.0,  # 10% discount rate in 3Y NPV @ 10%
    12.0,  # 12 months/year
    15.0,  # 15% OPEX
    17.0,  # 17 methodologies
    24.0,  # 24h TTL
    30.0,  # 30-day sprint
    60.0,
    90.0,
    100.0,
    125.0,  # max RPN scale /125
    256.0,  # SHA-256
}


def _normalize_number(token: str) -> float | None:
    """Parse EU or US formatted number strings into float."""
    cleaned = token.strip()
    if not cleaned:
        return None
    # Distinguish thousand separators from decimal points:
    # e.g. "12,345.67" vs "12.345,67" vs "12,345" vs "12.5"
    if "," in cleaned and "." in cleaned:
        if cleaned.rfind(",") > cleaned.rfind("."):
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    elif "," in cleaned:
        parts = cleaned.split(",")
        if len(parts[-1]) == 3 and all(len(p) == 3 for p in parts[1:]):
            cleaned = "".join(parts)
        else:
            cleaned = cleaned.replace(",", ".")
    elif "." in cleaned:
        parts = cleaned.split(".")
        if len(parts) > 2 or (len(parts) == 2 and len(parts[-1]) == 3 and len(parts[0]) <= 3):
            # Could be European thousands like 12.500 or decimal 12.500 — check later
            cleaned = cleaned
    try:
        return float(cleaned)
    except ValueError:
        return None


def build_sow_placeholder_map(
    *,
    summary: dict[str, Any],
    meth_eval: dict[str, Any],
    retainer: float,
    currency: str,
) -> tuple[dict[str, str], set[float]]:
    """Return exact placeholder substitutions and the strict whitelist of allowed numbers."""
    annual = float(summary.get("total_annual_hard_savings", 0.0) or 0.0)
    npv = float(summary.get("npv_3yr", 0.0) or 0.0)
    impl_cost = float(summary.get("total_implementation_cost", 0.0) or 0.0)
    payback = summary.get("blended_payback_months")
    hours = float(summary.get("total_monthly_hours_saved", 0.0) or 0.0)
    quick_wins = int(summary.get("quick_wins_count", 0) or 0)
    opi_p = float(meth_eval["opi_p"]["score"])
    sigma = float(meth_eval["methodologies"]["sigma_copq"]["sigma_level"])
    dpmo = float(meth_eval["methodologies"]["sigma_copq"]["dpmo"])
    max_rpn = float(meth_eval["methodologies"]["pfmea"]["max_rpn"])

    payback_str = f"{payback} months" if payback is not None else "N/A"
    placeholders = {
        "{{ANNUAL_SAVINGS}}": f"{annual:,.2f} {currency}",
        "{{NPV_3YR}}": f"{npv:,.2f} {currency}",
        "{{IMPL_COST}}": f"{impl_cost:,.2f} {currency}",
        "{{PAYBACK}}": payback_str,
        "{{MONTHLY_RETAINER}}": f"{retainer:,.2f} {currency}",
        "{{HOURS_SAVED}}": f"{hours:.1f} hrs/mo",
        "{{QUICK_WINS}}": str(quick_wins),
        "{{OPI_P}}": f"{opi_p}/100",
        "{{SIGMA_LEVEL}}": f"{sigma}σ",
        "{{MAX_RPN}}": f"{int(max_rpn)}/125",
    }

    allowed: set[float] = set(_BENIGN_CONSTANTS)
    numeric_sources: list[float] = [
        annual,
        npv,
        impl_cost,
        retainer,
        hours,
        float(quick_wins),
        opi_p,
        sigma,
        dpmo,
        max_rpn,
    ]
    if payback is not None:
        numeric_sources.append(float(payback))
    if summary.get("net_annual_savings") is not None:
        numeric_sources.append(float(summary["net_annual_savings"]))
    if summary.get("blended_year1_roi_pct") is not None:
        numeric_sources.append(float(summary["blended_year1_roi_pct"]))
    for extra_key in (
        "annual_retainer_cost",
        "client_net_annual_savings",
        "client_npv_3yr",
        "client_payback_months",
        "monthly_wait_hours_exposed",
        "consultant_hourly_cost",
        "scenario_multiplier",
    ):
        if summary.get(extra_key) is not None:
            numeric_sources.append(float(summary[extra_key]))

    projection = summary.get("projection")
    if isinstance(projection, dict):
        for key in ("annual_hard_savings", "net_annual_savings", "npv_3yr", "payback_months"):
            if projection.get(key) is not None:
                numeric_sources.append(float(projection[key]))

    for val in numeric_sources:
        allowed.add(round(abs(val), 2))
        allowed.add(round(abs(val), 1))
        allowed.add(float(round(abs(val))))

    return placeholders, allowed


def find_unverified_numbers(text: str, allowed_numbers: set[float]) -> list[str]:
    """Return any numeric tokens in text that do not match the deterministic whitelist."""
    cleaned = re.sub(r"\{\{[A-Z0-9_]+\}\}", " ", text)
    cleaned = re.sub(r"\[[A-Z][A-Z0-9_]{1,24}_\d+\]", " ", cleaned)
    cleaned = re.sub(
        r"\b(?:SOP\s*\d+|SHA-?256|BPMN\s*2\.0|v\d+(?:\.\d+)*|202\d|3Y)\b",
        " ",
        cleaned,
        flags=re.IGNORECASE,
    )
    offending: list[str] = []
    for match in _NUMBER_TOKEN_RE.finditer(cleaned):
        raw_num = match.group(1) or match.group(2) or match.group(3)
        if not raw_num:
            continue
        parsed = _normalize_number(raw_num)
        if parsed is None:
            continue
        is_allowed = any(abs(parsed - ref) <= 0.05 for ref in allowed_numbers)
        if not is_allowed:
            alt_str = raw_num.replace(".", "").replace(",", ".")
            try:
                alt_val = float(alt_str)
                is_allowed = any(abs(alt_val - ref) <= 0.05 for ref in allowed_numbers)
            except ValueError:
                is_allowed = False
        if not is_allowed:
            offending.append(match.group(0).strip())
    return offending[:10]


def apply_sow_numeric_lock(
    llm_prose: str,
    *,
    placeholders: dict[str, str],
    allowed_numbers: set[float],
    deterministic_appendix_md: str,
) -> tuple[str | None, list[str]]:
    """Substitute locked {{...}} placeholders and reject any unverified numbers from LLM prose.

    Returns `(verified_markdown, [])` on success or `(None, offending_tokens)` on violation.
    """
    prose = (llm_prose or "").strip()
    if len(prose) < 30:
        return None, ["empty_or_short_llm_draft"]

    # Reject raw HTML or external markdown images inside LLM narrative (defense in depth)
    if re.search(r"!\[[^\]]*\]\(\s*https?://", prose, re.IGNORECASE):
        return None, ["blocked_external_markdown_image"]

    # First, validate numbers that the LLM wrote DIRECTLY before placeholder expansion
    offending: list[str] = []
    # Strip valid {{...}} placeholders before scanning raw LLM numbers
    prose_without_placeholders = re.sub(r"\{\{[A-Z0-9_]+\}\}", " ", prose)
    # Strip anonymized PII placeholders like [PERSON_1], [CLIENT_TERM_1]
    prose_without_placeholders = re.sub(
        r"\[[A-Z][A-Z0-9_]{1,24}_\d+\]", " ", prose_without_placeholders
    )
    # Strip harmless standards/versions like SOP 04, SHA-256, v4.5, BPMN 2.0, n8n
    prose_without_placeholders = re.sub(
        r"\b(?:SOP\s*\d+|SHA-?256|BPMN\s*2\.0|v\d+(?:\.\d+)*|202\d|3Y)\b",
        " ",
        prose_without_placeholders,
        flags=re.IGNORECASE,
    )

    for match in _NUMBER_TOKEN_RE.finditer(prose_without_placeholders):
        raw_num = match.group(1) or match.group(2) or match.group(3)
        if not raw_num:
            continue
        parsed = _normalize_number(raw_num)
        if parsed is None:
            continue
        # Check exact match (within 0.05 rounding tolerance) against deterministic allowed set
        is_allowed = any(abs(parsed - ref) <= 0.05 for ref in allowed_numbers)
        if not is_allowed:
            # Also try European thousands interpretation (e.g. "12.500" -> 12500.0)
            alt_str = raw_num.replace(".", "").replace(",", ".")
            try:
                alt_val = float(alt_str)
                is_allowed = any(abs(alt_val - ref) <= 0.05 for ref in allowed_numbers)
            except ValueError:
                is_allowed = False
        if not is_allowed:
            offending.append(match.group(0).strip())

    if offending:
        return None, offending[:10]

    # Expand deterministic placeholders in Python
    expanded = prose
    for key, val in placeholders.items():
        expanded = expanded.replace(key, val)

    # Always append the Python-computed CFO financial & scope tables verbatim
    combined = f"{expanded}\n\n---\n\n{deterministic_appendix_md}"
    return combined, []
