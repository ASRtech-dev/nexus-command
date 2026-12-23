from __future__ import annotations

import hmac
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from functools import lru_cache
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.exceptions import GeminiConfigurationError
from app.core.security import VaultCipher, decode_access_token
from app.db.models.crm import Client
from app.db.models.user import CompanyAccess, User
from app.db.session import get_db
from app.infrastructure.llm import (
    AsyncTokenBucketRateLimiter,
    GeminiTransport,
    SafeGeminiClient,
    build_transport,
)
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService

_bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthPrincipal:
    actor_name: str
    user_id: uuid.UUID | None
    role: str
    is_automation: bool = False
    company_id: uuid.UUID | None = None


async def require_company_access(db: AsyncSession, user: User, company_id: uuid.UUID) -> Client:
    company = await db.get(Client, company_id)
    if company is not None and (
        user.role == "admin" or await db.get(CompanyAccess, (user.id, company_id)) is not None
    ):
        return company
    raise HTTPException(status.HTTP_403_FORBIDDEN, "This account cannot access that company.")


@lru_cache(maxsize=1)
def get_pii_engine() -> PIIAnonymizerEngine:
    return PIIAnonymizerEngine()


@lru_cache(maxsize=1)
def get_egress_guard() -> EgressGuard:
    return EgressGuard()


@lru_cache(maxsize=1)
def get_rate_limiter() -> AsyncTokenBucketRateLimiter:
    settings = get_settings()
    return AsyncTokenBucketRateLimiter(
        max_rpm=settings.gemini_max_rpm,
        max_rpd=settings.gemini_max_rpd,
    )


@lru_cache(maxsize=1)
def get_llm_transport() -> GeminiTransport:
    return build_transport(get_settings())


def get_vault_service(
    settings: Annotated[Settings, Depends(get_settings)],
) -> ReversibleVaultService:
    try:
        cipher = VaultCipher(settings.pii_vault_encryption_key)
    except ValueError as exc:
        raise GeminiConfigurationError(str(exc)) from exc
    return ReversibleVaultService(cipher, default_ttl_hours=settings.pii_vault_default_ttl_hours)


def get_safe_gemini_client(
    settings: Annotated[Settings, Depends(get_settings)],
    pii_engine: Annotated[PIIAnonymizerEngine, Depends(get_pii_engine)],
    vault_service: Annotated[ReversibleVaultService, Depends(get_vault_service)],
    egress_guard: Annotated[EgressGuard, Depends(get_egress_guard)],
    rate_limiter: Annotated[AsyncTokenBucketRateLimiter, Depends(get_rate_limiter)],
) -> SafeGeminiClient:
    return SafeGeminiClient(
        settings=settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=rate_limiter,
        transport=get_llm_transport(),
    )


def _is_valid_webhook_secret(request: Request, settings: Settings) -> bool:
    wh_secret = settings.nexus_webhook_secret.strip()
    if not wh_secret or wh_secret.startswith("CHANGE_ME_"):
        return False
    hdr_secret = (request.headers.get("X-Nexus-Webhook-Secret") or "").strip()
    return bool(hdr_secret and hmac.compare_digest(hdr_secret, wh_secret))


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer_scheme)],
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> User:
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required (Bearer JWT missing).",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        payload = decode_access_token(
            credentials.credentials,
            secret_key=settings.jwt_secret_key,
            algorithm=settings.jwt_algorithm,
        )
        user_id = uuid.UUID(str(payload.get("sub", "")))
        company_claim = payload.get("company_id")
        company_id = uuid.UUID(str(company_claim)) if company_claim else None
    except (jwt.InvalidTokenError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired access token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account not found or inactive.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if company_id is not None:
        company = await require_company_access(db, user, company_id)
        db.info.update(
            company_id=company.id, company_name=company.name, company_owner=user.role == "admin"
        )
    elif user.role != "admin" and settings.app_env != "test":
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in to a company first.")
    return user


async def _resolve_principal(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None,
    db: AsyncSession,
    settings: Settings,
    *,
    allow_webhook: bool,
) -> AuthPrincipal:
    # Always validate Bearer JWT strictly if supplied (never downgrade invalid JWT)
    if credentials is not None and credentials.credentials:
        user = await get_current_user(credentials, db, settings)
        return AuthPrincipal(
            actor_name=user.full_name,
            user_id=user.id,
            role=user.role,
            is_automation=False,
            company_id=db.info.get("company_id"),
        )

    if allow_webhook and _is_valid_webhook_secret(request, settings):
        return AuthPrincipal(
            actor_name="n8n:automation",
            user_id=None,
            role="automation",
            is_automation=True,
        )

    if settings.app_env == "test":
        return AuthPrincipal(
            actor_name="Demo Admin",
            user_id=None,
            role="admin",
            is_automation=False,
        )

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Authentication required (Bearer JWT missing).",
        headers={"WWW-Authenticate": "Bearer"},
    )


def require_roles(
    *allowed_roles: str,
    allow_webhook: bool = False,
) -> Callable[..., Awaitable[AuthPrincipal]]:
    """Role-Based Access Control (RBAC) dependency enforcing JWT roles and scoped webhook auth."""
    allowed_set = frozenset(allowed_roles)

    async def _dependency(
        request: Request,
        credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer_scheme)],
        db: Annotated[AsyncSession, Depends(get_db)],
        settings: Annotated[Settings, Depends(get_settings)],
    ) -> AuthPrincipal:
        principal = await _resolve_principal(
            request, credentials, db, settings, allow_webhook=allow_webhook
        )
        if principal.is_automation and allow_webhook:
            return principal
        if principal.role not in allowed_set:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{principal.role}' is not permitted for this operation.",
            )
        return principal

    return _dependency


async def require_api_auth(
    principal: Annotated[
        AuthPrincipal,
        Depends(require_roles("viewer", "consultant", "admin", allow_webhook=True)),
    ],
) -> str:
    """Enforce authenticated API access and return the verified actor name."""
    return principal.actor_name


async def get_optional_actor(
    principal: Annotated[
        AuthPrincipal,
        Depends(require_roles("consultant", "admin", allow_webhook=True)),
    ],
) -> str:
    """Deprecated alias kept for backwards imports; enforces consultant/admin auth."""
    return principal.actor_name
