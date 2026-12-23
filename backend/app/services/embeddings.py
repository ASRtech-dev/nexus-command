from __future__ import annotations

import hashlib
import logging
import math
import re
import unicodedata
import uuid
from collections import Counter
from typing import Any

from pgvector.sqlalchemy import Vector
from sqlalchemy import Float, bindparam, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models.intelligence import EMBEDDING_DIM, DiscoveryDocument, KnowledgeChunk

logger = logging.getLogger(__name__)

_TOKEN_RE = re.compile(r"[a-z0-9]{2,}")

_STOPWORDS: frozenset[str] = frozenset(
    {
        "de",
        "la",
        "el",
        "en",
        "los",
        "las",
        "del",
        "un",
        "una",
        "unos",
        "unas",
        "que",
        "con",
        "por",
        "para",
        "se",
        "su",
        "sus",
        "al",
        "es",
        "son",
        "como",
        "mas",
        "pero",
        "the",
        "and",
        "for",
        "with",
        "from",
        "that",
        "this",
        "are",
        "was",
        "were",
        "der",
        "die",
        "das",
        "und",
        "mit",
        "von",
    }
)

# Multilingual business/process synonyms mapped to shared concept buckets
_CONCEPT_MAP: dict[str, str] = {
    "factura": "concept_invoice",
    "facturas": "concept_invoice",
    "facturacion": "concept_invoice",
    "invoice": "concept_invoice",
    "invoicing": "concept_invoice",
    "rechnung": "concept_invoice",
    "pedido": "concept_order",
    "pedidos": "concept_order",
    "order": "concept_order",
    "orders": "concept_order",
    "bestellung": "concept_order",
    "manual": "concept_manual",
    "excel": "concept_spreadsheet",
    "hoja": "concept_spreadsheet",
    "spreadsheet": "concept_spreadsheet",
    "retraso": "concept_delay",
    "espera": "concept_delay",
    "cuello": "concept_bottleneck",
    "botella": "concept_bottleneck",
    "bottleneck": "concept_bottleneck",
    "delay": "concept_delay",
    "error": "concept_defect",
    "errores": "concept_defect",
    "retrabajo": "concept_defect",
    "rework": "concept_defect",
    "defect": "concept_defect",
    "automatizar": "concept_automation",
    "automatizacion": "concept_automation",
    "automation": "concept_automation",
    "n8n": "concept_automation",
    "webhook": "concept_automation",
    "whatsapp": "concept_messaging",
    "correo": "concept_email",
    "email": "concept_email",
    "slack": "concept_messaging",
    "cliente": "concept_client",
    "clientes": "concept_client",
    "customer": "concept_client",
    "banco": "concept_finance",
    "conciliacion": "concept_finance",
    "cobranza": "concept_finance",
    "payment": "concept_finance",
    "reconciliation": "concept_finance",
    "rgpd": "concept_compliance",
    "gdpr": "concept_compliance",
    "pii": "concept_compliance",
    "privacidad": "concept_compliance",
    "despacho": "concept_logistics",
    "ruta": "concept_logistics",
    "flota": "concept_logistics",
    "dispatch": "concept_logistics",
    "logistics": "concept_logistics",
    "albaran": "concept_logistics",
    "albaranes": "concept_logistics",
    "presupuesto": "concept_quote",
    "cotizacion": "concept_quote",
    "quote": "concept_quote",
    "proveedor": "concept_supplier",
    "proveedores": "concept_supplier",
    "inventario": "concept_inventory",
    "stock": "concept_inventory",
    "nomina": "concept_payroll",
    "cobro": "concept_finance",
    "cobros": "concept_finance",
    "pago": "concept_finance",
    "pagos": "concept_finance",
    "tesoreria": "concept_finance",
    "incidencia": "concept_defect",
    "incidencias": "concept_defect",
    "demora": "concept_delay",
}


def _normalize_text(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


def _hash_feature(feature: str, dim: int = EMBEDDING_DIM) -> tuple[int, float]:
    digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
    val = int.from_bytes(digest, "big")
    idx = val % dim
    sign = 1.0 if (val >> 63) == 0 else -1.0
    return idx, sign


def compute_local_embedding(text: str, dim: int = EMBEDDING_DIM) -> list[float]:
    """Deterministic zero-quota multilingual 256-dim L2-normalized feature-hashing embedding."""
    vec = [0.0] * dim
    norm_text = _normalize_text(text)
    all_tokens = _TOKEN_RE.findall(norm_text)
    raw_tokens = [t for t in all_tokens if t not in _STOPWORDS] or all_tokens
    if not raw_tokens:
        vec[0] = 1.0
        return vec

    tf_counts = Counter(raw_tokens)
    for tok, count in tf_counts.items():
        tf_weight = 1.0 + math.log(count)
        idx, sign = _hash_feature(f"w:{tok}", dim)
        vec[idx] += sign * 1.45 * tf_weight
        if tok not in {"cuello", "botella"}:
            concept = _CONCEPT_MAP.get(tok)
            if concept:
                c_idx, c_sign = _hash_feature(f"c:{concept}", dim)
                vec[c_idx] += c_sign * 2.3 * tf_weight
        if len(tok) >= 4:
            for i in range(len(tok) - 2):
                g_idx, g_sign = _hash_feature(f"g:{tok[i:i + 3]}", dim)
                vec[g_idx] += g_sign * 0.35

    if "cuello" in tf_counts and "botella" in tf_counts:
        c_idx, c_sign = _hash_feature("c:concept_bottleneck", dim)
        vec[c_idx] += c_sign * 2.6

    for i in range(len(raw_tokens) - 1):
        b_idx, b_sign = _hash_feature(f"b:{raw_tokens[i]}_{raw_tokens[i + 1]}", dim)
        vec[b_idx] += b_sign * 1.15

    norm = math.sqrt(sum(v * v for v in vec))
    if norm <= 1e-12:
        vec[0] = 1.0
        return vec
    return [round(v / norm, 6) for v in vec]


def cosine_similarity(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na <= 1e-12 or nb <= 1e-12:
        return 0.0
    return max(-1.0, min(1.0, dot / (na * nb)))


# ==================== EMBEDDING SPACES (local hash vs. Gemini) ====================

LOCAL_EMBEDDING_SPACE = "local-hash-v1"
HYBRID_VECTOR_WEIGHT = 0.65
HYBRID_LEXICAL_WEIGHT = 0.35
_CANDIDATE_MULTIPLIER = 5


def gemini_embedding_space(model: str) -> str:
    return f"{model}@{EMBEDDING_DIM}"


def chunk_embedding_space(metadata: dict[str, Any] | None) -> str:
    """Chunks indexed before spaces were tagged are local feature-hashing vectors."""
    space = (metadata or {}).get("embedding_space")
    return str(space) if space else LOCAL_EMBEDDING_SPACE


def gemini_embeddings_enabled(settings: Settings | None, safe_gemini: Any | None) -> bool:
    return bool(
        settings is not None
        and safe_gemini is not None
        and settings.rag_embedding_provider == settings.llm_provider
        and settings.llm_configured
        and bool(settings.active_embedding_model)
        and settings.privacy_mode != "local_only"
    )


async def embed_texts_for_index(
    db: AsyncSession,
    texts: list[str],
    *,
    settings: Settings | None,
    safe_gemini: Any | None,
    client_blocklist: tuple[str, ...] = (),
    user_id: uuid.UUID | None = None,
) -> tuple[list[list[float]], str]:
    """Embed already-pseudonymized chunk texts in the configured space (local fallback)."""
    if texts and settings is not None and gemini_embeddings_enabled(settings, safe_gemini):
        try:
            res = await safe_gemini.embed_texts(
                db,
                list(texts),
                task_type="RETRIEVAL_DOCUMENT",
                client_blocklist=client_blocklist,
                operation="rag_embedding",
                user_id=user_id,
                output_dimensionality=EMBEDDING_DIM,
            )
            if len(res.vectors) == len(texts):
                return (
                    [[round(float(v), 6) for v in vec] for vec in res.vectors],
                    gemini_embedding_space(settings.active_embedding_model),
                )
        except Exception as exc:  # fall back to deterministic local embeddings
            logger.warning("Gemini embeddings unavailable, using local hash space: %s", exc)
    return [compute_local_embedding(t) for t in texts], LOCAL_EMBEDDING_SPACE


# ==================== HYBRID (VECTOR + LEXICAL) RETRIEVAL ====================


def _lexical_features(text: str) -> set[str]:
    tokens = [t for t in _TOKEN_RE.findall(_normalize_text(text)) if t not in _STOPWORDS]
    feats = {f"w:{t}" for t in tokens}
    feats.update(f"c:{_CONCEPT_MAP[t]}" for t in tokens if t in _CONCEPT_MAP)
    if "cuello" in tokens and "botella" in tokens:
        feats.add("c:concept_bottleneck")
    return feats


def lexical_overlap_score(query: str, content: str) -> float:
    """Share of query tokens/concepts present in the chunk (0..1, deterministic)."""
    q_feats = _lexical_features(query)
    if not q_feats:
        return 0.0
    c_feats = _lexical_features(content)
    return round(len(q_feats & c_feats) / len(q_feats), 4)


def hybrid_rerank(
    query: str, candidates: list[dict[str, Any]], top_k: int
) -> list[dict[str, Any]]:
    """Rerank vector candidates by 0.65*vector + 0.35*lexical with a stable tie-break."""
    reranked: list[dict[str, Any]] = []
    for cand in candidates:
        lex = lexical_overlap_score(query, str(cand.get("content", "")))
        vec = float(cand.get("similarity", 0.0))
        reranked.append(
            {
                **cand,
                "lexical_score": lex,
                "hybrid_score": round(HYBRID_VECTOR_WEIGHT * vec + HYBRID_LEXICAL_WEIGHT * lex, 4),
            }
        )
    reranked.sort(
        key=lambda h: (-h["hybrid_score"], -float(h["similarity"]), str(h["chunk_id"]))
    )
    return reranked[: max(0, top_k)]


def _hit(chunk: KnowledgeChunk, filename: str, sim: float) -> dict[str, Any]:
    meta = dict(chunk.chunk_metadata or {})
    return {
        "chunk_id": str(chunk.id),
        "document_id": str(chunk.document_id),
        "client_id": str(chunk.client_id),
        "filename": filename,
        "citation": chunk.citation,
        "content": chunk.content,
        "similarity": round(max(0.0, sim), 4),
        "metadata": meta,
        "embedding_space": chunk_embedding_space(meta),
    }


def _space_filter(space: str) -> Any:
    space_col = KnowledgeChunk.chunk_metadata["embedding_space"].as_string()
    if space == LOCAL_EMBEDDING_SPACE:
        return or_(space_col.is_(None), space_col == LOCAL_EMBEDDING_SPACE)
    return space_col == space


async def _vector_candidates(
    db: AsyncSession,
    *,
    q_vec: list[float],
    space: str,
    client_id: uuid.UUID | None,
    limit: int,
) -> list[dict[str, Any]]:
    dialect_name = db.bind.dialect.name if db.bind is not None else "sqlite"
    if dialect_name == "postgresql":
        q_param = bindparam("q_vec", value=q_vec, type_=Vector(EMBEDDING_DIM))
        dist_col = KnowledgeChunk.embedding.op("<=>", return_type=Float)(q_param).label("distance")
        stmt = (
            select(KnowledgeChunk, DiscoveryDocument.filename, dist_col)
            .join(DiscoveryDocument, KnowledgeChunk.document_id == DiscoveryDocument.id)
            .where(_space_filter(space))
            .order_by(dist_col)
            .limit(limit)
        )
        if client_id is not None:
            stmt = stmt.where(KnowledgeChunk.client_id == client_id)
        rows = (await db.execute(stmt)).all()
        return [_hit(chunk, fn, 1.0 - float(dist)) for chunk, fn, dist in rows]

    # SQLite fallback for in-memory pytest runs (space filtered in Python)
    stmt = select(KnowledgeChunk, DiscoveryDocument.filename).join(
        DiscoveryDocument, KnowledgeChunk.document_id == DiscoveryDocument.id
    )
    if client_id is not None:
        stmt = stmt.where(KnowledgeChunk.client_id == client_id)
    rows = (await db.execute(stmt)).all()
    scored: list[tuple[float, KnowledgeChunk, str]] = []
    for chunk, filename in rows:
        if chunk_embedding_space(chunk.chunk_metadata) != space:
            continue
        emb = list(chunk.embedding) if chunk.embedding is not None else []
        scored.append((cosine_similarity(q_vec, [float(x) for x in emb]), chunk, filename))
    scored.sort(key=lambda item: (-item[0], str(item[1].id)))
    return [_hit(chunk, fn, sim) for sim, chunk, fn in scored[:limit]]


async def _space_has_chunks(
    db: AsyncSession, *, space: str, client_id: uuid.UUID | None
) -> bool:
    dialect_name = db.bind.dialect.name if db.bind is not None else "sqlite"
    if dialect_name == "postgresql":
        stmt = select(KnowledgeChunk.id).where(_space_filter(space)).limit(1)
        if client_id is not None:
            stmt = stmt.where(KnowledgeChunk.client_id == client_id)
        return (await db.execute(stmt)).first() is not None
    stmt = select(KnowledgeChunk.chunk_metadata)
    if client_id is not None:
        stmt = stmt.where(KnowledgeChunk.client_id == client_id)
    return any(
        chunk_embedding_space(meta) == space for meta in (await db.execute(stmt)).scalars()
    )


async def _lexical_candidates(
    db: AsyncSession, *, query: str, client_id: uuid.UUID, limit: int
) -> list[dict[str, Any]]:
    """Word matches across every chunk of a company, whatever model indexed it."""
    stmt = (
        select(KnowledgeChunk, DiscoveryDocument.filename)
        .join(DiscoveryDocument, KnowledgeChunk.document_id == DiscoveryDocument.id)
        .where(KnowledgeChunk.client_id == client_id)
        .order_by(KnowledgeChunk.created_at.desc())
        .limit(1000)
    )
    scored = [
        (lexical_overlap_score(query, chunk.content), chunk, filename)
        for chunk, filename in (await db.execute(stmt)).all()
    ]
    matches = sorted((s for s in scored if s[0] > 0), key=lambda s: (-s[0], str(s[1].id)))
    return [_hit(chunk, filename, 0.0) for _score, chunk, filename in matches[:limit]]


async def search_knowledge_chunks(
    db: AsyncSession,
    *,
    query: str,
    client_id: uuid.UUID | None = None,
    top_k: int = 5,
    settings: Settings | None = None,
    safe_gemini: Any | None = None,
    client_blocklist: tuple[str, ...] = (),
    user_id: uuid.UUID | None = None,
) -> list[dict[str, Any]]:
    """Hybrid RAG retrieval: vector candidates (per embedding space) + lexical rerank.

    Query vectors are only compared with chunks of the same embedding space. The local
    hash space is always searched; the Gemini space is searched too when it is enabled
    and the tenant has chunks indexed in it (falls back silently on any failure).
    """
    limit = max(1, top_k) * _CANDIDATE_MULTIPLIER
    candidates: dict[str, dict[str, Any]] = {}

    if settings is not None and gemini_embeddings_enabled(settings, safe_gemini):
        g_space = gemini_embedding_space(settings.active_embedding_model)
        if await _space_has_chunks(db, space=g_space, client_id=client_id):
            try:
                res = await safe_gemini.embed_texts(
                    db,
                    [query],
                    task_type="RETRIEVAL_QUERY",
                    client_blocklist=client_blocklist,
                    operation="rag_query_embedding",
                    user_id=user_id,
                    output_dimensionality=EMBEDDING_DIM,
                )
                if res.vectors:
                    for hit in await _vector_candidates(
                        db, q_vec=res.vectors[0], space=g_space, client_id=client_id, limit=limit
                    ):
                        candidates[hit["chunk_id"]] = hit
            except Exception as exc:
                logger.warning("Gemini query embedding failed, using local space only: %s", exc)

    for hit in await _vector_candidates(
        db,
        q_vec=compute_local_embedding(query),
        space=LOCAL_EMBEDDING_SPACE,
        client_id=client_id,
        limit=limit,
    ):
        candidates.setdefault(hit["chunk_id"], hit)

    if not candidates and client_id is not None:
        # The provider that indexed these documents is offline, blocked (Air-Gap) or was replaced.
        for hit in await _lexical_candidates(db, query=query, client_id=client_id, limit=limit):
            candidates[hit["chunk_id"]] = hit

    return hybrid_rerank(query, list(candidates.values()), top_k)


