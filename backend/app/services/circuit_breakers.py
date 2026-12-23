from __future__ import annotations

import hashlib
import hmac
import json
import math
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.crm import BusinessProcess
from app.db.models.intelligence import TelemetryEvent
from app.db.models.llm_audit import LLMEgressAuditLog


def _to_utc(dt: datetime) -> datetime:
    return dt.astimezone(UTC) if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _safe_float(value: Any, default: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return parsed if math.isfinite(parsed) else default


def _js_compatible(value: Any) -> Any:
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    if isinstance(value, dict):
        return {key: _js_compatible(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_js_compatible(item) for item in value]
    return value


def encode_webhook_body(body: dict[str, Any]) -> bytes:
    """Serialize an outbound n8n webhook body exactly as n8n re-serializes it for HMAC checks.

    The WF-C1/D1/E1/F1 Code nodes verify ``HMAC(JSON.stringify(body))``: compact separators,
    raw UTF-8 and integral floats without ``.0``. Signing ``json.dumps(body)`` (spaced) never
    matched, so every signed call was rejected fail-closed.
    """
    return json.dumps(_js_compatible(body), ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )


def sign_nexus_payload(raw_body: bytes, secret: str) -> str:
    """Compute HMAC-SHA256 signature header value for bidirectional n8n <-> FastAPI webhooks."""
    return hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()


def verify_nexus_signature(raw_body: bytes, signature: str | None, secret: str) -> bool:
    """Constant-time verification of X-Nexus-Signature header (fail-closed if secret is empty)."""
    if not secret or not secret.strip():
        return False
    if not signature:
        return False
    cleaned = signature.strip()
    if cleaned.startswith("sha256="):
        cleaned = cleaned[7:]
    expected = sign_nexus_payload(raw_body, secret)
    return hmac.compare_digest(expected, cleaned)


async def evaluate_seven_circuit_breakers(
    db: AsyncSession,
    *,
    client_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    """Evaluate all 7 Nexus v3.0 Circuit Breakers deterministically from live DB & n8n telemetry.

    Supports optional `client_id` scoping for tenant-specific views (or global portfolio when None).
    Uses targeted SQL COUNT / latest-row queries instead of scanning a capped 500-row slice so
    high-volume heartbeats can never evict security bypasses, legal holds, or adoption metrics.
    Thresholds match SOP 01 (`src/domain/opiT/opiT-engine.ts`):
    - CB-4 Blind Flight: silent telemetry > 24h
    - CB-6 Low Adoption: < 20%
    - CB-7 Resource Burnout: burn rate > velocity + 20%
    """
    now = datetime.now(UTC)
    window_24h = now - timedelta(hours=24)

    tel_scope = [TelemetryEvent.client_id == client_id] if client_id is not None else []
    proc_stmt = (
        select(BusinessProcess).where(BusinessProcess.client_id == client_id)
        if client_id is not None
        else select(BusinessProcess)
    )

    telemetry_events_24h = int(
        (
            await db.execute(
                select(func.count(TelemetryEvent.id)).where(
                    TelemetryEvent.created_at >= window_24h,
                    *tel_scope,
                )
            )
        ).scalar_one()
        or 0
    )
    latest_event_stmt = select(TelemetryEvent.created_at)
    if client_id is not None:
        # Global system heartbeats (client_id IS NULL) also prove backend/n8n liveness
        latest_event_stmt = latest_event_stmt.where(
            or_(TelemetryEvent.client_id == client_id, TelemetryEvent.client_id.is_(None))
        )
    latest_event_at = (
        await db.execute(latest_event_stmt.order_by(desc(TelemetryEvent.created_at)).limit(1))
    ).scalar_one_or_none()

    security_bypass_count = int(
        (
            await db.execute(
                select(func.count(TelemetryEvent.id)).where(
                    TelemetryEvent.created_at >= window_24h,
                    *tel_scope,
                    or_(
                        TelemetryEvent.event_type == "security_bypass",
                        TelemetryEvent.status == "bypass",
                    ),
                )
            )
        ).scalar_one()
        or 0
    )
    error_event_count = int(
        (
            await db.execute(
                select(func.count(TelemetryEvent.id)).where(
                    TelemetryEvent.created_at >= window_24h,
                    *tel_scope,
                    or_(
                        TelemetryEvent.event_type == "execution_error",
                        TelemetryEvent.status == "error",
                    ),
                )
            )
        ).scalar_one()
        or 0
    )
    legal_block_count = int(
        (
            await db.execute(
                select(func.count(TelemetryEvent.id)).where(
                    TelemetryEvent.created_at >= window_24h,
                    *tel_scope,
                    TelemetryEvent.event_type == "legal_block",
                )
            )
        ).scalar_one()
        or 0
    )
    latest_adoption_payload = (
        await db.execute(
            select(TelemetryEvent.payload)
            .where(
                TelemetryEvent.created_at >= window_24h,
                *tel_scope,
                TelemetryEvent.event_type == "adoption_metric",
            )
            .order_by(desc(TelemetryEvent.created_at))
            .limit(1)
        )
    ).scalar_one_or_none()
    latest_burn_payload = (
        await db.execute(
            select(TelemetryEvent.payload)
            .where(
                TelemetryEvent.created_at >= window_24h,
                *tel_scope,
                TelemetryEvent.event_type == "burn_rate",
            )
            .order_by(desc(TelemetryEvent.created_at))
            .limit(1)
        )
    ).scalar_one_or_none()

    pii_audit_block_count = int(
        (
            await db.execute(
                select(func.count(LLMEgressAuditLog.id)).where(
                    LLMEgressAuditLog.created_at >= window_24h,
                    LLMEgressAuditLog.status == "blocked_pii_leak",
                )
            )
        ).scalar_one()
        or 0
    )
    processes = (await db.execute(proc_stmt)).scalars().all()

    silent_hours = (
        round(max(0.0, (now - _to_utc(latest_event_at)).total_seconds() / 3600.0), 2)
        if latest_event_at is not None
        else 999.0
    )

    cyclic_processes = [
        p.name for p in processes if p.last_analysis and p.last_analysis.get("is_dag") is False
    ]
    high_error_processes = [p.name for p in processes if p.error_rate_pct >= 20.0]
    severe_error_processes = [p.name for p in processes if p.error_rate_pct >= 35.0]
    risk_overload_triggered = len(high_error_processes) > 0 or error_event_count >= 5
    risk_overload_critical = len(severe_error_processes) > 0 or error_event_count >= 10
    total_pii_breaches = security_bypass_count + pii_audit_block_count
    adoption_measured = (
        isinstance(latest_adoption_payload, dict)
        and latest_adoption_payload.get("adoption_pct") is not None
    )
    latest_adoption = (
        _safe_float(latest_adoption_payload.get("adoption_pct"), 100.0)
        if adoption_measured
        else None
    )
    burn_measured = (
        isinstance(latest_burn_payload, dict)
        and latest_burn_payload.get("burn_excess_pct") is not None
    )
    burn_excess_pct = (
        _safe_float(latest_burn_payload.get("burn_excess_pct"), 0.0) if burn_measured else None
    )

    blind_flight_triggered = latest_event_at is None or silent_hours > 24.0
    low_adoption_triggered = latest_adoption is not None and latest_adoption < 20.0
    burnout_triggered = burn_excess_pct is not None and burn_excess_pct > 20.0

    breakers = [
        {
            "id": "deadlock",
            "name": "CB-1 Deadlock / Rework Cycle",
            "triggered": len(cyclic_processes) > 0,
            "severity": "critical" if cyclic_processes else "ok",
            "signal": (
                f"Cycles detected in: {', '.join(cyclic_processes)}"
                if cyclic_processes
                else "All tracked process graphs are valid DAGs."
            ),
        },
        {
            "id": "risk_overload",
            "name": "CB-2 Risk / Error Overload",
            "triggered": risk_overload_triggered,
            "severity": (
                "critical"
                if risk_overload_critical
                else ("warning" if risk_overload_triggered else "ok")
            ),
            "signal": (
                f"{error_event_count} n8n execution errors (24h); "
                f"{len(high_error_processes)} processes >=20% error rate."
            ),
        },
        {
            "id": "legal_block",
            "name": "CB-3 Legal / Regulatory Block",
            "triggered": legal_block_count > 0,
            "severity": "critical" if legal_block_count > 0 else "ok",
            "signal": (
                f"{legal_block_count} active legal/compliance hold event(s)."
                if legal_block_count > 0
                else "No active legal/RGPD holds."
            ),
        },
        {
            "id": "blind_flight",
            "name": "CB-4 Blind Flight (Silent Telemetry >24h)",
            "triggered": blind_flight_triggered,
            "severity": "critical" if blind_flight_triggered else "ok",
            "signal": (
                "No n8n telemetry received yet — trigger WF-B1 to clear."
                if latest_event_at is None
                else f"Last telemetry received {silent_hours}h ago."
            ),
        },
        {
            "id": "compliance_breach",
            "name": "CB-5 Security / PII Compliance Breach",
            "triggered": total_pii_breaches > 0,
            "severity": "critical" if total_pii_breaches > 0 else "ok",
            "signal": (
                f"{total_pii_breaches} PII leak/bypass block(s) recorded in 24h!"
                if total_pii_breaches > 0
                else "0 security or PII firewall bypasses in last 24h."
            ),
        },
        {
            "id": "low_adoption",
            "name": "CB-6 Low Client Adoption (<20%)",
            "triggered": low_adoption_triggered,
            "measured": adoption_measured,
            "severity": (
                "critical"
                if low_adoption_triggered
                else ("ok" if adoption_measured else "unmeasured")
            ),
            "signal": (
                f"Measured client automation adoption: {latest_adoption:.1f}% "
                "(SOP 01 floor: 20%)."
                if latest_adoption is not None
                else "No adoption telemetry received yet — status unmeasured (SOP 01 floor: 20%)."
            ),
        },
        {
            "id": "resource_burnout",
            "name": "CB-7 Resource Burnout (Burn > Velocity +20%)",
            "triggered": burnout_triggered,
            "measured": burn_measured,
            "severity": (
                "critical"
                if burnout_triggered
                else ("ok" if burn_measured else "unmeasured")
            ),
            "signal": (
                f"Burn vs. velocity variance: +{burn_excess_pct:.1f}% (SOP 01 cap: +20%)."
                if burn_excess_pct is not None
                else (
                    "No burn/velocity telemetry received yet — "
                    "status unmeasured (SOP 01 cap: +20%)."
                )
            ),
        },
    ]

    triggered_count = sum(1 for b in breakers if b["triggered"])
    return {
        "evaluated_at": now.isoformat(),
        "active_breakers_count": triggered_count,
        "overall_status": (
            "halted"
            if any(b["triggered"] and b["severity"] == "critical" for b in breakers)
            else ("degraded" if triggered_count > 0 else "healthy")
        ),
        "telemetry_events_24h": telemetry_events_24h,
        "breakers": breakers,
    }
