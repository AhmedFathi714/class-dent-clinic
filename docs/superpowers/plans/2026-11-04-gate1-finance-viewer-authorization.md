# Gate 1 — Finance Viewer & Staff Authorization Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. The Owner forbids staging and commits in this task, so all commit steps are intentionally omitted.

**Goal:** Add an exclusive, Branch-scoped `FINANCE_VIEWER` role with a minimal read-only financial workspace while preserving all existing authorization, privacy, and finance invariants.

**Architecture:** A dedicated Finance Viewer Controller/Service/Repository projection owns the narrow response. A shared Backend role-combination policy protects employee creation, role changes, and authenticated-context reconstruction. Existing broad Reports, Patient Account, clinical, and mutation routes remain inaccessible.

**Tech Stack:** Express, TypeScript, Knex, PostgreSQL, React, React Query, React Router, Vitest, Playwright.

---

### Task 1: Capture RED authorization-policy tests

**Files:**
- Modify: `backend/src/modules/auth/auth.test.ts`
- Modify: `backend/src/modules/employees/employee.integration.test.ts`
- Create: `backend/src/modules/auth/domain/role-combination-policy.test.ts`

- [ ] Add a pure policy test proving `FINANCE_VIEWER + any other role` is rejected while `RECEPTION + CALL_CENTER` remains valid.
- [ ] Add account-role update tests for Viewer exclusivity, two equal Owners, and unchanged last-active-Owner protection.
- [ ] Add employee-creation tests for the same exclusivity rule.
- [ ] Add an auth-context test proving a directly corrupted mixed Viewer role set fails closed.
- [ ] Run focused tests and capture the expected RED failures.

### Task 2: Implement role catalog and exclusivity

**Files:**
- Create: `backend/database/migrations/202611040001_finance_viewer_role.js`
- Modify: `backend/database/seeds/001_auth_foundation.js`
- Create: `backend/src/modules/auth/domain/role-combination-policy.ts`
- Modify: `backend/src/modules/auth/application/account-admin.service.ts`
- Modify: `backend/src/modules/auth/application/auth.service.ts`
- Modify: `backend/src/modules/auth/domain/auth.repository.ts`
- Modify: `backend/src/modules/auth/infrastructure/knex-auth.repository.ts`
- Modify only the directly required employee service/repository contracts and adapters.

- [ ] Add `finance.viewer.read` and the exclusive role without user assignment.
- [ ] Validate requested role codes before employee creation or account role replacement.
- [ ] Validate reconstructed authenticated roles before serializing permissions or user context.
- [ ] Preserve operational multi-role support and Owner safeguards.
- [ ] Run focused role tests to GREEN.
- [ ] Verify Migration 75 on fresh and 74→75 disposable `_test` databases.

### Task 3: Lock the Viewer read model with RED PostgreSQL and HTTP tests

**Files:**
- Create: `backend/src/modules/finance/viewer/finance-viewer.integration.test.ts`
- Create or modify an Express authorization integration test under the Finance module.

- [ ] Build synthetic multi-Clinic, multi-Branch fixtures covering every event in the approved event matrix, Cash Days, approval statuses, and unrelated clinical/contact data.
- [ ] Assert the approved overview and transaction fields only.
- [ ] Assert canonical receipt arithmetic retains original later-reversed receipt events, reports reversal events separately, and uses the same event union for overview and transaction rows.
- [ ] Assert the exact patient identity allowlist: `patientName` and `fileNumber` only for patient-linked events; no `patientId`, link, external reference, reason/note, or contact/clinical data.
- [ ] Assert Branch and Clinic isolation, including invalid filter behavior.
- [ ] Assert zero writes to Charges, Payments, Credits, Refunds, Expenses, Cash Days, requests, and Audit Logs during GETs.
- [ ] Directly call finance mutations, broad Reports, Patient, clinical, user/role, export, and alternate routes and require `403`/safe `404` as appropriate.
- [ ] Capture the expected RED failures before the routes exist.

### Task 4: Implement the dedicated Backend projection

**Files:**
- Create: `backend/src/modules/finance/viewer/finance-viewer.types.ts`
- Create: `backend/src/modules/finance/viewer/finance-viewer.repository.ts`
- Create: `backend/src/modules/finance/viewer/knex-finance-viewer.repository.ts`
- Create: `backend/src/modules/finance/viewer/finance-viewer.service.ts`
- Create: `backend/src/modules/finance/viewer/finance-viewer.controller.ts`
- Create: `backend/src/modules/finance/viewer/finance-viewer.routes.ts`
- Modify: Backend app/router composition only where required to mount the module.
- Modify: Reports routing only if a router-level permission guard is needed for defense in depth.

- [ ] Require `finance.viewer.read`; validate Cairo calendar boundaries, a maximum 366-day range, and mandatory pagination.
- [ ] Resolve authorized Branches from current auth context before querying.
- [ ] Implement one canonical event-union query matching the documented matrix; derive overview group totals and paginated transaction rows from that same event definition.
- [ ] Select only approved columns and return no contact, clinical, HR, payroll, CRM, inventory, or permission data.
- [ ] Keep all endpoints read-only and return safe errors without existence or scope leaks.
- [ ] Run focused PostgreSQL/HTTP tests to GREEN.

### Task 5: Add the minimal RTL Viewer workspace with frontend RED→GREEN coverage

**Files:**
- Modify: `frontend/src/shared/types/auth.ts`
- Modify: `frontend/src/app/layout/navigation.ts`
- Modify: `frontend/src/features/auth/model/workspaceRouting.ts`
- Modify: `frontend/src/app/router/AppRouter.tsx`
- Create: `frontend/src/features/financeViewer/api/financeViewerApi.ts`
- Create: `frontend/src/features/financeViewer/pages/FinanceViewerPage.tsx`
- Create/modify focused unit tests for navigation, routing, API contract, and page behavior.
- Create/modify focused Playwright coverage for the real role flow.

- [ ] Read Impeccable `operate` and `craft-floor` guidance immediately before the UI edit.
- [ ] Write failing tests for the Viewer default route, exclusive navigation, response rendering, empty/error/loading states, and absence of mutation actions/forbidden links.
- [ ] Implement the compact RTL page using the existing Class Dent design system and responsive patterns.
- [ ] Use only authenticated allowed Branches in the filter and Backend-provided money strings.
- [ ] Prove direct forbidden routes remain blocked even if manually entered.
- [ ] Run the Impeccable detector and focused frontend tests to GREEN.

### Task 6: Live revocation and regression gates

- [ ] Use a normal session lifetime and the existing centralized authorization-status mechanism.
- [ ] Revoke Viewer role and Branch access server-side while the page is open; require cache/content removal within the existing bounded detection window.
- [ ] Restore authorized access and verify only current-scope data returns.
- [ ] Re-run Owner independent-session, Reception + Call Center, actor attribution, Doctor contact privacy, Patient security, Finance security, Reports authorization, Auth, and Staff tests.
- [ ] Run full Backend PostgreSQL regression on randomized disposable `_test` databases.
- [ ] Run frontend unit tests, TypeScript, lint, production build, relevant Playwright, and `git diff --check`.

### Task 7: Independent review and handoff evidence

- [ ] Request independent financial/security review of the complete diff.
- [ ] Resolve only verified Gate 1 findings, preserving scope.
- [ ] Record exact PASS/FAIL/SKIP counts, browser evidence, Migration 75 results, and remaining non-blocking findings.
- [ ] Generate a SHA-256 manifest for every changed source file using C-locale path order and hash the manifest for the candidate fingerprint.
- [ ] Confirm no staging, commit, push, deployment, persistent database access, original-checkout modification, or Gate 2 work occurred.
