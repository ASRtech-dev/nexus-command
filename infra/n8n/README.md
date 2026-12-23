# Nexus Command — Local n8n Workflows Pack (`WF-A1`–`WF-K1`)

All **10 workflows** are designed for **\$0 local execution** inside the Docker bridge network (`http://backend:8000` ↔ `http://n8n:5678`, UI exposed on `http://localhost:5679` so it coexists with any separate `:5678` instance) and ship with **`"active": false`**.

## Workflow Inventory

| Key | File | Nodes | Trigger(s) | Purpose |
| :---: | :--- | :-: | :--- | :--- |
| **`WF-A1`** | `WF-A1_multimodal_discovery_inbox.json` | 4 | `localFileTrigger` (`/data/intake`) | Watches `./shared_intake/<company-uuid>/` and indexes evidence through `/api/v1/ingestion/intake-file`. Process creation remains a separate action in Studio. |
| **`WF-B1`** | `WF-B1_telemetry_circuit_breakers.json` | 10 | `scheduleTrigger` (15m) + `errorTrigger` | Polls `/api/v1/health`, posts telemetry for all **7 Circuit Breakers**, and sends out-of-band `scrubPii` alerts directly to `WAR_ROOM_WEBHOOK_URL` if FastAPI is unreachable. |
| **`WF-C1`** | `WF-C1_war_room_dispatcher.json` | 8 | `webhook` (`/webhook/nexus-war-room`) | Verifies constant-time secret + HMAC-SHA256 (`X-Nexus-Signature`), formats executive alerts for Discord/Slack/Telegram (`WAR_ROOM_WEBHOOK_URL`), and posts `delivered` callbacks to FastAPI. |
| **`WF-D1`** | `WF-D1_ai_agent_concierge.json` | 5 | `webhook` (`/webhook/nexus-ai-agent`) | The app Copilot sends a signed request with the authenticated user and company. FastAPI checks access, renders the same grounded RAG reply, and leaves actions pending human approval. Execution payloads are not retained by WF-D1. |
| **`WF-E1`** | `WF-E1_process_factory_loop.json` | 4 | `webhook` (`/webhook/nexus-factory`) | Compiles the requested saved To-Be revision and upserts its inactive workflow draft in local n8n. |
| **`WF-F1`** | `WF-F1_commercial_sow_drafter.json` | 5 | `webhook` (`/webhook/nexus-sow-drafter`) | Calls `/api/v1/automation/sow/draft-narrative` to draft `{{...}}` placeholder prose verified by `sow_guard.py` for human review (`pending_review`) before SHA-256 sealing. |
| **`WF-G1`** | `WF-G1_error_watchdog.json` | 5 | `errorTrigger` (Global Error Workflow) | Automatically bound as `settings.errorWorkflow` on deployed drafts (`compilers.py`); scrubs PII (`scrubPii`), logs `execution_error` telemetry, and sends direct emergency alerts if FastAPI is down. |
| **`WF-H1`** | `WF-H1_review_dispatcher.json` | 11 | `webhook` (`/webhook/nexus-review-dispatch`) and hourly schedule | Sends the sealed PDF and a link for the assigned review. Checks for pending reviews nearing their deadline and sends reminders through the same SMTP path. |
| **`WF-J1`** | `WF-J1_executive_briefing.json` | 11 | `webhook` (`/webhook/nexus-executive-briefing`) and Monday 08:00 schedule | Sends leadership a consolidated executive digest (deterministic KPIs, numeric-locked prose, optional latest sealed PDF attachment) via SMTP. |
| **`WF-K1`** | `WF-K1_sop_distribution_adoption.json` | 8 | `webhook` (`/webhook/nexus-sop-distribute`) | Emails an approved, current SOP PDF and a personal single-use read-acknowledgment link (`/sop-ack/<token>`, no Nexus login required) to operational teams; feeds Circuit Breaker **CB-6 (Adoption)**. |

## WF-H1 review dispatch (Mailpit)

- `docker compose up -d mailpit` starts a local mail catcher (UI `http://localhost:8025`, SMTP `mailpit:1025` inside `nexus_net`). Nothing is relayed to the internet.
- Import the SMTP credential once: `docker cp infra/n8n/credentials/mailpit-smtp.example.json nexus-n8n:/tmp/c.json` then `docker exec nexus-n8n n8n import:credentials --input=/tmp/c.json` (Git Bash: prefix with `MSYS_NO_PATHCONV=1`). Mailpit accepts any login; the example holds no secret.
- Backend settings: `REVIEW_MAIL_ALLOWED_DOMAINS` (comma list, default `example`; recipients outside it are blocked), `PUBLIC_APP_URL` (base of decision links), `REVIEW_LINK_TTL_DAYS` (default 14). n8n: `REVIEW_MAIL_FROM`.
- Flow: Reports → Sealed → *Review & sign-off dispatch* → propose reviewers → create round → edit or AI-draft messages → *Send ready stages*. Later stages go out automatically when the previous stage is decided; sign-off needs every validation approved and an unchanged report hash.
- Apply migration `0012_review_reminders` before publishing the updated WF-H1. Each hourly check claims up to 20 undecided, dispatched reviews due within 24 hours or overdue. A failed or unconfirmed attempt can be retried after 24 hours. Successful delivery suppresses later reminders. The original and reminder links can each open the review until the first decision consumes both links.

## WF-J1 / WF-K1 delivery states and Gmail credential

- **WF-K1:** FastAPI validates the whole recipient batch, then commits every distribution with its token hash and the SOP version/SHA-256 before calling n8n, so the PDF fetch succeeds on the first request. States move forward only: `pending_dispatch` → `dispatched` / `queued_local` → `delivered` / `delivery_failed` → `acknowledged`. A late callback never overwrites a delivery or an acknowledgment, and the acknowledgment link is consumed by one conditional update (two simultaneous confirmations record one).
- **WF-J1:** Executive Reports shows each briefing as *accepted by n8n*, *accepted by SMTP* or *failed*. The SMTP outcome comes from the workflow's existing telemetry event (`smtp_status`), matched by `dispatch_id`. A briefing opened from a process revision or a release gate keeps that report, revision and gate. Savings and NPV are labelled as projected estimates.
- **Gmail (prepared, not active):** the separate SMTP credential `Nexus Gmail SMTP (WF-J1/WF-K1)` (`credentials/gmail-smtp.example.json`, no secret) can be imported into n8n with an empty login. No workflow references it: WF-J1 and WF-K1 still use `nexusMailpitSmtp`. To authorise it, enable 2-Step Verification on the Gmail account, create an app password, and enter the address and app password in n8n → Credentials. Pointing WF-J1/WF-K1 at it, and the WF-J1 Monday schedule, is a separate, reviewed step. Add `gmail.com` to `REVIEW_MAIL_ALLOWED_DOMAINS` only at that point.

## WF-E1 draft deployment

- Studio requests the saved To-Be graph revision. FastAPI checks the revision, validates the graph and applies the mandatory release gates before calling n8n. Outcomes are recorded in the company audit log with the graph revision and reported in workflow telemetry.
- Managed drafts are identified by their process ID. Existing drafts from older versions can be adopted if the title and short process ID match. Published workflows and ambiguous matches are rejected. A failed update is reported without creating a second draft.

## WF-A1 company inbox

The backend creates `shared_intake/<company-uuid>/` when you register a company and the shared intake root is mounted. For an existing company, create the folder once using its exact UUID from the app's company directory. Both n8n and FastAPI must see the same intake volume. Put new files in the company folder or up to two subfolders below it. The watcher processes new files after they finish writing. Files that were already there when the watcher started remain available for manual ingestion in Studio.

WF-A1 passes the UUID and relative path to FastAPI. The API rejects a mismatched UUID or a file outside the company folder, deduplicates content by company and SHA-256, and indexes it in the same library used by Discovery. Studio is where an operator links the evidence to a process or reviews and promotes an As-Is candidate. LLM enrichment remains opt-in through `WF_A1_USE_LLM`.

A successful indexing transaction with searchable chunks appears under Studio → Activity and alerts. Retried files and byte-identical copies with a different filename do not create another alert inside the same company.

## WF-F1 proposal prose

Publish the existing workflow in the Nexus n8n instance to enable the optional AI narrative for Studio SOW drafts. The repository JSON ships inactive. FastAPI computes the financial figures and substitutes the approved placeholders after validation. The deterministic SOW remains available if WF-F1 or the AI model is unavailable.

The file ships inactive. The self-hosted **Local File Trigger** must be available in the n8n instance where this workflow runs. Verify intake using two synthetic company folders and confirm that each company retrieves only its own evidence before activating folder monitoring for business records.

## Security Invariants & Environment Variables

- **No direct LLM nodes:** The included workflows contain no AI nodes. Their AI calls go through FastAPI `SafeGeminiClient`, which uses the model you configured (Gemini, Ollama or any OpenAI-compatible server). You can add your own AI nodes to workflows you create or copy, but those skip the privacy filter. See [AI models](../../docs/AI_MODELS.md).
- **Fail-closed webhook authentication:** `WF-C1`, `WF-E1`, `WF-F1`, `WF-H1`, `WF-J1`, and `WF-K1` verify the shared-secret header and HMAC-SHA256 signature. `WF-D1` verifies the HMAC-SHA256 of the relay body with Node’s `crypto.timingSafeEqual` before forwarding it. FastAPI verifies the signature again and checks the account and company. These workflows require the `crypto` built-in.
- **Key `.env` settings:** `NEXUS_WEBHOOK_SECRET`, `N8N_API_KEY` (optional 1-click deploy), `WAR_ROOM_WEBHOOK_URL` (optional Slack/Discord/Telegram), `WF_A1_USE_LLM` (the wizard sets `true` when you connect an AI model; `false` keeps folder intake rule-based), `REVIEW_MAIL_FROM` (`WF-H1`).

## Import

`npm run setup` imports all 10 workflows and the test mailbox credential, and asks whether to activate them. To do it by hand:

1. **Manual Import (no API key needed):** Open `http://localhost:5679` → *Workflows* → *Import from File* → select any JSON from `infra/n8n/workflows/` (or download from **AI Process Studio → Tab 4**).
2. **1-Click API Deploy:** In `http://localhost:5679` → *Settings → n8n API*, generate a key, paste it into `.env` as `N8N_API_KEY=...` (or per-session in Studio Tab 4), and click **Deploy via API**. Workflows are always created inactive (`active: false`).
