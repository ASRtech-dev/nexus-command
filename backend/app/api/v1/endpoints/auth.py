from __future__ import annotations

import asyncio
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_company_access
from app.api.v1.schemas.auth import (
    CompanyChoice,
    LoginRequest,
    RegisterRequest,
    TokenResponse,
    UserResponse,
)
from app.core.config import Settings, get_settings
from app.core.security import create_access_token, hash_password, verify_password
from app.db.models.crm import Client
from app.db.models.user import CompanyAccess, User
from app.db.session import get_db

router = APIRouter(prefix="/auth", tags=["auth"])

# Precomputed dummy Argon2id hash to equalize response timing on unknown emails
_DUMMY_PASSWORD_HASH = hash_password("nexus-timing-equalizer-placeholder-2026")


def _to_user_response(user: User, company: CompanyChoice | None = None) -> UserResponse:
    return UserResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        company=company,
    )


@router.get("/companies", response_model=list[CompanyChoice])
async def company_choices(db: Annotated[AsyncSession, Depends(get_db)]) -> list[CompanyChoice]:
    """Local sign-in directory: expose only the labels needed to choose a company.

    Churned companies are not offered: their records (and sealed SOP 04 reports) are kept.
    """
    rows = (
        await db.execute(
            select(Client.id, Client.name)
            .where(Client.lifecycle_stage != "churned")
            .order_by(Client.name, Client.id)
        )
    ).all()
    return [CompanyChoice(id=company_id, name=name) for company_id, name in rows]


@router.post("/login", response_model=TokenResponse)
async def login(
    payload: LoginRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> TokenResponse:
    email = payload.email.strip().lower()
    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    target_hash = user.hashed_password if user is not None else _DUMMY_PASSWORD_HASH
    password_ok = await asyncio.to_thread(verify_password, payload.password, target_hash)
    if user is None or not user.is_active or not password_ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    claims = {"email": user.email, "role": user.role}
    workspace = None
    if payload.company_id is not None:
        company = await require_company_access(db, user, payload.company_id)
        claims["company_id"] = str(company.id)
        workspace = CompanyChoice(id=company.id, name=company.name)
    elif user.role != "admin" and settings.app_env != "test":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Choose a company before signing in.")

    token = create_access_token(
        str(user.id),
        secret_key=settings.jwt_secret_key,
        algorithm=settings.jwt_algorithm,
        expires_minutes=settings.jwt_access_token_expire_minutes,
        extra_claims=claims,
    )
    return TokenResponse(
        access_token=token,
        expires_in_minutes=settings.jwt_access_token_expire_minutes,
        user=_to_user_response(user, workspace),
    )


@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> UserResponse:
    if current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admin users can register new consultant accounts.",
        )

    email = payload.email.strip().lower()
    existing = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A user with this email already exists.",
        )

    hashed = await asyncio.to_thread(hash_password, payload.password)
    user = User(
        id=uuid.uuid4(),
        email=email,
        full_name=payload.full_name.strip(),
        hashed_password=hashed,
        role=payload.role,
        is_active=True,
    )
    db.add(user)
    company_id = db.info.get("company_id")
    if company_id is not None:
        if payload.role == "admin":
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, "Create a consultant or viewer for this company."
            )
        await db.flush()
        db.add(CompanyAccess(user_id=user.id, client_id=company_id))
    await db.commit()
    await db.refresh(user)
    return _to_user_response(user)


@router.get("/me", response_model=UserResponse)
async def get_me(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> UserResponse:
    company_id = db.info.get("company_id")
    company = CompanyChoice(id=company_id, name=db.info["company_name"]) if company_id else None
    return _to_user_response(current_user, company)
