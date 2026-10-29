# Safe Cashier Operations Phase A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make patient payment outcomes recoverable and canonical, and make cash-movement retries intent-safe, without changing supplier accounting or approved finance policy.

**Architecture:** Keep Finance and Journey as the existing deep modules. Add one read-only finance-command verification interface that rebuilds the original canonical fingerprint, checks live permission/patient/branch scope, and returns only a recorded matching result plus a fresh account summary; missing results remain `UNKNOWN`. Reuse `finance_idempotency_commands` for cash movements and keep every claim, cash-day check, movement, and audit in the existing transaction.

**Tech Stack:** Express, TypeScript, PostgreSQL, Knex, React, TanStack Query, Vitest, Playwright.

**Spec:** `/Users/ahmedfathi/.codex/attachments/6adf1ba2-9b50-4dc6-99d9-cf6c7d9b3dcc/Pasted text.txt`; `docs/product/finance.md`

## Global Constraints

- No supplier-payment behavior change, multiple drawers, shifts, payment gateway, General Ledger, or Prompt 09 work.
- No committed-migration edits; add no migration unless the implementation proves one is unavoidable.
- All financial authorization is enforced by the Backend using current clinic, role, permission, branch, and patient relationship.
- No authoritative money arithmetic in React; persisted money uses the existing exact minor-unit helpers.
- No persistent UAT, Development, or Production database access; tests use randomized `_test` databases only.
- No staging, commit, push, deployment, or changes to `qa-evidence/`.

## Disaster Review

- A stale success balance could make Reception collect twice or tell the patient the wrong debt.
- Treating one missing lookup as a failed payment could race a still-running transaction and create a second receipt.
- A recovery lookup without the original fingerprint could disclose or accept a different financial intent under the same key.
- Cash Movement replay without a fingerprint could silently change amount, branch, direction, or reason.
- Losing the pending command on refresh, logout, patient switch, or delayed response could leak context or allow an unsafe new attempt.
- A non-atomic cash movement/audit sequence could change the cash register without permanent attribution.

## Review Focus

- Commit succeeds but HTTP response is lost: the UI stays `UNKNOWN` until read-only verification finds the exact matching record.
- The same idempotency key with changed amount, allocation, method, patient, branch, direction, or reason fails with `409`.
- Logout, patient switch, branch revocation, or a delayed old response never reveals or repopulates prior financial data.
- Cash-day close racing a movement serializes safely with no partial movement or audit.
- Refresh restores only the same user's scoped unresolved command and never stores tokens or patient PII.

---

### Task 1: Canonical patient-finance command verification

**Files:**
- Modify: `backend/src/modules/finance/application/finance.service.ts`
- Modify: `backend/src/modules/finance/infrastructure/knex-finance.repository.ts`
- Modify: `backend/src/modules/finance/finance.controller.ts`
- Modify: `backend/src/modules/finance/finance.routes.ts`
- Test: `backend/src/modules/finance/finance.integration.test.ts`

**Interfaces:**
- Consumes: existing `financialCommandFingerprint`, payment/prepayment/application normalizers, `finance_idempotency_commands`, and patient-account projection.
- Produces: `verifyCommand(context, input) -> { status: 'RECORDED' | 'UNKNOWN'; operationType; result?; accountSummary? }` at a read-only verification route.

- [ ] Write PostgreSQL and HTTP tests that prove matching recorded commands return their reference and fresh canonical summary; changed intent, legacy partial state, cross-patient/branch/clinic access, missing permissions, and revoked access fail closed.
- [ ] Run the focused tests and record the expected RED failures because the verification interface does not exist.
- [ ] Extract/reuse operation-specific canonical intent builders so mutation and verification calculate the same fingerprint.
- [ ] Implement the read-only verification interface; `UNKNOWN` never means safe to create a new command.
- [ ] Run the focused tests GREEN and verify the status check writes no payment, credit, application, command, or audit row.

### Task 2: Cash Movement semantic idempotency and atomicity

**Files:**
- Modify: `backend/src/modules/journey/application/journey.service.ts`
- Modify: `backend/src/modules/journey/infrastructure/knex-journey.repository.ts`
- Test: `backend/src/modules/journey/journey.integration.test.ts`

**Interfaces:**
- Consumes: existing Journey transaction, cash-day lock, `financialCommandFingerprint`, and finance command claim.
- Produces: intent-bound `CASH_MOVEMENT` replay with unchanged route/response contract.

- [ ] Write real PostgreSQL tests for identical retry, changed amount/branch/direction/reason, concurrent same/different intent, legacy partial rows, permission revocation, audit failure rollback, cash-day close race, Cairo boundary, and cash/noncash totals.
- [ ] Run the focused tests and record RED on changed-intent and legacy replay.
- [ ] Add the canonical fingerprint and command claim around the existing cash movement transaction after live permission/branch validation.
- [ ] Run the focused tests GREEN and confirm exactly one movement, one command, and one audit row for a successful retry set.

### Task 3: Recoverable cashier UI and simple Arabic copy

**Files:**
- Create: `frontend/src/features/finance/model/paymentCommandRecovery.ts`
- Create: `frontend/src/features/finance/model/paymentCommandRecovery.test.ts`
- Modify: `frontend/src/features/finance/components/PaymentWorkspace.tsx`
- Modify: `frontend/src/features/journey/api/journeyApi.ts`
- Modify: `frontend/src/features/journey/api/journeyApi.test.ts`
- Modify: `frontend/src/features/reception/pages/ReceptionAccountsPage.tsx`
- Test: `frontend/e2e/fullstack-finance-gate.spec.ts`

**Interfaces:**
- Consumes: Task 1 verification result and existing mutation interfaces.
- Produces: a fenced pending-command state machine persisted in `sessionStorage` by user/clinic/patient/branch/operation and a safe “التحقق من العملية” action.

- [ ] Write unit tests for pending-command persistence, scope mismatch cleanup, network-unknown classification, and stale-response fencing; write browser assertions for commit-then-disconnect, refresh, duplicate click, verified balance, logout/patient switch, and 390px layout.
- [ ] Run focused frontend tests and record RED because recovery state and API do not exist.
- [ ] Implement minimal recovery storage without token/name/phone, block new submission while unresolved, and clear on recorded success or invalid auth scope.
- [ ] Refetch the authorized patient account after success; show a verified balance only when that refetch succeeds and still matches the active user/patient/branch context.
- [ ] Replace technical/ambiguous copy, including the generic financial `IDEMPOTENCY_KEY_REUSE` message, and keep accessible loading/error/status announcements.
- [ ] Run unit and isolated full-stack browser tests GREEN and run the Impeccable detector on changed UI files.

### Task 4: Regression, supplier containment report, and independent review

**Files:**
- Modify: `docs/product/finance.md` only if the implemented recovery interface needs contract documentation.
- Review only: Supplier payment service, repository, routes, permissions, and UI.

**Interfaces:**
- Consumes: completed Tasks 1-3.
- Produces: verified source-only candidate plus explicit Supplier Payment blocker evidence.

- [ ] Run focused Finance, Journey, Patient Account/Credit, frontend unit, and browser tests.
- [ ] Run the requested isolated backend, lifecycle, Finance/Reports, orthodontic, CRM, document/live-auth, TypeScript, lint, build, and `git diff --check` gates; report every PASS/FAIL/SKIP truthfully.
- [ ] Confirm Supplier Payment remains exposed but outside canonical branch/day cash accounting; recommend fail-closed disablement without implementing it.
- [ ] Generate the path-sorted SHA-256 source manifest and candidate fingerprint.
- [ ] Request independent read-only financial code review; fix Critical/Important findings with RED/GREEN tests, then rerun affected gates.
- [ ] Inspect the final diff for authorization, fingerprint parity, transaction boundaries, audit atomicity, money precision, PII, and unrelated changes.

### Task 5: Independent QA blocker remediation

**Files:**
- Modify: `frontend/e2e/fullstack-finance-gate.spec.ts`
- Modify: `frontend/e2e/fullstack-reports-gate.spec.ts`
- Modify: `backend/src/modules/journey/clinical-mutation-authorization.integration.test.ts`

- [x] Reproduce the Finance/Reports mismatch by selecting the down-payment obligation deterministically; confirm the canonical persisted result is `dueNow = 2099` and `futureRemaining = 28900` after the recovered 1 EGP payment.
- [x] Preserve production financial calculations and replace only the stale browser expectation; assert the recovered payment allocation points to the exact down-payment Charge.
- [x] Reproduce `VISIT_NOT_FOUND` deterministically by running the live-authorization suite before the agreement suite in one disposable database.
- [x] Restore the shared seeded Doctor authorization after every live-authorization test so the final revocation test cannot leak state into another file.
- [x] Run the full backend suite twice on clean disposable databases and repeat all affected browser, build, lint, and focused security gates.
- [x] Request independent read-only review of the remediation diff before final handoff.
