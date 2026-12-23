# SOP: Circuit Breakers and Kill Switches
**Platform:** Nexus Command
**Objective:** Define zero-tolerance rules that force the program status to "Critical" (Red), bypassing the mathematical OPI-T score.

## 1. Operational Circuit Breakers
* **Deadlock:** Automatically triggers if the Roadmap engine detects a circular dependency or unresolvable crossed dates between initiatives.
* **Risk Overload:** Triggers if the Risk Intelligence module logs 2 or more simultaneous risks with "Critical" severity (PxIxD Score >= 80).
* **Legal Block:** Triggers if any initiative tagged with a "Legal/Compliance" dependency changes its status to blocked.

## 2. Hygiene and Confidence Circuit Breakers
* **Blind Flight:** Triggers if the Data Confidence Score (DCS) drops below 10/25 or if telemetry APIs stop sending data for more than 24 hours.
* **Compliance Breach:** Triggers if the Release Gates module detects an attempted production deployment bypassing a mandatory security control.
* **Low Adoption:** Triggers if product usage metrics fall below 20% relative to the expected active user base.
* **Resource Burnout:** Triggers if the budget/hours burn rate exceeds the initiative delivery rate (Initiative Velocity) by 20%.

> **Verified Runtime Note (v5.0):** `backend/app/services/circuit_breakers.py` reports overall status as `healthy`, `degraded` (non-critical warning), or `halted` (critical tripped), supports optional `?client_id=` scoping, and classifies CB-6/CB-7 as `unmeasured` (`triggered=False`) when no telemetry sample has been submitted.
