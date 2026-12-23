# Chapter 03 — The 9 Governance, Delivery, Reporting & Settings Modules

[← Chapter 02: Process Studio & 7 Map Views](02-process-studio-and-7-map-views.md) | [Master Index](../DOCUMENTATION.md) | [Next: Chapter 04 — Under the Hood: Privacy, Math, Agents, n8n & API →](04-privacy-ai-guardrails-math-and-n8n.md)

This chapter documents every view, tab, form, modal, and button across the **9 governance & delivery modules** plus **Settings (`/settings`)**.

---

**Program follow-up.** Open the follow-up link in Improvement Plan or use the existing sections in the sidebar. Risks, Release Gates, Metrics and Communication share program selection. A link from Studio can carry the process and saved revision. Clear the process scope to review the full program.

## 1. Multi-Team Roadmaps & Planning (`/roadmap`)

**Purpose:** Synchronize programs, teams, initiatives, cross-team dependencies, Gantt timelines, What-If schedule simulations, and closed-loop conflict resolution (`src/ui/roadmap/RoadmapPage.tsx`).

### 1.1 Toolbar Controls

| Control | Visibility | Exact Behavior |
| :--- | :--- | :--- |
| **Program Selector (`<select>`)** | Always | Switches the active program; automatically exits Scenario Mode and clears pending What-If adjustments and Conflict Solver plans. |
| **`🔮 What-If`** | Standard mode | Activates non-destructive **Scenario Mode** (`⚡ Scenario Mode (changes not saved)`), revealing inline start/end date pickers on every Gantt row. |
| **`🔗 Dependency`** | Standard mode | Opens the **Add Dependency** modal (`Source`, `Target`, `Type`: `blocks` or `informs`, `Notes`). |
| **`👥 Add Team`** | Standard mode | Opens the **Add Team** modal (`Team Name *`, `Technical Area`, `Capacity Notes`). |
| **`✅ Apply What-If (N)`** | Scenario mode | Disabled until at least 1 adjustment exists. Atomically validates every adjusted date range via `validateDateRange`, commits all changes via `InitiativeService.update`, exits Scenario Mode, and refreshes. |
| **`✕ Exit Scenario Mode`** | Scenario mode | Discards all unsaved What-If date shifts and returns to Standard mode. |
| **`＋ New Program`** | Always | Opens the **Create New Program** modal (`Program Name *`, `Description *`, `Start Date *`, `End Date *`). |

### 1.2 Program Detail Card, Conflict Panel & Closed-Loop Conflict Solver (Phase 2B)
- **Program Card Header Actions:**
  - **`✏️ Edit`**: Opens `ProgramForm` pre-filled with the active program.
  - **`🗑️ Delete`**: Opens a destructive confirmation `<dialog>`. Confirming cascade-deletes the program and all nested dependencies, initiatives, teams, risks, architecture nodes/edges, ADRs, and releases so zero orphans remain.
- **`ConflictPanel` (visible when `conflicts.length > 0`):** Lists blocking dependency violations (`Blocking`), program boundary overruns (`Boundary`), and squad capacity collisions (`Team Overlap`).
- **Closed-Loop Roadmap Conflict Solver Card (Phase 2B):**
  - **`📐 Generate Verified Plans`**: Runs up to 3 deterministic strategies (`1. Resolve Dependency Blockers`, `2. Stagger Overlapping Team Workload`, `3. Full De-Conflict & Boundary Fit`) and validates **every** candidate through `runScenario()` + `detectConflicts()`. Any plan that does not mathematically reduce conflicts is strictly discarded.
  - **Per Verified Plan Actions:**
    - **`👁 Preview in What-If`**: Loads the plan's shifts into Scenario Mode so you can inspect the Gantt impact without saving.
    - **`✅ Apply Verified Schedule (HITL)`**: Atomically validates and persists the verified date shifts to `InitiativeService`, clears the solver, and refreshes.

### 1.3 Teams Panel, Gantt Chart & Dependencies Table
- **Teams Panel (`👥 Teams (N) ▾`):** Click header to collapse/expand. Row buttons: **`✏️`** (Edit team) and **`🗑️`** (Delete team with `ConfirmDialog`, warning if initiatives are assigned).
- **Gantt Chart (`📊 Program Timeline`):**
  - Filters: **`All Teams`** dropdown and **`All Statuses`** (`Planned`, `In Progress`, `Blocked`, `Completed`) dropdown.
  - Bars encode status, high criticality border, and red diagonal conflict hatch. In Scenario Mode, inline `<input type="date">` fields adjust start/end dates live in memory.
- **Dependencies Table (`🔗 Dependencies`):** Displays `Source`, `Target`, `Type` (`blocks`/`informs`), and `Notes`. Row button **`Delete`** (hidden in Scenario Mode) removes the dependency immediately.

---

## 2. Initiatives Command (`/initiatives`)

**Purpose:** Manage engineering and automation deliverables with **SOP 02 state-machine enforcement** and mandatory delivery validation evidence (`src/ui/initiatives/InitiativesPage.tsx`).

### 2.1 Toolbar & Initiative Modal
- **`Program` Selector:** Switches the active program.
- **`🎯 + New Initiative`** (and empty-state **`+ Create Initiative`**): Opens `InitiativeForm` (`Title *`, `Description`, `Assign to Team *`, `Start Date *`, `End Date *`, `Status`, `Criticality`). Selecting `completed` inside the form unlocks a mandatory **`Delivery Validation URL (SOP 02 Required) *`** (`https://...`) field.

### 2.2 Initiative Cards & Expanded SOP 02 Controls
Click **`▼ Discussion (N)`** / **`▲ Collapse`** on any card to reveal:
1. **SOP 02 Status Override & Validation Gate:**
   - **Validation URL Input (`type="url"`):** Required (`https://...` PR, UAT sign-off, or n8n run link) before transitioning an initiative to `COMPLETED`.
   - **Status Dropdown (`PLANNED`, `IN PROGRESS`, `COMPLETED`, `BLOCKED`):** Enforces sequential `blocks` predecessors (cannot complete if a blocking predecessor is unfinished) and valid state transitions. Completing with a valid URL automatically appends a `✅ Delivery Validation Evidence: {url}` audit comment.
2. **Discussion Thread:** Textarea (`Enter` posts, `Shift+Enter` adds newline) + **`Post`** button.
3. **Card Actions:** **`✏️ Edit`** (opens `InitiativeForm`) and **`🗑️ Delete`** (destructive `ConfirmDialog` that deletes the initiative and all attached dependencies).

---

## 3. Architecture Map (`/architecture`)

Open the **Program systems map** from Improvement Plan. Studio holds the process-level system assignment. The connections table lists published handoffs with origin, manual and rework markers. A proposed handoff is excluded from technical impact until confirmed. Manual handoffs remain visible in the connections table.

**Purpose:** Interactive system dependency mapping, team swimlane topology, SPOF detection, and deterministic Blast Radius analysis (`src/ui/architecture/ArchitecturePage.tsx`).

### 3.1 Toolbar & Inline Forms
- **`Program:` Selector:** Switches active program and clears selections.
- **3 Primary Tabs:** **`🗺️ Graph`** (default), **`🔗 Edges`**, **`📜 Changes`**.
- **`🔗 Add Edge`** *(disabled when `< 2` nodes)*: Toggles the inline **New Dependency Connection** form (`Source *`, `Connection Type`: `sync_call` / `async_event` / `data_flow` / `depends_on`, `Target *`, `Description`; buttons **`Cancel`**, **`Create Connection`**).
- **`🧩 ＋ Add Node`**: Toggles the inline **New Architecture Component** form (`Name *`, `Type`: `service` / `library` / `database` / `queue` / `external` / `frontend`, `Owner Team`, `Tags`, `Description`; buttons **`Cancel`**, **`Create Node`**).
- **4 KPI Cards:** `🧩 Nodes`, `🔗 Edges`, `📜 Changes`, `💥 Impacted`.

### 3.2 Tab 1: `🗺️ Graph` (3 Map Views + Node Inspector)
- **View Mode Tablist:**
  1. **`🗺️ Topología (LR/TB)`** (default): Dagre-layouted React Flow graph with draggable nodes, `<Controls>`, `<MiniMap>`, and edge legend.
  2. **`🏊 Swimlanes por Equipo`**: Embeds `<SwimlaneCanvas>` grouping components by `owner_team_id` (falling back to `lane:*` tags or `External / Shared`), complete with Horizontal/Vertical toggle, BPMN overlay, Handoffs, Critical Path, VA/Tiers, and **`⛶ Expand`** fullscreen `<dialog>`.
  3. **`💥 SPOF / Blast Radius`**: Flags Single Points of Failure (`node.critical` or `inDegree ≥ 2 && outDegree ≥ 2`) with `💥`. Clicking any node both selects it and toggles live downstream Blast Radius highlighting.
- **Flow Direction Toggle** *(Topology & SPOF views)*: **`↔️ Left → Right`** ↔ **`↕️ Top → Bottom`**.
- **`Blast Radius:` Dropdown:** Pick any node (or `None (Default)`) to highlight the source node (amber), all downstream impacted nodes (red dashed), and blast edges while dimming unaffected elements.
- **Right-Hand Node Inspector** *(opens when clicking any node)*:
  - **`✕`** closes inspector.
  - **`🏊 Owner Team / Swimlane` Dropdown:** Reassigns the node's owning squad immediately via `ArchNodeService.update` (live-updates the Swimlanes view).
  - **Dependencies List:** Outgoing (`➡️`) and incoming (`⬅️`) edges, each with **`✕`** to remove that connection immediately.
  - **`Delete Component`:** Opens destructive `ConfirmDialog`; confirming deletes all connected edges and the component.

### 3.3 Tab 2 (`🔗 Edges`) & Tab 3 (`📜 Changes`)
- **`🔗 Edges`:** Table of all edges with row delete button **`🗑️`**.
- **`📜 Changes`:** Reverse-chronological read-only architectural change audit feed.

---

## 4. Risk Intelligence Center (`/risks`)

**Purpose:** Quantitative PFMEA risk scoring (`RPN = Probability × Impact × Detectability`), 5×5 heatmap visualization, mitigation timelines, and stack-specific PFMEA recommendations (`src/ui/risks/RisksPage.tsx`).

### 4.1 Toolbar & Phase 2B PFMEA Stack Advisor
- **`Program:` Selector** + **2-Row KPI Badges** (`Total Risks`, `Identified`, `Mitigating`, `Accepted`, `Resolved`, `Critical` / `Tactics`, `Planned`, `In Progress`, `Completed`).
- **`🛡️ PFMEA Stack Advisor`:** Calls `POST /api/v1/intelligence/pfmea-advisor` using keywords from the active program and deduplicating against existing risk titles (with an automatic deterministic local SME catalog fallback when offline). **RPN (`P × I × D`) is always calculated deterministically in Python/code.**
  - Inside the suggestions drawer (badge `✨ Borrador IA Verificado (RPN Determinista)` or `📐 Catálogo Determinista`, close button **`✕ Close`**), each card provides a 1-click HITL button **`＋ Add Risk + Mitigations (HITL)`** that creates the risk and all its 30-day Poka-Yoke mitigation tactics.
- **`⚠️ ＋ Scout New Risk` / `✕ Cancel`:** Toggles the inline **New Risk Scout Report** form (`Risk Title *`, `Category`, `Description`, `Probability` 1–5, `Impact` 1–5, `Detectability` 1–5, `Owner`; buttons **`Cancel`**, **`File Report`**).

### 4.2 5×5 PFMEA Heatmap & Risk Cards
- **`🔥 5×5 PFMEA Risk Matrix (Probability × Impact)`:** 25 clickable cells (`P=5..1 × I=1..5`). Clicking any populated cell jumps directly to and expands the highest-RPN risk in that cell.
- **Risk Cards (sorted descending by RPN):**
  - Click **`View Full Report ▼`** / **`Close Report ▲`** to expand.
  - **Inline P/I/D Editing (when expanded):** `Probability`, `Impact`, and `Detectability` become live `1`–`5` `<select>` dropdowns that immediately recalculate RPN on change.
  - **`Override Status` Dropdown:** `IDENTIFIED`, `MITIGATING`, `ACCEPTED`, `RESOLVED`.
  - **Mitigation Tactics Timeline:** Each tactic has an inline status dropdown (`planned`, `in_progress`, `completed`, `abandoned`).
  - **`+ Assign New Tactic` Form:** `Tactic title`, `Details`, `Assignee`, `Due date`, and **`Deploy Tactic into Timeline`** (automatically shifts parent risk status to `mitigating`).

---

## 5. Architecture Decision Records (`/adr`)

Open **Decisions** in Improvement Plan, or record a decision from the linked-work panel in Studio. The program queue and Command Center use the same records. The review fields capture an owner, an alternative, evidence and an optional previous decision. A linked decision is separate from graph approval, report signature and release clearance.

**Purpose:** Versioned architectural decision governance with deterministic architecture impact analysis and an AI Devil's Advocate stress-tester (`src/ui/adr/ADRPage.tsx`).

### 5.1 Toolbar & Create ADR Form
- **`Program` Selector** + **`📝 New ADR` / `Cancel`** button.
- **Inline Create Form:** `Title *`, `Tags (comma-separated)`, `Context`, `Decision`, `Consequences`; buttons **`Cancel`**, **`Create ADR`** (starts at `draft`, `v1`).

### 5.2 Master-Detail Workspace & Phase 1B ADR Devil's Advocate
- **Left Column (`Records Log`):** Click any ADR to inspect it.
- **Right Column (Selected ADR):**
  - **`Status Cycle` Dropdown:** `Draft`, `Proposed`, `Accepted`, `Rejected`, `Deprecated`, `Superseded`. Changing status increments the ADR `version` automatically.
  - **`📐 Deterministic Architecture Impact` Card:** Live deterministic summary matching ADR tags to program architecture nodes, critical components, and open PFMEA risks.
  - **`😈 Run ADR Devil's Advocate (Verified AI)` Button:** Calls `POST /api/v1/intelligence/adr-critic` with the ADR plus real program nodes, risks, and peer ADRs (graceful local Pre-Mortem fallback offline). **Strict ID Grounding** strips any hallucinated `node_id`/`risk_id`/`adr_id` and displays a **`🛡 N invalid ID(s) stripped`** badge if anything was removed.
    - Displays Verdict Summary, **`🔥 Pre-Mortem Scenarios`**, **`⚖️ Alternatives & Blind Spots`**, and **`Grounded Nodes`**.
    - **`💬 Append Critique to Discussion (HITL)`:** Explicitly logs the critique into the ADR's discussion thread.
  - **Read-Only Sections:** `01 / Context`, `02 / Decision`, `03 / Consequences`.
  - **Collaborative Discussion:** Textarea (`Enter` posts, `Shift+Enter` newline) + **`Post Comment`** button.

---

## 6. Release Readiness Pipeline (`/releases`)

**Purpose:** Automated Go/No-Go readiness gates with hard SOP 02 launch protection, server-side PostgreSQL sync, and a read-only telemetry auditor (`src/ui/releases/ReleasesPage.tsx`).

### 6.1 Gate Selector, Optional Board & Release Form
- **`Program` Selector** at top right.
- **5 Kanban Columns:** `📋 planning`, `⏳ in progress`, `🚀 ready`, `🎉 released`, `🛑 cancelled`. Click any card to inspect it. Mandatory gates show a red `★`.
- **`＋ New Release`** *(in `planning` column)* & **`✏️ Config`** *(on selected release)*: Opens the Create/Edit Release form (`Release Name *`, `Version Target *`, `Expected Date *`, `Description / Goals`, checkbox **`Mandatory Pipeline`**; buttons **`Discard`**, **`Create` / `Save Changes`**, and in edit mode **`🗑️ Delete Release`** with destructive `ConfirmDialog`).

### 6.2 Go/No-Go Engine, SOP 02 Block & Phase 2B Pre-Release Evidence Auditor
- **`Status Cycle Override` Dropdown:** Attempts to change release stage. **Hard SOP 02 Gate (NEX-27):** Promoting to `released` is strictly blocked with an error toast if 0 criteria exist or if the verdict is `NO_GO`. Permitted status changes sync asynchronously to PostgreSQL (`/api/v1/releases`) so FastAPI also enforces `HTTP 409` against n8n deployments on `NO_GO` gates.
- **Go/No-Go Gauge:** Displays `🚀 GO`, `🛑 NO GO`, or `⚠️ CONDITIONAL`, pass rate %, progress bar, and deterministic explanation.
- **Phase 2B Read-Only Pre-Release Evidence Auditor Card (`🔒 Read-Only Auditor — Cannot Auto-Approve`):**
  - **`🔍 Audit Release Evidence`**: Calls `POST /api/v1/intelligence/pre-release-audit` (deterministic offline fallback if backend is unreachable). Queries real PostgreSQL 7-day **Zero-PII EgressGuard** logs, **7 Circuit Breakers**, and **Live n8n Heartbeat**, rendering pass/fail/warn evidence cards and a remediation summary. Strictly read-only (`can_auto_approve: false`).
- **Gate Requirements Checklist:**
  - **`＋ Add Requirement`**: Inline form (`Title *`, `Category`: `testing` / `security` / `performance` / `documentation` / `approval` / `infrastructure`, `Evidence / Success Definition`, checkbox **`Strict Requirement (No-Go if failed)`**; buttons **`Discard`**, **`Save Form`**).
  - **Per-Criterion Evaluation Buttons:** **`PASS`**, **`FAIL`**, **`PARTIAL`** immediately recalculate the Go/No-Go verdict and sync to PostgreSQL. *(Locked once a release reaches `released` for SOP 02/04 immutability.)*
  - **`Edit Config`** link: Opens inline edit form with **`🗑️ Remove`** (`ConfirmDialog`), **`Cancel`**, and **`Update`**.

---

## 7. Process Impact & Program Metrics (`/metrics`)

**Purpose:** Deterministic CTQ metric tracking, immutable telemetry records, threshold rules, and trend detection (`src/ui/metrics/MetricsPage.tsx`).

- **Toolbar:** `Program:` dropdown + 4 tabs:
  1. **`📊 Dashboard`**: 4 KPI cards (`Healthy`, `Warning`, `Critical`, `Definitions`), **Metric Telemetry Time-Series** selector + Recharts `<AreaChart>` (latest 14 points), deterministic **`🏥 Health Status`** list, and **`📈 Performance Trends`** (`IMPROVING`/`STABLE`/`DEGRADING`).
  2. **`📋 Definitions`**: **`＋ Add Definition`** form (`Name *`, `Category`: `delivery`/`quality`/`flow`/`stability`, `Unit`: `count`/`percentage`/`duration`, `Aggregation`: `sum`/`average`/`latest`, `Description`; **`Create Definition`**) + definitions table.
  3. **`📝 Records`**: **`＋ Record Value`** form (`Metric *`, `Value *`; **`Save Record`**) creating immutable records + records table.
  4. **`📏 Rules`**: **`＋ Add Rule`** form (`Metric *`, `Type`: `min`/`max`/`range`, `Threshold *`, `Max (range only)`, `Severity`: `info`/`warning`/`critical`, `Description *`; **`Create Rule`**) + rules table.

---

## 8. Program Communication (`/communication`)

**Purpose:** Template-driven, audience-segmented executive and technical communications with delivery tracking (`src/ui/communication/CommunicationPage.tsx`).

- **Toolbar:** `Program:` dropdown + 3 tabs:
  1. **`📨 Events`**: **`＋ Generate`** *(requires ≥ 1 template and ≥ 1 stakeholder group)* opens inline form (`Template *`, `Audience *`; **`Generate Draft`**) injecting live OPI-T score, program status, date, and circuit-breaker context. Each draft card provides **`Send Now 🚀`** to mark it `SENT` with timestamp.
  2. **`📄 Templates`**: **`＋ New Template`** form (`Name *`, `Type`, `Audience`, `Subject Template`, `Body Template`; **`Create Template`**).
  3. **`👥 Stakeholders`**: **`＋ New Group`** form (`Name *`, `Audience Type`, `Members (comma-separated emails)`; **`Create Group`**).

---

The milestone composer uses evidence from the selected program and revision. A release must have a matching server gate marked released with GO or CONDITIONAL. A conditional release retains that label. Messages are drafts until a user records that they sent them externally.

## 9. Executive Reporting (`/reports`)

**Purpose:** Dual-mode reporting combining **PostgreSQL SHA-256 forensic sealing & WeasyPrint PDFs** with local draft generation (`src/ui/reports/ReportsPage.tsx`, `SealedReportsPanel.tsx`).

**Top-Level Mode Switcher:**

### 9.1 Mode A — `🔐 Sealed SHA-256 PDF (PostgreSQL)` (Default)
- **`🔐 ＋ Seal New Report`:** Opens the append-only sealing form (`SME Client *`, `Report Type`: `Program Status` / `Process & Lean Audit` / `Automation ROI Summary` / `Release Readiness`, `Report Title *`, `Executive Markdown Content *`). Clicking **`🔐 Seal Permanently`** posts to `POST /api/v1/reports` and computes a canonical SHA-256 digest protected by PostgreSQL `BEFORE UPDATE OR DELETE` triggers.
- **Forensic Report Preview Actions:**
  - **`🛡️ Verify SHA-256`**: Calls `GET /api/v1/reports/{id}/verify` to recompute the canonical digest and verify constant-time integrity (`✅ 0 Tampering Detected` vs `🚨 DATA TAMPERING DETECTED`).
  - **`⚖️ Amend (SOP 04)`**: Opens the **Compensation Record** form (`Mandatory Adjustment Reason *`, optional `New Title`, `Updated Markdown Content *`; **`Seal Compensation Record`**). Creates a new append-only record linked to the original via `previous_report_id` without altering historical truth.
  - **`📄 Export PDF`**: Calls `GET /api/v1/reports/{id}/pdf` (zero-egress WeasyPrint A4 renderer stamped with the SHA-256 digest) and downloads the PDF.

### 9.2 Mode B — `📝 Local Drafts & Templates`
- **`📑 Generated Reports` Tab:** Click **`＋ Generate Report`** to pick a template and output format (`markdown` or `html`), automatically interpolating live program initiatives, PFMEA risks, releases, OPI-T score, and CTQ health evaluations. Preview rendered output and click **`⬇ Download`** to save as `.md` or `.html`.
- **`📋 Report Templates` Tab:** Click **`＋ New Template`** to build multi-section templates using **`＋ Add Section`** and per-section **`✕`** remove controls.

---

## 10. System Settings & Audit Trail (`/settings`)

**Purpose:** Profile inspection, admin Air-Gap privacy toggle, admin team account provisioning, workspace backups, safe demo reset, and live SOP 04 PostgreSQL audit viewing (`src/ui/shared/pages/SettingsPage.tsx`).

| Card | Controls & Exact Behavior |
| :--- | :--- |
| **`👤 Profile`** | Read-only display of your name, email, and RBAC role badge. |
| **`🔒 Privacy & Air-Gap Mode (Admin)`** | Calls `GET/PUT /api/v1/privacy/mode` (`admin`-only) to toggle between `hybrid_pii_redacted` and `local_only` (**100% Local Air-Gap kill-switch**, blocking all outbound Gemini calls with HTTP `403` and reflected in the top header badge). *Note:* Currently stored in backend memory and resets to `.env` `PRIVACY_MODE` on backend restart. |
| **`👥 Team Accounts (Admin)`** | Allows `admin` accounts to provision additional `consultant` / `viewer` accounts via `POST /api/v1/auth/register`. |
| **`🎨 Appearance`** | Shows active **`🌙 Dark`** theme (`☀️ Light` and `Compact Mode` marked coming soon). |
| **`🔔 Notifications`** | **`Email Notifications`** and **`Conflict Alerts`** toggle switches persisted to `localStorage`. |
| **`💾 Data & Privacy`** | **`📥 Export`**: Downloads full browser `localStorage` backup as `nexus-command-export-YYYY-MM-DD.json` (includes all 7 workspace modules and `nexus-cmd:immutable:*`).<br/>**`📥 Import JSON`**: Restores workspace keys (`nexus-cmd:*`, `nc_*`, `nexus_initiative_comments`) while **intentionally skipping SOP 04 immutable keys (`nexus-cmd:immutable:*`)** so backups cannot overwrite append-only ledgers (authoritative sealed reports live in PostgreSQL).<br/>**`🔄 Reset` (`admin`-only)**: Opens destructive `ConfirmDialog`, calls `POST /api/v1/clients/reset-demo` (dev only; fails closed on server error; deletes only demo clients without sealed reports, preserving real non-demo clients), clears demo `localStorage` while preserving active session (`sessionStorage`), language, and SOP 04 immutable keys, and reloads seeded demo data. |
| **`ℹ️ About`** | Displays application version, author, and license metadata. |
| **`🔐 Session`** | **`🚪 Logout`** ends your session cleanly. |
| **`🛡️ SOP 04 Append-Only Audit Trail`** | Displays the latest 25 immutable PostgreSQL `audit_events` (`Timestamp`, `Entity`, `Action`, `Actor`, `Metadata`). Click **`🔄 Refresh`** to poll live entries. |

---

[Next: Chapter 04 — Under the Hood: Privacy Firewall, Math Engines, Verified Agents, n8n & API →](04-privacy-ai-guardrails-math-and-n8n.md)
