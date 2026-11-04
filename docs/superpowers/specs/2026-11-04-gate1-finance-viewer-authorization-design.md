# Gate 1 — Finance Viewer & Staff Authorization Design

## Scope

Gate 1 adds one exclusive `FINANCE_VIEWER` role and a dedicated, read-only financial projection. It preserves the existing two equal Owners, supported operational multi-role combinations, branch authorization, actor attribution, live authorization refresh, and Doctor contact-data privacy.

No staff account, password, financial event, or historical role assignment is created or rewritten.

## Authorization contract

- Add the single capability `finance.viewer.read`.
- `FINANCE_VIEWER` receives only `finance.viewer.read`; it does not inherit `reports.view`, `patients.view`, `finance.manage`, Owner permissions, or existing mutation capabilities.
- The role is exclusive. Any requested role set containing `FINANCE_VIEWER` and another role is rejected by the Backend during employee creation and role changes.
- Authentication and live authorization-state reconstruction fail closed if an invalid mixed Viewer role set exists because of direct database corruption or legacy data.
- Existing combinations, including `RECEPTION + CALL_CENTER`, remain valid.
- Both independent `OWNER` accounts retain equal permissions and the last-active-Owner protection remains unchanged.

## Deep module boundary

The Viewer uses a dedicated read module inside Finance:

`FinanceViewerController → FinanceViewerService → FinanceViewerRepository → PostgreSQL`

The module exposes only the narrow Viewer response contract. It does not reuse the broad Reports response, Patient Account response, or Owner dashboard response and does not serialize unused columns.

The proposed API is:

- `GET /api/finance-viewer/overview?from=YYYY-MM-DD&to=YYYY-MM-DD&branchId=<uuid>`
- `GET /api/finance-viewer/transactions?from=YYYY-MM-DD&to=YYYY-MM-DD&branchId=<uuid>&page=<n>&limit=<n>`

Both endpoints require `finance.viewer.read`, verify requested Branch membership from the current authenticated Branch context before any entity lookup, and perform no financial or audit writes. The ordinary auth-session heartbeat may update session activity, but it is not a financial read side effect.

## Financial projection

The projection reuses the already-approved canonical event definitions and minor-unit arithmetic:

- `moneyReceived = original payment receipt events, including payments reversed later, + posted prepayment receipts`. A later reversal remains a separate `PAYMENT_REVERSAL` event; the original receipt is never removed retrospectively.
- Payment reversals, posted payment refunds, patient-credit refunds, expenses, supplier outflows, and cash movements are reported as separate values.
- No new profit, outstanding-patient-balance, collectible-debt, or net-income figure is inferred.
- Patient Credit Applications are not counted as new receipts.
- The unsafe clinic-wide patient outstanding metric remains unavailable.
- Cash Day rows expose only their approved status and reconciliation amounts.
- Pending financial approvals expose count and status only; no approval reason, mutation control, or execution payload is returned.
- Patient-linked transactions expose exactly `patientName` and `fileNumber`. They never expose `patientId`, a Patient Profile link, external references, reasons/notes, phone, email, address, clinical information, tokens, or permission internals. Non-patient events return both patient fields as `null`.

### Canonical Viewer event matrix

Every row is one persisted financial event, never an allocation row. Overview totals group the same event set used by the transaction page.

| `eventKind` | Source and event date | Branch source | Amount / direction | Status | Actor |
| --- | --- | --- | --- | --- | --- |
| `PAYMENT_RECEIPT` | `payments.occurred_at` | `payments.branch_id` | `payments.amount`, `INFLOW` | persisted payment status; reversed receipts remain present | `payments.created_by` |
| `PREPAYMENT_RECEIPT` | `patient_credits.occurred_at` | `patient_credits.branch_id` | `patient_credits.amount`, `INFLOW` | persisted credit status | `patient_credits.created_by` |
| `PAYMENT_REVERSAL` | `payment_reversals.reversed_at` | source `payments.branch_id` | original `payments.amount`, `OUTFLOW` | `POSTED` | `payment_reversals.reversed_by` |
| `PAYMENT_REFUND` | `refunds.occurred_at` | `refunds.branch_id` | `refunds.amount`, `OUTFLOW` | persisted refund status | `refunds.created_by` |
| `CREDIT_REFUND` | `patient_credit_refunds.occurred_at` | `patient_credit_refunds.branch_id` | refund amount, `OUTFLOW` | `POSTED` | `patient_credit_refunds.created_by` |
| `CREDIT_APPLICATION` | `patient_credit_applications.occurred_at` | `patient_credit_applications.branch_id` | application amount, `NON_CASH` | `POSTED` | `patient_credit_applications.created_by` |
| `FINANCIAL_ADJUSTMENT` | `financial_adjustments.created_at` | Branch derived only from the canonical Charge source relationship | signed `delta_amount`, `NON_CASH` | `POSTED` | `financial_adjustments.created_by` |
| `EXPENSE` | `expenses.occurred_at` | `expenses.branch_id` | expense amount, `OUTFLOW` | persisted expense status | `expenses.created_by` |
| `EXPENSE_REVERSAL` | `expense_reversals.reversed_at` | source `expenses.branch_id` | original expense amount, `INFLOW` | `POSTED` | `expense_reversals.reversed_by` |
| `CASH_MOVEMENT_IN` / `CASH_MOVEMENT_OUT` | `cash_movements.occurred_at` | `cash_movements.branch_id` | movement amount, source direction | persisted movement status | `cash_movements.created_by` |
| `CASH_MOVEMENT_REVERSAL_IN` / `CASH_MOVEMENT_REVERSAL_OUT` | `cash_movement_reversals.reversed_at` | source movement Branch | source amount, opposite source direction | `POSTED` | `cash_movement_reversals.reversed_by` |
| `SUPPLIER_PAYMENT` | `supplier_payments.occurred_at` | `supplier_payments.branch_id` | payment amount, `OUTFLOW` | original event remains visible after reversal | `supplier_payments.created_by` |
| `SUPPLIER_PAYMENT_REVERSAL` | `supplier_payment_reversals.reversed_at` | `supplier_payment_reversals.branch_id` | source payment amount, `INFLOW` | `POSTED` | `supplier_payment_reversals.reversed_by` |
| `SUPPLIER_REFUND` | `supplier_refunds.occurred_at` | `supplier_refunds.branch_id` | refund amount, `INFLOW` | `POSTED` | `supplier_refunds.created_by` |

The only serialized transaction fields are `id`, `eventKind`, internal display `reference`, `amount`, `direction`, `method`, `status`, `occurredAt`, `branchName`, `actorName`, `patientName`, and `fileNumber`. `id` identifies the financial event only and is not a Patient identifier.

Date boundaries use the Clinic timezone and a bounded range of at most 366 calendar days. Pagination is mandatory for transaction rows. `branchId` is required for a single-Branch query; when omitted the service uses exactly the union of `context.branches` and never falls back to every Clinic Branch. Branch scope is always the financial event's `branch_id`, never Patient provenance.

## Frontend

- Add one RTL workspace at `/finance/viewer` and one matching navigation entry.
- The page contains summary, receipts/outflows, Cash Day status, pending counts, and a paginated transaction table.
- Date and Branch filters are populated only from the authenticated allowed Branches.
- The workspace has no create, edit, delete, approve, refund, reverse, close, adjust, export, Patient Profile, Reports, Owner, or clinical actions or links.
- Authorization is still enforced by the Backend. Frontend routing and navigation are a secondary usability boundary.
- Existing centralized authorization refresh invalidates the Viewer cache and hides the workspace during revalidation; role or Branch revocation removes access without requiring logout when the session itself remains valid.

## Migration

Migration 75 adds `finance.viewer.read`, creates `FINANCE_VIEWER` for every existing Clinic, and maps only that permission. It creates no user and makes no assignment. The development seed is updated so a fresh database receives the same role catalog. Migrations 1–74 remain byte-for-byte unchanged.

## Verification

- Direct Express tests cover the exact allow/deny matrix, Clinic/Branch scope, read-only behavior, response minimization, and alternate-route denial.
- Auth and staff tests cover two Owners, last-Owner protection, valid Reception/Call Center multi-role assignment, Viewer exclusivity on create/update, and fail-closed corrupted role combinations.
- PostgreSQL integration verifies canonical financial calculations and proves Viewer GET requests do not change financial or audit row counts.
- Browser tests cover the RTL workspace, absence of mutation actions, direct-route protection, role/Branch live revocation, and normal operational-role regressions.
- Fresh and upgrade disposable `_test` databases verify Migration 75.

## Disaster Review

- Granting `reports.view` would expose clinical, payroll, HR, inventory, CRM, and unrelated Owner reports. The Viewer has a separate permission and projection.
- Granting `patients.view` would make existing broad Patient serialization reachable and could expose contact or clinical data. The Viewer receives only two patient identity fields from the financial projection.
- Role-permission union could elevate a Viewer if combined with an operational role. Backend assignment validation and auth-context fail-closed validation enforce exclusivity.
- Trusting a Branch query parameter could leak another Branch through totals, empty/non-empty differences, or drill-downs. Every query validates Clinic ownership and current allowed-Branch membership before data access.
- Recomputing financial totals in React or with JavaScript floating point could produce authoritative-looking errors. PostgreSQL/Backend canonical reads and minor-unit formatting remain authoritative.
- Combining refunds, reversals, credits, and expenses into an invented net figure could double-count or misstate the ledger. Each event family remains explicit and no new profitability metric is added.
- A cached page could remain visible after revocation. The existing centralized live-authorization boundary cancels queries and removes incompatible caches before rendering again.
- A read endpoint that writes audit rows or mutates status would violate the role contract. Integration snapshots cover finance and audit row counts around every Viewer GET.
- A migration that auto-assigns the role could grant access silently. Migration 75 creates only catalog data and permissions.
- Removing or weakening Owner protection while changing role assignment could lock out the clinic. Existing last-active-Owner checks remain regression-gated.
