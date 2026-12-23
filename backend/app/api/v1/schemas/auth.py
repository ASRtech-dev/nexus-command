from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

UserRole = Literal["admin", "consultant", "viewer"]
EMAIL_PATTERN = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=320, pattern=EMAIL_PATTERN)
    password: str = Field(..., min_length=6, max_length=128)
    company_id: uuid.UUID | None = None


class CompanyChoice(BaseModel):
    id: uuid.UUID
    name: str


class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=320, pattern=EMAIL_PATTERN)
    full_name: str = Field(..., min_length=2, max_length=200)
    password: str = Field(..., min_length=8, max_length=128)
    role: UserRole = "consultant"


class UserResponse(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str
    role: str
    is_active: bool
    created_at: datetime
    company: CompanyChoice | None = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"  # noqa: S105
    expires_in_minutes: int
    user: UserResponse
