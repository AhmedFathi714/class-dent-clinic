# Post-UAT Operational Fixes — Phase 1

## Scope

Implement the approved operational corrections without changing persistent data or committing source:

1. Enforce Doctor financial privacy in Backend projections and Doctor UI.
2. Support multiple distinct clinical service lines per Visit using the existing Journey/Treatment model.
3. Keep `PLANNED` clinical work non-financial and route `COMPLETED` work through the existing authorized Reception/Owner finance activation path.
4. Correct Reception/Doctor state actions, current-day boundaries, and checkout handoff.
5. Add secure scoped draft recovery for approved forms without executing financial or clinical actions.
6. Align document/password UX and make appointment purpose plus the Visit workflow clearer.

## Implementation order

1. Add RED privacy and multi-service integration/unit tests.
2. Deepen the existing Journey projections and service-line seams; avoid a parallel model.
3. Add Reception eligibility projection and preserve existing charge idempotency/coverage rules.
4. Correct the smallest affected frontend components and add focused frontend tests.
5. Add secure server-side drafts only after financial safety review; drafts persist inputs, never business execution.
6. Run focused PostgreSQL, frontend, lifecycle, finance, typecheck, lint, build, and `git diff --check` gates.

## Disaster review

- **Duplicate finance:** retry/concurrency could create two Charges for one clinical execution. Preserve existing stable identities, transactions, uniqueness, and idempotency checks.
- **Clinical history loss:** editing a finalized service could overwrite history. Preserve finalized records and existing correction/addendum rules.
- **Privacy leak:** hiding prices only in React leaves monetary fields available to Doctor clients. Minimize every Doctor-facing Backend projection and test serialized responses.
- **Wrong obligation:** `PLANNED` or agreement-covered work could become collectible. Require explicit completed execution and canonical finance eligibility/coverage checks.
- **Cross-context drafts:** browser storage could expose another user/patient/visit. Use authenticated server scope, expiry, opaque keys, and never store executed payment commands as drafts.
- **State regression:** communication, arrival, Doctor and checkout actions could appear in invalid states. Gate actions in Backend and UI and retain audit/version checks.

## Independent QA P1 remediation

- Treat legacy `treatment_plan_items.estimated_cost` as display-only historical context, never canonical authorization.
- Resolve automatic activation only from the current `APPROVED_DEFAULT` Catalog, including versioned restoration rates.
- Require an `OWNER` actor, an exact positive amount, and a non-empty reason when no approved Catalog amount exists or the amount differs.
- Keep the amount, reason, idempotency command, Billing Unit, first Charge, patient acceptance, and audit in one transaction.
- Authorize an override before idempotent replay so Reception cannot replay an Owner exception.
- Keep all already-activated Billing Units, Charges, Payments, Agreements, Refunds, and audit history unchanged.

### P1 disaster review

- Frontend-only blocking would leave the legacy API bypass open; Backend remains authoritative.
- Trusting the legacy estimate or a forged request field would recreate the P1; both are ignored for canonical pricing.
- Writing the Owner audit after commit could leave an unaudited Charge; audit failure must roll back every activation row.
- Retry/concurrency without the existing semantic command fingerprint and row lock could duplicate Charges; both protections remain in the same transaction.
- Repricing historical Billing Units would corrupt legal financial history; this remediation is prospective only.

## Final P1 — Secure financial recovery

### Approved approach

- Add one deep `financial-recovery` module with an immutable server-side envelope. Patient Finance and Supplier Finance remain the canonical mutation modules; the recovery module only prepares, restores, verifies, and explicitly dispatches the original command.
- Store the exact original command, original idempotency key, canonical command fingerprint/version, actor, clinic, branch, resource binding, expiry, and resolution status on the server. The browser never persists command payloads, amounts, references, allocations, reasons, or financial metadata.
- `create`, `list/get`, and `verify` never execute a financial mutation. Only the explicit `execute` endpoint may dispatch the stored command after fresh account, role, permission, clinic, branch, resource, and canonical-fingerprint validation.
- A lost response leaves the envelope `OPEN`. Verification uses the existing Finance/Supplier idempotency result as the authority. A successful execute or recorded verification resolves the envelope without deleting canonical financial history.
- An expired `OPEN` envelope remains retained and verifiable but cannot execute. Resolved envelopes may be cleaned after retention; unresolved evidence and `finance_idempotency_commands` are never removed by recovery cleanup.

### Disaster review

- **Duplicate payment after timeout:** generating a new key or deleting an unresolved envelope could create a second transaction. Preserve the original key and fail closed while the envelope remains unresolved.
- **Cross-user/branch disclosure:** treating an opaque envelope ID as authorization could expose amounts and references. Scope every read/action to the live authenticated user, clinic, branch, resource, role, and permission.
- **Automatic execution:** restoring a page or mounting a query must never submit the command. Keep execution behind an explicit user action and a dedicated POST.
- **Canonical drift:** re-normalizing a stored command differently after deployment could change financial intent. Persist the original canonical fingerprint/version and reject execution when current normalization no longer matches.
- **Partial completion:** a finance commit followed by envelope-resolution failure must not trigger compensation or a new key. Subsequent verification resolves the canonical committed result.
- **Cleanup race:** automatic deletion of an `OPEN` or expired envelope could erase evidence while an outcome is uncertain. Cleanup is restricted to resolved envelopes after retention.

### Task 1 — RED: recovery security and lifecycle

- [x] Add PostgreSQL integration tests for immutable creation, same/different intent concurrency, user/clinic/branch/permission isolation, expiry, no mutation on create/get/verify, and lost-response resolution.
- [x] Add frontend tests proving no financial command payload is written to `sessionStorage`/`localStorage` and restore never auto-executes.
- [x] Run the focused tests and record the expected failures before implementation.

### Task 2 — GREEN: server-side recovery envelope

- [x] Add forward-only Migration 79 and the `financial-recovery` repository/service/routes.
- [x] Reuse canonical Finance and Supplier command normalization through narrow preparation/execution interfaces; do not claim `finance_idempotency_commands` during prepare.
- [x] Keep `GET` read-only, reject expired execution, preserve unresolved evidence, and resolve only after canonical success/verification.
- [x] Run focused Backend tests GREEN.

### Task 3 — GREEN: Patient and Supplier UI wiring

- [x] Remove plaintext storage from `paymentRecovery.ts`, `PaymentWorkspace.tsx`, `supplierFinancialCommand.ts`, and `SuppliersPage.tsx`.
- [x] Restore authorized server envelopes into memory, show safe pending/expired states, and require explicit verify/retry actions.
- [x] Preserve stale-response/auth-scope guards and existing Finance/Supplier mutation behavior.
- [x] Run focused frontend tests and the Impeccable hardening detector GREEN.

### Task 4 — Full verification and candidate identity

- [x] Run Patient Payment/Prepayment/Credit, Supplier Payment/Correction/Refund/Allocation, refunds/approvals, pricing exceptions, idempotency/concurrency, checkout, Finance/Reports, lifecycle, Orthodontics, secure drafts, documents, password, and Patient Registration refresh gates.
- [x] Run Backend/Frontend typecheck, lint/build, `git diff --check`, and scan browser-storage calls for financial plaintext.
- [x] Produce the full changed-file SHA-256 manifest and aggregate fingerprint without staging or committing.
