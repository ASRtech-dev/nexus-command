# Chapter 02 — AI Process Studio & The 7 Interactive Process Map Views

[← Chapter 01: Navigation, Auth, Dashboard, CRM & Copilot](01-navigation-auth-dashboard-clients-copilot.md) | [Master Index](../DOCUMENTATION.md) | [Next: Chapter 03 — Governance Modules →](03-governance-modules-step-by-step.md)

The **AI Process Studio (`/studio`)** is the analytical heart of Nexus Command. It takes raw SME interviews, SOPs, and audio files, strips PII locally, extracts and maps processes across **7 interactive visual perspectives**, runs **17 deterministic Lean Six Sigma methodologies + CFO ROI**, co-designs verified **To-Be** improvements, compiles artifacts into **Nexus DTOs / BPMN / n8n**, and monitors live **n8n telemetry & 7 Circuit Breakers**.

---

## 1. Top Context Bar & Main Tabs (`ProcessStudioPage`)

The active company and process scope the work in Studio. In a company-bound session, the company comes from sign-in.

| Control | Exact Behavior |
| :--- | :--- |
| **Client Selector (`🏢 {client.name}`)** | Selects the active PostgreSQL SME client (`GET /api/v1/clients`). Changing the client resets transient evaluation, RAG search, compiler preview, and Co-Design patch states so cross-client data can never bleed between views. |
| **Process selector** | Shows the name, department and stage of the active process. Open it to search by name, department or stage in the company's grouped list. Selecting a process loads its latest saved evaluation if one exists. |
| **Status Banner + `✕`** | Displays real-time success, warning, or error notifications from mutations; click **`✕`** to dismiss. |

**Process journey (`StudioJourney`).** With a process selected, the numbered tab bar is replaced by a journey card:
- **What you're looking at:** a kind label (*Not documented*, *Current process · As-Is*, *Target process · To-Be*), one plain sentence (an As-Is with an approved To-Be says it stays current until rollout) and a single **Next step** button.
- **Metro rail of 8 stations:** Evidence → Current map → Diagnosis (As-Is side, blue) → Target design → Approval → SOP → Rollout → Measure (To-Be side, violet). Each station is done, next or not ready, derived from saved data (evidence count, map, OPI-P, linked To-Be, approval, approved SOP, automated stage). Clicking a station opens the right process (As-Is or its To-Be) on the right view; the SOP station scrolls to the SOP (`#studio-sop`), labelled *Current SOP* or *Target SOP*; Measure opens Improvement Metrics. Stations that are not ready stay clickable to preview.

- **Stage header order:** the *What is the … stage for?* card comes first, with the stage's key figures (`StudioStageFacts`): Evidence — documents linked to the selected process; Current map — saved revision and steps, whether it was built from evidence, AI drafts generated, latest analyst validation; Diagnosis — runs, last run, OPI-P; Target design — revision, saved revisions, approval; Approval — sign-off of the current revision; SOP — version and status, sent and read confirmations; Rollout — stage, SOP status, No-Go gates. The journey rail follows. Clicking a station changes the content without scrolling; Back/Continue buttons at the end of a stage return to the top.
- **Without a selected process** (e.g. right after sign-in) the Evidence stage shows its guide and an intake journey with a *Choose a process* button.
- **Overview first (`StudioOverview`).** Studio opens on the *Overview* of the selected process, built for density with little prose: a status hero (usage pill, steps done x/8 as segments, next-step button); six milestone tiles (Evidence, Current map, Diagnosis, Approval, SOP, Rollout) each with its value, state and recency, opening its stage on click (details in tooltips); a *Before → after* table comparing As-Is and To-Be (steps, process and waiting time, error rate, work hours per month = volume × process time, OPI-P) with mini bars and % change, where each column header shows the process usage and opens it; and the latest audit activity with relative times. Each stage has *Back to overview* in its header, and the journey head has an *Overview* button. Without a selected process nothing else is shown: only the intake journey with *Choose a process* and *New process from evidence*.
- **Which process is in use (`getProcessUsage`).** One status answers "is this how we work today?": **In use** (an As-Is not replaced yet, or a To-Be after go-live), **Approved · not live** (approved To-Be before go-live), **Proposal** (To-Be in design), **Replaced** (As-Is whose To-Be went live; kept as history, dimmed in lists) and **Not documented**. The pill leads `ProcessStageBadge` in the process selector, the company library and the Command Center, whose counters use the same statuses.
- **Version context strip (`StudioProcessContext`).** On every stage except the overview, a strip under the journey says which version you are looking at (e.g. *AS-IS · IN USE — its approved replacement is not live yet*) with a button to open the counterpart.
- **Go-live (Rollout, step 3 of 3, `GoLiveCard`).** `GET /api/v1/processes/{id}/rollout` lists what still blocks the go-live: unapproved design revision, missing/outdated/unapproved target SOP, or mandatory release gates in No-Go (same rule as the n8n export). `POST` (consultant/admin, `confirm: true`, bound to the revision and graph SHA-256, confirmation dialog) appends `rolled_out` to the To-Be and `replaced_by_rollout` to its source As-Is in the append-only audit trail; the process status column is not changed. Processes expose `rolled_out_at`, `rolled_out_by` and `replaced_by_id`; the To-Be then shows as *Live · in use*, Rollout is done and only Measure remains.
- **Current map versions:** every change of an As-Is map is a new revision (`as_is_graph_revised` audit event with the replaced map and its source: `ai_draft` or `manual`); the first version is marked *Created from evidence* when the process was promoted from a document. `GET /api/v1/processes/{id}/map-versions` lists every version (As-Is or To-Be) with its approval/validation; the Current map stage switches between them and tags the *Latest validated* one. Analysts confirm the current As-Is map with `GET/POST /api/v1/processes/{id}/map-validation` (bound to revision + SHA-256, append-only `as_is_validated` event); a later map change needs a new validation. Generating an AI As-Is draft is recorded as `as_is_draft_generated`.
- **One screen per station:** Evidence (ingest + process documentation), Current map (AI As-Is draft + saved map), Diagnosis, Target design (compare & edit + more map views), Approval (sign-off of the saved revision, side-by-side comparison and the As-Is → To-Be dossier), SOP (current or target SOP, opened) and Rollout. Every screen starts with the same *What is the … stage for?* card (purpose, when the stage is finished, key guarantees) and ends with Back / Continue buttons.
- **Evidence chip:** the journey head shows the number of linked sources (a To-Be counts its source As-Is evidence) and opens the Evidence stage; the former linked-evidence bar is gone.
- **Linked work** (improvement plan items, decisions, risks, results) opens in a right-hand drawer.
- **History** opens a right-hand drawer with the process timeline (`GET /api/v1/processes/{id}/history`), read from the append-only `audit_events` trail: evidence, map changes, diagnosis, design, approvals, SOP versions and SOP distribution. A To-Be timeline also shows its source As-Is events, tagged *As-Is*. Details are limited to versions, revisions and the stored filename (no document bodies or recipients).
- **Toolbox** opens a drawer with RAG Search, Gap Hunter and the Privacy sandbox (tools that never change the process); the Evidence stage keeps quick launchers for each tool.
- **Teaching states:** an undocumented process shows three cards (add evidence → review the current map → improve it) and a *Start with evidence* button; a stage whose prerequisites are missing shows a notice linking to the first missing station.

Without a selected process (Discovery intake), the plain view switcher remains: **`🎙️ Evidence & current map`**, **`📐 Diagnosis`**, **`✨ Target design & SOP`**, **`⚡ Rollout`**.

*(If FastAPI is offline, `/studio` renders a clean `🔌 FastAPI Backend Unreachable` status card.)*

---

## 2. Tab 1 — `🎙️ 1. Discovery & RAG`

In **Indexed Discovery Artifacts**, link an existing document to the selected process or create an As-Is process from a candidate. Creation records the evidence link and opens the new process. Repeating the same promotion reopens that process. **Linked evidence** in Studio lists the active process's documents across tabs.

### 2.1 Ingest Card (`🎙️ Ingest Client Audio, PDF, DOCX or Interview Notes`)

| Control | Exact Behavior |
| :--- | :--- |
| **File Picker (`Upload File`)** | Accepts `.mp3`, `.wav`, `.m4a`, `.ogg`, `.pdf`, `.docx`, `.txt`, `.md`, `.eml`, `.csv` (up to 25 MB). Audio files are transcribed locally with `faster-whisper`. Selecting a file disables the manual paste textarea below. |
| **`⚡ Load Sample SME Interview (with PII)`** | Clears any attached file and populates the textarea with a realistic Spanish SME invoice interview containing personal names, DNI, email, phone, IBAN, and volume/time figures — ideal for instant testing of the 4-layer PII Firewall and As-Is extraction. |
| **Transcript / SOP Textarea** | Paste raw interview transcripts, emails, or SOP procedures directly (up to 200,000 characters). |
| **`Enrich extraction with Gemini (strictly after local PII redaction)`** checkbox | Default: `unchecked` (100% local deterministic extraction at \$0). When checked, sends **only PII-redacted text** to Gemini with a strict Pydantic schema and atomic rollback protection. Also controls whether **Gap Hunter** below uses optional Gemini enrichment. |
| **`🛡️ Ingest, Redact PII & Index RAG`** | Sends `POST /api/v1/ingestion/upload`. Locally redacts PII across 4 layers, deduplicates via SHA-256, embeds redacted chunks into PostgreSQL `pgvector` HNSW, extracts an As-Is process candidate (recording data provenance per field), and refreshes the Artifacts list. |

### 2.2 Semantic RAG Search (`🔎 Semantic pgvector RAG Search`)
- **Query Input + `Search` button:** Executes `GET /api/v1/ingestion/search?q=...&client_id=...&top_k=5`. Returns top semantic chunks with filename, exact citation (`p.2`, `[00:12-00:35]`, `L1-L25`), cosine similarity badge (`sim 0.xx`), and redacted excerpt.

### 2.3 Indexed Discovery Artifacts (`📂 Indexed Discovery Artifacts (N)`)
Displays all ingested files for the active client with:
- Source badges (`audio`, `pdf`, `docx`, `text`, `email`).
- Extraction provenance badges: **`✨ Gemini PII-Safe`** vs **`📐 Deterministic`**, optional **`⚠ Fallback ({reason})`** if Gemini failed and fell back cleanly, optional **`ℹ N estimated default(s)`** showing which baseline metrics were estimated rather than stated in text, and per-entity **`🛡️ {ENTITY}: {count} redacted`** counts.
- Scrollable preview of the redacted transcript.
- **`＋ Create As-Is Business Process from Discovery`** button: Posts the extracted process candidate (`POST /api/v1/processes` with `status: 'as_is'`, baseline metrics, `graph_nodes`, and `graph_edges`), selects the new process, and **automatically switches you to Tab 2 (`17 Methodologies & ROI`)**.

### 2.4 Discovery Gap Hunter & Contradiction Detector (Phase 1B)
- **`🔍 Run Gap Hunter`** button: Calls `POST /api/v1/ingestion/gap-hunter`.
  - **Scope:** With a process selected, Studio sends `process_id` and only the evidence linked to that process (plus, for a To-Be, its source As-Is) is compared, so volumes of unrelated processes are never contrasted. Without a selected process, the 12 most recent company documents are analyzed. Chunks reach the verifier round-robin by chunk index, so the opening of every analyzed document is included.
  - **Abstention Rule:** If the scope has 0 documents, returns `status: "insufficient_evidence"` and asks you to upload discovery files or link evidence to the process first.
  - **Contradiction Detection:** Deterministically flags `>35%` monthly volume or touch-time discrepancies across separate stakeholder interviews, plus missing operational fields marked as `default_estimate`.
  - **Strict Verbatim Quote-Match:** When Gemini enrichment is enabled, every proposed quote is verified against the actual corpus; unanchored/hallucinated quotes are automatically discarded and transparently counted (`discarded_unanchored_quotes`).
  - **Output:** Verification badge (`✨ Borrador IA Verificado (Quote-Match)` or `📐 Cálculo Determinista`), red **`⚡ Contradictions Detected`** panel, **`📋 Missing Operational Data Gaps`**, and **`🎯 Surgical Follow-Up Questions`** grouped by target stakeholder role.

### 2.5 Live 4-Layer PII Firewall Sandbox (`PiiFirewallSandbox`)
A live, auditable demonstration panel at the bottom of Tab 1 demonstrating local 4-layer PII reversible pseudonymization and `EgressGuard` structured checks for the selected SME client.

| Control | Exact Behavior |
| :--- | :--- |
| **`Dry-Run ($0 Local Proof)`** checkbox | Checked by default (`true`). Runs the complete 4-layer redaction, Fernet Vault storage, `EgressGuard` verification, and local rehydration with **0 Gemini API tokens spent**. Unchecking sends the *already-redacted* payload to Gemini to prove end-to-end cloud round-trip rehydration. |
| **`🧪 Run Live PII Firewall Proof`** | Calls `POST /api/v1/privacy/test-gemini` using the client's `pii_blocklist` + `clientName`, then refreshes the Zero-PII Audit Ledger. |
| **Pane 1 — `RAW LOCAL INPUT`** | Editable textarea pre-filled with sample PII text containing the active client's name, personal name, DNI, IBAN, email, and phone. |
| **Pane 2 — `REDACTED PAYLOAD SENT TO GEMINI`** | Displays the exact sanitized text containing `[PERSON_1]`, `[IBAN_1]`, `[TAX_ID_1]`, `[CLIENT_TERM_1]`, etc., plus **`✓ EgressGuard: PASS (0 Leaks)`** (or **`⚠ Blocked`**). |
| **Pane 3 — `LOCALLY REHYDRATED OUTPUT (FERNET VAULT)`** | Displays the locally reconstructed text using the session's Fernet-encrypted vault plus latency in ms. |
| **Footer Strip** | Lists every **`🛡️ {ENTITY}: {count}`** badge and the recorded PostgreSQL `Audit ID`. |

---

## 3. Tab 2 — `📐 2. 17 Methodologies & ROI`

### 3.1 Embedded Multi-View Process Map
In Design To-Be & SOP, the process map groups Swimlanes, compact flow and blast radius under Process flow. Blueprint, VSM and SIPOC/RACI remain analysis perspectives. The To-Be editor has its own live comparator. Systems and handoffs is available in the same design workspace. *(See Section 6 below for every control in all 7 views.)*

### 3.2 Evaluation, CFO Sensitivity & Downstream Action Toolbar

| Control | Exact Behavior |
| :--- | :--- |
| **`Rate/h:`** number input | Sets consultant/implementation hourly cost (`20`–`300`, step `5`, default `65`). Fed into ROI evaluation, Executive Storyteller, SOW Preview/Seal, and Co-Design Patch simulation. |
| **CFO Volume Scenario dropdown** | Scales monthly case volume before running deterministic math: **`📉 Conservative (0.7×)`**, **`⚖️ Base Case (1.0×)`** (default), or **`📈 Optimistic (1.25×)`**. |
| **`🔬 Run 17 Methodologies + OPI-P + ROI`** | Calls `POST /api/v1/processes/{id}/evaluate-methodologies`. Persists a `ProcessAnalysisRun`, updates `last_analysis` (including `opi_p`), and populates all KPIs, charts, and step recommendations below. |
| **`🎯 Quick Wins → Initiatives`** *(visible after evaluation)* | Links/creates the client's local Roadmap Program, filters actionable steps (`recommended_tier !== 'KEEP_MANUAL'` and `quadrant !== 'DEFER_AVOID'`), deduplicates by title, creates staggered `planned` initiatives sized by T-shirt estimate (`S` = 14d, `M` = 28d, `L` = 45d), and navigates to `/roadmap`. |
| **`🔐 Seal ROI Audit PDF →`** *(visible after evaluation)* | Compiles the deterministic OPI-P, Sigma, PFMEA, ROI, and 6-Tier table into Markdown, seals it permanently in PostgreSQL (`POST /api/v1/reports`) with canonical SHA-256, switches `/reports` to Sealed mode, and navigates to `/reports`. |
| **`📑 Draft & Review Commercial SOW →`** *(visible after evaluation)* | Calls `POST /api/v1/automation/sow/preview` (`use_n8n_workflow: true`) to prepare deterministic Python financials + optional numeric-locked WF-F1 prose, then opens the **SOW Human Review Modal** (`pending_review`) without sealing anything yet. |
| **`📚 Inspect all 17 Lean Six Sigma & Process Methodologies (17)`** (`<details>`) | Expands the complete numbered catalog of all 17 methodologies and their DMAIC/DMADV cycle tag. |

### 3.3 Diagnostic KPI Strip, Charts & 6-Tier Table
- **4 Executive KPI Cards:** `OPI-P Process Index` (`0–100` + Q1–Q4), `Annual Hard Savings (Labor + COPQ)` (plus Payback & 3-Year NPV), `Sigma Level & PFMEA Max RPN` (`σ`, DPMO, Max RPN/125), and `BPR Gate & TOC Bottleneck` (`🚨 BPR REDESIGN FIRST` vs `✓ Ready for Lean + n8n` + primary constraint name).
- **2 Interactive Recharts Bar Charts:** `OPI-P 4-Quadrant Score (0–25 pts each)` and `Annual Hard Savings vs. Build Cost by Step`.
- **`🤖 6-Tier Automation Recommendations & Impact/Effort Matrix` Table:** Step/Lane (`🔥` on TOC constraint), VA class, Recommended Tier badge, `DAS / AIS` scores, Annual Hard Savings, T-shirt Size & Payback, and Priority Quadrant (`QUICK_WIN`, `STRATEGIC_BET`, `FILL_IN`, `DEFER_AVOID`).

### 3.4 Executive Storyteller Multi-Audiencia (Phase 1B)
Generates tailored executive narratives locked to deterministic Python ROI math (`POST /api/v1/intelligence/executive-story`). Never seals SHA-256 automatically.

| Button | Target Audience & Output |
| :--- | :--- |
| **`👔 Brief CEO`** | Strategic value thesis, competitive impact, and phased transformation summary (`audience: 'ceo'`). |
| **`💰 Case CFO`** | Hard labor + COPQ savings, 3-year NPV, CAPEX/OPEX, and payback analysis (`audience: 'cfo'`). |
| **`⚙️ Playbook Equipo`** | Operational handover, bottleneck relief, and daily team workflow improvements (`audience: 'operations'`). |
| **`📋 Copy Markdown`** *(shown with output)* | Copies the verified Markdown brief to clipboard. |

**Verification Badges:** Shows **`✨ Borrador IA Verificado (Numeric Lock)`** when Gemini prose passed `apply_sow_numeric_lock`, or **`📐 Cálculo Determinista`** (plus **`⚠ LLM Drift Rejected`** if Gemini invented any unverified number, which also logs `AuditEvent(action="llm_rejected")`).

### 3.5 Commercial SOW Human Review Gate Modal (`<dialog>`)
Triggered by **`📑 Draft & Review Commercial SOW →`** so no consultant ever seals an unreviewed LLM draft:

| Control | Exact Behavior |
| :--- | :--- |
| **Verification Badge** | Indicates **`✅ Numeric Lock Verified`**, **`📐 100% Deterministic Python SOW`**, or **`⚠ LLM Rejected — Deterministic Math Only`** (listing any blocked numerical tokens). |
| **`✏️ Edit Markdown` / `👁 Preview`** | Toggles between rendered Markdown preview (`MarkdownRenderer`) and an editable 18-row `<textarea>` where you can refine commercial terms before sealing. |
| **`Cancel`** (`autoFocus`) | Closes the modal without sealing or writing to PostgreSQL. |
| **`🔐 Approve & Seal SHA-256`** | Calls `POST /api/v1/automation/sow/dispatch` with your exact `approved_markdown` (blocking any external `http(s)` Markdown image URLs), seals an append-only SHA-256 `ImmutableExecReport`, switches `/reports` to Sealed mode, and opens `/reports`. |

---

## 4. Tab 3 — `✨ 3. Process Generator & Compilers`

### 4.1 Before vs. After Optimization Diff Banner
Appears immediately after running **`⚡ Optimize Selected As-Is → To-Be`**, displaying 4 KPI comparison cards (`OPI-P Score Before → After`, `Lead Time Reduction -X%`, `Annual Hard Savings` + monthly hours unlocked, and `Eliminated NVA Waste Steps`) with a **`✕`** dismiss button.

### 4.2 Co-Designer To-Be JSON Patch Simulator (Phase 2B)
Allows you to test AI/Lean structural redesigns in memory with mathematical proof **before writing a single row to PostgreSQL**:

| Control | Exact Behavior |
| :--- | :--- |
| **`🧪 Simulate To-Be Patch (Preview)`** | Calls `POST /api/v1/processes/{id}/co-design-patch`. Simulates eliminating NVA waste, automating candidate steps, and splicing allowlisted PII/HITL controls on a deep copy; validates acyclicity with NetworkX (`✓ DAG Acyclic Verified` vs `✗ Cycle Rejected`); and computes exact `OPI-P Delta`, `Lead Time Delta (-X%)`, `Graph Patch Summary`, and `Est. Annual Savings`. **Zero database writes occur.** |
| **`✅ Apply Verified To-Be Patch (HITL)`** | Disabled unless `dag_valid === true`. Calls `POST /api/v1/processes/{id}/apply-co-design-patch`, re-validates DAG & `≥ 2` nodes server-side, persists a new `to_be_designed` Business Process linked to the source via `last_analysis.lineage.source_process_id`, logs an `AuditEvent`, selects the new To-Be process, and clears the simulation preview. |

### 4.3 Design New To-Be Process Form & Quick Optimizer
- **Form Fields:** `Business Objective / Process Goal *` (min 8 chars), `Department` (default `Operations`), `Methodology` (`Lean Six Sigma (DMAIC/DMADV)`, `BPMN 2.0 Swimlanes`, `SIPOC`, `BPR Clean-Sheet Redesign`), `Monthly Volume` (default `250`), plus 3 checkboxes (default checked): **`Mandatory PII Firewall`**, **`Human-in-the-Loop Gate`**, **`Use Gemini (if key set)`**.
- **`✨ Generate New To-Be Process`:** Calls `POST /api/v1/processes/generate`, creates a new RAG-grounded To-Be process, and activates it.
- **`⚡ Optimize Selected As-Is → To-Be`:** Calls `POST /api/v1/processes/{id}/optimize` on the currently selected process, creates an optimized To-Be sibling with lineage, activates it, and opens the Before vs. After Diff banner.

### 4.3b To-Be Workbench (HITL editing with the original As-Is always visible)
Shown above the process map when the selected process has status `to_be_designed` (`ToBeWorkbench` + `ToBeEditor`). On an As-Is with a derived To-Be, an **`Edit linked To-Be →`** button jumps to it.
- **Views:** `Side-by-side` (read-only As-Is diff on the left, editor on the right; stacks on narrow screens), `Diff` (full-width comparison with the unsaved draft previewed live), `Editor only` (keeps a compact read-only As-Is step strip). The As-Is is never edited here.
- **Editor:** per step name, lean action (6 tiers or `Engine decides`), lane, system, touch/wait minutes, move up/down (swaps flow position), insert after, delete (confirm; predecessors are re-stitched to successors); connections panel; inline validation (duplicates, dangling/self/duplicate connections, cycles); warning when an `AUTOMATE_AI_AGENT` step has no downstream `HUMAN_IN_THE_LOOP` step.
- **Save revision:** requires a change note (3–500 chars) and confirmation; calls `PUT /api/v1/processes/{id}/graph` with `expected_revision`. The backend re-validates (`422 {errors:[{code,node_id?,edge?}]}`), rejects stale revisions and non-To-Be processes (`409`, the UI offers **Reload latest**), recomputes the NetworkX analysis, keeps lineage, bumps `graph_revision`, and appends a `to_be_graph_revised` audit event holding the previous graph. `PATCH /processes/{id}` no longer accepts `graph_nodes/graph_edges` for To-Be processes.
- **Revision history:** `GET /api/v1/processes/{id}/graph-revisions`; **Restore** loads an earlier graph into the draft, which is saved as a new revision (history is append-only).
- **Re-run analysis:** runs `evaluate-methodologies` and `POST /api/v1/processes/{id}/baseline-comparison` (read-only, deterministic: OPI-P, lead/touch/wait, handoffs, labour cost and COPQ per side; hard savings, 3Y NPV via `compute_npv_3yr`, payback). Implementation cost basis is the ROI engine's As-Is build estimate (`implementation_cost_basis`). A step `lean_action` overrides the inferred ROI tier with rationale `Human override (HITL)`.

### 4.4 Deterministic Target Compilers
All 6 buttons operate on the active process and display their output inside a scope-guarded `<pre>` preview panel (preventing stale outputs after switching client/process):

| Button | Exact Behavior |
| :--- | :--- |
| **`Compile Nexus DTOs`** | Previews the compiler output for the current graph revision. |
| **`Publish selection`** | Choose systems and proposed handoffs, PFMEA risks and mitigations, or an `rN` gate. Studio opens the result in the current revision. Record material decisions separately from **Linked work, decisions and results**. |
| **`📊 Export Mermaid`** | Calls `GET /api/v1/processes/{id}/export/bpmn?format=mermaid` to render a Mermaid swimlane flowchart. |
| **`📐 Export BPMN 2.0 XML`** | Calls `GET /api/v1/processes/{id}/export/bpmn?format=xml` to render standards-compliant BPMN 2.0 XML with `laneSet`, events, gateways, and 2D coordinates. |
| **`🔌 Compile n8n Draft JSON`** | Calls `POST /api/v1/processes/{id}/export/n8n` (`deploy_to_local_n8n: false`) using strictly allowlisted n8n nodes (`active: false`). Unlocks **`⬇ Download JSON`** (`nexus-draft-{id}.json`). |
| **`🚀 Deploy to Local n8n`** | Calls `POST /api/v1/processes/{id}/export/n8n` (`deploy_to_local_n8n: true`, forwarding your session `X-N8N-API-Key`). **Blocked with HTTP 409** if any mandatory PostgreSQL Release Gate for that process/client is `NO_GO`. Always deploys with `active: false`. |
| **`🧪 Test-Fire Draft Webhook`** | Calls `POST /api/v1/processes/{id}/test-n8n-webhook` to send a synthetic SME test payload to the compiled n8n webhook, records a `TelemetryEvent`, and refreshes Circuit Breakers. |

---

## 5. Tab 4 — `⚡ 4. Local n8n & 7 Circuit Breakers`

### 5.1 Live Governance — 7 Circuit Breakers
Polls `GET /api/v1/automation/circuit-breakers` every 20 seconds and displays `Overall status`, `Telemetry events (24h)`, and 7 individual cards (`● TRIPPED`, `◌ UNMEASURED`, or `✓ CLEAR`).

| Button | Exact Behavior |
| :--- | :--- |
| **`📡 Send Heartbeat (Clear Blind Flight)`** | Calls `POST /api/v1/automation/webhooks/telemetry` (`event_type: 'heartbeat'`, `status: 'ok'`), clearing **CB-4 Blind Flight** and refreshing breaker cards. |
| **`🚨 Test War-Room Dispatch (WF-C1)`** | Calls `POST /api/v1/automation/war-room/dispatch` (`severity: 'warning'`, `channel: 'telegram'`, `n8n_webhook_path: 'webhook/nexus-war-room'`) with HMAC-SHA256 signature to test local War-Room alerting. |

### 5.2 Connected Local n8n Workflows (`http://localhost:5679`)

| Control | Exact Behavior |
| :--- | :--- |
| **`🏭 Trigger WF-E1 Factory`** | Calls `POST /api/v1/automation/factory/trigger` for the active process, triggering the local n8n Process Factory Loop to compile and upsert a draft (`active: false`). |
| **`🔑 Paste Local n8n API Key...`** (password input) | Stores your local n8n Public API key in `sessionStorage['nexus_n8n_api_key']` (shared automatically with Tab 3 deploys, WF-E1 Factory, Catalog Deploy, and Global Copilot). |
| **`↗ Open Local n8n (:5679)`** | Opens your local n8n UI in a new browser tab. |
| **`⬇ Download JSON`** *(per workflow card)* | Downloads the importable workflow file (`WF-A1`–`WF-G1`) from `/api/v1/automation/workflows/{key}`. |
| **`🚀 Deploy via API`** *(per workflow card, Admin RBAC)* | Performs paginated idempotent upsert (`POST /api/v1/automation/workflows/{key}/deploy`) into your local n8n instance with `active: false`. |

### 5.3 Zero-PII LLM Egress Audit Ledger (`RGPD / CB-5 Proof`)
Displays the latest 15 rows from `GET /api/v1/privacy/audit-logs` (`Operation`, `Model / Mode`, `Status`, `PII Shielded`, `SHA-256 Digest`, `Latency`). Click **`🔄 Refresh`** to reload live entries.

---

## 6. The 7 Interactive Process Map Views (`ProcessFlowCanvas`)

Inside Process Studio Tabs 2 & 3, the accessible tab bar (`role="tablist"`, supporting **Click**, `ArrowLeft`, `ArrowRight`, `Home`, and `End` keyboard navigation) switches seamlessly across **7 distinct analytical perspectives** of the exact same process graph:

### View 1 — `🏊 Swimlanes (H/V + BPMN)` (`SwimlaneCanvas`)
Groups every process step into visual lanes by actor/subject/department (`role_lane`), showing handoffs, rework loops, bottlenecks, and optional BPMN notation.

| Toolbar Control | Default | Exact Behavior |
| :--- | :---: | :--- |
| **`↔ Horizontal` / `↕ Vertical`** | Horizontal | Transposes the entire 2D swimlane layout between horizontal rows (left-to-right flow) and vertical columns (top-to-bottom flow). |
| **`◇ BPMN 2.0`** | Off | Injects BPMN 2.0 `▶` Start Event, double-ring `■` End Event, and diamond `×` XOR Gateways after any branching node (`out_degree > 1`). |
| **`⇄ Handoffs`** | On | Highlights cross-lane handoff edges in amber with `⇄ Handoff` pills (rework cycles display dashed red `↩ Rework`; conditional branches display `decision_condition`). |
| **`⚡ Critical Path`** | On | Highlights NetworkX longest-path critical steps and edges in animated cyan. |
| **`🏷 VA / Tiers`** | On | Shows/hides `VA`/`BNVA`/`NVA` badges, 6-tier border colors, and tier footers on every step card. |
| **`⛶ Expand`** | Inline | Opens a native fullscreen `<dialog>` (`🏊 {title} — Interactive Swimlane Explorer`) with all toolbar toggles and a **`✕ Close`** button (`autoFocus`). |
| **ReactFlow Controls & MiniMap** | Always on | Built-in Zoom In (`+`), Zoom Out (`-`), Fit View, and MiniMap overview. |
| **Click Step Card → Step Inspector** | Toggle | Clicking any step opens the right-hand **Step Inspector** showing Touch/Wait times, VA class, incoming/outgoing handoffs, 6-Tier automation rationale/savings/payback, and Blast Radius %. Click the same step, the canvas background, or **`✕`** to close. |

### View 2 — `🗺️ Flow Graph (LR)`
Compact Dagre left-to-right directed graph showing step types, VA pills, touch/wait durations, `🔥 TOC` flags, dashed borders on `ELIMINATE` waste steps, and animated edges for To-Be/automated flows, with Zoom/Fit controls.

### View 3 — `💥 Blast Radius & SPOF`
Uses `SwimlaneCanvas` in interactive **Blast Radius** mode (`enableBlastClick`):
- **Click any step** to highlight that step in amber and light up every downstream impacted step and edge in dashed red (using backend `blast_radius_by_node` or live BFS fallback), while dimming unaffected nodes. Click the same step again to reset.

### View 4 — `🎭 Service Blueprint` (`ServiceBlueprintView`)
Read-only 4-band customer experience & operational architecture view:
1. **Band 1:** `1. Customer Actions & External Triggers` → divider `─── Line of Interaction ───`
2. **Band 2:** `2. Frontstage (Customer-Visible Actions)` → cyan dashed divider **`═══ LINE OF VISIBILITY (LoV) ═══`** with explicit `👁 LoV: {source} → {target}` crossing badges
3. **Band 3:** `3. Backstage (Internal Operations)` → divider `─── Line of Internal Interaction ───`
4. **Band 4:** `4. Support Systems, Data & Zero-PII Vault`
- Header badges report **`👁 LoV Crossings`** and **`⚠ Fail / Wait Points`** (steps with PFMEA `RPN ≥ 40` or `wait ≥ 30m`, highlighted in red/amber on cards).

### View 5 — `📊 VSM + Yamazumi` (`VsmYamazumiView`)
Combines Lean Value Stream Mapping with operator workload balancing:
- **KPI Header:** `Touch`, `Wait`, `Lead Time`, `PCE %`, plus `Rolled %C&A` and Little's Law `WIP` when evaluated.
- **VSM Strip & SVG Lead Time Timeline Ladder:** Horizontally scrollable step cards (`C/T`, `Wait`, VA class, `🔥 TOC`, `⚡Auto`) separated by amber inventory wait triangles (`△ ⏳Nm`), aligned above a synchronized SVG sawtooth ladder (high amber plateaus = Wait, low green troughs = Touch `C/T`).
- **Yamazumi Stacked Bar Chart:** Interactive Recharts chart breaking each step into `Value-Add (VA)` (green), `Business NVA` (amber), and `Waste (NVA)` (red) against a dashed red **`Takt Time`** reference line.

### View 6 — `🔀 As-Is vs To-Be` (`AsIsToBeCompareView`)
Side-by-side deterministic diff comparator (requires ≥ 2 processes for the client):
- **Auto-Pairing:** Automatically pairs an As-Is baseline with its To-Be child using the durable `source_process_id` column (migration `0010`), falling back to `last_analysis.lineage.source_process_id`. Matched steps (by id, then `source_step_id`) with edited fields show a `✎ CHANGED: <fields>` badge; a touch/wait/annual-labour-cost delta strip sits under the header.
- **`Baseline (As-Is)` & `Target (To-Be)` Dropdowns:** Manually switch either side to compare any two processes.
- **Delta Badges:** `⏱ Lead Time (before → after, -X%)`, `⇄ Handoffs`, `🗑 Eliminated`, `⚡ Optimized`, `🆕 New Controls`.
- **Split-Screen Diff:** Left side strikes through removed steps in dashed red (**`🗑 ELIMINATED (NVA)`**); right side highlights faster/automated steps in green (**`⚡ OPTIMIZED -X%`**) and added governance/PII/HITL gates in cyan (**`🆕 NEW CONTROL`**).

### View 7 — `🧩 SIPOC & RACI` (`SipocRaciView`)
100% deterministic boundary & accountability view:
- **5-Column SIPOC Grid:** `S — Suppliers`, `I — Inputs`, `P — Process Steps`, `O — Outputs`, `C — Customers`, plus amber **`⚠ SIPOC Boundary Warnings`** if the process has unsegmented lanes.
- **Monthly Workload Heatmap:** Per-swimlane horizontal load bars scaled to monthly volume (`h/mo` and step count, colored green/amber/red by relative saturation).
- **RACI Responsibility Matrix Table:** Maps every process step across every swimlane with deterministic **`R/A`** (Responsible + Accountable), **`R`** (Responsible), **`C`** (Consulted upstream), **`I`** (Informed downstream), or **`—`**.

---

[Next: Chapter 03 — The 9 Governance, Delivery, Reporting & Settings Modules →](03-governance-modules-step-by-step.md)
