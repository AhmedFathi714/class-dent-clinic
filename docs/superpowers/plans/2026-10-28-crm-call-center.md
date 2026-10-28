# CRM and Call Center Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add branch-secure Lead management, append-only communication history, follow-up queueing, explicit idempotent Lead-to-Patient conversion, and mobile Call Center workflows without duplicating Patient, Appointment, or Patient follow-up engines.

**Architecture:** Add a deep `crm` module that owns Leads and Lead communications behind one service interface. Conversion crosses a narrow Patient-registration adapter and uses deterministic idempotency so a crash or retry cannot create a second Patient. Existing Patient follow-ups remain in `journey`; the frontend presents both queues without changing their persistence model.

**Tech Stack:** Express, TypeScript, PostgreSQL, Knex, React, TanStack Query, Vite, Vitest, Playwright.

**Spec:** `docs/product/crm-leads.md`

## Global Constraints

- Preserve Prompt 02 authorization, Patient identity, file-number, clinical, and financial behavior.
- Backend permissions and branch scope are authoritative.
- Use disposable PostgreSQL databases ending in `_test` only.
- Do not commit, stage, push, deploy, or mutate persistent databases.
- Do not add automated messaging providers or Prompt 04 appointment changes.
- Preserve `qa-evidence/` unchanged.

## Review Focus

- Concurrent conversion retries must resolve to one Patient and one Lead conversion.
- Shared family phones must remain allowed while duplicate candidates are shown.
- Cross-branch direct IDs must return a non-disclosing authorization result.
- Delayed responses must not overwrite a newer Lead version or contact preference.
- `DO_NOT_CONTACT` must suppress follow-up actions without deleting history.

---

### Task 1: CRM schema, lifecycle, and permissions

**Files:**
- Create: `backend/database/migrations/202610280001_crm_leads.js`
- Create: `backend/src/modules/crm/crm.integration.test.ts`
- Create: `backend/src/modules/crm/crm.types.ts`

**Interfaces:**
- Produces: `crm_leads`, `crm_lead_communications`, and `leads.*` permissions for `OWNER` and `CALL_CENTER`.

- [ ] Write migration/integration tests for lifecycle constraints, shared phones, branch scope, append-only communication rows, and permission mappings.
- [ ] Run the focused test and verify RED because the tables/module do not exist.
- [ ] Add the forward-only migration with clinic/branch FKs, optimistic `version`, idempotency constraints, indexes, and lifecycle/contact checks.
- [ ] Run migration load and focused PostgreSQL tests to GREEN.

### Task 2: CRM backend module

**Files:**
- Create: `backend/src/modules/crm/crm.routes.ts`
- Create: `backend/src/modules/crm/crm.controller.ts`
- Create: `backend/src/modules/crm/crm.factory.ts`
- Create: `backend/src/modules/crm/application/crm.service.ts`
- Create: `backend/src/modules/crm/contracts/lead.repository.ts`
- Create: `backend/src/modules/crm/infrastructure/knex-lead.repository.ts`
- Modify: `backend/src/app.ts`
- Test: `backend/src/modules/crm/crm.integration.test.ts`

**Interfaces:**
- Produces: list/search/create/get/update/communicate/close/reopen/follow-up endpoints with clinic/branch authorization and safe projections.

- [ ] Add failing integration tests for creation/search, duplicate suggestions, lifecycle transitions, outcomes, retries, audit, branch/clinic negatives, and direct-ID access.
- [ ] Implement the repository adapter and CRM service with transaction-owned audit events.
- [ ] Mount authenticated CRM routes and run the focused suite to GREEN.

### Task 3: Explicit Lead conversion and booking handoff

**Files:**
- Create: `backend/src/modules/crm/contracts/patient-registration.ts`
- Create: `backend/src/modules/crm/infrastructure/patient-registration.adapter.ts`
- Modify: `backend/src/modules/crm/application/crm.service.ts`
- Modify: `backend/src/modules/crm/crm.factory.ts`
- Test: `backend/src/modules/crm/crm.integration.test.ts`

**Interfaces:**
- Consumes: `PatientService.create` and authorized Patient lookup.
- Produces: idempotent conversion to an existing authorized Patient or a newly registered Patient plus a booking handoff projection.

- [ ] Add failing tests for existing-Patient association, duplicate confirmation, new-Patient registration provenance, repeated/concurrent conversion, no file number, and no fabricated Appointment/Visit/Charge.
- [ ] Implement the narrow Patient-registration adapter and deterministic retry recovery.
- [ ] Run CRM and Patient 360 integration gates to GREEN.

### Task 4: Arabic RTL mobile Lead workspace

**Files:**
- Create: `frontend/src/features/call-center/api/crmApi.ts`
- Create: `frontend/src/features/call-center/pages/CallCenterLeadsPage.tsx`
- Create: `frontend/src/features/call-center/model/leadPresentation.ts`
- Create: `frontend/src/features/call-center/model/leadPresentation.test.ts`
- Modify: `frontend/src/app/router/AppRouter.tsx`
- Modify: `frontend/src/app/layout/navigation.ts`
- Modify: `frontend/src/features/call-center/pages/BookingWorkspacePage.tsx`

**Interfaces:**
- Consumes: CRM endpoints and existing booking route state.
- Produces: searchable Lead list/editor, communication history/actions, follow-up filters, conversion matching, and booking handoff.

- [ ] Add failing unit tests for labels, queue state, and permission-safe navigation.
- [ ] Implement loading, empty, error, retry, version-conflict, DNC, and permission-denied states using existing Class Dent tokens.
- [ ] Run frontend unit tests, typecheck, lint, and build to GREEN.

### Task 5: Real browser and regression verification

**Files:**
- Create: `frontend/e2e/crm-call-center.spec.ts`
- Modify only if a verified defect requires it: existing Call Center test fixtures.

**Interfaces:**
- Consumes: real React routes, Express CRM/Patient/Journey modules, and isolated PostgreSQL fixtures.

- [ ] Add a mobile browser journey from Lead creation through contact, follow-up, conversion, booking handoff, and refresh persistence.
- [ ] Add negative browser checks for Confirmation Agent navigation and cross-branch access.
- [ ] Run CRM PostgreSQL, Patient 360, Journey, Finance/clinical security, frontend unit, Playwright, TypeScript, lint, build, and `git diff --check` gates.
- [ ] Inspect the final diff, current fingerprint, and Git status without staging or committing.
