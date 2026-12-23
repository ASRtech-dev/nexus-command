"""Isolated, reproducible demo journey: client -> Discovery -> map -> analysis -> sealed report.

Hermetic by construction (no live stack):
- in-memory SQLite (``db_session`` fixture), never the PostgreSQL/n8n volumes;
- synthetic secrets built here with ``_env_file=None`` (no ``.env`` is read);
- offline ``FakeGeminiTransport`` behind ``SafeGeminiClient``, asserted to receive 0 calls;
- a socket guard that fails on any AF_INET/AF_INET6 connect or DNS lookup.
Intended to run inside the backend image with ``docker run --network none`` (see handover).

The Discovery candidate graph is pinned to ``src/__tests__/fixtures/demo-journey-candidate.json``,
the same synthetic fixture the frontend map test renders.
"""

from __future__ import annotations

import io
import json
import socket
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from httpx import ASGITransport
from pypdf import PdfReader
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import get_pii_engine, get_safe_gemini_client
from app.core.config import Settings, get_settings
from app.db.seed import DEMO_USER_EMAIL, DEMO_USER_PASSWORD, seed_initial_data
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from tests.conftest import FakeGeminiTransport

DEMO_DIR = Path(__file__).parent / "fixtures" / "demo_journey"
TRANSCRIPT_FILENAME = "entrevista-discovery-demo.txt"
CANDIDATE_FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "src"
    / "__tests__"
    / "fixtures"
    / "demo-journey-candidate.json"
)

SYNTHETIC_PII = (
    "laura.prueba@ejemplo-norte.example",
    "ES91 2100 0418 4502 0005 1332",
    "Laura Prueba",
    "Distribuciones Ejemplo Norte",
)

# Values that must never change between runs (deterministic math, no LLM).
DETERMINISTIC_KEYS = (
    "opi_p",
    "graph_analysis",
    "methodologies_executed",
    "methodologies",
    "automation_recommendations",
)


@pytest.fixture
def block_ip_egress(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[str]]:
    """Fail loudly on any outbound IP connection or DNS lookup during the journey."""
    attempts: list[str] = []
    real_connect = socket.socket.connect
    real_connect_ex = socket.socket.connect_ex

    def _guard(self: socket.socket, address, *args):  # type: ignore[no-untyped-def]
        if self.family in (socket.AF_INET, socket.AF_INET6):
            attempts.append(f"connect {address!r}")
            raise OSError("demo-journey isolation: outbound IP connection blocked")
        return real_connect(self, address, *args)

    def _guard_ex(self: socket.socket, address, *args):  # type: ignore[no-untyped-def]
        if self.family in (socket.AF_INET, socket.AF_INET6):
            attempts.append(f"connect_ex {address!r}")
            raise OSError("demo-journey isolation: outbound IP connection blocked")
        return real_connect_ex(self, address, *args)

    def _dns_guard(host, *args, **kwargs):  # type: ignore[no-untyped-def]
        attempts.append(f"getaddrinfo {host!r}")
        raise OSError("demo-journey isolation: DNS lookup blocked")

    monkeypatch.setattr(socket.socket, "connect", _guard)
    monkeypatch.setattr(socket.socket, "connect_ex", _guard_ex)
    monkeypatch.setattr(socket, "getaddrinfo", _dns_guard)
    yield attempts


def _isolated_settings(fernet_key: str) -> Settings:
    return Settings(
        _env_file=None,  # never read a real .env
        app_env="test",
        database_url="sqlite+aiosqlite:///:memory:",
        jwt_secret_key="demo-journey-synthetic-jwt-secret-0123456789",
        pii_vault_encryption_key=fernet_key,
        pii_vault_default_ttl_hours=24,
        privacy_mode="hybrid_pii_redacted",
        allow_unredacted_egress=False,
        gemini_api_key="synthetic-offline-key",
        gemini_default_model="gemini-2.5-flash",
        gemini_max_rpm=5,
        gemini_max_rpd=50,
        n8n_internal_url="http://n8n.invalid:5678",
        n8n_api_key="",
    )


def _compose_report_markdown(client_name: str, process: dict, run: dict) -> str:
    """Same fields as ProcessStudioPage.sealRoiReportMutation (numbers unformatted)."""
    summary = run["automation_recommendations"]["summary"]
    meth = run["methodologies"]
    rows = "\n".join(
        f"| {r['step_name']} | {r['va_classification']} | {r['recommended_tier']} | "
        f"{r['annual_hard_savings']} | {r['payback_months']} | {r['quadrant']} |"
        for r in run["automation_recommendations"]["step_recommendations"]
    )
    return "\n".join(
        [
            f"# Executive Process & ROI Audit — {process['name']}",
            f"**Client:** {client_name} · **Department:** {process['department']}",
            "",
            "## 1. CFO Financial Impact Summary",
            f"- **Annual Hard Savings (Labor + COPQ):** {summary['total_annual_hard_savings']}",
            f"- **3-Year Net Present Value (NPV @ 10%):** {summary.get('npv_3yr')}",
            f"- **Implementation Build Cost:** {summary['total_implementation_cost']}",
            f"- **Monthly Hours Unlocked:** {summary['total_monthly_hours_saved']}",
            "",
            "## 2. Lean Six Sigma & OPI-P Diagnostics",
            f"- **OPI-P Score:** {run['opi_p']['score']}/100 ({run['opi_p']['status']})",
            f"- **Sigma Capability:** {meth['sigma_copq']['sigma_level']} sigma ({meth['sigma_copq']['dpmo']} DPMO)",
            f"- **PFMEA Max RPN:** {meth['pfmea']['max_rpn']}",
            f"- **Primary TOC Constraint:** {meth['toc']['primary_bottleneck']['name']}",
            "",
            "## 3. Per-Step 6-Tier Automation Roadmap",
            "| Step | VA | Recommended Tier | Annual Savings | Payback | Quadrant |",
            "| :--- | :---: | :--- | ---: | :---: | :--- |",
            rows,
        ]
    )


async def test_demo_journey_client_discovery_map_analysis_report_isolated(
    db_session: AsyncSession,
    test_fernet_key: str,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
    block_ip_egress: list[str],
) -> None:
    settings = _isolated_settings(test_fernet_key)
    await seed_initial_data(db_session)  # synthetic local seed (demo user only used in-memory)

    fake_transport = FakeGeminiTransport()
    safe_gemini = SafeGeminiClient(
        settings=settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=5, max_rpd=50),
        transport=fake_transport,
    )

    app = create_app()
    session_factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def _override_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_pii_engine] = lambda: pii_engine
    app.dependency_overrides[get_safe_gemini_client] = lambda: safe_gemini

    evidence: dict[str, object] = {}
    transcript = (DEMO_DIR / "discovery_interview_es.txt").read_text(encoding="utf-8")

    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api:
        # 0. Real JWT login with the synthetic seed account (in-memory DB only)
        login = await api.post(
            "/api/v1/auth/login", json={"email": DEMO_USER_EMAIL, "password": DEMO_USER_PASSWORD}
        )
        assert login.status_code == 200, login.text
        h = {"Authorization": f"Bearer {login.json()['access_token']}"}

        # 1. Client
        cli = await api.post(
            "/api/v1/clients",
            headers=h,
            json={
                "name": "Distribuciones Ejemplo Norte",
                "industry": "Distribución mayorista",
                "country": "ES",
                "hourly_rate_baseline": 32.0,
                "pii_blocklist": ["Laura Prueba"],
            },
        )
        assert cli.status_code == 201, cli.text
        client = cli.json()
        evidence["1_client"] = {"status": cli.status_code, "client_id": client["id"]}

        workspace_login = await api.post(
            "/api/v1/auth/login",
            json={
                "email": DEMO_USER_EMAIL,
                "password": DEMO_USER_PASSWORD,
                "company_id": client["id"],
            },
        )
        assert workspace_login.status_code == 200, workspace_login.text
        assert workspace_login.json()["user"]["company"]["id"] == client["id"]
        h = {"Authorization": f"Bearer {workspace_login.json()['access_token']}"}

        # 2. Discovery (deterministic, use_llm=false) -> reviewable As-Is candidate
        up = await api.post(
            "/api/v1/ingestion/upload",
            headers=h,
            data={
                "client_id": client["id"],
                "filename_override": TRANSCRIPT_FILENAME,
                "text_content": transcript,
                "use_llm": "false",
            },
        )
        assert up.status_code == 201, up.text
        doc = up.json()
        for raw in SYNTHETIC_PII:
            assert raw not in doc["transcript_redacted"], (
                f"PII leaked into stored transcript: {raw}"
            )
        profile = doc["extracted_profile"]
        assert profile["extraction_mode"] == "deterministic_local"
        assert profile["pain_points"], "Discovery must surface cited pain points"
        assert all(p["citation"] for p in profile["pain_points"])
        provenance = profile["business_context_profile"]["field_provenance"]
        assert provenance["volume_per_month"] == "detected_from_transcript"
        candidate = profile["as_is_process_candidate"]
        assert candidate["volume_per_month"] == 320
        assert len(candidate["graph_nodes"]) >= 3 and len(candidate["graph_edges"]) >= 2

        listed = await api.get(
            "/api/v1/ingestion/documents", headers=h, params={"client_id": client["id"]}
        )
        assert listed.status_code == 200
        assert [d["id"] for d in listed.json()] == [doc["id"]], (
            "Candidate must be listed for human review"
        )

        print(
            "\nDEMO_JOURNEY_CANDIDATE=" + json.dumps(candidate, ensure_ascii=False, sort_keys=True)
        )
        pinned = json.loads(CANDIDATE_FIXTURE.read_text(encoding="utf-8"))
        assert candidate == pinned, "Discovery candidate drifted from the pinned synthetic fixture"
        evidence["2_discovery"] = {
            "status": up.status_code,
            "extraction_mode": profile["extraction_mode"],
            "pii_entity_counts": doc["pii_entity_counts"],
            "pain_points": len(profile["pain_points"]),
            "field_provenance": provenance,
            "candidate_nodes": len(candidate["graph_nodes"]),
            "candidate_edges": len(candidate["graph_edges"]),
            "candidate_matches_fixture": True,
        }

        # 3. Human promotes the candidate (same payload as ProcessStudioPage)
        created = await api.post(
            "/api/v1/processes",
            headers=h,
            json={
                "client_id": client["id"],
                "name": candidate["name"],
                "department": candidate["department"],
                "description": f"Auto-extracted from {doc['filename']}",
                "status": "as_is",
                "volume_per_month": candidate["volume_per_month"],
                "avg_process_time_min": candidate["avg_process_time_min"],
                "avg_wait_time_min": candidate["avg_wait_time_min"],
                "error_rate_pct": candidate["error_rate_pct"],
                "hourly_rate": candidate["hourly_rate"],
                "automation_tier": "unclassified",
                "graph_nodes": candidate["graph_nodes"],
                "graph_edges": candidate["graph_edges"],
            },
        )
        assert created.status_code == 201, created.text
        process = created.json()
        assert process["graph_nodes"] == candidate["graph_nodes"]
        assert process["graph_edges"] == candidate["graph_edges"]

        # 4. Map: graph persisted with swimlane lanes, deterministic DAG analysis, BPMN export
        lanes = sorted({n["role_lane"] for n in process["graph_nodes"]})
        assert len(lanes) >= 2, "Swimlanes need at least two role lanes"
        dag = await api.post(f"/api/v1/processes/{process['id']}/analyze", headers=h)
        assert dag.status_code == 200, dag.text
        dag_body = dag.json()
        assert dag_body["node_count"] == len(candidate["graph_nodes"])
        assert dag_body["critical_path_nodes"]
        bpmn = await api.get(
            f"/api/v1/processes/{process['id']}/export/bpmn", headers=h, params={"format": "xml"}
        )
        assert bpmn.status_code == 200
        assert "<bpmn:definitions" in bpmn.text and "<bpmndi:BPMNDiagram" in bpmn.text
        evidence["3_4_map"] = {
            "process_id": process["id"],
            "lanes": lanes,
            "is_dag": dag_body["is_dag"],
            "critical_path_nodes": dag_body["critical_path_nodes"],
            "critical_path_minutes": dag_body["critical_path_minutes"],
            "handoff_count": dag_body["handoff_count"],
            "bpmn_xml_bytes": len(bpmn.content),
        }

        # 5. Analysis: 17 methodologies + OPI-P + ROI, twice -> identical (deterministic)
        runs = []
        for _ in range(2):
            ev = await api.post(
                f"/api/v1/processes/{process['id']}/evaluate-methodologies", headers=h
            )
            assert ev.status_code == 200, ev.text
            runs.append(ev.json())
        assert len(runs[0]["methodologies_executed"]) == 17
        for key in DETERMINISTIC_KEYS:
            assert runs[0][key] == runs[1][key], f"Non-deterministic analysis field: {key}"
        latest = await api.get(f"/api/v1/processes/{process['id']}/latest-run", headers=h)
        assert latest.status_code == 200
        latest_body = latest.json()
        assert latest_body["run_id"] == runs[1]["run_id"]
        for key in ("opi_p", "methodologies", "automation_recommendations"):
            assert latest_body[key] == runs[1][key], f"latest-run differs from reviewed run: {key}"
        run = latest_body
        summary = run["automation_recommendations"]["summary"]
        evidence["5_analysis"] = {
            "methodologies_executed": len(run["methodologies_executed"]),
            "opi_p": run["opi_p"]["score"],
            "opi_p_status": run["opi_p"]["status"],
            "annual_hard_savings": summary["total_annual_hard_savings"],
            "npv_3yr": summary.get("npv_3yr"),
            "payback_months": summary["blended_payback_months"],
            "dominant_tier": summary["recommended_dominant_tier"],
            "two_runs_identical": True,
            "latest_run_matches": True,
        }

        # 6. Report: compose from the reviewed run, seal (SOP 04), verify, PDF
        title = f"Lean & ROI Audit — {process['name']}"
        content_md = _compose_report_markdown(client["name"], process, run)
        opi_snapshot = {
            "opi_p": run["opi_p"]["score"],
            "annual_hard_savings": summary["total_annual_hard_savings"],
            "payback_months": summary["blended_payback_months"],
            "npv_3yr": summary.get("npv_3yr"),
        }
        sealed = await api.post(
            "/api/v1/reports",
            headers=h,
            json={
                "client_id": client["id"],
                "title": title,
                "report_type": "executive_summary",
                "content_markdown": content_md,
                "opi_snapshot": opi_snapshot,
            },
        )
        assert sealed.status_code == 201, sealed.text
        report = sealed.json()
        assert report["content_markdown"] == content_md
        # Server freezes extra seal metadata (e.g. _sealed_client_name); reviewed values must match.
        assert {k: report["opi_snapshot"].get(k) for k in opi_snapshot} == opi_snapshot
        assert len(report["snapshot_hash"]) == 64

        verify = await api.get(f"/api/v1/reports/{report['id']}/verify", headers=h)
        assert verify.status_code == 200
        assert (
            verify.json()["integrity_valid"] is True
            and verify.json()["tampering_detected"] is False
        )

        pdf = await api.get(f"/api/v1/reports/{report['id']}/pdf", headers=h)
        assert pdf.status_code == 200
        assert pdf.headers["x-snapshot-sha256"] == report["snapshot_hash"]
        assert pdf.content.startswith(b"%PDF-")
        pdf_text = "\n".join(
            page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf.content)).pages
        )
        assert "Lean & ROI Audit" in pdf_text
        assert f"{run['opi_p']['score']}/100" in pdf_text, "PDF must show the reviewed OPI-P score"

        audit = await api.get("/api/v1/reports/audit-events", headers=h, params={"limit": 50})
        actions = {e["action"] for e in audit.json()}
        assert {"sealed", "evaluated_17_methodologies"} <= actions
        evidence["6_report"] = {
            "status": sealed.status_code,
            "snapshot_hash": report["snapshot_hash"],
            "integrity_valid": True,
            "pdf_bytes": len(pdf.content),
            "pdf_pages": len(PdfReader(io.BytesIO(pdf.content)).pages),
            "pdf_shows_opi_p": True,
            "audit_actions": sorted(actions),
        }

    # Isolation evidence
    assert fake_transport.call_count == 0, "Deterministic journey must not call Gemini"
    assert block_ip_egress == [], f"Outbound network attempts: {block_ip_egress}"
    evidence["isolation"] = {"gemini_calls": fake_transport.call_count, "ip_or_dns_attempts": 0}
    print("DEMO_JOURNEY_EVIDENCE=" + json.dumps(evidence, ensure_ascii=False, sort_keys=True))
