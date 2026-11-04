# Slice C1 — Financial Reporting Safety Design

## Scope

This slice closes two reporting-only safety defects without changing financial events, patient ledgers, posting workflows, or database schema.

1. `OUTSTANDING_BALANCE` is not authoritative in the approved baseline. Its overview and drill-down use different cohorts, the drill-down is not branch-scoped, and the overview can omit valid obligation sources.
2. The Owner dashboard field named `finance.outstanding` is not patient outstanding. It is the period calculation `today charges - today normal payments`, so a collection against older debt can legitimately make it negative.

## Approved behavior

- `GET /api/reports/overview` returns `finance.outstanding: null` and an explicit limitation explaining that the aggregate is unavailable in V1. It does not execute the unsafe outstanding query.
- `GET /api/reports/details?kind=OUTSTANDING_BALANCE` fails closed with `409 REPORT_METRIC_UNAVAILABLE` after permission and branch authorization checks.
- The Reports UI treats the aggregate as unavailable and contains no active `OUTSTANDING_BALANCE` drill-down entry.
- `/api/operations/today-summary` no longer exposes the misleading `finance.outstanding` field.
- The Owner dashboard removes the “treatment charges minus collections” card. Its receipt card uses canonical `moneyReceived = normal payments + prepayment receipts`, excludes Credit Applications, and is labelled “إجمالي المقبوضات اليوم”. Expenses and expected physical cash retain their existing explicit meanings.
- The Reports Finance tab shows a clear unavailable notice for the patient-wide aggregate and directs authorized staff to the verified individual Patient Account. It never substitutes zero or provides a drill-down action.
- Patient Account, Collection Center, agreement balances, supplier reports, Cash Day, refunds, credits, and payment flows remain unchanged.

## Module boundaries

- Reports owns the unavailable aggregate contract and error.
- Journey Operations owns the Owner daily projection and removes the misleading derived field.
- Frontend types and affected pages mirror those backend contracts; they do not calculate authoritative financial totals.

## Verification strategy

- PostgreSQL integration tests prove the overview returns unavailable, direct service and HTTP drill-downs fail closed, inaccessible branches still return `403`, unrelated reports still work, and report reads do not mutate financial/audit rows.
- Journey PostgreSQL integration proves the Owner projection no longer exposes the misleading field while canonical receipt/cash figures remain.
- Frontend browser coverage proves the negative card is absent and canonical cards remain visible.
- Existing Finance, Journey, Supplier, Reports, Patient Finance, typecheck, lint, build, and relevant Playwright gates remain green.

## Disaster Review

- Returning `0.00` would fabricate a safe-looking balance, so unavailable is represented by `null` plus a limitation.
- Keeping the Owner card on `payments` would omit Prepayment Receipts and understate actual money received; the projection exposes the already-canonical `moneyReceived` field instead, without counting Credit Applications twice.
- Rejecting the drill-down before branch authorization would create a branch authorization behavior regression; branch scope is validated first.
- Reusing the unfinished Prompt 09.1 implementation could merge a large unreviewed accounting cohort rewrite; this slice does not copy it.
- Removing Patient Account balances would block real cashier work; patient-level finance is explicitly outside the change.
- Renaming the negative dashboard metric could still encourage profit/loss interpretation; the card and API field are removed instead.
- Any report read that writes or audits would violate read-only behavior; integration snapshots cover financial and audit row counts.
