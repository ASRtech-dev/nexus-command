from __future__ import annotations

import jwt
import pytest
from cryptography.fernet import Fernet

from app.core.security import (
    VaultCipher,
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)


def test_argon2_password_hash_and_verify() -> None:
    hashed = hash_password("SuperSecretPass!2026")
    assert hashed != "SuperSecretPass!2026"
    assert hashed.startswith("$argon2")
    assert verify_password("SuperSecretPass!2026", hashed)
    assert not verify_password("WrongPass", hashed)


def test_jwt_issue_decode_tamper_and_expiry() -> None:
    secret = "test-jwt-secret-key-at-least-32-bytes-long"
    token = create_access_token(
        "user-123",
        secret_key=secret,
        expires_minutes=15,
        extra_claims={"role": "consultant"},
    )
    decoded = decode_access_token(token, secret_key=secret)
    assert decoded["sub"] == "user-123"
    assert decoded["role"] == "consultant"

    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(token, secret_key="wrong-secret-key-at-least-32-bytes-long")

    expired = create_access_token("user-123", secret_key=secret, expires_minutes=-1)
    with pytest.raises(jwt.ExpiredSignatureError):
        decode_access_token(expired, secret_key=secret)


def test_vault_cipher_validation() -> None:
    with pytest.raises(ValueError, match="must be configured"):
        VaultCipher("")

    with pytest.raises(ValueError, match="Invalid Fernet key"):
        VaultCipher("not-a-valid-fernet-key")

    cipher = VaultCipher(Fernet.generate_key().decode("utf-8"))
    ct = cipher.encrypt_bytes(b"secret-map")
    assert ct != b"secret-map"
    assert cipher.decrypt_bytes(ct) == b"secret-map"
