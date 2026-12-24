# Nexus Command — Complete Product & User Documentation

> **Platform:** Nexus Command v5.0 — AI Process Intelligence, Process Improvement & Local Automation Governance Workspace  
> **Architecture:** Neuro-Symbolic (Deterministic Python/TypeScript Math + Local Pseudonymization Firewall & Verified AI)  
> **Operating Cost:** \$0 Local-First Infrastructure (Docker Desktop + PostgreSQL/pgvector + Local n8n + Optional AI model of your choice behind a 4-Layer PII Pseudonymization Firewall)

---

## 1. What Is Nexus Command?

**Nexus Command** is an open-source workspace where company teams document, analyze, improve and automate their own processes.

Process improvement work often breaks down across disconnected tools: interview notes in Word/audio files, flowcharts in Miro/Lucidchart, ROI spreadsheets in Excel, architecture maps in diagrams, risks in static tables, and automation scripts deployed directly into production without governance or audit trails. Meanwhile, pasting real interviews into cloud LLMs exposes confidential data (IBANs, tax IDs, personal names, customer emails) and invites numerical hallucinations in executive proposals.

**Nexus Command unifies the entire lifecycle inside a single local-first workstation:**

1. **Multimodal Discovery & Pseudonymized RAG:** Ingest audio interviews (`.mp3`, `.wav`, `.m4a`, `.ogg`), PDFs, Word documents (`.docx`), emails (`.eml`), CSVs, or plain notes. A **local 4-layer PII Pseudonymization Firewall** replaces direct personal and corporate identifiers with reversible placeholders *before* any outbound cloud LLM call, indexes redacted chunks into **PostgreSQL + `pgvector`**, and drafts an As-Is process graph.
2. **100% Deterministic Process Engineering:** Run **17 Lean Six Sigma & Process Improvement methodologies**, NetworkX graph topology analysis (DAG validation, critical path, SPOF, blast radius), the **OPI-P (0–100)** index, and a **6-Tier CFO ROI & 3-Year NPV engine** — all calculated strictly in deterministic Python.
3. **7 Interactive Process Map Views:** Inspect any process as **Horizontal/Vertical Swimlanes (with BPMN 2.0 overlay)**, **Left-to-Right Flow Graph**, **Blast Radius & SPOF**, **Service Blueprint**, **VSM + Yamazumi vs. Takt Time**, **As-Is vs. To-Be Diff Comparator**, or **SIPOC + RACI Workload Heatmap**.
4. **Verified AI Agents (Zero Autonomous Writes):** Every AI feature (Storyteller, Gap Hunter, ADR Devil's Advocate, To-Be Co-Designer, PFMEA Advisor, Pre-Release Auditor, Global Copilot) passes through `SafeGeminiClient`, strict schema validation, deterministic post-hoc verification locks (numeric locks, verbatim quote matching, strict ID grounding, DAG cycle checks, Python RPN calculation), and an explicit **Human-in-the-Loop (HITL)** approval button.
5. **Deterministic Target Compilers & Local n8n Orchestration:** Compile any process into **Nexus Command Governance DTOs** (Architecture Nodes/Edges, ADRs, PFMEA Risks, Release Gates), **Mermaid**, **BPMN 2.0 XML**, or **inactive (`active: false`) n8n workflows**, monitored by **7 Circuit Breakers** and **10 pre-built local n8n workflows (`WF-A1`–`WF-K1`)**.
6. **Forensic Cryptographic Sealing (SOP 04):** Seal executive audits and commercial Statements of Work (SOW) into PostgreSQL append-only tables guarded by database `BEFORE UPDATE OR DELETE` triggers, stamped with canonical **SHA-256 hashes**, and exported as forensic **WeasyPrint A4 PDFs**.

---

## 2. Core Design Constitution (Anti-Hallucination & Data Minimization)

Every screen in Nexus Command enforces three non-negotiable engineering contracts:

| Principle | How Nexus Command Enforces It | What You See in the UI |
| :--- | :--- | :--- |
| **Reversible Pseudonymization & Data Minimization** | Outbound text passes through a 4-layer local firewall (Client Blocklist → Checksummed Structured Validators → `phonenumbers` → Offline spaCy `es`/`en`/`de`) + Fernet AES Vault + `EgressGuard` (structured formats/blocklist) before reaching the AI model. Under GDPR Art. 4(5), this is **reversible pseudonymization**, not irreversible anonymization. | `🛡️ PII Shielded` entity badges, 3-pane Live Firewall Proof, Air-Gap toggle (`Settings`), and the zero-raw-PII LLM Egress Audit Ledger. |
| **Deterministic Truth vs. Verified AI** | Financial ROI, 3Y NPV, OPI-P, Sigma/COPQ, RPN (`P×I×D`), DAG/Critical Path, Go/No-Go verdicts, and SHA-256 hashes are computed **only** by deterministic Python/TypeScript code — never by an LLM. | Explicit provenance badges on every output: **`📐 Deterministic Calculation`** (`Cálculo Determinista`) vs. **`✨ Verified AI Draft`** (`Borrador IA Verificado`). |
| **Human-in-the-Loop (HITL) Sovereignty** | No AI agent can silently publish an n8n workflow, overwrite a database process, seal a SHA-256 report, alter roadmap dates, or approve a `NO_GO` release gate. | Preview panels, What-If sandboxes, SOW review `<dialog>`, and explicit **`✅ Apply (HITL)`** / **`▶ Approve`** buttons. |

---

## 3. System Architecture Overview

```mermaid
flowchart LR
    UI["Frontend: React 19 + TypeScript + Vite (:5173)<br/>13 Routes · 7 Map Views · Global HITL Copilot"]
    API["Backend: Python 3.12 + FastAPI (:8000)<br/>REST API · Argon2id JWT + RBAC"]
    PII["4-Layer Local PII Pseudonymization<br/>Blocklist · ES/MX/DE/EU Checksums · Phone · spaCy<br/>Fernet Vault + EgressGuard + Rate Limiter"]
    ENG["Deterministic Math & Compilers<br/>NetworkX · 17 Methodologies · OPI-P · 6-Tier ROI<br/>6 Verified AI Agents · WeasyPrint SHA-256 PDF"]
    DB["PostgreSQL 16 + pgvector (:5432)<br/>CRM · HNSW RAG · SOP 04 Append-Only Triggers"]
    N8N["Local n8n Orchestrator (:5679)<br/>10 Workflows WF-A1..WF-K1 · active: false"]
    GEM["Your AI model (optional)<br/>Gemini · Ollama · OpenAI-compatible<br/>Receives Pseudonymized Prompts"]

    UI <-->|"REST /api proxy + JWT"| API
    API --> ENG
    API --> PII
    PII -->|"Pseudonymized text"| GEM
    API <-->|"asyncpg + pgvector"| DB
    API <-->|"HMAC-SHA256 + X-N8N-API-Key"| N8N
    N8N <-->|"Dedicated n8n DB"| DB
```

---

## 4. Complete Documentation Map

This documentation suite covers **every screen, tab, view, button, form, modal, AI agent, workflow, and backend safeguard** in Nexus Command:

| Chapter | Document | What It Covers Step by Step |
| :---: | :--- | :--- |
| **01** | **[Navigation, Auth, Dashboard, CRM & Global Copilot](guide/01-navigation-auth-dashboard-clients-copilot.md)** | Login & RBAC roles, 60-minute `ReAuthModal`, Sidebar (`SME Mode (5)` vs `Full Suite (12)`), Top Header controls, **Command Center (`/`)**, **SME Clients & Process CRM (`/clients`)**, and the **Global Agentic AI Copilot**. |
| **02** | **[AI Process Studio & The 7 Interactive Process Map Views](guide/02-process-studio-and-7-map-views.md)** | Every button and panel in **Process Studio (`/studio`)** across all 4 tabs (Discovery & RAG, 17 Methodologies & ROI, Process Generator & Compilers, Local n8n & 7 Circuit Breakers), the **3-Pane PII Firewall Sandbox**, the **SOW Human Review Modal**, and every control in all **7 Process Map Views**. |
| **03** | **[The 9 Governance, Delivery, Reporting & Settings Modules](guide/03-governance-modules-step-by-step.md)** | Complete button-by-button walkthrough of **Roadmap (`/roadmap`)**, **Initiatives (`/initiatives`)**, **Architecture (`/architecture`)**, **Risks / PFMEA (`/risks`)**, **ADRs (`/adr`)**, **Releases Go/No-Go (`/releases`)**, **Health Metrics (`/metrics`)**, **Communication (`/communication`)**, **Executive Reporting (`/reports`)**, and **Settings (`/settings`)**. |
| **04** | **[Under the Hood: PII Firewall, Math Engines, Verified Agents, n8n & API](guide/04-privacy-ai-guardrails-math-and-n8n.md)** | Technical deep-dive into the 4-layer PII Pseudonymization Firewall, Privacy Modes, Docker/PostgreSQL architecture, all **17 Methodologies**, **OPI-P** formulas, **6 Automation Tiers & CFO ROI**, all **6 Verified AI Agents**, **7 Circuit Breakers**, **10 Local n8n Workflows (`WF-A1`–`WF-K1`)**, Environment Variables, and the REST API Reference. |

---

## 5. Step-by-Step Quick Start (Installation & Startup)

### Prerequisites
- **Docker Desktop** (running locally on Windows, macOS, or Linux)
- **Node.js 22.22+** and `npm`
- Optional: **your own AI model** ([AI models](AI_MODELS.md)). If omitted, or if `PRIVACY_MODE=local_only`, every deterministic engine and fallback mode still runs at \$0 completely offline.

### Step 1 — Run the setup wizard
Run `npm run setup` (on Windows you can double-click **`Setup_Nexus_Command.bat`**). It creates the folders, `.env` with fresh keys, the AI and document-search configuration, the containers and the n8n workflows. Run it again whenever you want to change something; `npm run setup:check` reports the current state.

### Step 2 — Launch the Full Stack
- **Any system:** `npm start`, then open the address it shows.
- **Windows:** double-click **`Iniciar_Nexus_Command.bat`**. It starts Docker Desktop if needed, the containers and the frontend, opens the browser and shows a menu with shortcuts.
- **Manual CLI Launch:**
  ```bash
  docker compose up -d
  npm install
  npm run dev
  ```

### Step 3 — Sign In
Open `http://localhost:5173` and sign in with the administrator you created in the wizard. If you kept the demo account, click **`🔑 Fill Local Dev Credentials`** (`admin@nexuscommand.local` / `NexusDemo2026!`).
- **Setup & guide** in the menu shows what is connected and walks you through a first process.
- When FastAPI is online, you authenticate in **`backend_jwt`** mode with a 60-minute Bearer JWT.
- If the backend is stopped, Nexus Command gracefully enters **`offline_demo`** mode using local browser storage for the governance modules.

### Step 4 — Stop Safely
Double-click **`Detener_Nexus_Command.bat`** (or run `docker compose stop`). Persistent PostgreSQL (`nexus_pgdata`) and n8n (`nexus_n8n_data`) volumes are preserved safely.

---

## 6. Recommended End-to-End Consulting Workflow (8 Steps)

Use this sequence to run a full SME consulting engagement from initial interview to cryptographically sealed delivery:

1. **Create or Select SME Account (`/clients`):** Add the client's industry, hourly rate baseline, tech stack, stakeholder contacts, and **PII Blocklist terms** so client names and codenames are automatically redacted before any LLM call.
2. **Ingest Discovery Evidence (`/studio` → Tab 1):** Upload interview audio/PDF/DOCX or paste notes (or click **`⚡ Load Sample SME Interview (with PII)`**), run **`🛡️ Ingest, Redact PII & Index RAG`**, test **`🔍 Run Gap Hunter`** to uncover contradictions across transcripts, and click **`＋ Create As-Is Business Process from Discovery`**.
3. **Run Quantitative Diagnostics (`/studio` → Tab 2):** Set the consultant hourly rate and CFO scenario (`Conservative 0.7×`, `Base 1.0×`, `Optimistic 1.25×`), then click **`🔬 Run 17 Methodologies + OPI-P + ROI`**.
4. **Inspect All 7 Process Maps (`/studio` Tabs 2 & 3):** Switch across **Swimlanes (H/V + BPMN)**, **Flow Graph**, **Blast Radius & SPOF**, **Service Blueprint**, **VSM + Yamazumi**, **As-Is vs. To-Be**, and **SIPOC & RACI** to pinpoint bottlenecks, waste, and handoffs.
5. **Co-Design & Prepare the Target State (`/studio` → Design To-Be & SOP):** Simulate, review and save a To-Be revision. Use **Systems and handoffs** to validate system assignments, then compile and publish the selected governance records. Record material decisions separately and use Implementation to review readiness before preparing an inactive n8n draft.
6. **Govern Delivery Across Modules (`/architecture`, `/roadmap`, `/initiatives`, `/risks`, `/adr`, `/releases`):**
   - Convert quick wins into roadmap initiatives (**`🎯 Quick Wins → Initiatives`**) and resolve schedule collisions using **`📐 Generate Verified Plans`** (closed-loop `runScenario()` solver).
   - Enrich risks with **`🛡️ PFMEA Stack Advisor`**, stress-test architectural decisions with **`😈 Run ADR Devil's Advocate (Verified AI)`**, and audit go-live readiness with **`🔍 Audit Release Evidence`** (read-only).
7. **Generate Audience Briefs & Seal Commercial SOW (`/studio` → Tab 2 & `/reports`):** Generate numeric-locked briefs (`👔 Brief CEO`, `💰 Case CFO`, `⚙️ Playbook Equipo`), review the commercial proposal via **`📑 Draft & Review Commercial SOW →`**, approve with **`🔐 Approve & Seal SHA-256`**, and export the tamper-evident **WeasyPrint PDF** in `/reports`.
8. **Monitor Live Operations (`/studio` → Tab 4 & `/settings`):** Track all **7 Circuit Breakers**, deploy/manage the **local n8n workflows**, inspect the **Zero-PII LLM Egress Audit Ledger** (stores SHA-256 + entity counts, never raw PII), and verify every action in the **SOP 04 Append-Only Audit Trail**.

---

## 7. Synthetic SME Dry-Run Kit & Quick Local Troubleshooting

### End-to-End Synthetic SME Simulation (`caso_simulado_pyme/`)
To rehearse a full consulting engagement with 100% synthetic data (*SolerPack Distribución S.L.*, fictional IBANs/NIFs/emails):
1. Open `caso_simulado_pyme/00_BRIEF_EMPRESA_Y_PRESUPUESTO.md` and create **`SolerPack Distribución PyME`** in `/clients` (`34 €/h`, retainer `950 €/month`, plus its PII Blocklist).
2. Upload files `01`–`05` in `/studio` → Tab 1 (or drop them into `shared_intake/solerpack/` with `WF-A1` active in local n8n).
3. Optional voice test: record the 60-second script in `caso_simulado_pyme/06_guion_grabacion_audio_60s.md` (`.mp3`/`.wav`/`.m4a`) and upload it in Tab 1 to test local `faster-whisper` transcription + PII pseudonymization.
4. Walk through Tab 2 (17 Methodologies + CFO scenarios), Tab 3 (To-Be optimization + n8n/Nexus compilers), and `/reports` (SHA-256 verification + WeasyPrint PDF).

### Quick Local Troubleshooting

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **`Deploy via API` returns `unauthorized`** | API key copied from a separate `:5678` n8n instance instead of `:5679`, or empty/expired key | Open `http://localhost:5679` → *Settings → n8n API → Create an API key* and set `N8N_API_KEY` (or paste in Studio Tab 4). |
| **`Route via n8n WF-D1` falls back locally** | `WF-D1` is inactive in `:5679`, `NEXUS_WEBHOOK_SECRET` mismatch, or `DEFAULT_CHAT_CLIENT_ID` unset for native chat | Re-deploy `WF-D1` from Studio Tab 4, ensure `.env` secrets match, and toggle `Active` in `http://localhost:5679`. |
| **AI calls return HTTP `403`** | **`🔒 100% Local Air-Gap Mode`** (`PRIVACY_MODE=local_only`) is active | Expected air-gap kill-switch behavior; deterministic engines keep running. Switch back to `hybrid_pii_redacted` in `/settings` if cloud calls are authorized. |
| **Session prompts to sign in again** | `HS256` JWT expires after 60 minutes (`ReAuthModal`) | Re-authenticate in the modal without losing current screen state. |
