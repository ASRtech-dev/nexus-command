from __future__ import annotations


class NexusBackendError(Exception):
    """Base domain error for the Nexus Command backend."""

    status_code: int = 500
    error_code: str = "internal_error"

    def __init__(self, message: str, *, details: dict | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.details = details or {}


class PIIEgressViolationError(NexusBackendError):
    """Raised when EgressGuard detects surviving raw PII prior to outbound LLM HTTP egress."""

    status_code = 422
    error_code = "pii_egress_violation"


class ExternalEgressBlockedError(NexusBackendError):
    """Raised when outbound cloud LLM calls are forbidden by privacy_mode policy."""

    status_code = 403
    error_code = "external_egress_blocked"


class RateLimitExceededError(NexusBackendError):
    """Raised when the local Gemini Free Tier RPM/RPD limiter rejects a call."""

    status_code = 429
    error_code = "rate_limit_exceeded"

    def __init__(self, message: str, *, retry_after_seconds: int = 60) -> None:
        super().__init__(message, details={"retry_after_seconds": retry_after_seconds})
        self.retry_after_seconds = retry_after_seconds


class VaultSessionExpiredError(NexusBackendError):
    """Raised when attempting to access or rehydrate an expired PII vault session."""

    status_code = 410
    error_code = "vault_session_expired"


class VaultSessionNotFoundError(NexusBackendError):
    """Raised when a requested PII vault session does not exist."""

    status_code = 404
    error_code = "vault_session_not_found"


class GeminiConfigurationError(NexusBackendError):
    """Raised when Gemini API credentials are missing for a live call."""

    status_code = 503
    error_code = "gemini_not_configured"


class GeminiProviderError(NexusBackendError):
    """Raised when upstream Gemini API times out, rate-limits, or returns a provider error."""

    status_code = 502
    error_code = "gemini_provider_error"

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 502,
        error_code: str = "gemini_provider_error",
        details: dict | None = None,
    ) -> None:
        super().__init__(message, details=details)
        self.status_code = status_code
        self.error_code = error_code
