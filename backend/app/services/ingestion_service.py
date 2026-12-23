from __future__ import annotations

import asyncio
import copy
import hashlib
import io
import logging
import os
import re
import tempfile
import threading
import uuid
import zipfile
from pathlib import Path
from typing import Any, Literal

import networkx as nx
from docx import Document as DocxDocument
from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from pypdf import PdfReader
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import VaultCipher
from app.db.models.crm import Client, Contact
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import DiscoveryDocument, KnowledgeChunk
from app.infrastructure.llm import GeminiGenerationRequest, SafeGeminiClient
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService, VaultState
from app.services.embeddings import embed_texts_for_index

logger = logging.getLogger(__name__)


class _LLMPainPointSchema(BaseModel):
    description: str = Field(min_length=3, max_length=300)
    severity: int = Field(default=3, ge=1, le=5)
    citation: str = Field(default="", max_length=200)


class _LLMGraphNodeSchema(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    type: Literal["external", "frontend", "service", "queue", "database"] = "service"
    role_lane: str = Field(default="Operations", max_length=60)
    duration_min: float = Field(default=5.0, ge=0.5, le=1440.0)
    wait_min: float = Field(default=0.0, ge=0.0, le=43200.0)
    critical: bool = False


class _LLMGraphEdgeSchema(BaseModel):
    source: str = Field(min_length=1, max_length=64)
    target: str = Field(min_length=1, max_length=64)
    edge_type: Literal["sync_call", "async_event", "data_flow", "depends_on"] = "data_flow"


class LLMDiscoveryExtractionSchema(BaseModel):
    """Strict bounded Pydantic schema passed as Gemini response_schema for discovery extraction."""

    summary: str | None = Field(default=None, max_length=1200)
    detected_systems: list[str] = Field(default_factory=list, max_length=12)
    pain_points: list[_LLMPainPointSchema] = Field(default_factory=list, max_length=8)
    suggested_process_name: str | None = Field(default=None, max_length=200)
    volume_per_month: int | None = Field(default=None, ge=1, le=1_000_000)
    graph_nodes: list[_LLMGraphNodeSchema] = Field(default_factory=list, max_length=8)
    graph_edges: list[_LLMGraphEdgeSchema] = Field(default_factory=list, max_length=20)


def _strip_json_fences(raw: str) -> str:
    cleaned = raw.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    return cleaned.strip()


def _citation_is_anchored(citation: str, transcript: str) -> bool:
    """Return True if a citation/quote snippet actually appears in the redacted transcript."""
    cleaned = (citation or "").strip()
    if not cleaned:
        return False
    if cleaned.lower() in transcript.lower():
        return True
    # Also accept exact segment tag anchors like [p.1] or [00:00-00:30] present in transcript
    tag_match = re.search(r"\[[^\]]{2,40}\]", cleaned)
    return bool(tag_match and tag_match.group(0) in transcript)

AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm"}
PDF_EXTENSIONS = {".pdf"}
DOCX_EXTENSIONS = {".docx"}
TEXT_EXTENSIONS = {".txt", ".md", ".eml", ".csv", ".json", ".log"}

_SYSTEM_KEYWORDS = (
    "ERP",
    "SAP",
    "Odoo",
    "Holded",
    "Factorial",
    "Sage",
    "A3ERP",
    "ContaSol",
    "Excel",
    "Google Sheets",
    "Google Drive",
    "Power BI",
    "WhatsApp",
    "Email",
    "Outlook",
    "Teams",
    "IMAP",
    "Slack",
    "Telegram",
    "Discord",
    "n8n",
    "Zapier",
    "Make",
    "Salesforce",
    "HubSpot",
    "Jira",
    "Notion",
    "Airtable",
    "Zendesk",
    "Stripe",
    "CRM",
    "SPEI",
    "SQL",
    "PostgreSQL",
)

_PAIN_PATTERNS = re.compile(
    r"(manual|re-?key|copiar|pegar|retraso|espera|cuello de botella|bottleneck|"
    r"error|errores|duplicad|retrabajo|rework|pierd[en]|tarda|lento|caos|bloqueo)",
    re.IGNORECASE,
)

_TIME_PATTERN = re.compile(
    r"(\d+(?:[.,]\d+)?)\s*(minutos?|mins?|horas?|hrs?|hours?|d[ií]as?|days?)",
    re.IGNORECASE,
)

_VOLUME_PATTERN = re.compile(
    r"(\d{1,3}(?:[.,]\d{3})+|\d{2,6})\s*"
    r"(pedidos?|facturas?|albaranes?|n[oó]minas?|expedientes?|presupuestos?|"
    r"incidencias?|solicitudes?|pagos?|tickets?|clientes?|documentos?|correos?|orders?|invoices?)",
    re.IGNORECASE,
)


_WHISPER_LOCK = threading.Lock()
_WHISPER_MODEL: Any = None
_MAX_PDF_PAGES = 200
_MAX_EXTRACTED_CHARS = 500_000
_MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024  # 50 MB zip-bomb cap
_MAX_DOCX_RATIO = 100.0


def _load_whisper_model() -> Any:
    global _WHISPER_MODEL
    if _WHISPER_MODEL is not None:
        return _WHISPER_MODEL
    with _WHISPER_LOCK:
        if _WHISPER_MODEL is None:
            from faster_whisper import WhisperModel

            _WHISPER_MODEL = WhisperModel("tiny", device="cpu", compute_type="int8")
        return _WHISPER_MODEL


def _format_ts(seconds: float) -> str:
    mins = int(seconds // 60)
    secs = int(seconds % 60)
    return f"{mins:02d}:{secs:02d}"


def _transcribe_audio_sync(filename: str, data: bytes) -> list[dict[str, str]]:
    suffix = Path(filename).suffix.lower() or ".wav"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        tmp_path = tmp.name
    try:
        model = _load_whisper_model()
        segments, _info = model.transcribe(tmp_path, beam_size=1, vad_filter=True)
        out: list[dict[str, str]] = []
        for seg in segments:
            text = (seg.text or "").strip()
            if text:
                out.append(
                    {
                        "citation": f"[{_format_ts(seg.start)}-{_format_ts(seg.end)}]",
                        "text": text,
                    }
                )
        if not out:
            return [
                {
                    "citation": "[00:00-00:00]",
                    "text": f"(Audio file '{filename}' processed with no audible speech segments.)",
                }
            ]
        return out
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


def _split_sliding_chunks(text: str, *, max_chars: int = 600, overlap: int = 100) -> list[str]:
    clean = re.sub(r"\s+", " ", text).strip()
    if len(clean) <= max_chars:
        return [clean] if clean else []
    chunks: list[str] = []
    start = 0
    while start < len(clean):
        end = min(len(clean), start + max_chars)
        if end < len(clean):
            split_at = clean.rfind(". ", start + max_chars // 2, end)
            if split_at != -1:
                end = split_at + 1
        part = clean[start:end].strip()
        if part:
            chunks.append(part)
        if end >= len(clean):
            break
        start = max(start + 1, end - overlap)
    return chunks


def _extract_pdf_segments(data: bytes) -> list[dict[str, str]]:
    reader = PdfReader(io.BytesIO(data))
    segments: list[dict[str, str]] = []
    total_chars = 0
    for idx, page in enumerate(reader.pages[:_MAX_PDF_PAGES], start=1):
        txt = (page.extract_text() or "").strip()
        if txt:
            if total_chars + len(txt) > _MAX_EXTRACTED_CHARS:
                txt = txt[: max(0, _MAX_EXTRACTED_CHARS - total_chars)]
            total_chars += len(txt)
            parts = _split_sliding_chunks(txt, max_chars=600, overlap=100)
            for p_idx, part in enumerate(parts, start=1):
                cite = f"p.{idx}" if len(parts) == 1 else f"p.{idx}.{p_idx}"
                segments.append({"citation": cite, "text": part})
        if total_chars >= _MAX_EXTRACTED_CHARS:
            break
    return segments or [{"citation": "p.1", "text": "(Empty PDF document)"}]


def _validate_docx_zip_safety(data: bytes) -> None:
    """Reject ZIP-bomb DOCX archives before python-docx inflates XML into RAM."""
    compressed_len = max(1, len(data))
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        total_uncompressed = sum(info.file_size for info in zf.infolist())
        if total_uncompressed > _MAX_DOCX_UNCOMPRESSED_BYTES:
            raise ValueError("DOCX uncompressed content exceeds 50 MB safety cap.")
        if (
            (total_uncompressed / compressed_len) > _MAX_DOCX_RATIO
            and total_uncompressed > 1_000_000
        ):
            raise ValueError("DOCX compression ratio exceeds safety threshold.")


def _extract_docx_segments(data: bytes) -> list[dict[str, str]]:
    _validate_docx_zip_safety(data)
    doc = DocxDocument(io.BytesIO(data))
    segments: list[dict[str, str]] = []
    sec = 1
    buf: list[str] = []
    for p in doc.paragraphs:
        val = p.text.strip()
        if not val:
            continue
        buf.append(val)
        if sum(len(x) for x in buf) >= 400:
            segments.append({"citation": f"sec.{sec}", "text": "\n".join(buf)})
            buf = []
            sec += 1
    if buf:
        segments.append({"citation": f"sec.{sec}", "text": "\n".join(buf)})
        sec += 1

    # Also extract DOCX table rows (process tables, SLA matrices, RACI grids)
    for t_idx, table in enumerate(doc.tables, start=1):
        row_lines: list[str] = []
        for row in table.rows:
            cells = [c.text.strip().replace("\n", " ") for c in row.cells]
            if any(cells):
                row_lines.append(" | ".join(cells))
            if sum(len(x) for x in row_lines) >= 400:
                segments.append({"citation": f"tbl.{t_idx}.{sec}", "text": "\n".join(row_lines)})
                row_lines = []
                sec += 1
        if row_lines:
            segments.append({"citation": f"tbl.{t_idx}.{sec}", "text": "\n".join(row_lines)})
            sec += 1

    return segments or [{"citation": "sec.1", "text": "(Empty DOCX document)"}]


def _extract_text_segments(raw_text: str) -> list[dict[str, str]]:
    lines = [ln.rstrip() for ln in raw_text.splitlines()]
    segments: list[dict[str, str]] = []
    chunk_lines: list[str] = []
    start_line = 1
    for i, line in enumerate(lines, start=1):
        if line.strip():
            if not chunk_lines:
                start_line = i
            chunk_lines.append(line.strip())
        if sum(len(x) for x in chunk_lines) >= 420:
            segments.append({"citation": f"L{start_line}-L{i}", "text": " ".join(chunk_lines)})
            chunk_lines = []
    if chunk_lines:
        segments.append(
            {"citation": f"L{start_line}-L{len(lines)}", "text": " ".join(chunk_lines)}
        )
    return segments or [{"citation": "L1-L1", "text": raw_text.strip()}]


def detect_source_type(filename: str, content_type: str | None = None) -> str:
    ext = Path(filename).suffix.lower()
    if ext in AUDIO_EXTENSIONS or (content_type and content_type.startswith("audio/")):
        return "audio"
    if ext in PDF_EXTENSIONS or content_type == "application/pdf":
        return "pdf"
    if ext in DOCX_EXTENSIONS:
        return "docx"
    if ext == ".eml":
        return "email"
    return "text"


async def extract_multimodal_segments(
    *,
    filename: str,
    raw_bytes: bytes | None = None,
    raw_text: str | None = None,
    content_type: str | None = None,
) -> tuple[str, list[dict[str, str]]]:
    """Extract cited text segments locally (zero external upload before PII firewall)."""
    source_type = detect_source_type(filename, content_type)
    if raw_text is not None and raw_bytes is None:
        return source_type, _extract_text_segments(raw_text)

    data = raw_bytes or b""
    try:
        if source_type == "pdf":
            return source_type, await asyncio.to_thread(_extract_pdf_segments, data)
        if source_type == "docx":
            return source_type, await asyncio.to_thread(_extract_docx_segments, data)
        if source_type == "audio":
            return source_type, await asyncio.to_thread(_transcribe_audio_sync, filename, data)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Unable to parse {source_type.upper()} file '{filename}': {type(exc).__name__}",
        ) from exc

    decoded = data.decode("utf-8", errors="replace")
    return source_type, _extract_text_segments(decoded)


def _deterministic_extract_profile(
    *,
    client: Client,
    filename: str,
    segments: list[dict[str, str]],
) -> dict[str, Any]:
    """Deterministic NLP/heuristic discovery extractor with exact citations (0 LLM cost)."""
    full_text = "\n".join(s["text"] for s in segments)
    detected_systems = [
        sys_name
        for sys_name in _SYSTEM_KEYWORDS
        if re.search(rf"\b{re.escape(sys_name)}\b", full_text, re.IGNORECASE)
    ]
    merged_systems = sorted(set(detected_systems) | set(client.tech_stack or []))

    pain_points: list[dict[str, Any]] = []
    citations: list[dict[str, str]] = []
    for seg in segments:
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", seg["text"]) if s.strip()]
        for sent in sentences:
            if _PAIN_PATTERNS.search(sent):
                severity = 4 if re.search(r"error|cuello|bottleneck|bloqueo", sent, re.I) else 3
                pain_points.append(
                    {
                        "description": sent[:240],
                        "severity": severity,
                        "citation": f"{filename} {seg['citation']}",
                        "data_provenance": "interview_estimate",
                    }
                )
                citations.append(
                    {
                        "file": filename,
                        "location": seg["citation"],
                        "quote": sent[:180],
                    }
                )

    # Estimate duration & volume from text cues (avoid conflating payment terms like '30 días'
    # and skip summary lines like 'In total about 28 minutes' to avoid double-counting steps).
    touch_minutes: list[float] = []
    wait_minutes: list[float] = []
    for raw_line in full_text.splitlines():
        if re.search(r"\b(in\s+total|en\s+total|total\s+hands-on)\b", raw_line, re.IGNORECASE):
            continue
        for num_str, unit in _TIME_PATTERN.findall(raw_line):
            val = float(num_str.replace(",", "."))
            u = unit.lower()
            if u.startswith("h"):
                mins = val * 60.0
                if mins <= 240.0:
                    touch_minutes.append(mins)
                else:
                    wait_minutes.append(min(1440.0, mins))
            elif u.startswith("d"):
                # Only short spans (<= 3 days) reflect operational queue waits, not net-30 terms
                if val <= 3.0:
                    wait_minutes.append(val * 480.0)
            else:
                touch_minutes.append(val)

    vol_match = _VOLUME_PATTERN.search(full_text)
    if vol_match:
        digits_only = re.sub(r"[.,]", "", vol_match.group(1))
        volume_est = max(1, min(1_000_000, int(digits_only)))
        vol_provenance = "detected_from_transcript"
    else:
        volume_est = 180
        vol_provenance = "default_estimate"

    raw_touch_sum = sum(touch_minutes[:12])
    touch_provenance = "detected_from_transcript" if raw_touch_sum > 0 else "default_estimate"
    total_touch = round(min(180.0, max(12.0, raw_touch_sum or 35.0)), 1)

    wait_provenance = "detected_from_transcript" if wait_minutes else "default_estimate"
    total_wait = round(
        max(30.0, sum(wait_minutes[:12]) if wait_minutes else total_touch * 2.5), 1
    )
    error_provenance = "heuristic_from_pain_signals" if pain_points else "default_estimate"

    # Role-classify detected systems instead of arbitrary alphabetical order
    comms_set = {"email", "outlook", "imap", "whatsapp", "slack", "teams", "telegram", "discord"}
    sheet_set = {"excel", "google sheets", "google drive", "airtable", "notion"}
    erp_set = {
        "erp", "sap", "odoo", "holded", "sage", "a3erp", "contasol", "factorial",
        "salesforce", "hubspot", "crm", "sql", "postgresql", "stripe", "spei",
    }
    sys_a = next((s for s in merged_systems if s.lower() in comms_set), None)
    sys_b = next((s for s in merged_systems if s.lower() in sheet_set and s != sys_a), None)
    sys_c = next(
        (s for s in merged_systems if s.lower() in erp_set and s not in {sys_a, sys_b}),
        None,
    )
    remaining_sys = [s for s in merged_systems if s not in {sys_a, sys_b, sys_c}]
    sys_a = sys_a or (remaining_sys.pop(0) if remaining_sys else "Email / Intake")
    sys_b = sys_b or (remaining_sys.pop(0) if remaining_sys else "Excel / Spreadsheet")
    sys_c = sys_c or (remaining_sys.pop(0) if remaining_sys else "ERP / Core DB")

    has_rework = bool(
        re.search(r"(error|duplicad|retrabajo|rework|discrep|fallo)", full_text, re.IGNORECASE)
    )
    has_approval = bool(
        re.search(
            r"(aprob|approv|valid|confirm|revis|review|supervis|firma|sign-off)",
            full_text,
            re.IGNORECASE,
        )
    )

    suggested_nodes: list[dict[str, Any]] = [
        {
            "id": "disc_intake",
            "name": f"Capture & Triage ({sys_a})",
            "type": "external",
            "role_lane": "Customer / Intake",
            "duration_min": round(total_touch * 0.18, 1),
            "wait_min": round(total_wait * 0.25, 1),
        },
        {
            "id": "disc_manual_entry",
            "name": f"Manual Re-key & Consolidation ({sys_b})",
            "type": "frontend",
            "role_lane": "Operations",
            "duration_min": round(total_touch * 0.42, 1),
            "wait_min": round(total_wait * 0.40, 1),
            "critical": True,
        },
    ]
    suggested_edges: list[dict[str, Any]] = [
        {"source": "disc_intake", "target": "disc_manual_entry", "edge_type": "data_flow"},
    ]
    prev_id = "disc_manual_entry"

    if has_rework:
        suggested_nodes.append(
            {
                "id": "disc_rework_check",
                "name": f"Exception & Duplicate Fix ({sys_b} → {sys_c})",
                "type": "queue",
                "role_lane": "Operations QA",
                "duration_min": round(total_touch * 0.18, 1),
                "wait_min": round(total_wait * 0.20, 1),
            }
        )
        suggested_edges.append(
            {"source": prev_id, "target": "disc_rework_check", "edge_type": "async_event"}
        )
        prev_id = "disc_rework_check"

    if has_approval or not has_rework:
        suggested_nodes.append(
            {
                "id": "disc_validation",
                "name": f"Approval & Compliance Check ({sys_c})",
                "type": "service",
                "role_lane": "Finance / Management",
                "duration_min": round(total_touch * 0.14, 1),
                "wait_min": round(total_wait * 0.15, 1),
            }
        )
        suggested_edges.append(
            {"source": prev_id, "target": "disc_validation", "edge_type": "sync_call"}
        )
        prev_id = "disc_validation"

    suggested_nodes.append(
        {
            "id": "disc_close",
            "name": f"ERP Posting & Confirmation ({sys_c})",
            "type": "database",
            "role_lane": "Administration",
            "duration_min": round(total_touch * 0.08, 1),
            "wait_min": 5.0,
        }
    )
    suggested_edges.append(
        {"source": prev_id, "target": "disc_close", "edge_type": "data_flow"}
    )

    return {
        "extraction_mode": "deterministic_local",
        "business_context_profile": {
            "client_name": client.name,
            "industry": client.industry,
            "jurisdiction": client.country,
            "detected_systems": merged_systems,
            "regulatory_constraints": (
                ["GDPR / RGPD"]
                if client.country.upper() in {"ES", "DE", "FR", "IT", "EU"}
                else ["LFPDPPP / Local Privacy"]
            ),
            "data_provenance": "interview_estimate",
            "field_provenance": {
                "volume_per_month": vol_provenance,
                "avg_process_time_min": touch_provenance,
                "avg_wait_time_min": wait_provenance,
                "error_rate_pct": error_provenance,
            },
        },
        "pain_points": pain_points[:8],
        "as_is_process_candidate": {
            "name": f"Discovered As-Is Process ({Path(filename).stem})",
            "department": "Operations",
            "volume_per_month": volume_est,
            "avg_process_time_min": total_touch,
            "avg_wait_time_min": total_wait,
            "error_rate_pct": 12.0 if pain_points else 5.0,
            "hourly_rate": client.hourly_rate_baseline,
            "graph_nodes": suggested_nodes,
            "graph_edges": suggested_edges,
        },
        "citations": citations[:10],
    }


async def _enrich_profile_with_gemini(
    db: AsyncSession,
    *,
    profile: dict[str, Any],
    redacted_transcript: str,
    blocklist: tuple[str, ...],
    safe_gemini: SafeGeminiClient,
) -> dict[str, Any]:
    """Optionally enrich a deterministic profile through SafeGeminiClient (copy-on-write)."""
    sys_prompt = (
        "You are a Lean Six Sigma business analyst. Extract a JSON object with keys: "
        "summary (str), detected_systems (list[str]), pain_points (list of "
        "{description, severity, citation}), suggested_process_name (str), "
        "volume_per_month (int), graph_nodes (4 to 7 objects with id, name, type in "
        "[external,frontend,service,queue,database], role_lane, duration_min, wait_min, "
        "critical), and graph_edges (list of {source, target, edge_type in "
        "[sync_call,async_event,data_flow,depends_on]} forming a DAG)."
    )
    excerpt = redacted_transcript[:5000]
    try:
        llm_res = await safe_gemini.generate_text(
            db,
            GeminiGenerationRequest(
                prompt=f"Analyze this redacted client discovery transcript:\n{excerpt}",
                system_instruction=sys_prompt,
                operation="discovery_extraction",
                client_blocklist=blocklist,
                rehydrate_response=False,
                response_mime_type="application/json",
                response_schema=LLMDiscoveryExtractionSchema,
            ),
        )
        parsed_model = LLMDiscoveryExtractionSchema.model_validate_json(
            _strip_json_fences(llm_res.raw_response)
        )
        candidate_profile = copy.deepcopy(profile)
        candidate_profile.pop("llm_fallback_reason", None)
        candidate_profile["extraction_mode"] = "gemini_pii_redacted"
        candidate_profile["llm_audit_log_id"] = str(llm_res.audit_log_id)
        if parsed_model.summary:
            candidate_profile["llm_summary"] = parsed_model.summary
        if parsed_model.detected_systems:
            candidate_profile["business_context_profile"]["detected_systems"] = [
                str(s).strip()[:80]
                for s in parsed_model.detected_systems[:12]
                if str(s).strip()
            ]
        if parsed_model.pain_points:
            anchored_pains: list[dict[str, Any]] = []
            for pp in parsed_model.pain_points[:8]:
                anchored = _citation_is_anchored(pp.citation, redacted_transcript)
                anchored_pains.append(
                    {
                        "description": pp.description,
                        "severity": pp.severity,
                        "citation": pp.citation if anchored else "unverified_llm_excerpt",
                        "citation_verified": anchored,
                    }
                )
            if any(p["citation_verified"] for p in anchored_pains):
                candidate_profile["pain_points"] = [
                    p for p in anchored_pains if p["citation_verified"]
                ]
            else:
                candidate_profile["llm_unverified_pain_points_dropped"] = len(anchored_pains)
        if parsed_model.suggested_process_name:
            candidate_profile["as_is_process_candidate"]["name"] = (
                parsed_model.suggested_process_name[:200]
            )
        if parsed_model.volume_per_month is not None:
            candidate_profile["as_is_process_candidate"]["volume_per_month"] = (
                parsed_model.volume_per_month
            )
            candidate_profile["business_context_profile"]["field_provenance"][
                "volume_per_month"
            ] = "llm_extracted"

        if len(parsed_model.graph_nodes) >= 3:
            clean_nodes: list[dict[str, Any]] = []
            node_ids: set[str] = set()
            for idx_n, rn in enumerate(parsed_model.graph_nodes[:8]):
                nid = rn.id.strip() or f"llm_step_{idx_n + 1}"
                if nid in node_ids:
                    nid = f"{nid}_{idx_n + 1}"
                node_ids.add(nid)
                clean_nodes.append(
                    {
                        "id": nid,
                        "name": rn.name.strip()[:120],
                        "type": rn.type,
                        "role_lane": (rn.role_lane.strip() or "Operations")[:60],
                        "duration_min": round(float(rn.duration_min), 2),
                        "wait_min": round(float(rn.wait_min), 2),
                        "critical": bool(rn.critical),
                    }
                )
            clean_edges: list[dict[str, Any]] = []
            g_check = nx.DiGraph()
            for cn in clean_nodes:
                g_check.add_node(cn["id"])
            for re_item in parsed_model.graph_edges:
                s_id = re_item.source.strip()
                t_id = re_item.target.strip()
                if s_id in node_ids and t_id in node_ids and s_id != t_id:
                    g_check.add_edge(s_id, t_id)
                    clean_edges.append(
                        {
                            "source": s_id,
                            "target": t_id,
                            "edge_type": re_item.edge_type,
                        }
                    )
            if not clean_edges or not nx.is_directed_acyclic_graph(g_check):
                clean_edges = [
                    {
                        "source": clean_nodes[i]["id"],
                        "target": clean_nodes[i + 1]["id"],
                        "edge_type": "data_flow",
                    }
                    for i in range(len(clean_nodes) - 1)
                ]
            candidate_profile["as_is_process_candidate"]["graph_nodes"] = clean_nodes
            candidate_profile["as_is_process_candidate"]["graph_edges"] = clean_edges
            candidate_profile["as_is_process_candidate"]["avg_process_time_min"] = round(
                sum(cn["duration_min"] for cn in clean_nodes), 1
            )
            candidate_profile["as_is_process_candidate"]["avg_wait_time_min"] = round(
                sum(cn["wait_min"] for cn in clean_nodes), 1
            )
            candidate_profile["business_context_profile"]["field_provenance"][
                "avg_process_time_min"
            ] = "llm_extracted"
            candidate_profile["business_context_profile"]["field_provenance"][
                "avg_wait_time_min"
            ] = "llm_extracted"

        return candidate_profile
    except Exception as exc:
        logger.warning("Gemini enrichment skipped, using deterministic extractor: %s", exc)
        failed = copy.deepcopy(profile)
        failed["extraction_mode"] = "deterministic_local"
        failed["llm_fallback_reason"] = str(getattr(exc, "error_code", None) or type(exc).__name__)
        return failed


async def ingest_discovery_document(
    db: AsyncSession,
    *,
    client: Client,
    filename: str,
    raw_bytes: bytes | None,
    raw_text: str | None,
    content_type: str | None,
    program_id: uuid.UUID | None,
    actor: str,
    pii_engine: PIIAnonymizerEngine,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
    use_llm: bool = False,
) -> tuple[DiscoveryDocument, bool, int]:
    """Ingest audio/doc/text -> dedup SHA-256 -> local PII redaction -> pgvector RAG -> extract."""
    payload_bytes = raw_bytes if raw_bytes is not None else (raw_text or "").encode("utf-8")
    digest = hashlib.sha256(payload_bytes).hexdigest()

    duplicate_query = select(DiscoveryDocument).where(
        DiscoveryDocument.client_id == client.id,
        DiscoveryDocument.sha256_hash == digest,
    )
    existing = await db.scalar(duplicate_query)
    if existing is not None:
        existing_profile = dict(existing.extracted_profile or {})
        should_retry_llm = (
            use_llm
            and safe_gemini is not None
            and settings.llm_configured
            and settings.privacy_mode != "local_only"
            and existing_profile.get("extraction_mode") == "deterministic_local"
            and bool(existing_profile.get("llm_fallback_reason"))
            and bool((existing.transcript_redacted or "").strip())
        )
        if should_retry_llm:
            blocklist = await client_pii_blocklist(db, client)
            enriched = await _enrich_profile_with_gemini(
                db,
                profile=existing_profile,
                redacted_transcript=existing.transcript_redacted,
                blocklist=blocklist,
                safe_gemini=safe_gemini,
            )
            # Re-fetch after potential SafeGeminiClient commit before mutating
            fresh_existing = await db.scalar(duplicate_query)
            if fresh_existing is not None:
                fresh_existing.extracted_profile = enriched
                await db.commit()
                await db.refresh(fresh_existing)
                return fresh_existing, True, 0
        return existing, True, 0

    source_type, segments = await extract_multimodal_segments(
        filename=filename,
        raw_bytes=raw_bytes,
        raw_text=raw_text,
        content_type=content_type,
    )

    raw_transcript = "\n\n".join(f"{s['citation']} {s['text']}" for s in segments)

    # Mandatory 4-layer local PII anonymization on FULL continuous text BEFORE chunk indexing
    # (prevents PII split across chunk boundaries from surviving redaction)
    vault_state = VaultState()
    contact_rows = (
        await db.execute(select(Contact).where(Contact.client_id == client.id))
    ).scalars().all()
    contact_terms = [
        fld.strip()
        for ct in contact_rows
        for fld in (ct.full_name, ct.email, ct.phone)
        if fld and fld.strip()
    ]
    auto_terms = [client.name, *contact_terms, *(client.pii_blocklist or [])]
    blocklist = tuple(dict.fromkeys(t.strip() for t in auto_terms if t and t.strip()))

    # Scrub any PII from filename before storing in RAG citations
    fn_res = await pii_engine.redact(
        filename,
        vault_state=vault_state,
        language="auto",
        client_blocklist=blocklist,
    )
    safe_filename = fn_res.redacted_text or filename

    sentinel = f"\n<<<NEXUS_SEG_{uuid.uuid4().hex[:8]}>>>\n"
    joined_raw = sentinel.join(seg["text"] for seg in segments)
    full_redaction = await pii_engine.redact(
        joined_raw,
        vault_state=vault_state,
        language="auto",
        client_blocklist=blocklist,
    )
    combined_pii_counts: dict[str, int] = dict(full_redaction.entity_counts)
    split_redacted = full_redaction.redacted_text.split(sentinel)
    redacted_segments: list[dict[str, str]] = []
    if len(split_redacted) == len(segments):
        for seg, red_txt in zip(segments, split_redacted, strict=True):
            redacted_segments.append({"citation": seg["citation"], "text": red_txt})
    else:
        # Fallback: per-segment redaction if sentinel count altered unexpectedly
        for seg in segments:
            res = await pii_engine.redact(
                seg["text"],
                vault_state=vault_state,
                language="auto",
                client_blocklist=blocklist,
            )
            redacted_segments.append({"citation": seg["citation"], "text": res.redacted_text})
            for ent_type, cnt in res.entity_counts.items():
                combined_pii_counts[ent_type] = combined_pii_counts.get(ent_type, 0) + cnt

    redacted_transcript = "\n\n".join(
        f"{s['citation']} {s['text']}" for s in redacted_segments
    )

    # Base deterministic extraction (always succeeds offline at $0)
    profile = _deterministic_extract_profile(
        client=client,
        filename=safe_filename,
        segments=redacted_segments,
    )

    # Optional Gemini structured enrichment strictly through SafeGeminiClient firewall
    if (
        use_llm
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        profile = await _enrich_profile_with_gemini(
            db,
            profile=profile,
            redacted_transcript=redacted_transcript,
            blocklist=blocklist,
            safe_gemini=safe_gemini,
        )

    # Embed pseudonymized chunks BEFORE the document row exists (Gemini audit rows commit).
    indexable = [
        (idx, seg) for idx, seg in enumerate(redacted_segments) if seg["text"].strip()
    ]
    chunk_vectors, embedding_space = await embed_texts_for_index(
        db,
        [seg["text"].strip() for _, seg in indexable],
        settings=settings,
        safe_gemini=safe_gemini,
        client_blocklist=blocklist,
    )

    keep_raw = (
        settings.privacy_mode == "cloud_unredacted" and settings.allow_unredacted_egress
    )
    doc_id = uuid.uuid4()
    doc_row = DiscoveryDocument(
        id=doc_id,
        client_id=client.id,
        program_id=program_id,
        source_type=source_type,
        filename=filename,
        sha256_hash=digest,
        privacy_mode=settings.privacy_mode,
        transcript_raw=raw_transcript if keep_raw else "",
        transcript_redacted=redacted_transcript,
        pii_entity_counts=combined_pii_counts,
        extracted_profile=profile,
        status="completed",
        created_by=actor,
    )
    db.add(doc_row)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        existing = await db.scalar(duplicate_query)
        if existing is None:
            raise
        return existing, True, 0

    if vault_state.placeholder_to_raw:
        try:
            vault_svc = ReversibleVaultService(
                VaultCipher(settings.pii_vault_encryption_key),
                default_ttl_hours=settings.pii_vault_default_ttl_hours,
            )
            await vault_svc.save_session(
                db,
                vault_state,
                entity_counts=combined_pii_counts,
                scope_type="discovery_document",
                scope_id=doc_id,
            )
        except ValueError:
            logger.warning("Skipping vault persistence due to invalid PII_VAULT_ENCRYPTION_KEY.")

    chunks_created = 0
    for (idx, seg), vector in zip(indexable, chunk_vectors, strict=True):
        content = seg["text"].strip()
        db.add(
            KnowledgeChunk(
                id=uuid.uuid4(),
                document_id=doc_row.id,
                client_id=client.id,
                chunk_index=idx,
                content=content,
                citation=seg["citation"],
                embedding=vector,
                chunk_metadata={
                    "source_type": source_type,
                    "filename": safe_filename,
                    "pii_redacted": True,
                    "embedding_space": embedding_space,
                },
            )
        )
        chunks_created += 1

    db.add(
        AuditEvent(
            workspace_id=client.id,
            entity_type="discovery_document",
            entity_id=str(doc_row.id),
            action="ingested",
            actor=actor,
            payload={
                "client_id": str(client.id),
                "source_type": source_type,
                "filename": safe_filename,
                "chunks_indexed": chunks_created,
                "pii_redacted_counts": combined_pii_counts,
            },
        )
    )
    await db.commit()
    await db.refresh(doc_row)
    return doc_row, False, chunks_created


async def client_pii_blocklist(db: AsyncSession, client: Client) -> tuple[str, ...]:
    contact_rows = (
        await db.execute(select(Contact).where(Contact.client_id == client.id))
    ).scalars().all()
    terms = [
        client.name,
        *(
            fld.strip()
            for ct in contact_rows
            for fld in (ct.full_name, ct.email, ct.phone)
            if fld and fld.strip()
        ),
        *(client.pii_blocklist or []),
    ]
    return tuple(dict.fromkeys(t.strip() for t in terms if t and t.strip()))


async def reindex_client_chunks(
    db: AsyncSession,
    *,
    client: Client,
    actor: str,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
    user_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    """Re-embed a tenant's (already pseudonymized) chunks in the configured embedding space."""
    chunks = (
        await db.execute(
            select(KnowledgeChunk)
            .where(KnowledgeChunk.client_id == client.id)
            .order_by(KnowledgeChunk.document_id, KnowledgeChunk.chunk_index)
        )
    ).scalars().all()
    if not chunks:
        return {
            "client_id": str(client.id),
            "chunks_reindexed": 0,
            "embedding_space": None,
            "provider": settings.rag_embedding_provider,
        }
    chunk_ids = [c.id for c in chunks]
    texts = [c.content for c in chunks]
    blocklist = await client_pii_blocklist(db, client)
    vectors, space = await embed_texts_for_index(
        db, texts, settings=settings, safe_gemini=safe_gemini,
        client_blocklist=blocklist, user_id=user_id,
    )
    # embed_texts may commit audit rows; reload chunks by id before mutating
    fresh = {
        c.id: c
        for c in (
            await db.execute(select(KnowledgeChunk).where(KnowledgeChunk.id.in_(chunk_ids)))
        ).scalars()
    }
    for cid, vec in zip(chunk_ids, vectors, strict=True):
        row = fresh.get(cid)
        if row is None:
            continue
        row.embedding = vec
        row.chunk_metadata = {**dict(row.chunk_metadata or {}), "embedding_space": space}
    db.add(
        AuditEvent(
            entity_type="client",
            entity_id=str(client.id),
            action="rag_reindexed",
            actor=actor,
            payload={"chunks_reindexed": len(fresh), "embedding_space": space},
        )
    )
    await db.commit()
    return {
        "client_id": str(client.id),
        "chunks_reindexed": len(fresh),
        "embedding_space": space,
        "provider": settings.rag_embedding_provider,
    }
