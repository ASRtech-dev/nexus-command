"""Authoritative counts for Copilot questions about the company knowledge index."""

import re
import unicodedata
from uuid import UUID

from sqlalchemy import and_, distinct, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.intelligence import DiscoveryDocument, KnowledgeChunk

_COUNT = re.compile(
    r"\b(?:how many|count|number of|cuantos?|cuantas?|(?:cantidad|numero|total) de)\b"
)
_ITEM = re.compile(r"\b(?:documents?|files?|chunks?|documentos?|archivos?|fragmentos?)\b")
_INDEX = re.compile(
    r"\b(?:rag|knowledge base|knowledge index|base de conocimiento|"
    r"index(?:ed)?|indice|indexad[oa]s?|ingested|ingestad[oa]s?|"
    r"uploaded|cargad[oa]s?|subid[oa]s?)\b"
)
_QUALIFIER = re.compile(
    r"\b(?:process|proceso|mention|mentions|menciona|mencionan|contain|contienen|"
    r"about|sobre|pdf|docx|csv|audio|deleted|eliminad[oa]s?|duplicates?|duplicad[oa]s?|"
    r"today|yesterday|since|last|hoy|ayer|desde|ultim[oa]s?|"
    r"and (?:what|which|how|why|explain|summari[sz]e)|"
    r"y (?:que|cuales|cuanto|como|por que|explica|resume|dime))\b"
)
_SPANISH = re.compile(
    r"\b(?:hola|cuantos?|cuantas?|cuanto|como|donde|cual(?:es)?|que|"
    r"dime|puedes|necesito|tiene|tenemos|documentos|archivos|fragmentos|evidencia|"
    r"indice|base de conocimiento|gracias|por que)\b"
)


def normalize_query(query: str) -> str:
    return "".join(
        char for char in unicodedata.normalize("NFKD", query.lower())
        if not unicodedata.combining(char)
    )


def asks_for_inventory_count(normalized: str) -> bool:
    """Reserve direct counts for index questions without extra filters or analysis."""
    return bool(
        _COUNT.search(normalized)
        and _ITEM.search(normalized)
        and _INDEX.search(normalized)
        and not _QUALIFIER.search(normalized)
    )


def asks_in_spanish(normalized: str) -> bool:
    return bool(_SPANISH.search(normalized))


async def read_knowledge_inventory(db: AsyncSession, client_id: UUID) -> dict[str, int]:
    registered, indexed, fragments = (
        await db.execute(
            select(
                func.count(distinct(DiscoveryDocument.id)),
                func.count(distinct(KnowledgeChunk.document_id)),
                func.count(KnowledgeChunk.id),
            )
            .select_from(DiscoveryDocument)
            .outerjoin(
                KnowledgeChunk,
                and_(
                    KnowledgeChunk.document_id == DiscoveryDocument.id,
                    KnowledgeChunk.client_id == DiscoveryDocument.client_id,
                ),
            )
            .where(DiscoveryDocument.client_id == client_id)
        )
    ).one()
    return {
        "documents_registered": registered,
        "documents_indexed": indexed,
        "fragments": fragments,
    }


def describe_inventory(inventory: dict[str, int], *, spanish: bool) -> str:
    indexed = inventory["documents_indexed"]
    fragments = inventory["fragments"]
    pending = inventory["documents_registered"] - indexed
    if spanish:
        documents_label = "documento indexado" if indexed == 1 else "documentos indexados"
        fragments_label = "fragmento" if fragments == 1 else "fragmentos"
        answer = (
            f"La base de conocimiento de tu empresa tiene **{indexed} {documents_label}** "
            f"y **{fragments} {fragments_label}**."
        )
        if pending:
            label = (
                "documento registrado sin indexar"
                if pending == 1
                else "documentos registrados sin indexar"
            )
            answer += f" Además, hay {pending} {label}."
        return answer
    documents_label = "indexed document" if indexed == 1 else "indexed documents"
    fragments_label = "fragment" if fragments == 1 else "fragments"
    answer = (
        f"Your company's knowledge base has **{indexed} {documents_label}** "
        f"and **{fragments} {fragments_label}**."
    )
    if pending:
        label = "registered document has" if pending == 1 else "registered documents have"
        answer += f" Another {pending} {label} no indexed fragments."
    return answer
