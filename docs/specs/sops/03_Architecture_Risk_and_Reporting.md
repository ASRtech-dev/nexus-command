# SOP: Architecture, Risk, and Executive Reporting Modules

**Modules Involved:** Architecture, ADR, Risk Intelligence, Communication, Executive Reports.

**Objective:** Audit technical debt, prioritize vulnerabilities, and ensure communication custody.

## 1. Architecture and ADR Rules

* **Visual Blast Radius:** The Architecture node graph must illuminate all dependent systems in Red if the root node presents critical failures.
* **Brain Fog Penalty:** Any ADR lacking resolution/approval 7 days post-creation automatically subtracts 1 daily point from the OPI-T.
* **Process Map direction:** The process map should start at the left and end in the right like in n8n.

## 2. Risk Intelligence Rules

* **Calculation Formula:** Risk Score = Probability (1-5) x Impact (1-5) x Detectability (1-5). Maximum 125 points.
* **Thresholds:** Critical (>= 80), High (>= 40), Medium (>= 15), Low (< 15).
* **Expired Risk:** A risk categorized as "Low" or "Medium" without a documented human audit in 30 days automatically increases its "Probability" variable by +1 every week.

## 3. Communication and Reporting Rules

* **Notification Custody:** The activation of a Circuit Breaker requires mandatory acknowledgment of receipt (via Slack/Email) by the stakeholders assigned in the Communication module.
* **Forensic Immutability:** Executive Reports generated weekly are photographic and immutable. Any retroactive modification to the historical report database is strictly prohibited.
