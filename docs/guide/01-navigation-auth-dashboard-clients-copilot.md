# Chapter 01 — Navigation, Authentication, Command Center, SME CRM & Global AI Copilot

[← Back to Master Documentation](../DOCUMENTATION.md) | [Next: Chapter 02 — AI Process Studio & 7 Map Views →](02-process-studio-and-7-map-views.md)

This chapter explains every screen, header control, navigation mode, button, form, modal, and workflow across the application shell, authentication lifecycle, **Command Center (`/`)**, **SME Clients & Process Intelligence CRM (`/clients`)**, and the **Global Agentic AI Copilot**.

---

## 1. Authentication, Roles & Session Lifecycle

### 1.1 Login Screen (`LoginPage`)
The Login screen (`src/ui/shared/pages/LoginPage.tsx`) first asks which company to open. After the selection, it shows the credentials form with the company name. Sign out to return to the company picker and open another company.

| Control | Type | Exact Behavior |
| :--- | :--- | :--- |
| **Company** (`#login-company`) | Select | Lists company names from the local sign-in directory. The server verifies access after password verification. |
| **Email** (`#login-email`) | Email input | Required consultant email (placeholder: `admin@nexuscommand.local`). |
| **Password** (`#login-password`) | Password input | Required password (verified via Argon2id on FastAPI). |
| **`🔑 Fill Local Consultant Credentials`** | Secondary button | Pre-fills the seeded local admin account (`admin@nexuscommand.local` / `NexusDemo2026!`) and clears errors. Does **not** auto-submit. |
| **`Sign In`** | Submit button | Sends the chosen company and credentials to `POST /api/v1/auth/login`. |

FastAPI returns a Bearer JWT bound to the approved company. The header shows the session's company. Dashboard, Studio and Reports use that company throughout the session. If the backend is unreachable, company sign-in remains unavailable until it can verify the credentials. An in-place session renewal retains the same company and account.

The installation administrator can open each company in the local directory using the same account. New consultants and viewers registered from Settings receive access to the current company. Existing staff accounts without a grant need an administrator to assign access. Company sign-in requires database migration `0006_company_sessions`. New browser-stored governance data uses a company-specific namespace. Earlier browser data remains in its original storage and requires a separate migration to appear in the company workspace.

**Backend RBAC Roles:**
- **`admin`**: Full access, including user registration, destructive deletes (when no SOP 04 sealed reports block deletion), demo portfolio reset, and catalog n8n deployments.
- **`consultant`** (shown as **Editor**): Full day-to-day process improvement work (clients, processes, ingestion, 17 methodologies, verified AI agents, compilers, release gate evaluation, sealing reports).
- **`viewer`**: Read-only inspection across CRM, processes, ingestion documents/search, circuit breakers, reports, and audit logs.
- **`automation`**: Scoped internal principal granted strictly via constant-time `X-Nexus-Webhook-Secret` / HMAC-SHA256 for n8n workflows.

### 1.2 Session Expiration & Re-Authentication Modal (`ReAuthModal`)
JWT tokens expire after 60 minutes. When any API request returns HTTP `401` while you are already signed in, Nexus Command **does not kick you back to the login screen or wipe your open forms/transcripts/What-If edits**. Instead, it opens a native blocking `<dialog>` titled **`🔒 Session Expired — Re-Authenticate`**:

| Control | Exact Behavior |
| :--- | :--- |
| **Email** (`#reauth-email`) | Pre-filled with your current user email (editable). |
| **Password** (`#reauth-password`) | Auto-focused password field. |
| **`🔑 Fill Demo`** | Fills `admin@nexuscommand.local` / `NexusDemo2026!`. |
| **`Sign Out`** | Calls `logout()`, clears `sessionStorage` and React Query cache, and returns to the Login screen. |
| **`Renew Session`** | Re-authenticates via `POST /api/v1/auth/login`, closes the modal, preserves all in-memory UI state, and automatically refreshes active React Query caches. |

*(Escape dismissal is intentionally blocked while `sessionExpired` is active so you explicitly choose either to renew or sign out.)*

---

## 2. Application Shell — Sidebar & Top Header (`AppShell`)

### 2.1 Left Navigation Sidebar
On smaller viewports, the sidebar slides out as a mobile drawer (closed via the **`✕`** icon button, clicking the backdrop, or pressing `Escape`).

**Sidebar Mode Segmented Toggle** (persisted in `localStorage['nc_sidebar_mode']`, default: `sme`):
- **SME Mode** — Command Center, AI Process Studio, Architecture, Roadmaps and Executive Reports.
- **Full Suite** — Adds Initiatives, Communication, Decisions, Risks, Health Metrics and Release Gates.
- **Company profile** opens from the Command Center and retains the direct URL `/clients`.
- **System Section (always visible):** `⚙️ Settings` (`/settings`).

### 2.2 Top Header Controls (Left to Right)

| Control | Interactive? | Exact Behavior |
| :--- | :---: | :--- |
| **Mobile Menu Button (`☰`)** | Yes (mobile) | Opens/closes the navigation sidebar drawer. |
| **Live API Health Status Pill** | Read-only (polls `/api/v1/health` every 30s) | Shows **`● FastAPI + pgvector · PII Guard (JWT)`** (or **`(Local)`** in offline demo) when healthy, or **`○ Offline Local Mode`** when backend is down. Hover tooltip displays `pgvector` version and active `privacy_mode`. |
| **Language Dropdown (`🇬🇧 English` / `🇪🇸 Español`)** | Yes | Switches live UI translations via `i18next` and persists selection to `localStorage['nc_language']`. |
| **Settings Icon Button (`⚙️`)** | Yes | Navigates to `/settings`. |
| **Sign Out Icon Button (`🚪`)** | Yes | Logs out immediately, clears session tokens & query caches, and returns to the Login screen. |
| **User Chip** | Read-only | Displays your avatar initial and full name. |

---

## 3. Command Center (/)

- **Company workspace:** See the active company, a compact row of indicators and up to three recent processes. Next action opens Discovery, the specific process analysis in Studio, or a retry when data is unavailable. Company profile opens the company record.
- **Process library:** Browse by department, search, filter by stage or open the Knowledge Base. Use **Add process** to open Discovery or the manual registration form. The same stages appear in Studio, Resume work and Company profile. Each process carries a type badge: **NOT DOCUMENTED** (catalog entry with no evidence or map), **AS-IS · CURRENT** (how the work is done today) or **TO-BE · TARGET** (proposed way of working). The stage pill follows it: In discovery (baseline data awaiting a map), Mapped, In analysis, Diagnosed (saved methodology result), In design, Approved, Automated. The library and the Studio process picker also show a 📎 count of distinct linked source documents (`ProcessResponse.evidence_count`; a To-Be also counts its As-Is evidence). Company evidence is listed in the library. Studio shows the subset linked to the active process. The SOP panel and PDF state their basis (`SopDocument.basis`): **Current SOP · As-Is** or **Target SOP · To-Be**.
- **Governance:** See actionable exceptions for the active delivery program, then follow each alert to its module. Roadmaps opens the only available program directly. When several exist, Roadmaps is where you choose. This selection is stored for the current company and browser session.
- **Detailed diagnostics:** Open Health Metrics → Program health for OPI-T, the radar and release diagnostics. Releases without assessments display Not assessed. Platform-wide n8n telemetry remains in the Local n8n & 7 Circuit Breakers tab in Studio.

---

## 4. Company profile and CRM (`/clients`)

The CRM (`src/ui/clients/ClientsPage.tsx`) manages PostgreSQL SME accounts, client PII blocklists, stakeholder contacts, transformation programs, and Business Processes. Selecting any client automatically synchronizes/links its corresponding local Roadmap/Architecture/Risks program via `ProgramService.ensureLinkedProgram`. In a company-bound session, Company profile opens Contacts by default and the account list and creation controls are hidden.

### 4.1 Company profile and account administration
- **`＋ New Company`** (toggles to **`✕ Cancel`**): Opens the inline **New company** form:
  - **Fields:** `Company Name *`, `Industry`, `Stage` (`Lead`, `Discovery`, `Proposal`, `Active`, `Retainer`, `Churned`), `Country`, `Size`, `Baseline Hourly Rate (€/$)`, `Monthly Retainer (€/$)`, `Tech Stack (comma-separated)`, `PII Blocklist Terms (redacted before Gemini)`, and `Notes`.
  - **`Create Company`**: Posts to `POST /api/v1/clients`, refreshes the PostgreSQL list, and selects the new account.
  - **`Cancel`**: Closes the form without saving.
- **Dismissible Feedback Banner (`✕`)**: Confirms creation, NetworkX analysis summaries, or displays errors.

### 4.2 Left Pane — SME Accounts List
Lists all PostgreSQL client accounts (`SME Accounts (N)`). Clicking any card activates that client (resetting the active process selection) and loads its Processes, Contacts, and Linked Programs.

### 4.3 Right Pane — Client Header Actions
- **`✏️ Edit`** (toggles to **`✕`**): Opens the inline **Edit Client** form (`Company Name`, `Industry`, `Lifecycle Stage`, `Hourly Rate Baseline`, `Monthly Retainer`, `Tech Stack`, `PII Blocklist Terms`). Clicking **`💾 Save Client Changes`** sends `PATCH /api/v1/clients/{id}`.
- **`🗑️` (Delete Client):** Opens a destructive confirmation `<dialog>` reminding you that clients with sealed SOP 04 SHA-256 reports are protected by legal retention (`HTTP 409` from backend). Confirming **`Delete Client`** executes `DELETE /api/v1/clients/{id}`.

### 4.4 Client Detail Tabs

#### Tab 1: `⚙️ Processes (N)`
- **`＋ Add Business Process`** / **`✕ Cancel`**: Opens the inline process creation form:
  - **Fields:** `Process Name *`, `Department`, `Status` (`As-Is`, `Analyzing`, `To-Be Designed`, `Automated`), `Monthly Volume`, `Avg Touch Time (min)`, `Avg Wait Time (min)`, `Error Rate (%)`, `Description`.
  - **`Save & Analyze`**: Creates the process via `POST /api/v1/processes` with a 3-node starter DAG and immediately runs NetworkX topology diagnostics.
- **Per-Process Card Actions:**
  - **`🔬 Run NetworkX`**: Calls `POST /api/v1/processes/{id}/analyze` to recompute DAG validity, Critical Path, VSM Value-Add %, Handoffs, SPOFs, and Annual Labor Cost.
  - **`🧠 Analyze in AI Studio →`**: Sets this client and process as active and navigates directly to `/studio`.

#### Tab 2: `👥 Contacts (N)`
- **`＋ Add Contact`** / **`✕ Cancel`**: Opens the inline stakeholder form (`Full Name *`, `Title`, `Role`: `Sponsor` / `Champion` / `Technical Owner` / `End User` / `Blocker`, `Email`, `Phone / WhatsApp`). Clicking **`Save Contact`** calls `POST /api/v1/clients/{id}/contacts`. *(All saved contact names, emails, and phones are also dynamically fed into the local PII Firewall blocklist!)*
- **Per-Contact Action — `✕` (`Delete contact`)**: Deletes the contact via `DELETE /api/v1/contacts/{id}`.

#### Tab 3: `🗺️ Programs & PII`
- Displays **`🛡️ Client PII Blocklist`** pills (`🔒 term`) and **`🧰 Current Tech Stack`** pills.
- **`🗺️ Open Roadmap →`**: Jumps to `/roadmap`.
- **`＋ New Program`** / **`✕ Cancel`**: Opens the inline Linked Program form (`Program Name *`, `Start Date *`, `End Date *`). Clicking **`Create Program`** persists the program to PostgreSQL (`POST /api/v1/programs`) and synchronizes it into the local Roadmap/Gantt workspace.
- **Per-Program Action — `🗺️ Gantt →`**: Navigates directly to `/roadmap`.

---

## 5. Global Agentic AI Copilot (Floating Overlay)

Mounted inside `AppShell` on every route (`src/ui/shared/components/GlobalAgentCopilot.tsx`), the Global Copilot gives you context-aware RAG + CRM + Telemetry reasoning with mandatory **Human-in-the-Loop (HITL)** action approval.

### 5.1 Opening & Scoping
- **Floating Toggle Pill (bottom-right):** **`🤖 Nexus AI Agent (HITL)`** (when open: **`🤖 ✕ Close AI Agent`**).
- **Context Badge:** Shows **`Process Context Active`** when a specific process is selected in Studio/CRM, or **`Portfolio Context`** otherwise. Switching client or process automatically clears stale replies and ignores out-of-date in-flight responses.

### 5.2 Drawer Controls & Step-by-Step Flow

| Control | Exact Behavior |
| :--- | :--- |
| **`Route via n8n WF-D1`** checkbox | When unchecked (default), queries FastAPI's direct `SafeGeminiClient` RAG + CRM pipeline (`POST /api/v1/copilot/query`). When checked, routes through the local **n8n `WF-D1` AI Agent Concierge** (which itself calls FastAPI's PII-shielded `/api/v1/privacy/agent-chat` gateway). |
| **`🔍 Top Bottlenecks`** chip | Sends a 1-click query asking for primary TOC bottlenecks and root causes. |
| **`💰 Annual ROI Summary`** chip | Sends a 1-click query summarizing annual hard savings, 3-year NPV, and top quick wins. |
| **`⚡ Optimize & Draft n8n`** chip | Sends a 1-click query asking to optimize the active As-Is process to To-Be and prepare a safe n8n draft. |
| **Prompt Input + `Ask` button** | Submits any custom question (minimum 2 characters) through the local 4-layer PII shield → `pgvector` RAG → CRM & Circuit Breaker context. |
| **`🧭 Agent Trace` (`<details>`)** | Expandable audit trace showing every inspection step executed, response mode, RAG citation count, and total PII entities shielded. |
| **Grounded Answer (`MarkdownRenderer`)** | Renders the sanitized answer. External `<img>` tags are strictly blocked (`img: () => null`) alongside the app's Content-Security-Policy (`img-src 'self' data:`) to eliminate prompt-injection data exfiltration. |
| **HITL Action Buttons (`▶ Approve`)** | When the agent recommends concrete mutations (`evaluate_process`, `optimize_process`, `deploy_n8n_draft`, `seal_roi_report`, `dispatch_war_room`), nothing runs automatically. Clicking **`▶ Approve`** executes `POST /api/v1/copilot/execute-action` (forwarding your session `X-N8N-API-Key` if needed), writes a SOP 04 `AuditEvent`, refreshes affected queries, and auto-navigates to `/studio` (after To-Be optimization) or `/reports` (after sealing an ROI report). |

---

[Next: Chapter 02 — AI Process Studio & 7 Interactive Process Map Views →](02-process-studio-and-7-map-views.md)
