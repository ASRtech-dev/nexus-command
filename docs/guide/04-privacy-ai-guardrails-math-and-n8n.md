# Chapter 04 — Under the Hood: Privacy Firewall, Math Engines, Verified Agents, n8n & API Reference

[← Chapter 03: The 9 Governance Modules](03-governance-modules-step-by-step.md) | [Master Index](../DOCUMENTATION.md)

This technical handbook details every engine powering Nexus Command behind the scenes: the **4-Layer Local PII Pseudonymization Firewall**, the **17 Lean Six Sigma Methodologies**, the **OPI-P & 6-Tier CFO ROI engines**, the **6 Verified AI Agents**, the **7 Circuit Breakers**, the **10 Local n8n Workflows**, and the **72-endpoint REST API**.

---

## 1. Local 4-Layer PII Pseudonymization Firewall & Data Minimization

Every cloud LLM call in Nexus Command is strictly funneled through `SafeGeminiClient` (`backend/app/infrastructure/llm/gemini_client.py`). An automated AST test (`test_no_direct_genai_imports_outside_firewall`) enforces that no other module in the backend may import `google.genai`. Despite its name, the client serves every configured provider: Gemini or any OpenAI-compatible server ([AI models](../AI_MODELS.md)).

> **GDPR Legal Precision (Art. 4(5) & Recital 26):** Because the Fernet vault stores a reversible `placeholder → raw` mapping in PostgreSQL and SME transcripts retain indirect business context (industry, country, ERP stack, volumes), outbound redaction is **reversible pseudonymization and data minimization** — **not** irreversible anonymization and **not** a standalone guarantee of GDPR compliance.

### 1.1 The 4 Sequential Detection Layers (`PIIAnonymizerEngine`)
All 4 layers run **100% locally** inside Docker (off the async event loop via `asyncio.to_thread`), detecting 11 entity types (`CLIENT_TERM`, `EMAIL`, `IBAN`, `TAX_ID`, `CREDIT_CARD`, `PHONE`, `URL_HOST`, `ADDRESS`, `PERSON`, `ORG`, `LOCATION`):

| Layer | Detector | Priority | How It Works |
| :---: | :--- | :---: | :--- |
| **1** | **Client Blocklist** (`BlocklistDetector`) | 100 | Unicode NFD diacritic-stripped, separator-folded, case-insensitive exact matching of client names, project codenames, and contact names/emails/phones → `[CLIENT_TERM_N]`. |
| **2** | **Checksummed Structured Validators + Contextual Name Rules** (`StructuredDetector`) | 95–75 | Regex + mathematical checksum verification: Emails, EU/UK/CH **IBANs** (ISO 7064 Mod-97), Spanish **DNI/NIE/NIF/CIF**, Mexican **CURP/RFC**, EU/CH **VAT**, German **Steuer-ID/StNr**, **Credit Cards** (Luhn), internal URLs/IPv4s, street addresses (ES/MX/DE/EN), plus contextual ES/EN/DE honorific/labeled person rules (`Priority 78`). |
| **3** | **Phone Detector** (`PhoneDetector`) | 85 | `phonenumbers.PhoneNumberMatcher` scanning international + regional formats (`ES`, `MX`, `DE`, `GB`, `US`) → `[PHONE_N]`. |
| **4** | **Offline Multilingual NER** (`SpacyNERDetector`) | 70–50 | Local spaCy 3.8 models (`es_core_news_sm`, `en_core_web_sm`, `de_core_news_sm`) with automatic language detection, per-required-language fail-closed check, 4,000-char chunking, and a ~115-term consulting/technical allowlist (`SAFE_DOMAIN_TERMS`) so terms like `Odoo`, `SAP`, `n8n`, `BPMN`, `PFMEA`, or `PostgreSQL` are preserved intact. |

- **Collision-Safe Placeholder Reservation:** Before redacting new text, `VaultState.reserve_existing_placeholders(text)` reserves any pre-existing `[TYPE_N]` tags (for example, from RAG chunks redacted during earlier ingestion) so a new call can never overwrite or collide with existing tags during rehydration.

### 1.2 Reversible Fernet Vault, EgressGuard & Privacy Modes
- **Reversible Encrypted Vault (`ReversibleVaultService`):** Encrypts session mapping JSON at rest in PostgreSQL (`pii_vault_sessions`) using **Fernet (AES-128-CBC + HMAC-SHA256)** with `PII_VAULT_ENCRYPTION_KEY`, scoped strictly to `user_id` (preventing cross-user reads) and purged automatically after `PII_VAULT_DEFAULT_TTL_HOURS` (default 24h; 1h for sandbox tests). Rehydration executes in a single pass (injection-safe).
- **`EgressGuard` (Defense in Depth & Real Scope):** A zero-NLP final assertion layer that scans the serialized `system_instruction + prompt` right before outbound HTTP transmission for any surviving Email, IBAN/CLABE, Tax ID/SSN, Luhn Credit Card, Phone, or Blocklist term. Any hit aborts the call, writes `LLMEgressAuditLog(status="blocked_pii_leak")`, raises `PIIEgressViolationError`, and automatically trips **Circuit Breaker CB-5**. *Limitation:* `EgressGuard` checks structured formats and the client blocklist, **not** free-text person names, organizations, or street addresses.
- **3 Privacy Modes (`PRIVACY_MODE` in `.env` + Admin Runtime Toggle `GET/PUT /api/v1/privacy/mode`):**
  1. **`hybrid_pii_redacted` (Default):** Per-language fail-closed spaCy NER check → 4-layer pseudonymization on both prompt and system instruction → `EgressGuard` → Token Bucket Rate Limiter (`GEMINI_MAX_RPM=10`, `GEMINI_MAX_RPD=200`) → Gemini API → zero-raw-PII `LLMEgressAuditLog` (stores only `payload_sha256` & entity counts, never raw PII) → local rehydration.
  2. **`local_only` (Air-Gap Kill-Switch):** Hard-blocks **100%** of outbound Gemini calls (`ExternalEgressBlockedError`, HTTP `403`); deterministic \$0 local engines remain operational. *Current limitations:* `local_only` disables cloud AI rather than routing to a local LLM, and runtime toggles via `/api/v1/privacy/mode` mutate an in-memory singleton (global across users and reset to `.env` on backend restart).
  3. **`cloud_unredacted`:** Rejected by the runtime toggle (`422`) and blocked unless `ALLOW_UNREDACTED_EGRESS=true` is explicitly configured in `.env`.

---

## 2. The 17 Deterministic Methodologies & OPI-P Index

Executed in pure Python (`backend/app/services/methodologies_engine.py`) atop **NetworkX** graph analysis (`graph_engine.py`: DAG validation, cycle detection, transitive Blast Radius, virtual-start longest-path Critical Path, betweenness/hub SPOFs, cross-lane handoffs, VSM roll-up):

| # | Methodology | Family | Cycle | Core Deterministic Output |
| :-: | :--- | :--- | :---: | :--- |
| 1 | **SIPOC Diagram** | Lean Six Sigma | DMAIC | Suppliers, Inputs, Process, Outputs, Customers + single-lane boundary warnings |
| 2 | **8 Wastes (TIMWOODS)** | Lean Six Sigma | DMAIC | Classifies every step `VA` / `BNVA` / `NVA` + wasted monthly hours |
| 3 | **Value Stream Mapping (VSM)** | Lean Six Sigma | DMAIC | Critical-Path Lead Time, `PCE %`, compound `Rolled %C&A`, Little's Law WIP |
| 4 | **Takt Time & Yamazumi** | Lean Six Sigma | DMAIC | `Takt = 10,560 / volume_per_month` (22d × 8h × 60m); flags steps exceeding Takt |
| 5 | **DPMO, Sigma Level & COPQ** | Lean Six Sigma | DMAIC | DPMO, inverse-normal Sigma (1.5σ shift, `0.0–6.0`), FPY/RTY, Annual COPQ rework cost |
| 6 | **CTQ Tree** | Lean Six Sigma | DMADV | Derives SLA targets: Lead Time (`×0.35`, min `5m`), FPY (`≥ 98%`), Uptime (`≥ 99.5%`) |
| 7 | **Process FMEA (PFMEA)** | Lean Six Sigma | DMAIC | `RPN = O × S × D` (`1–125`); bands `<15` low, `15–39` medium, `40–79` high, `≥80` critical |
| 8 | **Theory of Constraints (TOC)** | Root Cause | DMAIC | Identifies primary bottleneck + applies **`1.25×` ROI priority multiplier** + 5 Focusing Steps |
| 9 | **5 Whys Causal Chain** | Root Cause | DMAIC | Acyclic 5-step causal chain anchored on the TOC constraint |
| 10 | **Ishikawa (6M + 2P) Fishbone** | Root Cause | DMAIC | Categorizes root drivers across Methods, Machines, Manpower, Materials, Measurement, Policies |
| 11 | **Pareto (80/20) Vital Few** | Root Cause | DMAIC | Ranks steps by `duration + 0.5 × wait` to isolate cumulative `≤ 80%` vital few |
| 12 | **BPMN 2.0 & Swimlane Complexity** | Modeling | DMADV | Lane count, handoffs, rework cycles, McCabe cyclomatic complexity |
| 13 | **Kaizen / PDCA + Poka-Yoke** | Modeling | DMAIC | PDCA loop + 3 Poka-Yoke controls (Pydantic intake, SHA-256 dedup, EgressGuard) |
| 14 | **Business Process Reengineering (BPR)** | Modeling | DMADV | **Hard Gate:** `bpr_required = (PCE < 10%) AND (Rolled %C&A < 50%)` ("Never pave broken cowpaths") |
| 15 | **Service Blueprinting** | Modeling | DMADV | Frontstage vs. Backstage partitioning + Line-of-Visibility (`LoV`) crossing count |
| 16 | **Process Mining Lite** | Mining | DMAIC | Distinguishes `api_event_logs` vs `interview_estimate`; computes `p50` (`0.85×LT`) & `p90` (`1.45×LT`) |
| 17 | **7-Dimension Automation Matrix** | Readiness | DMADV | Feeds step-level rubrics directly into the 6-Tier ROI Classifier |

### OPI-P Operational Process Index (`0–100`)
Sum of **4 deterministic 25-point quadrants** (`≥ 75` **Healthy**, `50–74.9` **Warning**, `< 50` **Critical**):
- **Q1 — Flow Efficiency (0–25):** Based on `PCE %` and Takt balance ratio across steps.
- **Q2 — Quality Capability (0–25):** Based on `Rolled %C&A`, Sigma level (`0–6`), and PFMEA Max RPN threshold.
- **Q3 — Bottleneck & Graph Health (0–25):** Starts at 25 and deducts for non-DAG cycles (`-8`), SPOF count (`-3` each, max `-10`), and cross-lane handoffs (`-1.2` each, max `-7`).
- **Q4 — Telemetry & Automation Maturity (0–25):** Process lifecycle maturity (`as_is=6`, `analyzing=10`, `to_be_designed=16`, `automated=21`) plus automated step ratio (up to `+4`).

---

## 3. The 6 Automation Tiers & CFO ROI Engine (`roi_engine.py`)

Each step is scored across 7 deterministic dimensions (`D1` Rule Determinism, `D2` Data Structure, `D3` API Readiness, `D4` Process Stability, `D5` Exception Rate, `D6` Legal/PII Sensitivity, `D7` Human Empathy), yielding **DAS** (Deterministic Automation Score) and **AIS** (AI Agent Suitability Score), and classified in strict **"Lean First"** precedence:

| Precedence | Automation Tier | Rule Predicate | Labor Red. | Rework Red. | Build Effort | Annual OPEX |
| :-: | :--- | :--- | :-: | :-: | :--- | :-: |
| 1 | **`ELIMINATE`** | `VA == NVA` AND `D6 ≤ 2` | 100% | 100% | `2h` fixed | 0% |
| 2 | **`KEEP_MANUAL`** | `D7 ≥ 4` (never overridden by BPR) | 0% | 0% | `0h` | 0% |
| 3 | **`SIMPLIFY_STANDARDIZE`** | `D4 ≤ 2` OR `bpr_required` (or fallback) | 35% | 45% | T-shirt | 0% |
| 4 | **`HUMAN_IN_THE_LOOP`** | `D6 ≥ 4` OR (`Severity ≥ 5` & `D6 ≥ 3`) OR `error > 25%` | 65% | 70% | T-shirt | 15% CAPEX |
| 5 | **`AUTOMATE_DETERMINISTIC`** | `D1 ≥ 4` & `D2 ≥ 4` & `D3 ≥ 3` & `DAS ≥ 70` | 85% | 85% | T-shirt | 15% CAPEX |
| 6 | **`AUTOMATE_AI_AGENT`** | `D2 ∈ {2,3}` & `AIS ≥ 60` | 72% | 65% | T-shirt | 15% CAPEX |

- **Already-Automated Guard:** Steps already flagged `automated=true` yield `0%` incremental savings (`DEFER_AVOID`).
- **T-Shirt Effort Sizing:** Complexity score `ICS` maps to `S = 8h`, `M = 24h`, `L = 60h`, `XL = 120h`.
- **Portfolio CFO Roll-Up:** Aggregates **only actionable (`≠ DEFER_AVOID`) steps**, charges 15% annual maintenance OPEX only on automation tiers (`HUMAN_IN_THE_LOOP`, `AUTOMATE_DETERMINISTIC`, `AUTOMATE_AI_AGENT`), and computes **3-Year NPV** at a 10% discount rate plus **Net Payback Months**.

---

## 4. The 6 Verified AI Agents (Anti-Hallucination Guardrails)

| # | Verified Agent | Endpoint / Module | Deterministic Post-Hoc Lock |
| :-: | :--- | :--- | :--- |
| **1** | **Executive Storyteller (`CEO`/`CFO`/`Ops`)** | `POST /api/v1/intelligence/executive-story` | **SOW Numeric Lock (`apply_sow_numeric_lock`):** LLM may cite metrics *only* via 10 locked `{{...}}` tokens. Any invented number or external Markdown image is rejected, logged to `AuditEvent(action="llm_rejected")`, and replaced with the deterministic brief. |
| **2** | **Discovery Gap Hunter** | `POST /api/v1/ingestion/gap-hunter` | **Verbatim Quote-Match & Abstention:** Returns `insufficient_evidence` on 0 docs; every LLM quote must literally appear in the indexed corpus or is discarded and counted (`discarded_unanchored_quotes`). |
| **3** | **ADR Devil's Advocate** | `POST /api/v1/intelligence/adr-critic` | **Strict ID Grounding:** Strips any `node_id`, `risk_id`, or `adr_id` not present in the real program inventory and reports them transparently in `stripped_invalid_ids`. |
| **4** | **To-Be Co-Designer Patch Simulator** | `POST /api/v1/processes/{id}/co-design-patch` & `/apply-co-design-patch` | **In-Memory DAG & Allowlist Verification:** Enforces existing node IDs, `≥ 2` surviving nodes, allowlisted n8n node types, clean edge rewiring, and **NetworkX `is_directed_acyclic_graph`**. Rejects cyclic patches; writes **0 DB rows** until explicit HITL apply. |
| **5** | **Sectoral PFMEA Advisor** | `POST /api/v1/intelligence/pfmea-advisor` | **Python RPN Math:** Clamps `P/I/D` strictly to `[1..5]`, deduplicates existing risk titles, and computes `rpn = P × I × D` strictly in Python. |
| **6** | **Pre-Release Go/No-Go Auditor** | `POST /api/v1/intelligence/pre-release-audit` | **Read-Only Telemetry Grounding:** Always returns `can_auto_approve: false`, computes verdict deterministically without DB mutation, and grounds remediation bullets in live PostgreSQL 7d PII logs, 7 Circuit Breakers, and heartbeat telemetry. |
| **7** | **Grounded RAG Copilot** | `POST /api/v1/copilot/query` | **Source-Marker Validation (`_validate_grounding`):** Top-6 hybrid-retrieved chunks (≤600 chars) are labelled `[SRC_n]` (placeholder-shaped so the NER layer never rewrites them); markers pointing to no retrieved source are stripped, answers are normalized to `[Sn]`, and `grounding.cited_source_ids` / `uncited` are returned. Numbers may only come from the deterministic CRM context. |
| **8** | **As-Is Synthesizer (all linked evidence)** | `POST /api/v1/processes/{id}/as-is-draft` | **Per-Document Quote Anchoring:** Every quote must appear verbatim in its own `[DOC_n]` document; schema bounds, `_sanitize_llm_graph`, DAG check, `evidence_status` per step. `< 50%` anchored quotes → deterministic extraction. Writes **0 process rows**; Studio applies the draft only after `ConfirmDialog` (`PATCH /processes/{id}`). |
| **9** | **LLM Step Redesign in the Optimizer** | `POST /api/v1/processes/{id}/optimize` (`{use_llm}`) | **Deterministic Tier & Money:** Gemini proposes an action + D1..D7 rubrics per step; rubrics are clamped (`_clamp_rubric`) into the 6-tier classifier, which decides `final_tier`; ROI/NPV stay in `roi_engine.py`. Unknown node IDs are dropped; any failure returns the exact deterministic result. Copilot actions keep `use_llm=false`. |
| **+** | **Closed-Loop Roadmap Conflict Solver** | `src/domain/roadmap/conflict-solver.ts` | **Closed-Loop `runScenario()` Gate:** Runs every candidate schedule adjustment through `runScenario()` + `detectConflicts()` and discards any plan where conflicts do not mathematically decrease. |

---

## 5. The 7 Live Circuit Breakers (`circuit_breakers.py`)

Evaluated over targeted 24-hour SQL queries. Overall status is **`halted`** (any `critical` breaker tripped), **`degraded`** (non-critical triggered), or **`healthy`**:

| Breaker | Name | Trigger Condition (24h Window) | Unmeasured Handling |
| :---: | :--- | :--- | :--- |
| **CB-1** | Deadlock / Rework Cycle | Any `BusinessProcess` with `last_analysis.is_dag == False` | `ok` / `critical` |
| **CB-2** | Risk / Error Overload | Any process `error_rate_pct ≥ 20%` **OR** `≥ 5` `execution_error` / `status="error"` events | `ok` / `critical` |
| **CB-3** | Legal / Regulatory Block | `> 0` `legal_block` telemetry events | `ok` / `critical` |
| **CB-4** | Blind Flight (Silent Telemetry >24h) | No telemetry exists **OR** latest event older than `24.0h` | `ok` / `critical` |
| **CB-5** | Security / PII Compliance Breach | `> 0` `security_bypass` events **OR** `LLMEgressAuditLog(status="blocked_pii_leak")` | `ok` / `critical` |
| **CB-6** | Low Client Adoption (<20%) | Latest `adoption_metric` event has `adoption_pct < 20%` | If no metric sent: **`severity="unmeasured"`** (`triggered=False`, never false-trips) |
| **CB-7** | Resource Burnout (Burn > Velocity +20%) | Latest `burn_rate` event has `burn_excess_pct > 20%` | If no metric sent: **`severity="unmeasured"`** (`triggered=False`, never false-trips) |

---

## 6. The 10 Local n8n Workflows (`infra/n8n/workflows/`)

All 10 workflows ship with **`active: false`** (SOP 02/04 safety rule), `executionOrder: "v1"`, HTTP `retryOnFail` + timeouts, and **fail-closed constant-time authentication** (`timingSafeEqualStr` verifying `X-Nexus-Webhook-Secret`, rejecting empty or `CHANGE_ME_*` secrets; outbound triggers from FastAPI also attach `X-Nexus-Signature: sha256=...`).

| Key | File | Nodes | Trigger(s) | Purpose |
| :---: | :--- | :-: | :--- | :--- |
| **`WF-A1`** | `WF-A1_multimodal_discovery_inbox.json` | 4 | `localFileTrigger` watching `/data/intake` | Auto-ingests dropped `<client_slug>/<file>` audio/PDF/DOCX/text via `/ingestion/intake-file` (`auto_create_process: true`) and logs telemetry. |
| **`WF-B1`** | `WF-B1_telemetry_circuit_breakers.json` | 10 | `scheduleTrigger` (every 15m) + `errorTrigger` | Checks `/health`, pushes heartbeat telemetry, evaluates 7 Circuit Breakers, and dispatches alerts on `halted`/`degraded` or direct backend outage. |
| **`WF-C1`** | `WF-C1_war_room_dispatcher.json` | 8 | `webhook` (`/webhook/nexus-war-room`) | Routes verified breaker alerts to configured Discord/Slack/Telegram (`WAR_ROOM_WEBHOOK_URL`) and posts delivery status to `/automation/webhooks/delivery-callback`. |
| **`WF-D1`** | `WF-D1_ai_agent_concierge.json` | 9 | `chatTrigger` + `webhook` | PII-safe AI Agent Concierge routing user prompts + tenant-scoped memory strictly through FastAPI `/api/v1/privacy/agent-chat` (`SafeGeminiClient`) rather than raw unredacted CRM calls. |
| **`WF-E1`** | `WF-E1_process_factory_loop.json` | 4 | `webhook` (`/webhook/nexus-factory`) | Compiles a Nexus To-Be process and upserts an `active: false` draft workflow into local n8n (without exposing `X-N8N-API-Key` inside n8n execution items). |
| **`WF-F1`** | `WF-F1_commercial_sow_drafter.json` | 5 | `webhook` | Calls `/api/v1/automation/sow/draft-narrative` to generate numeric-locked commercial SOW prose using `{{...}}` placeholders for human review before sealing. |
| **`WF-G1`** | `WF-G1_error_watchdog.json` | 5 | `errorTrigger` (Global Error Workflow) | Captures unhandled n8n workflow failures, records an `execution_error` telemetry event, and dispatches an emergency alert directly to `WAR_ROOM_WEBHOOK_URL` if configured. |
| **`WF-H1`** | `WF-H1_review_dispatcher.json` | 11 | `webhook` + hourly schedule | E-mails sealed reports to the assigned reviewers and reminds them before the deadline. |
| **`WF-J1`** | `WF-J1_executive_briefing.json` | 11 | `webhook` + Monday 08:00 schedule | E-mails a summary of the current figures to leadership. |
| **`WF-K1`** | `WF-K1_sop_distribution_adoption.json` | 8 | `webhook` | E-mails an approved procedure with a personal link to confirm it was read. |

---

## 7. Complete FastAPI REST API Reference (72 Endpoints)

Interactive Swagger documentation is available locally at **`http://127.0.0.1:8000/docs`**.

| Route Group | Base Prefix | Endpoints | Key Capabilities & RBAC |
| :--- | :--- | :-: | :--- |
| **Health** | `/api/v1/health` | 1 | `GET` public health check (DB latency, `pgvector`, spaCy models, n8n, Gemini RPM). |
| **Auth** | `/api/v1/auth` | 3 | `POST /login` (public, Argon2id + JWT), `POST /register` (`admin`), `GET /me` (JWT). |
| **CRM (Clients, Contacts, Programs)** | `/api/v1/clients`, `/contacts`, `/programs` | 13 | Full CRUD + `POST /clients/reset-demo` (`admin`, blocked in prod). `DELETE` on clients/programs blocked with `409` if sealed SOP 04 reports exist. |
| **Business Processes** | `/api/v1/processes` | 6 | CRUD + `GET ?redacted=true` (tenant-scoped 4-layer redaction) + `POST /{id}/analyze` (NetworkX). |
| **Release Gates** | `/api/v1/releases` | 3 | `GET`, `POST`, `PUT /{id}/evaluate` (server-side Go/No-Go computation; blocks `released` and n8n deploy with `409` on `NO_GO`). |
| **Multimodal Ingestion & RAG** | `/api/v1/ingestion` | 5 | `POST /upload`, `POST /intake-file` (WF-A1 HMAC/secret + path traversal guard), `POST /gap-hunter`, `GET /documents`, `GET /search` (hybrid: `pgvector` cosine within one embedding space, reranked `0.65·vector + 0.35·lexical`), `POST /reindex?client_id=` (consultant/admin; re-embeds already-pseudonymized chunks in the configured space). |
| **Intelligence, Compilers, Copilot & Verified Agents** | `/api/v1/...` | 17 | `GET /methodologies/catalog`, `POST /processes/{id}/evaluate-methodologies`, `GET /processes/{id}/latest-run`, `POST /processes/generate`, `POST /processes/{id}/optimize`, `POST /processes/{id}/compile/nexus`, `POST /processes/{id}/export/n8n`, `GET /processes/{id}/export/bpmn`, `POST /processes/{id}/test-n8n-webhook`, `POST /copilot/query`, `POST /copilot/execute-action`, `POST /intelligence/executive-story`, `POST /intelligence/adr-critic`, `POST /processes/{id}/co-design-patch`, `POST /processes/{id}/apply-co-design-patch`, `POST /intelligence/pfmea-advisor`, `POST /intelligence/pre-release-audit`. |
| **Automation, Circuit Breakers & SOW** | `/api/v1/automation` | 11 | `GET/POST /workflows`, `POST /webhooks/telemetry`, `POST /webhooks/delivery-callback`, `GET /circuit-breakers`, `POST /war-room/dispatch`, `POST /factory/trigger`, `POST /sow/draft-narrative`, `POST /sow/preview`, `POST /sow/dispatch`. |
| **Sealed Reports & Audit Trail** | `/api/v1/reports` | 8 | `GET /`, `POST /` (seal SHA-256), `POST /dossier/preview` (compose Executive Process & ROI Dossier, no write), `POST /dossier` (`confirm: true` + `preview_digest`, 409 if changed), `GET /audit-events`, `POST /{id}/compensate` (SOP 04), `GET /{id}/verify`, `GET /{id}/pdf` (zero-egress WeasyPrint, cover + integrity page). |
| **Privacy Firewall** | `/api/v1/privacy` | 7 | `POST /redact`, `POST /rehydrate` (owner-verified), `POST /test-gemini`, `GET /audit-logs`, `POST /agent-chat` (WF-D1 PII-safe gateway), `GET/PUT /mode` (admin-only Air-Gap toggle). |

---

## 8. Local Docker Infrastructure, Database Schema & Environment Variables

### 8.1 Docker Compose Stack (`docker-compose.yml`, Bridge Network `nexus_net`)
All services bind exclusively to `127.0.0.1` for local-first operation:
- **`nexus-postgres` (`pgvector/pgvector:pg16`, `127.0.0.1:5432`):** Hosts both `nexus_crm` and dedicated `n8n` databases (initialized by `infra/postgres/init-dbs.sql`) with `vector` and `pgcrypto` extensions; persistent volume `nexus_pgdata`.
- **`nexus-backend` (`python:3.12-slim` + Pango/Cairo, `127.0.0.1:8000`):** FastAPI, spaCy (`es`/`en`/`de`), NetworkX, WeasyPrint, `faster-whisper`, `pypdf`, `python-docx`, Alembic. Mounts `./shared_intake:/data/intake` and `./infra/n8n/workflows:/data/workflows:ro`.
- **`nexus-n8n` (`n8n` 2.48.8, set with `N8N_VERSION`, `127.0.0.1:5679 → 5678`):** Isolated local port (`:5679`) to coexist with any existing `:5678` instance. Persistent volume `nexus_n8n_data`, mounts `./shared_intake:/data/intake` and `./infra/n8n/workflows:/data/workflows:ro`.
- **Frontend (Native Vite, `localhost:5173`):** Proxies `/api` explicitly to IPv4 `http://127.0.0.1:8000` (avoiding Windows `::1` resolution mismatches).

### 8.2 Alembic Migrations (`backend/alembic/versions/`)
Tables use UUIDv4 PKs and dual SQLAlchemy column variants (`JSON/JSONB`, `JSON/Vector(256)`) for PostgreSQL 16 runtime and in-memory SQLite pytest execution:
- `0001_phase1_foundation`: `users` (Argon2id + RBAC), `pii_vault_sessions` (Fernet-encrypted reversible map), `llm_egress_audit_logs` (zero-raw-PII SHA-256 audit ledger).
- `0002_phase2_crm_immutable`: `clients`, `contacts`, `programs`, `business_processes`, `immutable_exec_reports`, `audit_events`, and PostgreSQL `BEFORE UPDATE OR DELETE` trigger `enforce_append_only_table()` (SOP 04).
- `0003_phase3_intelligence`: `discovery_documents`, `knowledge_chunks` (256-dim HNSW `vector_cosine_ops` index), `process_analysis_runs`, `telemetry_events`.
- `0004_redteam_hardening` & `0005_release_gates_server_side`: Red-team hardening constraints and server-side `release_gates` persistence (`Go / Conditional / NO_GO`).

### 8.3 Essential `.env` Variables
| Variable | Default / Example | Purpose |
| :--- | :--- | :--- |
| `PRIVACY_MODE` | `hybrid_pii_redacted` | `hybrid_pii_redacted` \| `local_only` \| `cloud_unredacted` |
| `LLM_PROVIDER` | `gemini` | `gemini` \| `openai_compatible`. All `LLM_*` settings are described in [AI models](../AI_MODELS.md) |
| `GEMINI_API_KEY` | *(optional)* | Gemini Developer API key (receives pseudonymized prompts only) |
| `GEMINI_MAX_RPM` / `GEMINI_MAX_RPD` | `10` / `200` | Sliding-window Free-Tier rate limits (each embedding batch of ≤100 chunks consumes one token) |
| `RAG_EMBEDDING_PROVIDER` | `local` | `local` (deterministic feature hashing, space `local-hash-v1`) \| `gemini` (`gemini-embedding-001@256` via `SafeGeminiClient.embed_texts`; pseudonymized chunks only, falls back to local on failure). Chunks are tagged with `chunk_metadata.embedding_space` and queries compare only within the same space; run `POST /ingestion/reindex` after switching. |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-001` | Embedding model (256 output dimensions, matching `EMBEDDING_DIM`; no migration) |
| `JWT_SECRET_KEY` | *(required, ≥32 chars)* | Signs 60-minute `HS256` user JWTs |
| `PII_VAULT_ENCRYPTION_KEY` | *(required Fernet key)* | Encrypts local reversible PII vault sessions in PostgreSQL |
| `NEXUS_WEBHOOK_SECRET` | *(required, ≥16 chars)* | Shared secret / HMAC-SHA256 key between FastAPI and local n8n |
| `N8N_API_KEY` | *(optional)* | Local n8n Public API key (can also be supplied per session in Studio Tab 4) |
| `WAR_ROOM_WEBHOOK_URL` | *(optional)* | External Discord/Slack/Telegram webhook for `WF-C1` / `WF-G1` alerts |
| `DEFAULT_CHAT_CLIENT_ID` | *(optional UUID)* | Default client UUID for `WF-D1` native n8n Chat trigger |
| `WF_A1_USE_LLM` | `false` | Opt-in LLM enrichment for `WF-A1` folder watcher (`false` = deterministic \$0) |

### 8.4 Verification, Backups & CI Commands
- **Frontend:** `npm run check` (`typecheck` + `lint` + `vitest`), `npm run build`, `npm run test:e2e`.
- **Backend (inside Docker):** `docker compose exec -T backend ruff check app tests`, `docker compose exec -T backend pytest -v`.
- **PostgreSQL Backup (`nexus_crm` + `n8n`):** Run `npm run backup` or `Backup_Postgres.bat` → writes custom-format `.dump` files into `backups/` (git-ignored). To restore one, copy it into the container and load it (this replaces the current data):
  ```bash
  docker compose stop backend n8n
  docker compose cp backups/<file>.dump postgres:/tmp/restore.dump
  docker compose exec -T postgres pg_restore -U nexus -d nexus_crm --clean --if-exists /tmp/restore.dump
  docker compose up -d
  ```
- **GitHub Actions CI (`.github/workflows/ci.yml`):** Runs `backend` (Ruff + Pytest), `frontend` (Typecheck + ESLint + Vitest + Vite build), and `n8n-workflows` (validates `active: false`, zero direct Gemini nodes, zero `n8n_api_key` leakage, and fail-closed constant-time auth on every workflow with a webhook).
