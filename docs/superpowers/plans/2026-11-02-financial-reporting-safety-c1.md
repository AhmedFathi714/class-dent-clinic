# Slice C1 — Financial Reporting Safety Implementation Plan

**Goal:** Fail closed for the unsafe patient outstanding aggregate and remove the misleading Owner daily difference without changing financial history or posting rules.

## Task 1 — Lock the backend behavior with RED tests

**Files:**
- Modify `backend/src/modules/reports/report.integration.test.ts`
- Modify `backend/src/modules/journey/journey.integration.test.ts`

1. Assert report overview exposes `finance.outstanding` as unavailable.
2. Assert direct service and real HTTP `OUTSTANDING_BALANCE` requests return `REPORT_METRIC_UNAVAILABLE`.
3. Assert an inaccessible branch still returns `AUTH_FORBIDDEN` before metric unavailability.
4. Assert no report read changes Charge, Payment, Refund, or Audit counts.
5. Assert Owner daily projection omits the misleading `finance.outstanding` field and exposes canonical `moneyReceived` including normal receipts plus Prepayment Receipts, excluding Credit Applications.
6. Run focused tests and capture the expected RED failures.

## Task 2 — Implement the smallest backend fail-closed contract

**Files:**
- Modify `backend/src/modules/reports/report-definitions.ts`
- Modify `backend/src/modules/reports/report.service.ts`
- Modify `backend/src/modules/journey/application/journey.service.ts`

1. Remove the unsafe aggregate query from the report overview execution path.
2. Return `finance.outstanding: null` and add an explicit reporting limitation.
3. Reject `OUTSTANDING_BALANCE` drill-down with `409 REPORT_METRIC_UNAVAILABLE` after permission and branch checks.
4. Remove the Owner dashboard `charges - payments` derived field and expose canonical daily `moneyReceived` from the existing read model.
5. Re-run focused PostgreSQL tests to GREEN.

## Task 3 — Make affected UI contracts honest

**Files:**
- Modify `frontend/src/features/reports/ReportsPage.tsx`
- Modify `frontend/src/features/journey/api/journeyApi.ts`
- Modify `frontend/src/features/operations/pages/OwnerDashboardPage.tsx`
- Modify `frontend/e2e/auth.spec.ts`

1. Remove `OUTSTANDING_BALANCE` from active frontend detail kinds, accept `null` for the unavailable report metric, and show an explicit unavailable notice pointing to the individual Patient Account.
2. Remove `finance.outstanding` from `OwnerTodaySummary`.
3. Replace the misleading Owner card with no new derived financial card; label the existing receipt card “إجمالي المقبوضات اليوم” and source it from `moneyReceived = payments + prepayments`. Keep expense and expected-cash cards readable and responsive.
4. Add browser assertion that the misleading card/value is absent and canonical cards remain.
5. Run frontend focused tests and relevant Playwright.

## Task 4 — Regression and evidence

1. Run Reports, Finance, Journey, Supplier, and Patient Finance integration suites against a randomized disposable `_test` PostgreSQL database.
2. Run backend and frontend TypeScript, lint, unit tests, and production builds.
3. Run relevant Owner financial browser flow.
4. Run `git diff --check`, inspect the complete diff, and verify the original checkout and 11 Shared Dialog files remain preserved.
5. Produce SHA-256 manifest and C-locale sorted candidate fingerprint.

No staging, commit, push, deployment, persistent database mutation, or migration changes are permitted.
