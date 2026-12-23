"""Deterministic, zero-egress controlled SOP PDF renderer (WeasyPrint + Jinja2)."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader
from weasyprint import HTML

from app.services.report_pdf import (
    RENDERER_VERSION,
    _css_string,
    _deny_external_url_fetcher,
    _markdown_to_html,
    _str,
    _svg_flow,
)

_TEMPLATE_DIR = Path(__file__).resolve().parent / "report_templates"
_ENV = Environment(
    loader=FileSystemLoader(str(_TEMPLATE_DIR)),
    autoescape=True,
    trim_blocks=True,
    lstrip_blocks=True,
)
_HEADING_RE = re.compile(r"(?m)^##[ \t]+([^\r\n]+)\r?\n")


def _fmt_utc(dt: datetime | None) -> str:
    if dt is None:
        return "—"
    aware = dt.astimezone(UTC) if dt.tzinfo else dt.replace(tzinfo=UTC)
    return aware.strftime("%Y-%m-%d %H:%M UTC")


def compute_sop_hash(
    *,
    document_number: str,
    version: int,
    process_name: str,
    department: str,
    process_revision: int,
    markdown: str,
    approved_by: str | None,
) -> str:
    payload = {
        "approved_by": approved_by or "",
        "department": department,
        "document_number": document_number,
        "markdown": markdown,
        "process_name": process_name,
        "process_revision": process_revision,
        "version": version,
    }
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _parse_sop_sections(content_markdown: str) -> list[dict[str, str]]:
    """Split Markdown by level-2 headings into numbered SOP sections."""
    parts = _HEADING_RE.split(content_markdown.strip())
    sections: list[dict[str, str]] = []
    preamble = parts[0].strip()
    if preamble:
        sections.append(
            {
                "number": "0.0",
                "title": "Overview",
                "html": _markdown_to_html(preamble),
            }
        )
    idx = 1
    for heading, body in zip(parts[1::2], parts[2::2], strict=False):
        sections.append(
            {
                "number": f"{idx}.0",
                "title": _str(heading.strip()),
                "html": _markdown_to_html(body.strip()),
            }
        )
        idx += 1
    if not sections:
        sections.append(
            {
                "number": "1.0",
                "title": "Procedure",
                "html": _markdown_to_html(content_markdown),
            }
        )
    return sections


def _flow_steps_from_nodes(graph_nodes: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    steps: list[dict[str, Any]] = []
    for node in graph_nodes or []:
        if not isinstance(node, dict):
            continue
        name = _str(node.get("name") or node.get("label") or node.get("id"))
        if not name:
            continue
        lean_action = str(node.get("lean_action") or "").upper()
        steps.append(
            {
                "name": name,
                "lane": _str(node.get("role_lane") or node.get("lane") or "Operations"),
                "value_class": _str(node.get("value_class") or ""),
                "automated": bool(node.get("automated")) or lean_action.startswith("AUTOMATE"),
                "eliminated": lean_action == "ELIMINATE",
                "bottleneck": bool(node.get("is_bottleneck") or node.get("bottleneck")),
            }
        )
    return steps


def _build_sop_context(
    *,
    document_number: str,
    client_name: str,
    process_name: str,
    department: str,
    process_status: str,
    process_revision: int,
    version: int,
    markdown: str,
    date: datetime,
    author: str,
    approved_at: datetime | None,
    approved_by: str | None,
    stale: bool,
    history: list[dict[str, Any]],
    graph_nodes: list[dict[str, Any]] | None = None,
    page_total: int | None = None,
) -> dict[str, Any]:
    safe_client = _str(client_name, "Company")
    safe_process = _str(process_name, "Process")
    safe_dept = _str(department, "Operations")
    is_approved = approved_at is not None and not stale
    if stale:
        status_tone = "outdated"
        status_label = "OUTDATED"
        watermark_text = "OUTDATED — PROCESS CHANGED"
    elif is_approved:
        status_tone = "approved"
        status_label = "APPROVED"
        watermark_text = ""
    else:
        status_tone = "draft"
        status_label = "DRAFT"
        watermark_text = "DRAFT — NOT FOR PRODUCTION"

    is_to_be = process_status in ("to_be_designed", "automated")
    sop_kind = "TARGET SOP" if is_to_be else "CURRENT SOP"
    process_track_label = (
        "Target SOP · To-Be process (proposed way of working)"
        if is_to_be
        else "Current SOP · As-Is process (how the work is done today)"
    )

    content_hash = compute_sop_hash(
        document_number=document_number,
        version=version,
        process_name=safe_process,
        department=safe_dept,
        process_revision=process_revision,
        markdown=markdown,
        approved_by=approved_by,
    )
    short_hash = f"{content_hash[:10]}…{content_hash[-6:]}"
    sections = _parse_sop_sections(markdown)
    next_num = sum(1 for s in sections if s["number"] != "0.0") + 1
    history_rows = [
        {
            "version": item["version"],
            "date": _fmt_utc(item.get("date")),
            "author": _str(item.get("author"), "Unknown"),
            "change_note": _str(item.get("change_note"), "—"),
            "status": "Approved" if item.get("approved_at") else "Draft",
        }
        for item in sorted(history, key=lambda row: int(row["version"]), reverse=True)
        if int(item["version"]) <= version
    ]

    steps = _flow_steps_from_nodes(graph_nodes)
    flow_svg = _svg_flow(steps, to_be=is_to_be) if steps else ""

    return {
        "css": (_TEMPLATE_DIR / "sop.css").read_text(encoding="utf-8"),
        "css_top_left": _css_string(f"{document_number}  ·  {safe_process[:48]}"),
        "css_top_right": _css_string(f"{sop_kind}  ·  v{version}.0  ·  {status_label}"),
        "css_bottom_left": _css_string(
            f"{safe_client}  ·  Map Rev. {process_revision}  ·  SHA-256 {content_hash[:12]}"
        ),
        "document_number": _str(document_number),
        "client_name": safe_client,
        "process_name": safe_process,
        "department": safe_dept,
        "process_track_label": process_track_label,
        "process_revision": process_revision,
        "version_label": f"v{version}.0",
        "issued_at": _fmt_utc(date),
        "author": _str(author, "Unknown"),
        "approved_at": _fmt_utc(approved_at) if approved_at else None,
        "approved_by": _str(approved_by) if approved_by else None,
        "is_approved": is_approved,
        "stale": stale,
        "status_tone": status_tone,
        "status_label": status_label,
        "watermark_text": watermark_text,
        "content_hash": content_hash,
        "short_hash": short_hash,
        "flow_svg": flow_svg,
        "sections": sections,
        "history": history_rows,
        "history_section_number": f"{next_num}.0",
        "approval_section_number": f"{next_num + 1}.0",
        "renderer_version": RENDERER_VERSION,
        "page_total": page_total,
    }


def render_sop_html(**kwargs: Any) -> str:
    """Render a controlled SOP to HTML (used by WeasyPrint and unit tests)."""
    context = _build_sop_context(**kwargs)
    return _ENV.get_template("sop.html").render(**context)


def render_sop_pdf(**kwargs: Any) -> tuple[bytes, str]:
    """Render a controlled SOP to a paginated A4 PDF and return (pdf_bytes, sha256_hash)."""
    context = _build_sop_context(**kwargs)
    first_html = _ENV.get_template("sop.html").render(**context)
    first_doc = HTML(string=first_html, url_fetcher=_deny_external_url_fetcher).render()
    page_total = max(1, len(first_doc.pages))
    context["page_total"] = page_total
    final_html = _ENV.get_template("sop.html").render(**context)
    pdf_bytes = HTML(string=final_html, url_fetcher=_deny_external_url_fetcher).write_pdf()
    return pdf_bytes, context["content_hash"]
