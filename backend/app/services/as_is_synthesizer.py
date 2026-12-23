"""AI As-Is synthesis from ALL discovery evidence linked to a process (draft only, HITL).

Gemini (via SafeGeminiClient, pseudonymized transcripts only) proposes steps, edges and
quotes; deterministic code validates every quote against its own source document, bounds
all numbers, sanitizes the graph and enforces a DAG. Nothing is persisted here: the
consultant reviews the draft and applies it explicitly (PATCH /processes/{id}).
"""

from __future__ import annotations

import logging
import re
import uuid
from typing import Any

import networkx as nx
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models.crm import BusinessProcess, Client
from app.db.models.intelligence import DiscoveryDocument, ProcessEvidence
from app.infrastructure.llm import GeminiGenerationRequest, SafeGeminiClient
from app.services.ingestion_service import (
    _citation_is_anchored,
    _deterministic_extract_profile,
    client_pii_blocklist,
)
from app.services.process_generator import _sanitize_llm_graph, _strip_json_fences

logger = logging.getLogger(__name__)

MAX_CORPUS_CHARS = 30_000
MIN_ANCHORED_RATIO = 0.5
_MIN_QUOTE_CHARS = 12
_TAG_RE = re.compile(r"\[[^\]]{1,60}\]")
_WS_RE = re.compile(r"\s+")


# ==================== GEMINI RESPONSE SCHEMA ====================


class _EvidenceQuote(BaseModel):
    doc_ref: str = Field(..., min_length=2, max_length=12)
    quote: str = Field(..., min_length=1, max_length=300)


class _StepPainPoint(BaseModel):
    description: str = Field(..., min_length=3, max_length=300)
    severity: int = Field(default=3, ge=1, le=5)
    quote: str = Field(default="", max_length=300)


class _SynthStep(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=140)
    role_lane: str = Field(default="Operations", max_length=80)
    system: str = Field(default="", max_length=80)
    duration_min: float = Field(default=5.0, ge=0.0, le=1440.0)
    wait_min: float = Field(default=0.0, ge=0.0, le=43200.0)
    pain_points: list[_StepPainPoint] = Field(default_factory=list, max_length=4)
    evidence: list[_EvidenceQuote] = Field(default_factory=list, max_length=4)


class _SynthEdge(BaseModel):
    source: str = Field(..., min_length=1, max_length=64)
    target: str = Field(..., min_length=1, max_length=64)


class AsIsSynthesisSchema(BaseModel):
    process_name: str | None = Field(default=None, max_length=200)
    steps: list[_SynthStep] = Field(default_factory=list, max_length=12)
    edges: list[_SynthEdge] = Field(default_factory=list, max_length=30)
    volume_per_month: int | None = Field(default=None, ge=1, le=1_000_000)
    error_rate_pct: float | None = Field(default=None, ge=0.0, le=100.0)
    detected_systems: list[str] = Field(default_factory=list, max_length=12)


# ==================== HELPERS ====================


_DOC_REF_RE = re.compile(r"^\[?D(?:OC_)?(\d{1,3})(?::[^\]]*)?\]?$", re.IGNORECASE)


def _normalize_doc_ref(raw: str) -> str:
    """Accept D1, DOC_1, [DOC_1] or [D1:file] and return the canonical D1 form."""
    match = _DOC_REF_RE.match((raw or "").strip())
    return f"D{int(match.group(1))}" if match else ""


def _quote_is_anchored(quote: str, document_text: str) -> bool:
    """Quote must be a real (whitespace-normalized) substring of its own document."""
    q = _WS_RE.sub(" ", (quote or "")).strip().strip('"“”')
    if len(_TAG_RE.sub("", q).strip()) < _MIN_QUOTE_CHARS:
        return False
    return _citation_is_anchored(q, _WS_RE.sub(" ", document_text))


async def _load_evidence(
    db: AsyncSession, process: BusinessProcess
) -> list[DiscoveryDocument]:
    rows = await db.execute(
        select(DiscoveryDocument)
        .join(ProcessEvidence, ProcessEvidence.document_id == DiscoveryDocument.id)
        .where(
            ProcessEvidence.process_id == process.id,
            ProcessEvidence.client_id == process.client_id,
            DiscoveryDocument.client_id == process.client_id,
        )
        .order_by(ProcessEvidence.linked_at, DiscoveryDocument.created_at)
    )
    return [doc for doc in rows.scalars().all() if (doc.transcript_redacted or "").strip()]


def _build_corpus(
    docs: list[DiscoveryDocument],
) -> tuple[str, dict[str, DiscoveryDocument], list[dict[str, Any]]]:
    """Label each document [D#:filename] and cap the corpus at MAX_CORPUS_CHARS."""
    per_doc_budget = max(2_000, MAX_CORPUS_CHARS // max(1, len(docs)))
    parts: list[str] = []
    refs: dict[str, DiscoveryDocument] = {}
    sources: list[dict[str, Any]] = []
    used = 0
    for idx, doc in enumerate(docs, start=1):
        ref = f"D{idx}"
        remaining = MAX_CORPUS_CHARS - used
        if remaining <= 200:
            break
        text = doc.transcript_redacted.strip()
        budget = min(per_doc_budget, remaining)
        excerpt = text[:budget]
        refs[ref] = doc
        # [DOC_n] has the placeholder shape, so the local NER layer never rewrites the label
        parts.append(f"[DOC_{idx}] {doc.filename}\n{excerpt}")
        used += len(excerpt)
        sources.append(
            {
                "doc_ref": ref,
                "document_id": str(doc.id),
                "filename": doc.filename,
                "source_type": doc.source_type,
                "chars_used": len(excerpt),
                "truncated": len(excerpt) < len(text),
            }
        )
    return "\n\n".join(parts), refs, sources


def _deterministic_draft(
    client: Client, process: BusinessProcess, refs: dict[str, DiscoveryDocument]
) -> dict[str, Any]:
    segments = [
        {"citation": f"[{ref}:{doc.filename}]", "text": doc.transcript_redacted}
        for ref, doc in refs.items()
    ]
    profile = _deterministic_extract_profile(
        client=client, filename="linked-evidence", segments=segments
    )
    cand = profile["as_is_process_candidate"]
    nodes = [
        {**n, "evidence_status": "heuristic", "system": ""} for n in cand["graph_nodes"]
    ]
    steps = [
        {
            "id": n["id"],
            "name": n["name"],
            "role_lane": n["role_lane"],
            "system": "",
            "duration_min": n["duration_min"],
            "wait_min": n["wait_min"],
            "evidence_status": "heuristic",
            "evidence": [],
            "pain_points": [],
        }
        for n in cand["graph_nodes"]
    ]
    return {
        "name": process.name,
        "volume_per_month": int(cand["volume_per_month"]),
        "error_rate_pct": float(cand["error_rate_pct"]),
        "avg_process_time_min": float(cand["avg_process_time_min"]),
        "avg_wait_time_min": float(cand["avg_wait_time_min"]),
        "detected_systems": list(profile["business_context_profile"]["detected_systems"]),
        "pain_points": list(profile.get("pain_points", []))[:8],
        "steps": steps,
        "graph_nodes": nodes,
        "graph_edges": list(cand["graph_edges"]),
    }


def _validate_llm_draft(
    parsed: AsIsSynthesisSchema,
    *,
    process: BusinessProcess,
    refs: dict[str, DiscoveryDocument],
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Deterministically validate quotes, bounds and graph shape of the LLM draft."""
    warnings: list[str] = []
    dropped = 0
    total_quotes = 0
    anchored_quotes = 0
    all_text = "\n".join(d.transcript_redacted for d in refs.values())

    raw_nodes: list[dict[str, Any]] = []
    step_details: dict[str, dict[str, Any]] = {}
    for step in parsed.steps:
        evidence_out: list[dict[str, Any]] = []
        for ev in step.evidence:
            total_quotes += 1
            ref = _normalize_doc_ref(ev.doc_ref)
            doc = refs.get(ref)
            if doc is not None and _quote_is_anchored(ev.quote, doc.transcript_redacted):
                anchored_quotes += 1
                evidence_out.append({"doc_ref": ref, "filename": doc.filename, "quote": ev.quote})
            else:
                dropped += 1
        pains_out: list[dict[str, Any]] = []
        for pp in step.pain_points:
            anchored = False
            if pp.quote.strip():
                total_quotes += 1
                anchored = _quote_is_anchored(pp.quote, all_text)
                if anchored:
                    anchored_quotes += 1
                else:
                    dropped += 1
            pains_out.append(
                {
                    "description": pp.description,
                    "severity": pp.severity,
                    "quote": pp.quote if anchored else "",
                    "quote_verified": anchored,
                }
            )
        raw_nodes.append(
            {
                "id": step.id,
                "name": step.name,
                "type": "service",
                "role_lane": step.role_lane or "Operations",
                "duration_min": step.duration_min,
                "wait_min": step.wait_min,
            }
        )
        step_details[step.id.strip()] = {
            "system": step.system.strip()[:80],
            "evidence": evidence_out,
            "pain_points": pains_out,
        }

    anchored_ratio = round(anchored_quotes / total_quotes, 3) if total_quotes else 0.0
    validation: dict[str, Any] = {
        "anchored_ratio": anchored_ratio,
        "anchored_quotes": anchored_quotes,
        "total_quotes": total_quotes,
        "dropped": dropped,
        "warnings": warnings,
    }
    if len(parsed.steps) < 2:
        warnings.append("LLM draft returned fewer than 2 steps.")
        return None, validation
    if anchored_ratio < MIN_ANCHORED_RATIO:
        warnings.append(
            f"Only {anchored_ratio:.0%} of quotes are anchored in their source documents "
            f"(minimum {MIN_ANCHORED_RATIO:.0%})."
        )
        return None, validation

    nodes, edges = _sanitize_llm_graph(
        raw_nodes,
        [e.model_dump() for e in parsed.edges],
        process.department or "Operations",
    )
    g = nx.DiGraph()
    g.add_nodes_from(n["id"] for n in nodes)
    g.add_edges_from((e["source"], e["target"]) for e in edges)
    if not nx.is_directed_acyclic_graph(g):
        warnings.append("LLM edges formed a cycle; replaced with a linear sequence.")
        edges = [
            {"source": nodes[i]["id"], "target": nodes[i + 1]["id"], "edge_type": "data_flow"}
            for i in range(len(nodes) - 1)
        ]

    steps_out: list[dict[str, Any]] = []
    for node, raw in zip(nodes, raw_nodes, strict=False):
        detail = step_details.get(str(raw["id"]).strip(), {})
        status = "verified" if detail.get("evidence") else "unverified"
        node["system"] = detail.get("system", "")
        node["evidence_status"] = status
        steps_out.append(
            {
                "id": node["id"],
                "name": node["name"],
                "role_lane": node["role_lane"],
                "system": node["system"],
                "duration_min": node["duration_min"],
                "wait_min": node["wait_min"],
                "evidence_status": status,
                "evidence": detail.get("evidence", []),
                "pain_points": detail.get("pain_points", []),
            }
        )
    unverified = sum(1 for s in steps_out if s["evidence_status"] == "unverified")
    if unverified:
        warnings.append(f"{unverified} step(s) have no anchored evidence quote.")

    draft = {
        "name": (parsed.process_name or process.name)[:200],
        "volume_per_month": parsed.volume_per_month or process.volume_per_month,
        "error_rate_pct": (
            round(parsed.error_rate_pct, 2)
            if parsed.error_rate_pct is not None
            else process.error_rate_pct
        ),
        "avg_process_time_min": round(sum(n["duration_min"] for n in nodes), 1),
        "avg_wait_time_min": round(sum(n["wait_min"] for n in nodes), 1),
        "detected_systems": [s.strip()[:80] for s in parsed.detected_systems if s.strip()],
        "pain_points": [p for s in steps_out for p in s["pain_points"] if p["quote_verified"]],
        "steps": steps_out,
        "graph_nodes": nodes,
        "graph_edges": edges,
    }
    return draft, validation


# ==================== ENTRY POINT ====================


async def synthesize_as_is_from_evidence(
    db: AsyncSession,
    *,
    process: BusinessProcess,
    client: Client,
    use_llm: bool,
    safe_gemini: SafeGeminiClient | None,
    settings: Settings,
    user_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    """Return an As-Is DRAFT synthesized from every linked evidence document (no writes)."""
    docs = await _load_evidence(db, process)
    if not docs:
        raise ValueError("Link at least one discovery document to this process first.")
    corpus, refs, source_documents = _build_corpus(docs)

    llm_audit_log_id: str | None = None
    attempted_llm = False
    validation: dict[str, Any] = {
        "anchored_ratio": None,
        "dropped": 0,
        "warnings": [],
    }
    if (
        use_llm
        and safe_gemini is not None
        and settings.llm_configured
        and settings.privacy_mode != "local_only"
    ):
        attempted_llm = True
        try:
            blocklist = await client_pii_blocklist(db, client)
            gen = await safe_gemini.generate_text(
                db,
                GeminiGenerationRequest(
                    prompt=(
                        f"Process under discovery: '{process.name}' "
                        f"(department: {process.department}, industry: {client.industry}).\n"
                        "Synthesize ONE As-Is process from ALL the labelled documents below.\n"
                        "For every step give evidence quotes copied VERBATIM from a document, "
                        "with doc_ref set to that document's label (e.g. DOC_1). Use only "
                        "durations/volumes stated in the documents; leave unknown numbers "
                        "at defaults rather than inventing them. Keep placeholders such as "
                        "[PERSON_1] exactly as written.\n\n"
                        f"DOCUMENTS:\n{corpus}"
                    ),
                    system_instruction=(
                        "You are a senior Lean Six Sigma process analyst. Build an accurate "
                        "As-Is map (4-12 steps, edges forming a DAG) strictly grounded in the "
                        "evidence. Return strict JSON matching the schema."
                    ),
                    operation="as_is_synthesis",
                    client_blocklist=blocklist,
                    rehydrate_response=False,
                    persist_vault=False,
                    user_id=user_id,
                    response_mime_type="application/json",
                    response_schema=AsIsSynthesisSchema,
                ),
            )
            llm_audit_log_id = str(gen.audit_log_id)
            parsed = AsIsSynthesisSchema.model_validate_json(_strip_json_fences(gen.raw_response))
            draft, validation = _validate_llm_draft(parsed, process=process, refs=refs)
            if draft is not None:
                return {
                    "process_id": str(process.id),
                    "mode": "gemini_evidence_verified",
                    "draft": draft,
                    "validation": validation,
                    "source_documents": source_documents,
                    "llm_audit_log_id": llm_audit_log_id,
                }
            validation["warnings"].append("Fell back to deterministic extraction.")
        except Exception as exc:
            logger.warning("As-Is synthesis fell back to deterministic extraction: %s", exc)
            exc_details = getattr(exc, "details", None)
            if llm_audit_log_id is None and isinstance(exc_details, dict):
                raw_audit_id = exc_details.get("audit_log_id")
                if raw_audit_id:
                    llm_audit_log_id = str(raw_audit_id)
            err_code = str(getattr(exc, "error_code", None) or type(exc).__name__)
            if err_code == "gemini_upstream_unavailable":
                msg = (
                    "Gemini model temporarily overloaded (HTTP 503); "
                    "deterministic draft shown — click again in a few seconds to retry."
                )
            elif err_code == "gemini_upstream_rate_limit":
                msg = (
                    "Gemini rate limit reached (HTTP 429); "
                    "deterministic draft shown — retry shortly."
                )
            elif err_code == "gemini_timeout":
                msg = (
                    "Gemini request timed out; "
                    "deterministic draft shown — click again to retry."
                )
            else:
                msg = f"Gemini synthesis unavailable ({err_code}); deterministic draft used."
            validation["warnings"].append(msg)

    fallback_mode = (
        "deterministic_fallback" if (llm_audit_log_id or attempted_llm) else "deterministic"
    )
    return {
        "process_id": str(process.id),
        "mode": fallback_mode,
        "draft": _deterministic_draft(client, process, refs),
        "validation": validation,
        "source_documents": source_documents,
        "llm_audit_log_id": llm_audit_log_id,
    }
