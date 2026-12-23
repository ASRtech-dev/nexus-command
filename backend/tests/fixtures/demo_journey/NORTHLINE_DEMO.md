# Northline Industrial Supply

Northline is a fictional distributor of maintenance and industrial supplies with **30 employees**. Customers email purchase orders as PDFs, and the order desk rekeys them into the ERP. Northline wants to extract order fields automatically, flag exceptions, and have a person approve ERP writes before they happen.

## What is prepared

- Five departments and twenty process definitions in `northline_company.json`.
- Nineteen catalog entries are loaded at startup. The twentieth, **Customer Order Intake & Entry**, is created from evidence during the demonstration. Catalog entries have no measured data or workflow graphs.
- Maya Chen owns the process. Alex Reed validates the evidence. Jordan Shaw signs off on the proposed pilot. These are demo contacts with business responsibilities.
- The English Discovery interview is `customer-order-intake.txt`. Its volumes and timings are scenario inputs.

## Rehearse the walkthrough

Use the existing temporary SQLite rehearsal backend. Add `--northline` to the bootstrap command:

```sh
PYTHONPATH=/app python tests/fixtures/demo_journey/rehearsal_bootstrap.py --northline
```

1. Select **Northline Industrial Supply** before signing in with the synthetic rehearsal account.
2. Show the company Dashboard and its five department folders. Open Studio and upload `customer-order-intake.txt` as Discovery evidence.
3. Review the As-Is candidate, promote it, and open Swimlanes. Relate the steps to the interview: receive the purchase order, validate it, enter it, handle exceptions, and approve it.
4. Run the methodology analysis with the base scenario at **€65/hour**. Present the results as estimates for the synthetic Irish scenario.
5. Show which step can be assisted, which exceptions stay with the order desk, and which actions require approval. Keep the proposed ERP automation inactive.
6. Review and seal the report, confirm it belongs to Northline, then export the PDF.

The default bootstrap still loads the earlier Spanish rehearsal. The Northline profile uses a fresh SQLite rehearsal database.
