# Class Dent Core V1 Release Stabilization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. Do not commit; the user reserved commit authorization.

**Goal:** Produce a verified Core V1 release candidate that keeps the approved clinic workflows active, keeps paper transcription recoverable but out of the release, and is ready for independent QA.

**Architecture:** Keep migrations 1–75 and the digital Doctor workflow authoritative. Remove paper transcription from every active release boundary while preserving the pre-change implementation in the verified external snapshot; retain unrelated safety and release improvements. Verify only against disposable `_test` databases.

**Tech Stack:** React, TypeScript, Express, Knex, PostgreSQL, Vitest, Playwright.

**Spec:** Current Class Dent V1 release-resume brief, 2026-11-05.

## Global Constraints

- Preserve `/private/tmp/class-dent-v1-preservation-20261105.hfnuLe` as the recovery source for the original 34-file WIP.
- Never access a persistent database or the Desktop checkout.
- Do not commit, push, merge, deploy, weaken assertions, or use real patient data.
- Supplier Finance, Doctor digital workflows, finance/refunds/daily cash and role authorization remain active.

## Review Focus

- Reception must have no paper-transcription permission or action while normal waiting and handoff flows remain usable.
- Owner navigation must expose Supplier Finance and hide only genuinely deferred modules.
- Migration discovery and fresh-database verification must stop at migration 75.
- Finance Viewer exclusivity and document-upload fail-closed behavior must remain intact.
- Release verification must use disposable databases ending in `_test` and reconcile financial results.

---

### Task 1: Lock the V1 surface contract

**Files:**
- Modify: `frontend/src/app/layout/navigation.test.ts`
- Test: `frontend/src/app/layout/navigation.test.ts`

- [ ] Change the navigation expectation so an authorized Owner sees `الموردون` while deferred Inventory, daily supplies, Team and Payroll remain hidden.
- [ ] Run the focused test and verify RED against the current candidate.

### Task 2: Remove paper transcription from active release boundaries

**Files:**
- Modify: seed, Journey routes/controllers/services/repository/types/tests, Reception UI, Journey API/types, lifecycle gate, fresh-database verification and paper-specific E2E coverage.
- Preserve: digital Doctor workflow and migrations 1–75.
- Archive: migration 76 and standalone paper UI/model implementation outside active migration/source discovery.

- [ ] Remove the active permission, endpoints, UI actions, lifecycle dependencies and migration-76 table requirements.
- [ ] Keep the recovered paper implementation in the external snapshot.
- [ ] Run focused Backend/Frontend tests and TypeScript checks.

### Task 3: Finish independent release improvements

**Files:**
- Modify: `frontend/src/app/layout/navigation.ts`, release docs, `README.md`, `.env.example` and any mixed paper copy.
- Preserve: Finance Requests prominence, Finance Viewer reservation, document capabilities/fail-closed upload.

- [ ] Restore Supplier Finance navigation and pass the RED test from Task 1.
- [ ] Correct release scope and operational runbook without claiming deployment approval.
- [ ] Add safe placeholder-only root environment guidance.

### Task 4: Verify the release candidate

- [ ] Run Backend and Frontend unit/build/lint/typecheck suites.
- [ ] Run isolated PostgreSQL integration suites and all named full-stack gates.
- [ ] Run production-built smoke and synthetic backup/restore rehearsal.
- [ ] Run Impeccable detection on changed UI targets.
- [ ] Generate a SHA-256 source manifest and overall fingerprint.

### Task 5: Independent-QA handoff

- [ ] Reconcile results against the review focus.
- [ ] Report role functionality, exact test evidence, deployment readiness and remaining external blockers.
