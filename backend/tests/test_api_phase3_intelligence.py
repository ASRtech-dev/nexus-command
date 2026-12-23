from __future__ import annotations

import json

import httpx
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_safe_gemini_client
from app.core.config import Settings, get_settings
from app.db.seed import seed_initial_data
from app.db.session import get_db
from app.infrastructure.llm import AsyncTokenBucketRateLimiter, SafeGeminiClient
from app.main import create_app
from app.privacy.egress_guard import EgressGuard
from app.privacy.engine import PIIAnonymizerEngine
from app.privacy.vault import ReversibleVaultService
from app.services.circuit_breakers import sign_nexus_payload
from tests.conftest import FakeGeminiTransport


async def test_phase3_ingestion_rag_17methodologies_generator_copilot_and_breakers(
    db_session: AsyncSession,
    test_settings: Settings,
    pii_engine: PIIAnonymizerEngine,
    vault_service: ReversibleVaultService,
    egress_guard: EgressGuard,
) -> None:
    await seed_initial_data(db_session)

    # Mock Gemini returning valid To-Be JSON while verifying zero raw PII ever reaches transport
    to_be_json = json.dumps(
        {
            "name": "To-Be Automated Invoicing for [CLIENT_TERM_1]",
            "description": "Redacted AI-designed workflow for [CLIENT_TERM_1].",
            "graph_nodes": [
                {"id": "g1", "name": "Webhook Intake", "type": "external", "role_lane": "Intake", "duration_min": 1, "wait_min": 0},
                {"id": "g2", "name": "FastAPI PII Firewall", "type": "service", "role_lane": "Privacy", "duration_min": 1, "wait_min": 0, "critical": True},
                {"id": "g3", "name": "n8n ERP Sync", "type": "database", "role_lane": "Finance", "duration_min": 2, "wait_min": 1},
            ],
            "graph_edges": [
                {"source": "g1", "target": "g2", "edge_type": "async_event"},
                {"source": "g2", "target": "g3", "edge_type": "data_flow"},
            ],
        }
    )
    fake_transport = FakeGeminiTransport(response_template=to_be_json)
    safe_gemini = SafeGeminiClient(
        settings=test_settings,
        pii_engine=pii_engine,
        vault_service=vault_service,
        egress_guard=egress_guard,
        rate_limiter=AsyncTokenBucketRateLimiter(max_rpm=20, max_rpd=200),
        transport=fake_transport,
    )

    app = create_app()

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_safe_gemini_client] = lambda: safe_gemini

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        clients = (await client.get("/api/v1/clients")).json()
        target_client = clients[0]
        client_id = target_client["id"]

        # 1. Multimodal Discovery Upload (with sensitive PII -> must be redacted locally!)
        raw_notes = (
            "Entrevista con Carlos Mendoza (carlos@acmelogistica.example, IBAN ES91 2100 0418 4502 0005 1332). "
            "Recibimos 250 facturas por Email y perdemos 45 minutos copiando datos manual en Excel con errores."
        )
        up1 = await client.post(
            "/api/v1/ingestion/upload",
            data={
                "client_id": client_id,
                "filename_override": "entrevista-finanzas.txt",
                "text_content": raw_notes,
                "use_llm": "false",
            },
        )
        assert up1.status_code == 201
        doc = up1.json()
        assert doc["deduplicated"] is False
        assert doc["chunks_indexed"] >= 1
        assert "carlos@acmelogistica.example" not in doc["transcript_redacted"]
        assert "ES91 2100 0418" not in doc["transcript_redacted"]
        assert len(doc["extracted_profile"]["pain_points"]) >= 1

        # 2. Repeat upload deduplicates cleanly by SHA-256
        up2 = await client.post(
            "/api/v1/ingestion/upload",
            data={
                "client_id": client_id,
                "filename_override": "entrevista-finanzas.txt",
                "text_content": raw_notes,
                "use_llm": "false",
            },
        )
        assert up2.status_code == 201
        assert up2.json()["deduplicated"] is True

        # 3. Semantic RAG search finds redacted chunk with citation & zero leaked email
        rag_res = await client.get(
            "/api/v1/ingestion/search",
            params={"q": "facturas manual Excel errores", "client_id": client_id},
        )
        assert rag_res.status_code == 200
        hits = rag_res.json()["hits"]
        assert len(hits) >= 1
        assert "carlos@acmelogistica.example" not in hits[0]["content"]

        # 4. 17-Methodology Catalog + Full Evaluation + ROI
        cat_res = await client.get("/api/v1/methodologies/catalog")
        assert cat_res.status_code == 200
        assert len(cat_res.json()) == 17

        procs = (await client.get("/api/v1/processes")).json()
        proc_id = procs[0]["id"]
        eval_res = await client.post(f"/api/v1/processes/{proc_id}/evaluate-methodologies")
        assert eval_res.status_code == 200
        eval_body = eval_res.json()
        assert len(eval_body["methodologies_executed"]) == 17
        assert 0 <= eval_body["opi_p"]["score"] <= 100
        assert "step_recommendations" in eval_body["automation_recommendations"]

        # 5. AI Process Generator (routed via SafeGeminiClient with PII firewall!)
        gen_res = await client.post(
            "/api/v1/processes/generate",
            json={
                "client_id": client_id,
                "goal": "Automatizar facturacion y cobros de Carlos Mendoza (carlos@acmelogistica.example)",
                "department": "Finance",
                "methodology": "lean_six_sigma",
                "volume_per_month": 300,
                "require_pii_firewall": True,
                "hitl_required": True,
                "use_llm": True,
            },
        )
        assert gen_res.status_code == 201
        gen_body = gen_res.json()
        assert gen_body["generation_mode"] == "gemini_pii_redacted"
        assert fake_transport.call_count == 1
        assert "carlos@acmelogistica.example" not in (fake_transport.calls[0]["prompt"] or "")

        # 6. Optimize existing As-Is -> To-Be + Compilers (Nexus, n8n, BPMN XML & Mermaid)
        opt_res = await client.post(f"/api/v1/processes/{proc_id}/optimize")
        assert opt_res.status_code == 201
        assert opt_res.json()["to_be_process_id"]

        nexus_res = await client.post(f"/api/v1/processes/{proc_id}/compile/nexus")
        assert nexus_res.status_code == 200
        assert len(nexus_res.json()["architectural_nodes"]) >= 1

        n8n_res = await client.post(
            f"/api/v1/processes/{proc_id}/export/n8n",
            json={"deploy_to_local_n8n": False},
        )
        assert n8n_res.status_code == 200
        assert n8n_res.json()["workflow_json"]["active"] is False

        xml_res = await client.get(f"/api/v1/processes/{proc_id}/export/bpmn", params={"format": "xml"})
        assert xml_res.status_code == 200
        assert "<bpmn:definitions" in xml_res.text

        mmd_res = await client.get(f"/api/v1/processes/{proc_id}/export/bpmn", params={"format": "mermaid"})
        assert mmd_res.status_code == 200
        assert "flowchart LR" in mmd_res.text

        # 7. Real Agentic RAG Copilot query + HITL action execution (zero PII sent to Gemini!)
        cop_res = await client.post(
            "/api/v1/copilot/query",
            json={
                "query": "Que cuellos de botella tienen las facturas?",
                "client_id": client_id,
                "process_id": proc_id,
            },
        )
        assert cop_res.status_code == 200
        cop_body = cop_res.json()
        assert len(cop_body["citations"]) >= 1
        assert len(cop_body["agent_trace"]) >= 3
        assert len(cop_body["proposed_actions"]) >= 1

        exec_res = await client.post(
            "/api/v1/copilot/execute-action",
            json={"tool": "evaluate_process", "params": {"process_id": proc_id}},
        )
        assert exec_res.status_code == 200
        assert exec_res.json()["status"] == "executed"

        # 8. All 6 Local n8n Workflows + SOW Dispatch + Signed HMAC Telemetry + 7 Circuit Breakers
        wf_list = await client.get("/api/v1/automation/workflows")
        assert wf_list.status_code == 200
        keys = {w["key"] for w in wf_list.json()}
        assert {"WF-A1", "WF-B1", "WF-C1", "WF-D1", "WF-E1", "WF-F1"}.issubset(keys)

        sow_res = await client.post(
            "/api/v1/automation/sow/dispatch",
            json={
                "process_id": proc_id,
                "consultant_hourly_cost": 95.0,
                "scenario_multiplier": 1.25,
                "use_n8n_workflow": False,
            },
        )
        assert sow_res.status_code == 200
        assert len(sow_res.json()["snapshot_hash"]) == 64

        # Before telemetry: blind_flight breaker is triggered
        cb0 = (await client.get("/api/v1/automation/circuit-breakers")).json()
        assert len(cb0["breakers"]) == 7
        assert any(b["id"] == "blind_flight" and b["triggered"] for b in cb0["breakers"])

        # Missing or bad HMAC rejected with 401 when nexus_webhook_secret is set
        signed_settings = test_settings.model_copy(update={"nexus_webhook_secret": "super-secret-hmac"})
        app.dependency_overrides[get_settings] = lambda: signed_settings
        tel_payload = json.dumps(
            {"workflow_id": "WF-B1", "event_type": "heartbeat", "status": "ok", "latency_ms": 12.5}
        ).encode("utf-8")
        no_sig = await client.post(
            "/api/v1/automation/webhooks/telemetry",
            content=tel_payload,
            headers={"Content-Type": "application/json"},
        )
        assert no_sig.status_code == 401

        bad_sig = await client.post(
            "/api/v1/automation/webhooks/telemetry",
            content=tel_payload,
            headers={"Content-Type": "application/json", "X-Nexus-Signature": "sha256=deadbeef"},
        )
        assert bad_sig.status_code == 401

        # Valid HMAC accepted and clears blind_flight!
        good_sig = sign_nexus_payload(tel_payload, "super-secret-hmac")
        ok_tel = await client.post(
            "/api/v1/automation/webhooks/telemetry",
            content=tel_payload,
            headers={"Content-Type": "application/json", "X-Nexus-Signature": f"sha256={good_sig}"},
        )
        assert ok_tel.status_code == 200
        assert ok_tel.json()["signature_verified"] is True

        cb1 = (await client.get("/api/v1/automation/circuit-breakers")).json()
        assert all(not (b["id"] == "blind_flight" and b["triggered"]) for b in cb1["breakers"])

        # Delivery callback marks War-Room alert as delivered (HMAC-authenticated)
        del_payload = json.dumps(
            {"dispatch_id": "wr-test01", "channel": "telegram", "status": "delivered"}
        ).encode("utf-8")
        del_sig = sign_nexus_payload(del_payload, "super-secret-hmac")
        cb_del = await client.post(
            "/api/v1/automation/webhooks/delivery-callback",
            content=del_payload,
            headers={"Content-Type": "application/json", "X-Nexus-Signature": f"sha256={del_sig}"},
        )
        assert cb_del.status_code == 200
        assert cb_del.json()["recorded"] is True
