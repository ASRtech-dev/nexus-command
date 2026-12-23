"""Server persistence for the per-company governance module stores.

The frontend keeps governance modules (programs, ADRs, risks, metrics, comms...)
in browser ``Store`` instances. These endpoints mirror each store into
``workspace_documents`` so the company's workspace survives a browser reset.
Immutable / append-only stores are never accepted here (SOP 04).
"""

from __future__ import annotations

import json
import re
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthPrincipal, require_roles
from app.api.v1.endpoints import activity
from app.db.models.workspace_state import WorkspaceDocument
from app.db.session import get_db

router = APIRouter(prefix="/workspace", tags=["workspace"])
router.include_router(activity.router)

_STORE_KEY = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_FORBIDDEN_PREFIXES = ("immutable", "auth", "session")
MAX_STORE_BYTES = 2 * 1024 * 1024


def _require_company(principal: AuthPrincipal) -> Any:
    if principal.company_id is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Sign in to a company first.")
    return principal.company_id


def _validate_key(store_key: str) -> str:
    if not _STORE_KEY.match(store_key) or store_key.startswith(_FORBIDDEN_PREFIXES):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid workspace store key.")
    return store_key


@router.get("/stores")
async def list_workspace_stores(
    principal: Annotated[AuthPrincipal, Depends(require_roles("viewer", "consultant", "admin"))],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    company_id = _require_company(principal)
    rows = (
        await db.execute(select(WorkspaceDocument).where(WorkspaceDocument.client_id == company_id))
    ).scalars()
    return {
        "company_id": str(company_id),
        "stores": {
            row.store_key: {
                "entries": row.entries,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            }
            for row in rows
        },
    }


@router.put("/stores/{store_key}")
async def put_workspace_store(
    store_key: str,
    entries: Annotated[list[Any], Body(embed=True)],
    principal: Annotated[AuthPrincipal, Depends(require_roles("consultant", "admin"))],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    company_id = _require_company(principal)
    _validate_key(store_key)
    size = len(json.dumps(entries, separators=(",", ":")).encode("utf-8"))
    if size > MAX_STORE_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Workspace store too large.")

    row = await db.get(WorkspaceDocument, (company_id, store_key))
    if row is None:
        row = WorkspaceDocument(client_id=company_id, store_key=store_key, entries=entries)
        db.add(row)
    else:
        row.entries = entries
    row.updated_by = principal.actor_name[:255]
    await db.commit()
    return {"store_key": store_key, "count": len(entries)}
