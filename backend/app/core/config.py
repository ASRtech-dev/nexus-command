from __future__ import annotations

import json
from functools import lru_cache
from typing import Annotated, Literal

from cryptography.fernet import Fernet
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

PrivacyMode = Literal["hybrid_pii_redacted", "local_only", "cloud_unredacted"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "Nexus Command API"
    app_version: str = "0.1.0"
    app_env: str = "development"

    database_url: str = "postgresql+asyncpg://nexus:nexus@postgres:5432/nexus_crm"
    n8n_internal_url: str = "http://n8n:5678"
    n8n_api_key: str = ""
    nexus_webhook_secret: str = ""
    shared_intake_dir: str = "/data/intake"
    n8n_workflows_dir: str = "/data/workflows"

    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:5173", "http://127.0.0.1:5173"]
    )

    jwt_secret_key: str = ""
    jwt_algorithm: str = "HS256"
    jwt_access_token_expire_minutes: int = 60

    pii_vault_encryption_key: str = ""
    pii_vault_default_ttl_hours: int = 24

    privacy_mode: PrivacyMode = "hybrid_pii_redacted"
    allow_unredacted_egress: bool = False

    gemini_api_key: str = ""
    gemini_default_model: str = "gemini-2.5-flash"
    gemini_fallback_model: str = "gemini-2.5-flash"
    gemini_max_retries: int = 2
    gemini_max_rpm: int = 10
    gemini_max_rpd: int = 200
    gemini_timeout_seconds: int = 30

    # Bring your own model: "openai_compatible" targets any server exposing the OpenAI HTTP API
    # (Ollama, LM Studio, vLLM, OpenAI, Mistral, OpenRouter...). Both providers sit behind
    # SafeGeminiClient, so the PII firewall, limits, Air-Gap switch and audit log always apply.
    llm_provider: Literal["gemini", "openai_compatible"] = "gemini"
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    llm_fallback_model: str = ""
    llm_embedding_model: str = ""
    llm_timeout_seconds: int = 120

    # RAG embedding space: "local" = deterministic feature hashing ($0, offline). Any other value
    # must match llm_provider and embeds pseudonymized chunks @256 dims via SafeGeminiClient.
    rag_embedding_provider: Literal["local", "gemini", "openai_compatible"] = "local"
    gemini_embedding_model: str = "gemini-embedding-001"

    # Review dispatch (WF-H1): only these recipient domains may receive review emails.
    review_mail_allowed_domains: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["example"]
    )
    public_app_url: str = "http://localhost:5173"
    review_link_ttl_days: int = 14

    # First boot only (written by the setup wizard). Blank values keep the documented demo login.
    nexus_admin_email: str = ""
    nexus_admin_password: str = ""
    nexus_admin_name: str = ""
    nexus_company_name: str = ""
    seed_demo_data: bool = True

    @property
    def llm_configured(self) -> bool:
        if self.llm_provider == "openai_compatible":
            return bool(self.llm_base_url.strip() and self.llm_model.strip())
        return bool(self.gemini_api_key.strip())

    @property
    def active_llm_model(self) -> str:
        if self.llm_provider == "openai_compatible":
            return self.llm_model.strip()
        return self.gemini_default_model

    @property
    def active_fallback_model(self) -> str:
        if self.llm_provider == "openai_compatible":
            return self.llm_fallback_model.strip()
        return (self.gemini_fallback_model or "").strip()

    @property
    def active_embedding_model(self) -> str:
        if self.llm_provider == "openai_compatible":
            return self.llm_embedding_model.strip()
        return self.gemini_embedding_model

    @field_validator("review_mail_allowed_domains", mode="before")
    @classmethod
    def parse_review_domains(cls, v: object) -> list[str]:
        if isinstance(v, str):
            return [item.strip().lower() for item in v.split(",") if item.strip()]
        if isinstance(v, list):
            return [str(item).strip().lower() for item in v if str(item).strip()]
        return ["example"]

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, v: object) -> list[str]:
        if isinstance(v, list):
            return [str(item).strip() for item in v if str(item).strip()]
        if isinstance(v, str):
            raw = v.strip()
            if not raw:
                return []
            if raw.startswith("["):
                parsed = json.loads(raw)
                return [str(item).strip() for item in parsed if str(item).strip()]
            return [part.strip() for part in raw.split(",") if part.strip()]
        return ["http://localhost:5173", "http://127.0.0.1:5173"]

    def validate_runtime_secrets(self) -> None:
        """Fail fast at startup if critical cryptographic secrets are missing or placeholders."""
        if self.app_env == "test":
            return

        jwt_key = self.jwt_secret_key.strip()
        if len(jwt_key) < 32 or jwt_key.startswith("CHANGE_ME_"):
            raise RuntimeError(
                "Invalid JWT_SECRET_KEY: must be >= 32 characters and not a CHANGE_ME placeholder."
            )

        vault_key = self.pii_vault_encryption_key.strip()
        if not vault_key or vault_key.startswith("CHANGE_ME_"):
            raise RuntimeError(
                "Invalid PII_VAULT_ENCRYPTION_KEY: must be a 32-byte URL-safe base64 Fernet key."
            )
        try:
            Fernet(vault_key.encode("utf-8"))
        except Exception as exc:
            raise RuntimeError(
                "Invalid PII_VAULT_ENCRYPTION_KEY: failed Fernet key verification."
            ) from exc

        wh_secret = self.nexus_webhook_secret.strip()
        if self.app_env == "production" and (
            len(wh_secret) < 16 or wh_secret.startswith("CHANGE_ME_")
        ):
            raise RuntimeError(
                "Invalid NEXUS_WEBHOOK_SECRET in production: must be >= 16 characters."
            )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
