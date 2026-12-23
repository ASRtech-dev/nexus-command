// ============================================================
// Nexus Command — Repeatable Full-Stack E2E Verification Script
// Verifies: FastAPI + PostgreSQL 16 + pgvector HNSW + SOP 04 PDF +
// 17 Methodologies + Compilers + Copilot + 10 n8n Workflows + 7 Breakers
// Usage: npm.cmd run test:e2e
// ============================================================

const BASE_URL = process.env.NEXUS_API_URL || 'http://127.0.0.1:8000';

function assert(cond, msg) {
    if (!cond) throw new Error(`E2E ASSERTION FAILED: ${msg}`);
}

async function run() {
    console.log(`\n🚀 Running Nexus Command Full-Stack E2E against ${BASE_URL}\n`);

    // 1. System Health (PostgreSQL + pgvector + spaCy PII + local n8n)
    const health = await (await fetch(`${BASE_URL}/api/v1/health`)).json();
    assert(health.status === 'ok' || health.status === 'degraded', `Bad health: ${health.status}`);
    assert(health.checks.pgvector.status === 'ok', 'pgvector not active');
    console.log(`✓ [1/8] Health: ${health.status} | pgvector ${health.checks.pgvector.version} | n8n ${health.checks.n8n.status}`);

    // 2. Real Argon2id + JWT Authentication
    const loginRes = await fetch(`${BASE_URL}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email: process.env.NEXUS_DEMO_EMAIL || 'admin@nexuscommand.local',
            password: process.env.NEXUS_DEMO_PASSWORD || 'NexusDemo2026!',
        }),
    });
    assert(loginRes.ok, `Login HTTP ${loginRes.status}`);
    const login = await loginRes.json();
    const headers = { Authorization: `Bearer ${login.access_token}` };
    console.log(`✓ [2/8] JWT Auth: ${login.user.email} (${login.user.role})`);

    // 3. Consulting CRM SME Clients & Processes
    const clients = await (await fetch(`${BASE_URL}/api/v1/clients`, { headers })).json();
    assert(clients.length >= 3, 'Expected >= 3 seeded SME clients');
    const cid = clients[0].id;
    const procs = await (await fetch(`${BASE_URL}/api/v1/processes?client_id=${cid}`, { headers })).json();
    assert(procs.length >= 1, 'Expected >= 1 process for seeded client');
    console.log(`✓ [3/8] Consulting CRM: ${clients.length} SME clients, ${procs.length} process(es)`);

    // 4. Local PII Firewall Redaction + pgvector HNSW RAG Search
    const fd = new FormData();
    fd.append('client_id', cid);
    fd.append('filename_override', 'e2e-suite-discovery.txt');
    fd.append('use_llm', 'false');
    fd.append(
        'text_content',
        'Carlos Mendoza (carlos@cliente-e2e.example, IBAN ES91 2100 0418 4502 0005 1332) reporta 200 pedidos manuales en Excel con retrasos de 60 minutos.'
    );
    const doc = await (await fetch(`${BASE_URL}/api/v1/ingestion/upload`, { method: 'POST', headers, body: fd })).json();
    assert(!doc.transcript_redacted.includes('carlos@cliente-e2e.example'), 'PII email leaked!');
    assert(!doc.transcript_redacted.includes('ES91 2100 0418'), 'PII IBAN leaked!');
    const rag = await (await fetch(`${BASE_URL}/api/v1/ingestion/search?q=pedidos+manuales+Excel&client_id=${cid}`, { headers })).json();
    assert(rag.hits.length >= 1, 'Expected pgvector HNSW hit');
    console.log(`✓ [4/8] PII Firewall & pgvector HNSW RAG: 0 PII leaks | top_sim=${rag.hits[0].similarity}`);

    // 5. 17 Lean Six Sigma Methodologies + OPI-P + 6-Tier ROI
    const catalog = await (await fetch(`${BASE_URL}/api/v1/methodologies/catalog`, { headers })).json();
    assert(catalog.length === 17, `Expected 17 methodologies, got ${catalog.length}`);
    const evalRes = await (await fetch(`${BASE_URL}/api/v1/processes/${procs[0].id}/evaluate-methodologies`, { method: 'POST', headers })).json();
    assert(evalRes.methodologies_executed.length === 17, 'All 17 methodologies must execute');
    assert(typeof evalRes.automation_recommendations.summary.npv_3yr === 'number', '3-year NPV missing from ROI summary');
    console.log(`✓ [5/8] 17 Methodologies & ROI: OPI-P=${evalRes.opi_p.score}/100 | savings=${evalRes.automation_recommendations.summary.total_annual_hard_savings} | 3Y_NPV=${evalRes.automation_recommendations.summary.npv_3yr}`);

    // 6. Compilers (Nexus DTOs, n8n inactive JSON, BPMN 2.0 XML & Mermaid) + Agentic RAG Copilot
    const n8nExport = await (
        await fetch(`${BASE_URL}/api/v1/processes/${procs[0].id}/export/n8n`, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ deploy_to_local_n8n: false }),
        })
    ).json();
    assert(n8nExport.workflow_json.active === false, 'Compiled n8n workflow MUST start active=false');
    const bpmnXml = await (await fetch(`${BASE_URL}/api/v1/processes/${procs[0].id}/export/bpmn?format=xml`, { headers })).text();
    assert(bpmnXml.includes('<bpmn:definitions') && bpmnXml.includes('<bpmndi:BPMNDiagram'), 'Invalid BPMN 2.0 XML or missing BPMNDI');
    const copilot = await (
        await fetch(`${BASE_URL}/api/v1/copilot/query`, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: 'Que cuellos de botella hay en pedidos?', client_id: cid, process_id: procs[0].id }),
        })
    ).json();
    assert(copilot.answer_markdown.length > 50, 'Copilot returned empty response');
    assert(Array.isArray(copilot.agent_trace) && copilot.agent_trace.length >= 3, 'Agent trace missing');
    assert(Array.isArray(copilot.proposed_actions) && copilot.proposed_actions.length >= 1, 'HITL proposed_actions missing');
    console.log(`✓ [6/8] Compilers & Agentic Copilot: n8n active=false | BPMN XML valid | trace=${copilot.agent_trace.length} steps | HITL=${copilot.proposed_actions.length}`);

    // 7. SOP 04 Sealed Immutable Report SHA-256 Verification + WeasyPrint PDF + Audit Events
    const reports = await (await fetch(`${BASE_URL}/api/v1/reports`, { headers })).json();
    assert(reports.length >= 1, 'Expected >= 1 sealed report');
    const verify = await (await fetch(`${BASE_URL}/api/v1/reports/${reports[0].id}/verify`, { headers })).json();
    assert(verify.integrity_valid === true && verify.tampering_detected === false, 'SHA-256 verification failed');
    const pdfRes = await fetch(`${BASE_URL}/api/v1/reports/${reports[0].id}/pdf`, { headers });
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert(pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-', 'Invalid PDF magic header');
    const audits = await (await fetch(`${BASE_URL}/api/v1/reports/audit-events?limit=10`, { headers })).json();
    assert(audits.length >= 1, 'Expected append-only audit events');
    console.log(`✓ [7/8] SOP 04 Sealed Report & PDF: SHA-256 valid | PDF ${pdfBuf.length} bytes | ${audits.length} audit events`);

    // 8. All 10 local n8n Workflows + Telemetry + 7 Circuit Breakers
    const wfs = await (await fetch(`${BASE_URL}/api/v1/automation/workflows`, { headers })).json();
    assert(wfs.length === 10, `Expected 10 n8n workflows (WF-A1..WF-K1), got ${wfs.length}`);
    const breakers = await (await fetch(`${BASE_URL}/api/v1/automation/circuit-breakers`, { headers })).json();
    assert(breakers.breakers.length === 7, 'Expected all 7 circuit breakers');
    console.log(`✓ [8/8] Local n8n & Governance: ${wfs.map(w => w.key).join(', ')} | 7/7 breakers (${breakers.overall_status})`);

    console.log('\n✅ ALL 8 FULL-STACK E2E CHECKS PASSED!\n');
}

run().catch(err => {
    console.error('\n❌ E2E FAILED:', err);
    process.exit(1);
});
