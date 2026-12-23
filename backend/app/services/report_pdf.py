from __future__ import annotations

import hashlib
import html
import json
import math
import re
import unicodedata
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import markdown as md
from jinja2 import Environment, FileSystemLoader
from weasyprint import HTML

RENDERER_VERSION = "nexus-pdf-renderer 2.0.0"
_TEMPLATE_DIR = Path(__file__).resolve().parent / "report_templates"
_ENV = Environment(
    loader=FileSystemLoader(str(_TEMPLATE_DIR)),
    autoescape=True,
    trim_blocks=True,
    lstrip_blocks=True,
)
_SAFE_CSS_TYPE_RE = re.compile(r"[^a-zA-Z0-9_\- ]+")
_CLASS_TOKEN_RE = re.compile(r"[^A-Za-z0-9_-]+")
_CSS_SAFE_CHARS = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:;-_/()&+#%"
)
_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")
_DOSSIER_SCHEMA = "nexus.dossier.v1"
_SVG_MAX_STEPS = 25
_SVG_STEPS_PER_ROW = 6
_EMOJI_REPLACEMENTS = {"\U0001f525": "▲ "}  # fire -> triangle marker (constraint)

REPORT_TYPE_LABELS: dict[str, str] = {
    "executive_summary": "Executive Process & ROI Dossier",
    "roi_summary": "Commercial Proposal & SOW",
    "program_status": "Program Status Report",
    "process_audit": "Process & Lean Audit",
    "release_readiness": "Release Readiness Report",
    "roi_audit": "Automation ROI Audit",
}


def report_type_label(report_type: str | None) -> str:
    key = (report_type or "").strip()
    if key in REPORT_TYPE_LABELS:
        return REPORT_TYPE_LABELS[key]
    cleaned = _SAFE_CSS_TYPE_RE.sub("", key).replace("_", " ").replace("-", " ").strip()
    return cleaned.title() if cleaned else "Sealed Report"


def is_dossier_snapshot(opi_snapshot: Any) -> bool:
    if not isinstance(opi_snapshot, dict):
        return False
    dossier = opi_snapshot.get("dossier")
    return isinstance(dossier, dict) and dossier.get("schema") == _DOSSIER_SCHEMA


def _canonicalize_value(value: Any) -> Any:
    """Recursively normalize floats (-0.0 -> 0.0, reject NaN/Inf) & Unicode NFC for SHA-256."""
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(
                "Non-finite float (NaN/Infinity) is prohibited in sealed SOP 04 reports."
            )
        return 0.0 if value == 0.0 else value
    if isinstance(value, str):
        return unicodedata.normalize("NFC", value)
    if isinstance(value, list):
        return [_canonicalize_value(item) for item in value]
    if isinstance(value, dict):
        return {
            unicodedata.normalize("NFC", str(k)): _canonicalize_value(v)
            for k, v in value.items()
        }
    return unicodedata.normalize("NFC", str(value))


def _deny_external_url_fetcher(url: str, *_args: Any, **_kwargs: Any) -> dict[str, Any]:
    """Strict zero-egress URL fetcher preventing WeasyPrint SSRF and local file:// disclosure."""
    raise ValueError(f"External and local resource fetching is disabled in sealed PDFs: {url}")


def compute_report_hash(
    *,
    client_id: str,
    title: str,
    report_type: str,
    content_markdown: str,
    opi_snapshot: dict[str, Any],
    previous_report_id: str | None = None,
    adjustment_reason: str | None = None,
) -> str:
    """Canonical sorted-JSON SHA-256 digest sealing report content + governance snapshot."""
    canonical_payload = _canonicalize_value(
        {
            "adjustment_reason": adjustment_reason or "",
            "client_id": client_id,
            "content_markdown": content_markdown,
            "opi_snapshot": opi_snapshot,
            "previous_report_id": previous_report_id or "",
            "report_type": report_type,
            "title": title,
        }
    )
    serialized = json.dumps(
        canonical_payload,
        sort_keys=True,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


# ======================= Presentation layer (not part of the hash) =======================


def _css_string(value: str) -> str:
    """Escape arbitrary text for a double-quoted CSS string (hex escapes for anything unusual)."""
    out: list[str] = []
    for ch in value:
        if ch in _CSS_SAFE_CHARS:
            out.append(ch)
        else:
            out.append(f"\\{ord(ch):x} ")
    return "".join(out)


def _strip_unrenderable(text: str) -> str:
    """Drop astral-plane emoji / variation selectors the bundled DejaVu fonts cannot draw."""
    for src, dst in _EMOJI_REPLACEMENTS.items():
        text = text.replace(src, dst)
    return "".join(ch for ch in text if ord(ch) < 0x1F000 and ch not in ("️", "‍"))


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return float(value)


def _money(value: Any, currency: str) -> str:
    v = _num(value)
    if v is None:
        return "n/a"
    symbol = {"EUR": "€", "USD": "$", "GBP": "£"}.get(currency)
    amount = f"{abs(v):,.0f}"
    sign = "−" if v < 0 else ""
    return f"{sign}{symbol}{amount}" if symbol else f"{sign}{amount} {currency}"


def _plain(value: Any, fmt: str = "{:,.1f}", suffix: str = "") -> str:
    v = _num(value)
    if v is None:
        return "n/a"
    return fmt.format(v) + suffix


def _minutes(value: Any) -> str:
    v = _num(value)
    if v is None:
        return "–"
    if v >= 120:
        return f"{v / 60:,.1f} h"
    return f"{v:,.1f} min" if v % 1 else f"{v:,.0f} min"


def _months(value: Any) -> str:
    v = _num(value)
    return "not reached" if v is None else f"{v:,.1f} months"


def _str(value: Any, default: str = "") -> str:
    if value is None:
        return default
    return _strip_unrenderable(str(value))


def _dicts(value: Any) -> list[dict[str, Any]]:
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def _wrap(label: str, width: int, max_lines: int) -> list[str]:
    lines: list[str] = []
    current = ""
    for word in label.split():
        while len(word) > width:
            if current:
                lines.append(current)
                current = ""
            lines.append(word[: width - 1] + "-")
            word = word[width - 1 :]
        candidate = f"{current} {word}".strip()
        if len(candidate) <= width:
            current = candidate
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        lines[-1] = lines[-1][: max(1, width - 1)].rstrip() + "…"
    return lines or [""]


_SVG_FILL = {"VA": "#dcfce7", "BNVA": "#fef3c7", "BVA": "#fef3c7", "NVA": "#fee2e2"}
_SVG_STROKE = {"VA": "#16a34a", "BNVA": "#d97706", "BVA": "#d97706", "NVA": "#dc2626"}


def _svg_flow(steps: list[dict[str, Any]], *, to_be: bool = False) -> str:
    """Deterministic inline SVG swimlane (lanes = roles, columns = sequence).

    Labels are XML-escaped; no href/xlink/external references are emitted. Returns "" when
    there is nothing to draw or more than _SVG_MAX_STEPS steps (table-only fallback).
    """
    steps = [s for s in steps if isinstance(s, dict)]
    if not steps or len(steps) > _SVG_MAX_STEPS:
        return ""
    esc = partial(html.escape, quote=True)
    lanes: list[str] = []
    for s in steps:
        lane = _str(s.get("lane"), "Operations")[:60] or "Operations"
        if lane not in lanes:
            lanes.append(lane)

    width, lane_label_w, lane_h, box_h = 680.0, 104.0, 48.0, 34.0
    rows = [steps[i : i + _SVG_STEPS_PER_ROW] for i in range(0, len(steps), _SVG_STEPS_PER_ROW)]
    cols = min(len(steps), _SVG_STEPS_PER_ROW)
    col_w = (width - lane_label_w - 8.0) / cols
    box_w = col_w - 18.0
    chars = max(8, int(box_w / 4.6))
    svgs: list[str] = []
    for row_index, row in enumerate(rows):
        height = lane_h * len(lanes) + 4.0
        parts: list[str] = [
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width:.0f} {height:.0f}" '
            f'width="{width:.0f}" height="{height:.0f}" font-family="DejaVu Sans" role="img">'
        ]
        for li, lane in enumerate(lanes):
            y = 2.0 + li * lane_h
            fill = "#f8fafc" if li % 2 == 0 else "#ffffff"
            parts.append(
                f'<rect x="0" y="{y:.1f}" width="{width:.0f}" height="{lane_h:.0f}" '
                f'fill="{fill}" stroke="#e2e8f0" stroke-width="0.8"/>'
            )
            parts.append(
                f'<rect x="0" y="{y:.1f}" width="{lane_label_w - 6:.0f}" height="{lane_h:.0f}" '
                f'fill="#0b1f3a"/>'
            )
            label_lines = _wrap(lane, 17, 3)
            ly = y + lane_h / 2 - (len(label_lines) - 1) * 5.5 + 3
            for k, line in enumerate(label_lines):
                parts.append(
                    f'<text x="8" y="{ly + k * 11:.1f}" font-size="8.2" fill="#ffffff" '
                    f'font-weight="bold">{esc(line)}</text>'
                )
        positions: list[tuple[float, float]] = []
        for ci, s in enumerate(row):
            seq = row_index * _SVG_STEPS_PER_ROW + ci + 1
            lane = _str(s.get("lane"), "Operations")[:60] or "Operations"
            li = lanes.index(lane)
            x = lane_label_w + 4.0 + ci * col_w + 9.0
            y = 2.0 + li * lane_h + (lane_h - box_h) / 2
            positions.append((x, y))
            eliminated = bool(s.get("eliminated"))
            bottleneck = bool(s.get("bottleneck")) and not eliminated
            va = _str(s.get("value_class"))
            dash = ""
            if eliminated:
                fill, stroke, dash, txt = "#f1f5f9", "#94a3b8", ' stroke-dasharray="3,2"', "#94a3b8"
            elif to_be:
                automated = bool(s.get("automated"))
                fill = "#dbeafe" if automated else "#ffffff"
                stroke, txt = ("#1d4ed8" if automated else "#475569"), "#0f172a"
            else:
                fill = _SVG_FILL.get(va, "#ffffff")
                stroke, txt = _SVG_STROKE.get(va, "#475569"), "#0f172a"
            if bottleneck:
                stroke = "#b91c1c"
            sw = "2.2" if bottleneck else "1"
            parts.append(
                f'<rect x="{x:.1f}" y="{y:.1f}" width="{box_w:.1f}" height="{box_h:.0f}" rx="4" '
                f'fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{dash}/>'
            )
            parts.append(
                f'<circle cx="{x:.1f}" cy="{y:.1f}" r="6.5" fill="#0b1f3a"/>'
                f'<text x="{x:.1f}" y="{y + 2.6:.1f}" font-size="7" fill="#ffffff" '
                f'text-anchor="middle" font-weight="bold">{seq}</text>'
            )
            name_lines = _wrap(_str(s.get("name")), chars, 3)
            ty = y + box_h / 2 - (len(name_lines) - 1) * 4.6 + 2.6
            for k, line in enumerate(name_lines):
                parts.append(
                    f'<text x="{x + box_w / 2:.1f}" y="{ty + k * 9.2:.1f}" font-size="7.4" '
                    f'fill="{txt}" text-anchor="middle">{esc(line)}</text>'
                )
            if eliminated:
                parts.append(
                    f'<line x1="{x + 4:.1f}" y1="{y + box_h / 2:.1f}" x2="{x + box_w - 4:.1f}" '
                    f'y2="{y + box_h / 2:.1f}" stroke="#64748b" stroke-width="1.1"/>'
                )
        for ci in range(len(positions) - 1):
            (x1, y1), (x2, y2) = positions[ci], positions[ci + 1]
            sx, sy = x1 + box_w, y1 + box_h / 2
            ex, ey = x2, y2 + box_h / 2
            mx = (sx + ex) / 2
            parts.append(
                f'<path d="M{sx:.1f},{sy:.1f} L{mx:.1f},{sy:.1f} L{mx:.1f},{ey:.1f} '
                f'L{ex - 4:.1f},{ey:.1f}" fill="none" stroke="#334155" stroke-width="1"/>'
                f'<path d="M{ex - 5:.1f},{ey - 3:.1f} L{ex:.1f},{ey:.1f} '
                f'L{ex - 5:.1f},{ey + 3:.1f} Z" fill="#334155"/>'
            )
        if row_index < len(rows) - 1:
            parts.append(
                f'<text x="{width - 4:.0f}" y="{height - 5:.0f}" font-size="6.8" fill="#64748b" '
                f'text-anchor="end">continues →</text>'
            )
        parts.append("</svg>")
        svgs.append("".join(parts))
    return "\n".join(svgs)


def _markdown_to_html(content_markdown: str) -> str:
    # Escape raw HTML tags before Markdown conversion so untrusted HTML cannot inject into PDF
    escaped_md = html.escape(_strip_unrenderable(content_markdown), quote=False)
    body_html = md.markdown(escaped_md, extensions=["tables", "fenced_code", "nl2br"])
    body_html = body_html.replace("<li>[ ] ", '<li class="task">☐ ')
    return body_html.replace("<li>[x] ", '<li class="task">☑ ')


def _narrative_from_markdown(content_markdown: str) -> list[str]:
    bullets: list[str] = []
    in_section = False
    for raw in content_markdown.splitlines():
        line = raw.strip()
        if line.startswith("## "):
            if in_section:
                break
            in_section = line[3:].strip().lower() == "executive summary"
            continue
        if in_section and line.startswith("- "):
            bullets.append(_strip_unrenderable(_BOLD_RE.sub(r"\1", line[2:].strip())))
    return bullets[:8]


def _change(before: float | None, after: float | None, *, pct: bool) -> str:
    if before is None or after is None:
        return "–"
    delta = after - before
    if pct and before:
        return f"{delta / before * 100:+.0f}%"
    return f"{delta:+.1f}"


def _sub(container: dict[str, Any], key: str) -> dict[str, Any]:
    value = container.get(key)
    return value if isinstance(value, dict) else {}


def _neg_money(value: Any, currency: str) -> str:
    v = _num(value)
    if v is None:
        return "n/a"
    return _money(-abs(v), currency) if v else _money(0, currency)


def _dossier_view(dossier: dict[str, Any], content_markdown: str) -> dict[str, Any]:
    currency = _str(dossier.get("currency"), "EUR")[:3] or "EUR"
    kpis, roi = _sub(dossier, "kpis"), _sub(dossier, "roi")
    meth, comp = _sub(dossier, "methodology"), _sub(dossier, "comparison")

    def money(key: str) -> str:
        return _money(roi.get(key), currency)

    as_is_steps = [
        {
            "name": _str(s.get("name")),
            "lane": _str(s.get("lane")),
            "value_class": _CLASS_TOKEN_RE.sub("", _str(s.get("value_class"))),
            "value_class_label": _str(s.get("value_class_label"), "n/a"),
            "time": _minutes(s.get("time_min")),
            "wait": _minutes(s.get("wait_min")),
            "action": _str(s.get("action")),
            "bottleneck": bool(s.get("bottleneck")),
            "eliminated": bool(s.get("eliminated")),
            "savings": _money(s.get("annual_savings"), currency)
            if _num(s.get("annual_savings"))
            else "–",
            "savings_value": _num(s.get("annual_savings")) or 0.0,
        }
        for s in _dicts(dossier.get("as_is_steps"))
    ]
    top_opportunities = sorted(
        (s for s in as_is_steps if s["savings_value"] > 0),
        key=lambda s: -s["savings_value"],
    )[:3]
    process, company = _sub(dossier, "process"), _sub(dossier, "company")
    run = _sub(dossier, "analysis_run")
    scope = [
        ("Company", _str(company.get("name"))),
        ("Industry / country", " · ".join(
            x for x in (_str(company.get("industry")), _str(company.get("country"))) if x
        )),
        ("Process", _str(process.get("name"))),
        ("Department", _str(process.get("department"))),
        ("Monthly volume", _plain(process.get("volume_per_month"), "{:,.0f}", " cases")),
        ("Error / rework rate", _plain(process.get("error_rate_pct"), suffix="%")),
        ("Analysis run", _str(run.get("id"))[:8] or "n/a"),
    ]
    to_be_steps = _dicts(dossier.get("to_be_steps"))

    lt_before = _num(comp.get("lead_time_before_min"))
    lt_after = _num(comp.get("lead_time_after_min"))
    op_before, op_after = _num(comp.get("opi_p_before")), _num(comp.get("opi_p_after"))
    n_before, n_after = len(as_is_steps), len(to_be_steps)
    compare = [
        {
            "label": "Lead time (work + waiting)",
            "before": _minutes(lt_before),
            "after": _minutes(lt_after),
            "change": _change(lt_before, lt_after, pct=True),
        },
        {
            "label": "OPI-P process health (0-100)",
            "before": _plain(op_before),
            "after": _plain(op_after),
            "change": _change(op_before, op_after, pct=False),
        },
        {
            "label": "Number of steps",
            "before": str(n_before),
            "after": str(n_after) if n_after else "–",
            "change": f"{n_after - n_before:+d}" if n_after else "–",
        },
    ]

    kpi_tiles = [
        {
            "label": "Gross savings / yr",
            "value": _money(kpis.get("annual_hard_savings"), currency),
            "note": "Labour + cost of poor quality",
        },
        {
            "label": "3-year NPV",
            "value": _money(kpis.get("npv_3yr"), currency),
            "note": "Net of OPEX, 10% discount",
        },
        {
            "label": "Payback",
            "value": _months(kpis.get("payback_months")),
            "note": "Operational, net of OPEX",
        },
        {
            "label": "OPI-P health",
            "value": f"{_plain(kpis.get('opi_p'))}/100",
            "note": _str(kpis.get("opi_p_status")).capitalize() or "Process health index",
        },
    ]

    var_pct = _plain(meth.get("vsm_value_add_ratio_pct"), suffix="%")
    findings = [
        {
            "method": "Six Sigma / COPQ",
            "finding": f"{_plain(meth.get('sigma_level'))} sigma · "
            f"{_plain(meth.get('dpmo'), '{:,.0f}')} DPMO · first-pass yield "
            f"{_plain(meth.get('first_pass_yield_pct'), suffix='%')}",
            "meaning": f"Cost of poor quality is about {_money(meth.get('annual_copq'), currency)} "
            "per year (rework and errors).",
        },
        {
            "method": "PFMEA",
            "finding": f"Max RPN {_plain(meth.get('pfmea_max_rpn'), '{:,.0f}')} · "
            f"{_plain(meth.get('pfmea_critical_modes'), '{:,.0f}')} critical failure mode(s)",
            "meaning": "The highest-risk failure modes need a control before automation.",
        },
        {
            "method": "Theory of Constraints",
            "finding": _str(meth.get("toc_bottleneck"), "n/a"),
            "meaning": "Main bottleneck (waiting time at this step: "
            f"{_minutes(meth.get('toc_bottleneck_wait_min'))}). Improve it first.",
        },
        {
            "method": "BPR check",
            "finding": "Redesign required" if meth.get("bpr_required") else "No redesign required",
            "meaning": _str(meth.get("bpr_verdict")),
        },
        {
            "method": "Value Stream Mapping",
            "finding": f"Lead time {_minutes(meth.get('vsm_lead_time_min'))} · value-add "
            f"ratio {var_pct}",
            "meaning": f"Only {var_pct} of the elapsed time is active work; the rest is waiting.",
        },
    ]

    opex_rate = _plain(roi.get("opex_rate_pct"), "{:,.0f}")
    disc_rate = _plain(roi.get("discount_rate_pct"), "{:,.0f}")
    projection = roi.get("projection") if isinstance(roi.get("projection"), dict) else {}
    capture = projection.get("capture_rate")
    capture_txt = f"{float(capture):.0%}" if isinstance(capture, int | float) else "n/a"
    roi_rows = [
        ("Projected net annual savings", _money(projection.get("net_annual_savings"), currency),
         f"Conservative: {capture_txt} of the modeled savings realised, minus OPEX", "total"),
        ("Projected 3-year NPV", _money(projection.get("npv_3yr"), currency),
         "Conservative projection, same discount rate", ""),
        ("Projected payback", _months(projection.get("payback_months")),
         "Implementation cost / conservative monthly net savings", ""),
        ("Gross annual savings (design ceiling)", money("total_annual_hard_savings"),
         "Labour hours saved + cost of poor quality, full model", ""),
        ("Maintenance OPEX", _neg_money(roi.get("annual_maintenance_opex"), currency),
         f"{opex_rate}% per year of the automation build cost", ""),
        ("Net annual savings", money("net_annual_savings"), "Gross savings minus OPEX", "total"),
        ("Governance retainer", _neg_money(roi.get("annual_retainer_cost"), currency),
         "Monthly retainer × 12", ""),
        ("Client net annual savings", money("client_net_annual_savings"),
         "Net savings minus retainer", "total"),
        ("Implementation cost (one-off)", money("total_implementation_cost"),
         "Estimated build effort × consultant rate", ""),
        ("3-year NPV", money("npv_3yr"), f"Net savings, {disc_rate}% discount rate", "total"),
        ("Client 3-year NPV", money("client_npv_3yr"), "Client net savings, same rate", ""),
        ("Payback (operational)", _months(roi.get("blended_payback_months")),
         "Implementation cost / monthly net savings", ""),
        ("Payback (client, incl. retainer)", _months(roi.get("client_payback_months")),
         "Implementation cost / monthly client net savings", ""),
    ]
    assumptions = [
        ("Process staff hourly rate", _money(roi.get("hourly_rate"), currency) + " / h"),
        ("Consultant hourly rate", _money(roi.get("consultant_hourly_cost"), currency) + " / h"),
        ("Volume scenario multiplier", _plain(roi.get("scenario_multiplier"), "{:,.2f}", "×")),
        ("Monthly hours released", _plain(roi.get("total_monthly_hours_saved"), suffix=" h")),
        ("Quick wins identified", _plain(roi.get("quick_wins_count"), "{:,.0f}")),
        ("Maintenance OPEX rate", f"{opex_rate}%"),
        ("Discount rate (NPV)", f"{disc_rate}%"),
    ]

    raci = _sub(dossier, "raci")
    raci_roles = [_str(r) for r in raci.get("roles", []) if isinstance(r, str)][:6]
    raci_rows = [
        {
            "activity": _str(r.get("activity")),
            "cells": [_str(c) for c in (r.get("cells") or [])][: len(raci_roles)],
        }
        for r in _dicts(raci.get("rows"))
    ]
    return {
        "currency": currency,
        "kpis": kpi_tiles,
        "narrative": _narrative_from_markdown(content_markdown),
        "compare": compare,
        "graph_comparison_narrative": _sub(dossier, "graph_comparison_narrative"),
        "projected_to_be": bool(comp.get("projected_to_be")),
        "as_is_steps": as_is_steps,
        "to_be_steps": to_be_steps,
        "top_opportunities": top_opportunities,
        "scope": [{"label": a, "value": b} for a, b in scope if b],
        "findings": findings,
        "roi_rows": [
            {"label": a, "value": b, "basis": c, "cls": d} for a, b, c, d in roi_rows
        ],
        "assumptions": [{"label": a, "value": b} for a, b in assumptions],
        "risks": [
            {"risk": _str(r.get("risk")), "control": _str(r.get("control"))}
            for r in _dicts(dossier.get("risks_controls"))
        ],
        "next_steps": [_str(s) for s in dossier.get("next_steps", []) if isinstance(s, str)],
        "raci_roles": raci_roles,
        "raci_rows": raci_rows,
    }


def _build_render_context(
    *,
    title: str,
    client_name: str,
    report_type: str,
    content_markdown: str,
    snapshot_hash: str,
    created_by: str,
    created_at: datetime,
    previous_report_id: str | None = None,
    adjustment_reason: str | None = None,
    opi_snapshot: dict[str, Any] | None = None,
    report_id: str | None = None,
) -> dict[str, Any]:
    """Pure view-model builder: reads only sealed fields + created_by/created_at."""
    sealed_at = (
        created_at.astimezone(UTC) if created_at.tzinfo else created_at.replace(tzinfo=UTC)
    ).strftime("%Y-%m-%d %H:%M UTC")
    short_hash = f"{snapshot_hash[:8]}…{snapshot_hash[-6:]}" if snapshot_hash else "n/a"
    label = report_type_label(report_type)
    snapshot = opi_snapshot if isinstance(opi_snapshot, dict) else {}
    dossier = snapshot.get("dossier") if is_dossier_snapshot(snapshot) else None
    safe_client = _str(client_name, "Company")
    context: dict[str, Any] = {
        "css": (_TEMPLATE_DIR / "report.css").read_text(encoding="utf-8"),
        "css_header": _css_string(f"{label.upper()}  ·  {safe_client}"),
        "css_footer": _css_string(
            f"{safe_client}  ·  {snapshot_hash[:12]}  ·  Sealed {sealed_at}"
        ),
        "title": _str(title),
        "cover_title": _str(title),
        "client_name": safe_client,
        "report_type": _SAFE_CSS_TYPE_RE.sub("", report_type or "") or "report",
        "report_type_label": label,
        "snapshot_hash": snapshot_hash,
        "short_hash": short_hash,
        "created_by": _str(created_by),
        "sealed_at": sealed_at,
        "previous_report_id": previous_report_id,
        "adjustment_reason": _str(adjustment_reason) if adjustment_reason else None,
        "report_id": report_id,
        "renderer_version": RENDERER_VERSION,
        "process_name": None,
        "template": "legacy.html",
        "integrity_section_number": "",
    }
    if dossier is not None:
        process_name = _str(_sub(dossier, "process").get("name"))
        view = _dossier_view(dossier, content_markdown)
        context.update(
            template="dossier.html",
            process_name=process_name or None,
            cover_title=process_name or _str(title),
            integrity_section_number="7",
            d=view,
            as_is_svg=_svg_flow(_dicts(dossier.get("as_is_steps"))),
            to_be_svg=_svg_flow(view["to_be_steps"], to_be=True),
        )
    else:
        context["body_html"] = _markdown_to_html(content_markdown)
    return context


def render_report_html(*, page_total: int | None = None, **kwargs: Any) -> str:
    """Render the sealed report to HTML (used by the PDF renderer and tests)."""
    context = _build_render_context(**kwargs)
    context["page_total"] = page_total
    return _ENV.get_template(context["template"]).render(**context)


def render_sealed_report_pdf(
    *,
    title: str,
    client_name: str,
    report_type: str,
    content_markdown: str,
    snapshot_hash: str,
    created_by: str,
    created_at: datetime,
    previous_report_id: str | None = None,
    adjustment_reason: str | None = None,
    opi_snapshot: dict[str, Any] | None = None,
    report_id: str | None = None,
) -> bytes:
    """Render a sealed report (dossier or legacy Markdown) into a SHA-256-stamped PDF."""
    render_kwargs: dict[str, Any] = dict(
        title=title,
        client_name=client_name,
        report_type=report_type,
        content_markdown=content_markdown,
        snapshot_hash=snapshot_hash,
        created_by=created_by,
        created_at=created_at,
        previous_report_id=previous_report_id,
        adjustment_reason=adjustment_reason,
        opi_snapshot=opi_snapshot,
        report_id=report_id,
    )
    # Pass 1 counts pages; the cover is unnumbered, so pass 2 prints "Page x / (total - 1)".
    first = HTML(
        string=render_report_html(**render_kwargs), url_fetcher=_deny_external_url_fetcher
    ).render()
    page_total = max(1, len(first.pages) - 1)
    final_html = render_report_html(page_total=page_total, **render_kwargs)
    return HTML(string=final_html, url_fetcher=_deny_external_url_fetcher).write_pdf()
