# V1 Essential Fixes Implementation Plan

> **For Codex:** Execute this plan inline with test-driven development. Do not commit, stage, push or deploy before independent QA approval.

**Goal:** Produce one isolated, verified V1 candidate that closes the confirmed schedule, document-upload, multi-role workspace and greeting defects while preserving onboarding security.

**Architecture:** Keep schedule rules in the schedule/journey application services, document policy in the document service, and UI workspace state in the auth presentation layer. Reuse existing Settings and RBAC endpoints; do not create parallel configuration or authorization paths.

**Tech Stack:** Express + TypeScript + Knex/PostgreSQL, React + TypeScript + TanStack Query, Vitest, Playwright.

---

### Task 1: Missing booking-window setup state

**Files:**
- Modify: `backend/src/modules/schedules/application/schedule.service.ts`
- Modify: `backend/src/modules/journey/application/journey.service.ts`
- Modify: `backend/src/modules/schedules/schedule.integration.test.ts`
- Modify: `frontend/src/features/journey/api/journeyApi.ts`
- Modify: `frontend/src/features/doctors/pages/DoctorsPage.tsx`
- Modify: `frontend/src/features/operations/pages/OwnerDashboardPage.tsx`
- Add focused frontend tests beside the affected presentation code.

Add failing tests for the absent effective booking window, implement the typed error and per-Doctor setup state, then verify genuine schedule validation still fails with its original codes.

### Task 2: Patient-scoped document upload policy

**Files:**
- Modify: `backend/src/modules/documents/document.service.ts`
- Modify: `backend/src/modules/documents/document.controller.ts`
- Modify: `backend/src/modules/documents/document.routes.ts`
- Modify: `backend/src/modules/documents/document.integration.test.ts`
- Modify: `frontend/src/features/patients/api/documentApi.ts`
- Modify: `frontend/src/features/patients/components/PatientDocumentsPanel.tsx`
- Add focused frontend tests for category projection and safe errors.

Add RED policy/API tests, expose only patient-authorized categories, retain command-side rechecks and ClamAV fail-closed behavior, and replace misleading document-not-found copy with safe operation-specific messages.

### Task 3: Workspace switcher and Cairo greeting

**Files:**
- Modify: `frontend/src/features/auth/model/workspaceRouting.ts`
- Modify: `frontend/src/features/auth/model/workspaceRouting.test.ts`
- Modify: `frontend/src/features/auth/model/authContext.ts`
- Modify: `frontend/src/features/auth/providers/AuthProvider.tsx`
- Modify: `frontend/src/app/layout/navigation.ts`
- Modify: `frontend/src/app/layout/Sidebar.tsx`
- Modify: `frontend/src/app/layout/Topbar.tsx`
- Modify: `frontend/src/app/layout/AppShell.tsx`
- Modify: `frontend/src/app/router/AppRouter.tsx`
- Add: `frontend/src/features/auth/pages/WorkspaceSelectionPage.tsx`
- Modify: `frontend/src/features/operations/pages/OwnerDashboardPage.tsx`
- Add: `frontend/src/features/auth/model/greeting.ts`
- Add focused model/component tests.

Write model tests first for single-role, Reception + Call Center, session retention, invalidated selection and Cairo-local greeting. Multi-role login must land on an explicit chooser instead of `available[0]`; protected direct links stay gated until selection. Then connect one canonical selector to navigation, landing and greeting without modifying Backend privileges.

### Task 4: Onboarding integration audit

**Files:**
- Reuse existing auth/employee/migration tests; modify only if an independently reproduced integration defect remains.

Verify unique normalized usernames, optional email, authorized multi-role/branch assignment, 48-hour temporary credentials, mandatory first-login password change, reissue audit/session revocation, and MANUAL_ONLY separation from SMTP.

### Task 5: Browser gates and release handoff

**Files:**
- Add/modify focused Playwright specs only where necessary.
- Add: `docs/release-handoffs/v1-essential-fixes/INDEPENDENT-QA-HANDOFF.md`
- Generate: `docs/release-handoffs/v1-essential-fixes/source-manifest.sha256`

Run disposable PostgreSQL migrations and focused suites, resolve the affected Chromium flows without skips, run frontend/backend typecheck/build/lint and artifact/whitespace checks, review the full diff, and freeze the unstaged candidate fingerprint for independent QA.
