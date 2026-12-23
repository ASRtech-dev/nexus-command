# SOP: Master Governance and OPI-T Calculation

**Platform:** Nexus Command

**Deployment Context:** Automation and operational governance systems for scaling SMEs (originally drafted for Mexican companies with 5+ employees; generalized across SMEs in Nexus Command).

**Objective:** Establish the deterministic calculation rules for the overall program status.

## 1. OPI-T Definition (Overall Program Index - Trust Based)

The OPI-T is the core metric for program health. It is calculated out of 100 total points, divided into 4 exact quadrants of 25 points each.

* **Flow & Velocity (25 pts):** Measures real Lead Time. Penalizes initiatives stuck in an "In Progress" state that exceed their estimated time limit.
* **Risk & Architecture Health (25 pts):** Measures stability. Subtracts daily points for every ADR (Architecture Decision Record) pending approval for more than 7 days.
* **Dependency & Blocker Resolution (25 pts):** Measures Time-to-Resolve (TTR). A blocker unmanaged for 48 hours reduces this quadrant's score to zero.
* **Data Confidence Score - DCS (25 pts):** Measures data accuracy and freshness. Penalizes manually updated data lacking automated metric backups, or static data older than 5 days.

## 2. Status Matrix (Strict Color Rules)

The system uses a 4-color palette. Assignment is purely mathematical and allows no manual overrides.

* **Success (Green):** OPI-T > 85, perfect DCS (25/25), and 100% of mandatory Release Gates certified.
* **Pending Launch (Yellow):** OPI-T > 75. A healthy environment but with no production launches yet, or with launches marked as "Conditional" (technical debt).
* **Needs Attention (Orange):** OPI-T between 60 and 74, or the existence of a "High" risk without a documented mitigation plan in the last 24 hours.
* **Critical (Red):** OPI-T < 60, or any activated Circuit Breaker.
