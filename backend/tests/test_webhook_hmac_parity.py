"""Outbound n8n webhook bodies must be signed exactly as n8n re-serializes them.

WF-C1/D1/E1/F1 verify ``HMAC-SHA256(JSON.stringify(body))``. A spaced ``json.dumps`` body made every
signed call fail closed in n8n (found in the isolated demo stack, 2026-12-08).
"""

from __future__ import annotations

import hashlib
import hmac

from app.services.circuit_breakers import encode_webhook_body, sign_nexus_payload


def test_body_matches_javascript_json_stringify() -> None:
    body = {
        "process_id": "97cdf941-36fa-486c-8470-20225df33cd0",
        "process_name": "Recepción de pedidos",
        "volume": 600.0,
        "rate": 65.5,
        "nested": {"ok": True, "none": None, "items": [1.0, 2.25, "x"]},
    }
    # Literal JSON.stringify output for the same object (verified with Node.js).
    expected = (
        '{"process_id":"97cdf941-36fa-486c-8470-20225df33cd0","process_name":"Recepción de pedidos",'
        '"volume":600,"rate":65.5,"nested":{"ok":true,"none":null,"items":[1,2.25,"x"]}}'
    ).encode()
    assert encode_webhook_body(body) == expected


def test_signature_is_hmac_of_encoded_body() -> None:
    raw = encode_webhook_body({"process_id": "p-1", "actor": "Demo"})
    expected = hmac.new(b"synthetic-secret", raw, hashlib.sha256).hexdigest()
    assert sign_nexus_payload(raw, "synthetic-secret") == expected
