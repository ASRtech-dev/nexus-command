"""Unit tests for controlled SOP HTML/PDF renderer (ISO 9001 / EPA QA/G-6)."""

from __future__ import annotations

from datetime import UTC, datetime

from app.services.sop_pdf import (
    _flow_steps_from_nodes,
    compute_sop_hash,
    render_sop_html,
    render_sop_pdf,
)

SAMPLE_MARKDOWN = """## Purpose and scope

Standardize customer order validation before ERP entry.

## Roles and prerequisites

Operations Analyst with ERP write access.

## Procedure

1. Verify order number and line items.
2. Confirm tax identifier <script>alert(1)</script>.

## Controls and exceptions

Escalate discrepancies to Finance.

## Records and references

ERP order registry and audit log.
"""


def _base_kwargs(*, approved: bool = True, stale: bool = False) -> dict:
    now = datetime(2026, 12, 9, 1, 10, tzinfo=UTC)
    return {
        "document_number": "SOP-TEST-001",
        "client_name": "Acme Industrial SL",
        "process_name": "Customer Order Intake",
        "department": "Operations",
        "process_status": "to_be_designed",
        "process_revision": 2,
        "version": 2,
        "markdown": SAMPLE_MARKDOWN,
        "date": now,
        "author": "Demo Admin",
        "approved_at": now if approved else None,
        "approved_by": "Elena" if approved else None,
        "stale": stale,
        "history": [
            {
                "version": 2,
                "date": now,
                "author": "Demo Admin",
                "change_note": "Added ERP validation step",
                "approved_at": now if approved else None,
            },
            {
                "version": 1,
                "date": now,
                "author": "Demo Admin",
                "change_note": "Gemini draft",
                "approved_at": None,
            },
        ],
        "graph_nodes": [
            {"id": "n1", "name": "Receive order", "role_lane": "Sales", "lean_action": "keep"},
            {"id": "n2", "name": "Validate ERP", "role_lane": "Operations", "lean_action": "automate"},
        ],
    }


def test_render_sop_html_escapes_script_and_includes_iso_control_block() -> None:
    html = render_sop_html(**_base_kwargs(approved=True, stale=False))
    assert "STANDARD OPERATING PROCEDURE" in html
    assert "SOP-TEST-001" in html
    assert "Acme Industrial SL" in html
    assert "ISO 9001:2015" in html
    assert "Document Control &amp; Revision History" in html
    assert "Authorization &amp; Integrity Record" in html
    assert "<svg " in html
    assert "<script>alert(1)</script>" not in html
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html
    assert "DRAFT — NOT FOR PRODUCTION" not in html


def test_render_sop_html_adds_watermark_for_drafts_and_outdated() -> None:
    draft_html = render_sop_html(**_base_kwargs(approved=False, stale=False))
    assert "DRAFT — NOT FOR PRODUCTION" in draft_html

    stale_html = render_sop_html(**_base_kwargs(approved=True, stale=True))
    assert "OUTDATED — PROCESS CHANGED" in stale_html


def test_compute_sop_hash_is_deterministic() -> None:
    h1 = compute_sop_hash(
        document_number="SOP-1",
        version=2,
        process_name="Intake",
        department="Ops",
        process_revision=2,
        markdown=SAMPLE_MARKDOWN,
        approved_by="Elena",
    )
    h2 = compute_sop_hash(
        document_number="SOP-1",
        version=2,
        process_name="Intake",
        department="Ops",
        process_revision=2,
        markdown=SAMPLE_MARKDOWN,
        approved_by="Elena",
    )
    assert len(h1) == 64
    assert h1 == h2


def test_render_sop_pdf_produces_valid_pdf_bytes() -> None:
    pdf_bytes, digest = render_sop_pdf(**_base_kwargs(approved=True, stale=False))
    assert pdf_bytes.startswith(b"%PDF-")
    assert len(pdf_bytes) > 1000
    assert len(digest) == 64


def test_flow_steps_recognise_canonical_lean_actions() -> None:
    steps = _flow_steps_from_nodes(
        [
            {"name": "Webhook intake", "lean_action": "AUTOMATE_AI_AGENT"},
            {"name": "ERP posting", "lean_action": "AUTOMATE_DETERMINISTIC"},
            {"name": "Duplicate check", "lean_action": "ELIMINATE"},
            {"name": "Manager sign-off", "lean_action": "HUMAN_IN_THE_LOOP"},
        ]
    )
    assert [s["automated"] for s in steps] == [True, True, False, False]
    assert [s["eliminated"] for s in steps] == [False, False, True, False]
