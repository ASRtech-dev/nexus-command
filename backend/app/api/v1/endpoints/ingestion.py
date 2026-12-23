from __future__ import annotations

import asyncio
import hmac
import re
import uuid
from pathlib import Path
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    AuthPrincipal,
    get_pii_engine,
    get_safe_gemini_client,
    require_roles,
)
from app.api.v1.schemas.intelligence import (
    DiscoveryDocumentResponse,
    GapHunterRequest,
    GapHunterResponse,
    IntakeFileRequest,
    RAGReindexResponse,
    RAGSearchHit,
    RAGSearchResponse,
)
from app.core.config import Settings, get_settings
from app.db.base import utc_now
from app.db.models.crm import BusinessProcess, Client, Program
from app.db.models.immutable_report import AuditEvent
from app.db.models.intelligence import DiscoveryDocument
from app.db.session import get_db
from app.infrastructure.llm import SafeGeminiClient
from app.privacy.engine import PIIAnonymizerEngine
from app.services.circuit_breakers import verify_nexus_signature
from app.services.embeddings import search_knowledge_chunks
from app.services.graph_engine import analyze_process_graph
from app.services.ingestion_service import (
    client_pii_blocklist,
    ingest_discovery_document,
    reindex_client_chunks,
)
from app.services.verified_agents import run_discovery_gap_hunter

router = APIRouter(prefix="/ingestion", tags=["ingestion"])

MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB safety guard
_ALLOWED_INTAKE_EXTENSIONS = frozenset(
    {".txt", ".md", ".csv", ".json", ".pdf", ".docx", ".mp3", ".wav", ".m4a", ".ogg", ".webm"}
)


def _to_doc_response(
    row: DiscoveryDocument,
    *,
    deduplicated: bool = False,
    chunks_indexed: int = 0,
) -> DiscoveryDocumentResponse:
    return DiscoveryDocumentResponse(
        id=row.id,
        client_id=row.client_id,
        program_id=row.program_id,
        source_type=row.source_type,
        filename=row.filename,
        sha256_hash=row.sha256_hash,
        privacy_mode=row.privacy_mode,
        transcript_redacted=row.transcript_redacted,
        pii_entity_counts=dict(row.pii_entity_counts or {}),
        extracted_profile=dict(row.extracted_profile or {}),
        status=row.status,
        deduplicated=deduplicated,
        chunks_indexed=chunks_indexed,
        created_by=row.created_by,
        created_at=row.created_at,
    )


async def _read_upload_bounded(upload: UploadFile, max_bytes: int) -> bytes:
    """Stream upload in 1 MB chunks to enforce max_bytes BEFORE allocating unbounded RAM."""
    buf = bytearray()
    while True:
        chunk = await upload.read(1024 * 1024)
        if not chunk:
            break
        if len(buf) + len(chunk) > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="File exceeds 25 MB limit.",
            )
        buf.extend(chunk)
    return bytes(buf)


@router.post(
    "/upload",
    response_model=DiscoveryDocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_discovery_artifact(
    client_id: Annotated[uuid.UUID, Form()],
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    pii_engine: Annotated[PIIAnonymizerEngine, Depends(get_pii_engine)],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
    program_id: Annotated[uuid.UUID | None, Form()] = None,
    text_content: Annotated[str | None, Form()] = None,
    filename_override: Annotated[str | None, Form()] = None,
    use_llm: Annotated[bool, Form()] = False,
    file: Annotated[UploadFile | None, File()] = None,
) -> DiscoveryDocumentResponse:
    """Ingest audio/PDF/DOCX/text -> local PII redaction -> pgvector RAG -> As-Is extraction."""
    client = (await db.execute(select(Client).where(Client.id == client_id))).scalar_one_or_none()
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    if file is None and not (text_content and text_content.strip()):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide either an uploaded file or non-empty text_content.",
        )

    if text_content and len(text_content) > 200_000:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="text_content exceeds 200,000 character safety cap.",
        )

    raw_bytes: bytes | None = None
    filename = (filename_override or "discovery-notes.txt").strip()
    content_type = "text/plain"

    if file is not None:
        raw_bytes = await _read_upload_bounded(file, MAX_UPLOAD_BYTES)
        if len(raw_bytes) == 0:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="File is empty.")
        filename = Path(file.filename or filename).name
        content_type = file.content_type or "application/octet-stream"

    doc_row, dedup, chunks = await ingest_discovery_document(
        db,
        client=client,
        filename=filename,
        raw_bytes=raw_bytes,
        raw_text=text_content if raw_bytes is None else None,
        content_type=content_type,
        program_id=program_id,
        actor=principal.actor_name,
        pii_engine=pii_engine,
        safe_gemini=safe_gemini,
        settings=settings,
        use_llm=use_llm,
    )
    return _to_doc_response(doc_row, deduplicated=dedup, chunks_indexed=chunks)


def _read_shared_intake_file(intake_dir: str, parts: list[str]) -> tuple[bytes | None, str | None]:
    """Keep the resolved file inside the identified company's inbox."""
    if Path(parts[-1]).suffix.lower() not in _ALLOWED_INTAKE_EXTENSIONS:
        return None, "unsupported_type"
    intake_root = Path(intake_dir).resolve()
    company_root = intake_root / parts[0]
    target = (company_root / Path(*parts[1:])).resolve()
    if company_root.resolve() != company_root or not target.is_relative_to(company_root):
        return None, "not_found"
    if not target.is_file():
        return None, "not_found"
    size = target.stat().st_size
    if size == 0:
        return None, "empty"
    if size > MAX_UPLOAD_BYTES:
        return None, "too_large"
    with target.open("rb") as source:
        content = source.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        return None, "too_large"
    if not content:
        return None, "empty"
    return content, None


@router.post(
    "/intake-file",
    response_model=DiscoveryDocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def ingest_from_shared_intake(
    payload: IntakeFileRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("consultant", "admin", allow_webhook=True))
    ],
    pii_engine: Annotated[PIIAnonymizerEngine, Depends(get_pii_engine)],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> DiscoveryDocumentResponse:
    """WF-A1 endpoint: ingests a file placed by local n8n into shared /data/intake volume."""
    actor = principal.actor_name
    wh_secret = settings.nexus_webhook_secret.strip()
    if wh_secret and not wh_secret.startswith("CHANGE_ME_"):
        sig = request.headers.get("X-Nexus-Signature")
        hdr_secret = (request.headers.get("X-Nexus-Webhook-Secret") or "").strip()
        raw_body = await request.body()
        sig_ok = bool(sig and verify_nexus_signature(raw_body, sig, wh_secret))
        hdr_ok = bool(hdr_secret and hmac.compare_digest(hdr_secret, wh_secret))
        if not (sig_ok or hdr_ok):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Missing or invalid X-Nexus-Signature / X-Nexus-Webhook-Secret.",
            )

    parts = payload.filename.replace("\\", "/").strip().split("/")
    if not 2 <= len(parts) <= 4 or any(
        not part or part.startswith((".", "~$")) or ":" in part for part in parts
    ):
        raise HTTPException(422, "Use a relative <company-uuid>/<filename> path.")
    try:
        company_id = uuid.UUID(parts[0])
    except ValueError as exc:
        raise HTTPException(422, "The intake folder must be a company UUID.") from exc
    if str(company_id) != parts[0].lower():
        raise HTTPException(422, "The intake folder must use the standard company UUID format.")
    if payload.client_id is not None and payload.client_id != company_id:
        raise HTTPException(422, "Company ID does not match the intake folder.")
    if principal.company_id is not None and principal.company_id != company_id:
        raise HTTPException(403, "Intake folder is outside the current company.")
    if principal.is_automation:
        if payload.auto_create_process:
            raise HTTPException(422, "Review the evidence in Studio before creating a process.")
        db.info["company_id"] = company_id

    client = await db.scalar(select(Client).where(Client.id == company_id))
    if client is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Client not found.")
    if payload.program_id is not None:
        program = await db.scalar(
            select(Program).where(Program.id == payload.program_id, Program.client_id == company_id)
        )
        if program is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Program not found for this company.")

    safe_name = parts[-1]
    raw_bytes, err_reason = await asyncio.to_thread(
        _read_shared_intake_file, settings.shared_intake_dir, parts
    )
    if err_reason == "unsupported_type":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Unsupported intake file ignored: '{safe_name}'.",
        )

    if err_reason == "not_found" or raw_bytes is None:
        if err_reason == "empty":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Intake file is empty."
            )
        if err_reason == "too_large":
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="Intake file exceeds 25 MB limit.",
            )
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"File '{safe_name}' not found in shared intake directory.",
        )

    doc_row, dedup, chunks = await ingest_discovery_document(
        db,
        client=client,
        filename=safe_name,
        raw_bytes=raw_bytes,
        raw_text=None,
        content_type=None,
        program_id=payload.program_id,
        actor=f"n8n:wf-a1 ({actor})",
        pii_engine=pii_engine,
        safe_gemini=safe_gemini,
        settings=settings,
        use_llm=payload.use_llm,
    )

    if payload.auto_create_process and not dedup:
        cand = (doc_row.extracted_profile or {}).get("as_is_process_candidate")
        if isinstance(cand, dict) and cand.get("graph_nodes"):
            vol = int(cand.get("volume_per_month", 180))
            pt = float(cand.get("avg_process_time_min", 30.0))
            wt = float(cand.get("avg_wait_time_min", 60.0))
            err = float(cand.get("error_rate_pct", 8.0))
            rate = float(cand.get("hourly_rate", client.hourly_rate_baseline))
            nodes = list(cand.get("graph_nodes", []))
            edges = list(cand.get("graph_edges", []))
            last_analysis = analyze_process_graph(
                nodes=nodes,
                edges=edges,
                volume_per_month=vol,
                fallback_process_time_min=pt,
                fallback_wait_time_min=wt,
                hourly_rate=rate,
            )
            proc = BusinessProcess(
                id=uuid.uuid4(),
                client_id=client.id,
                program_id=payload.program_id,
                name=str(cand.get("name", f"Discovered — {safe_name}"))[:200],
                department=str(cand.get("department", "Operations"))[:120],
                description=f"Auto-extracted by WF-A1 from {safe_name}",
                status="as_is",
                volume_per_month=vol,
                avg_process_time_min=pt,
                avg_wait_time_min=wt,
                error_rate_pct=err,
                hourly_rate=rate,
                automation_tier="unclassified",
                graph_nodes=nodes,
                graph_edges=edges,
                last_analysis=last_analysis,
                analysis_requested_at=utc_now(),
            )
            db.add(proc)
            db.add(
                AuditEvent(
                    workspace_id=client.id,
                    entity_type="business_process",
                    entity_id=str(proc.id),
                    action="created",
                    actor=principal.actor_name,
                    payload={"name": proc.name, "analysis_registered": True},
                )
            )
            await db.commit()

    return _to_doc_response(doc_row, deduplicated=dedup, chunks_indexed=chunks)


@router.post("/gap-hunter", response_model=GapHunterResponse)
async def run_gap_hunter_endpoint(
    payload: GapHunterRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> GapHunterResponse:
    """Detect cross-document contradictions & missing metrics with strict quote-match."""
    try:
        res = await run_discovery_gap_hunter(
            db,
            client_id=payload.client_id,
            use_llm=payload.use_llm,
            user_id=principal.user_id,
            safe_gemini=safe_gemini,
            settings=settings,
            process_id=payload.process_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return GapHunterResponse(**res)


@router.get("/documents", response_model=list[DiscoveryDocumentResponse])
async def list_discovery_documents(
    db: Annotated[AsyncSession, Depends(get_db)],
    _principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[DiscoveryDocumentResponse]:
    stmt = select(DiscoveryDocument).order_by(desc(DiscoveryDocument.created_at)).limit(50)
    if client_id is not None:
        stmt = stmt.where(DiscoveryDocument.client_id == client_id)
    rows = (await db.execute(stmt)).scalars().all()
    return [_to_doc_response(r) for r in rows]


@router.get("/documents/{document_id}/download")
async def download_discovery_document(
    document_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
) -> Response:
    """Download the indexed text of a Discovery artifact for external viewing in the OS app."""
    row = await db.get(DiscoveryDocument, document_id)
    if row is None or (principal.company_id is not None and row.client_id != principal.company_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Discovery document not found."
        )
    content = row.transcript_redacted or row.transcript_raw or ""
    stem = re.sub(r"[^a-zA-Z0-9._-]+", "-", Path(row.filename).stem).strip("-")[:80] or "document"
    ext = Path(row.filename).suffix.lower()
    download_name = f"{stem}{ext}" if ext in (".txt", ".md", ".csv") else f"{stem}-indexed.txt"
    return Response(
        content=content.encode("utf-8"),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{download_name}"'},
    )


@router.get("/search", response_model=RAGSearchResponse)
async def search_client_rag(
    q: Annotated[str, Query(min_length=2, max_length=500)],
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[
        AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True))
    ],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
    client_id: Annotated[uuid.UUID | None, Query()] = None,
    top_k: Annotated[int, Query(ge=1, le=20)] = 5,
) -> RAGSearchResponse:
    """Hybrid (vector + lexical) RAG search across pseudonymized client discovery chunks."""
    client = await db.get(Client, client_id) if client_id is not None else None
    hits = await search_knowledge_chunks(
        db,
        query=q,
        client_id=client_id,
        top_k=top_k,
        settings=settings,
        safe_gemini=safe_gemini,
        client_blocklist=await client_pii_blocklist(db, client) if client is not None else (),
        user_id=principal.user_id,
    )
    return RAGSearchResponse(query=q, hits=[RAGSearchHit(**h) for h in hits])


@router.post("/reindex", response_model=RAGReindexResponse)
async def reindex_client_rag(
    client_id: Annotated[uuid.UUID, Query()],
    db: Annotated[AsyncSession, Depends(get_db)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    safe_gemini: Annotated[SafeGeminiClient, Depends(get_safe_gemini_client)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> RAGReindexResponse:
    """Re-embed a company's pseudonymized chunks in the configured RAG embedding space."""
    client = await db.scalar(select(Client).where(Client.id == client_id))
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")
    res = await reindex_client_chunks(
        db,
        client=client,
        actor=principal.actor_name,
        safe_gemini=safe_gemini,
        settings=settings,
        user_id=principal.user_id,
    )
    return RAGReindexResponse(**res)
