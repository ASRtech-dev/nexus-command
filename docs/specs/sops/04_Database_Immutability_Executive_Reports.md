# SOP: Database Architecture and Forensic Immutability

**Platform:** Nexus Command

**Modules Involved:** Executive Reports, Command Center.

**Objective:** Guarantee the immutability of historical data and create a tamper-proof audit system for the board of directors.

## 1. Table Design (Append-Only Architecture)

* **Operation Restriction:** Tables storing the Executive Reports and OPI-T history operate under a strict "Append-Only" model.
* **Immutability Enforcement:** `UPDATE` and `DELETE` operations are disabled at the database level for these tables, regardless of user or administrator privileges.
* **Correction Handling:** If data was generated with errors and requires correction, the system must insert a new compensation record (accounting ledger style) linked to the original report ID, explaining the adjustment reason, but leaving the initial report intact.

## 2. Cryptographic Snapshots

* **Snapshot Generation:** Every time a weekly or monthly report is generated, the database engine captures the exact state of all metrics (Flow, Risk, Dependencies, DCS) and serializes them into an immutable JSON object.
* **Hash Signature (SHA-256):** A cryptographic hash function (e.g., SHA-256) is applied to the serialized JSON object. This hash is saved as a column in the report record.
* **Integrity Audit:** Whenever a user requests to view a historical report, the system recalculates the hash of the stored JSON and compares it with the original hash. If they mismatch, the system flags the report with a red "Data Tampering" alert and notifies administrators.
* **Hash scope vs. PDF layout:** `compute_report_hash` covers client ID, title, report type, content Markdown, `opi_snapshot`, superseded report ID and adjustment reason. PDF templates and CSS (`backend/app/services/report_templates/`, `RENDERER_VERSION`) are presentation only and may change without affecting existing hashes; renderers must read only sealed fields plus `created_by`/`created_at` and the frozen `_sealed_client_name`. A pinned-hash test (`backend/tests/test_report_pdf_render.py`) guards the hash contract.
* **Structured dossier:** Executive Process & ROI Dossiers store their structured content inside the hashed `opi_snapshot["dossier"]` (`schema: nexus.dossier.v1`), composed server-side from the persisted deterministic run (never recomputed, never LLM-generated). The serialized `opi_snapshot` is capped at 64 KB.

## 3. State Traceability and Auditing (Event Sourcing)

* **Transition Logging:** Any state change in the Initiatives, Risk Intelligence, or Release Gates modules does not overwrite the previous state. Instead, it is logged as an event in an audit table (`audit_logs_events`).
* **Mandatory Fields per Event:** Each transition must log:
  * `Timestamp` (Exact time).
  * `User_ID` (Who executed the action).
  * `Previous_State`
  * `New_State`
  * `Trigger_Source` (Manual action vs. System automation).
* **OPI-T Reconstruction:** The sum of these events must allow the exact OPI-T score to be reconstructed at any given second in the past for executive auditing purposes.

## 4. Custody and Retention

* **Retention Policies:** Immutable reports are moved to Cold Storage after 90 days to optimize active database performance, but remain accessible for compliance queries.
* **Privilege Separation:** Application credentials (APIs) writing the reports lack permissions to alter the database schema (DDL) or flush the audit tables.
