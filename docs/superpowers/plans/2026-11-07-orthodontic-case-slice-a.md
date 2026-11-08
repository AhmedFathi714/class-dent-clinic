# Orthodontic Case Slice A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the branch-safe clinical diagnostic and treatment-proposal journey for the existing Orthodontic Case.

**Architecture:** Extend the Journey module at its existing appointment-authorized seam. Persist diagnostic requests/results and versioned proposals in additive tables, derive the workflow stage in the read projection, and add a compact Doctor-only RTL workflow to the existing case page.

**Tech Stack:** Express, TypeScript, Knex, PostgreSQL, React, TanStack Query, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-07-orthodontic-case-slice-a-design.md`

## Global Constraints

- Reuse existing Patient, Appointment, Visit, Document, Treatment Plan, and Finance modules.
- No Doctor financial/contact projection and no Finance mutation.
- Disposable `_test` databases only; no persistent database access.
- No staging, commit, push, merge, or deployment.
- Preserve the production document-upload fail-closed policy.

## Review Focus

- Cross-patient/cross-branch Attachment IDs must fail without revealing the target.
- Stale Case versions must produce no diagnostic, proposal, or audit partial write.
- A quarantined or non-diagnostic Attachment must never become a diagnostic result.
- A proposal must remain impossible while any request lacks Doctor review.
- Workspace responses must remain free of contact and financial fields.

### Task 1: Diagnostic lifecycle module depth

**Files:**
- Create: `backend/database/migrations/202611070001_orthodontic_case_diagnostics.js`
- Modify: `backend/src/modules/journey/application/journey.service.test.ts`
- Modify: `backend/src/modules/journey/journey.integration.test.ts`
- Modify: `backend/src/modules/journey/application/journey.service.ts`
- Modify: `backend/src/modules/journey/infrastructure/knex-journey.repository.ts`
- Modify: `backend/src/modules/journey/journey.controller.ts`
- Modify: `backend/src/modules/journey/journey.routes.ts`

**Interfaces:**
- Produces appointment-scoped `requestOrthodonticDiagnostic`, `linkOrthodonticDiagnosticResult`, `reviewOrthodonticDiagnostic`, and `proposeOrthodonticTreatment` commands.
- Produces `diagnostics`, `diagnosticAttachments`, `currentProposal`, and derived `workflowStage` in the existing workspace projection.

- [ ] Write service and PostgreSQL tests for authorization, stale versions, lifecycle ordering, attachment identity, audit, and zero financial writes.
- [ ] Run the focused tests and verify the missing interfaces fail RED.
- [ ] Add the forward migration and minimal Journey implementation.
- [ ] Run focused tests GREEN and verify migration load/down safety.

### Task 2: Doctor workflow UI and full-stack contract

**Files:**
- Modify: `frontend/src/features/journey/api/journeyApi.ts`
- Modify: `frontend/src/features/clinical/pages/OrthodonticCasePage.tsx`
- Create: `frontend/src/features/clinical/components/OrthodonticDiagnosticWorkflow.tsx`
- Modify: `frontend/e2e/ortho-e2e-001.spec.ts`
- Modify: `docs/product/orthodontics.md`

**Interfaces:**
- Consumes the Task 1 workspace projection and commands.
- Produces a compact RTL Doctor flow with field-specific validation and preserved server history.

- [ ] Write the browser assertions for request, result link, review, proposal, reload persistence, and absence of financial/contact data.
- [ ] Run the browser target RED when an isolated PostgreSQL runtime is available.
- [ ] Implement the API types/client and focused workflow UI.
- [ ] Run frontend unit/type/build checks and the full-stack target where infrastructure permits.

### Task 3: Verification and handoff

**Files:** No new production files.

- [ ] Run backend unit, isolated integration, frontend unit, typecheck/build, detector, and whitespace checks.
- [ ] Review the complete diff against the spec and record exact PASS/FAIL/SKIP evidence.
- [ ] Produce the changed-file SHA-256 manifest and aggregate fingerprint without staging.
