# Staff Onboarding Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the minimum V1 staff-onboarding gaps for live authorization transitions, invited-account identity correction, production SMTP safety, and privacy-safe delivery auditing.

**Architecture:** Keep authorization authority in the existing Express auth module and use the existing two-second status revalidation as the source of truth. Add one transactional repository operation for invited identity correction, deepen the SMTP adapter so transport safety is configured in one place, and keep the frontend changes limited to a router transition guard and the existing Team profile surface.

**Tech Stack:** Express, TypeScript, Knex/PostgreSQL, Nodemailer, React, React Router, TanStack Query, Vitest, Playwright.

**Spec:** User-supplied `CLASS DENT — FINAL STAFF ONBOARDING REMEDIATION` brief dated 2026-11-16.

## Global Constraints

- Do not mutate or rebuild the running Staff UAT on ports 5198/3118 or PostgreSQL 55434.
- Use disposable PostgreSQL databases and separate browser runtimes only.
- Do not add account relinking or active-account email reassignment.
- Do not log credentials, tokens, URLs containing tokens, cookies, or unnecessary PII.
- Do not stage, commit, push, merge, deploy, or add a migration unless schema evidence requires it.

## Review Focus

- A stale authorized response completing after a scope change must not restore protected cache data.
- Concurrent invited-identity corrections must preserve uniqueness and leave only the latest invitation usable.
- Production SMTP with neither implicit TLS nor required STARTTLS must fail closed.
- Delivery failure audits must describe bounded failure classes without raw provider errors or recipient addresses.
- Branch removal and reassignment must route the active browser to an authorized workspace and deny prior-branch data.

---

### Task 1: Authorization transition routing

**Files:**
- Modify: `frontend/src/features/auth/model/workspaceRouting.ts`
- Modify: `frontend/src/features/auth/model/workspaceRouting.test.ts`
- Create: `frontend/src/features/auth/guards/AuthorizationTransitionRedirect.tsx`
- Modify: `frontend/src/app/router/AppRouter.tsx`
- Test: `frontend/e2e/team.spec.ts`

**Interfaces:**
- Consumes: `authorizationScopeKey`, `CurrentUser.permissions`, and `defaultWorkspace()`.
- Produces: a router guard that redirects only after a verified authorization-scope transition.

- [x] Write failing unit and browser assertions for role/branch scope changes.
- [x] Verify RED against the current `/unauthorized` behavior.
- [x] Implement the minimal transition redirect while preserving fail-closed cache clearing.
- [x] Verify unit and real-browser GREEN, including a no-landing permission set.

### Task 2: Invited account identity correction

**Files:**
- Modify: `backend/src/modules/auth/contracts/auth.repository.ts`
- Modify: `backend/src/modules/auth/infrastructure/knex-auth.repository.ts`
- Modify: `backend/src/modules/auth/application/account-admin.service.ts`
- Modify: `backend/src/modules/auth/account-admin.controller.ts`
- Modify: `backend/src/modules/auth/auth.routes.ts`
- Modify: `backend/src/modules/auth/contracts/security-audit-writer.ts`
- Modify: `backend/src/modules/auth/infrastructure/postgres-security-audit-writer.ts`
- Modify: `backend/src/modules/auth/auth.test.ts`
- Modify: `backend/src/modules/auth/auth.integration.test.ts`
- Modify: `frontend/src/features/auth/api/authApi.ts`
- Modify: `frontend/src/features/auth/api/authApi.test.ts`
- Modify: `frontend/src/features/team/pages/TeamProfilePage.tsx`
- Test: `frontend/e2e/team.spec.ts`

**Interfaces:**
- Consumes: Owner `users.manage`, existing invitation token service, global email and clinic username uniqueness.
- Produces: `PATCH /api/auth/users/:userId/invited-identity` with `{ email, username }` and an updated `ManagedUser`.

- [x] Write failing service/API/PostgreSQL tests for normalization, active-account rejection, collision, token invalidation, concurrency, and secret-free audit.
- [x] Verify RED before adding the endpoint.
- [x] Implement one transactional row-locked correction that invalidates prior one-time tokens and creates the replacement invitation.
- [x] Add the narrow Team profile form shown only for `INVITED` accounts.
- [x] Verify GREEN and confirm old invitation/reset tokens fail.

### Task 3: SMTP transport safety and delivery audit

**Files:**
- Modify: `backend/src/modules/auth/contracts/email-sender.ts`
- Modify: `backend/src/modules/auth/infrastructure/smtp-email-sender.ts`
- Create: `backend/src/modules/auth/infrastructure/smtp-email-sender.test.ts`
- Modify: `backend/src/modules/auth/application/account-admin.service.ts`
- Modify: `backend/src/modules/auth/application/auth.service.ts`
- Modify: `backend/src/modules/employees/application/employee.service.ts`
- Modify: `backend/src/modules/auth/auth.test.ts`
- Modify: `backend/src/modules/employees/employee.integration.test.ts`
- Modify: `.env.example`
- Modify: `backend/.env.example`

**Interfaces:**
- Consumes: SMTP environment configuration and the existing `EmailSender` seam.
- Produces: explicit timeouts, TLS/certificate enforcement, optional Reply-To, bounded failure classification, and safe audit metadata.

- [x] Write failing configuration and service tests for unsafe production transport, timeout values, Reply-To, and failure audit classification.
- [x] Verify RED against the current permissive adapter and silent failure paths.
- [x] Implement minimal validated transport configuration and error classification.
- [x] Record initial, resend, correction, admin-reset, and self-service failure outcomes without PII or secrets.
- [x] Verify GREEN and preserve anti-enumeration behavior.

### Task 4: Integrated isolated verification and candidate identity

**Files:**
- Modify only test fixtures/scripts if a reproducibility defect is proven.
- Create evidence only under ignored `.uat-evidence/`.

**Interfaces:**
- Consumes: completed Tasks 1–3.
- Produces: test evidence, source manifest, and SHA-256 fingerprint for Independent QA.

- [x] Apply all migrations to a fresh randomized `_test` database and create two synthetic branches.
- [x] Run backend auth, employee, privacy, and SMTP tests.
- [x] Run frontend auth/team tests, typecheck, lint, and production builds.
- [x] Run invitation and two-branch Playwright journeys sequentially.
- [x] Run full backend/frontend and active V1 regression gates, reporting PASS/FAIL/SKIP truthfully.
- [x] Run `git diff HEAD --check`, compute a complete changed-source manifest/fingerprint, and confirm Staff UAT remained untouched.
