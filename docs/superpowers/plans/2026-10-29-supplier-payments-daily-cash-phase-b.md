# Supplier Payments & Daily Cash Phase B Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the minimum safe V1 supplier invoice/payment, allocation, correction, refund, and Daily Cash workflow without creating a second ledger.

**Architecture:** Keep supplier ownership inside the existing Suppliers module and reuse shared Finance command fingerprints, exact-money utilities, PostgreSQL transactions, Cash Day locks, references, and audit patterns. Add one forward-only migration for branch/date provenance and immutable financial events; extend current read models and Owner UI rather than adding a parallel Finance module.

**Tech Stack:** Node.js, Express, TypeScript, PostgreSQL, Knex, React, React Query, Vitest, Playwright.

**Spec:** `/Users/ahmedfathi/.codex/attachments/02625613-23ea-4c5a-bb01-4ef1698ec73a/Pasted text.txt`

## Global Constraints

- Existing Migrations 1–72 are immutable; all DB verification uses randomized `_test` databases only.
- No staging, commit, push, deployment, or persistent Development/UAT/Production mutation.
- Supplier financial mutations are OWNER-only and branch-scoped at the Backend.
- Use PostgreSQL NUMERIC and shared exact-money utilities; never authoritative JavaScript floating point.
- CASH supplier payments affect expected physical cash exactly once; allocations never affect cash.
- Preserve ambiguous legacy rows and exclude them from new branch cash automatically.
- Every financial behavior follows RED → GREEN TDD and atomic audit.
- Normal Cash Day close requires `actualCountedCash === expectedPhysicalCash`; Phase B does not implement exceptional non-zero-variance closure for any role.
- Every supplier refund references one posted, non-reversed Supplier Payment in the same Clinic/Supplier/Branch; cumulative refunds cannot exceed that payment's net amount and never mutate invoice allocations.
- Every CASH mutation uses lock order: command claim → Cash Day → Supplier/Payment → UUID-sorted Invoices → event writes → audit.
- Existing rows are DB-marked `LEGACY_UNRECONCILED`; ERP-recorded rows require Branch, business/payment dates, reference, and canonical command identity through DB constraints.

## Review Focus

- Lost HTTP response must recover the original payment without a second idempotency key.
- Concurrent Owner allocations must never exceed payment unallocated amount or invoice outstanding amount.
- Cash Day close racing a CASH supplier payment must serialize to one valid result.
- Reversal of an entry error must remain distinct from an actual supplier refund.
- A legacy payment without branch provenance must never alter a new branch Cash Day.

---

### Task 1: Additive Supplier Finance Schema

**Files:**
- Create: `backend/database/migrations/202610290001_supplier_payments_daily_cash.js`
- Modify: `backend/src/modules/suppliers/supplier.integration.test.ts`

**Interfaces:**
- Produces branch/date-aware invoices and payments, allocation events, payment reversals, allocation reversals, and actual supplier refunds.
- Preserves existing rows as explicitly legacy/ambiguous.

- [x] Write migration integration tests for fresh/upgrade shape, legacy preservation, composite ownership constraints, and exact positive amounts.
- [x] Run the focused test and confirm RED because Migration 73 does not exist.
- [x] Implement the forward-only additive migration, DB-enforced legacy/new provenance, composite scope constraints, and required indexes/constraint triggers.
- [x] Run the focused PostgreSQL test and confirm GREEN.

### Task 2: Deep Supplier Financial Module

**Files:**
- Modify: `backend/src/modules/suppliers/application/supplier.service.ts`
- Modify: `backend/src/modules/suppliers/infrastructure/knex-supplier.repository.ts`
- Modify: `backend/src/modules/suppliers/supplier.integration.test.ts`
- Modify: `backend/src/shared/finance-reference.ts`

**Interfaces:**
- Produces atomic `invoice`, `payment`, `allocatePayment`, `reverseAllocation`, `correctPayment`, `refundPayment`, and `verifyCommandOutcome` use cases.
- Reuses `financialCommandFingerprint`, exact-money utilities, command claims, Cash Day locks, and immutable audits.

- [x] Add RED PostgreSQL tests for CASH/electronic payments, partial/overpayment, later allocation, changed-intent replay, audit rollback, closed-day checks, concurrency, corrections, refunds, precision, and legacy isolation.
- [x] Run the focused suite and confirm the expected failures.
- [x] Replace unsafe writes with transaction-bound repository methods and exact projections.
- [x] Implement minimal command verification and immutable correction/refund events; payment correction reverses active allocations and the original entry atomically, then writes a separately identified replacement payment.
- [x] Run the focused suite and confirm GREEN.

### Task 3: HTTP and Permission Contracts

**Files:**
- Modify: `backend/src/modules/suppliers/supplier.controller.ts`
- Modify: `backend/src/modules/suppliers/supplier.routes.ts`
- Modify: `backend/src/modules/suppliers/supplier.integration.test.ts`

**Interfaces:**
- Produces authenticated Owner-only routes for posting, verification, later allocation, correction, and actual refund.
- Returns privacy-safe `403/404/409` errors and no DELETE route.

- [x] Add RED direct-HTTP tests for Owner access, Reception/Doctor denial, wrong branch, replay binding, and unknown outcomes.
- [x] Add the smallest route/controller surface needed by the approved flows.
- [x] Run focused HTTP tests and confirm GREEN.

### Task 4: Daily Cash and Owner Reports

**Files:**
- Modify: `backend/src/modules/journey/infrastructure/knex-journey.repository.ts`
- Modify: `backend/src/modules/journey/application/journey.service.ts`
- Modify: `backend/src/modules/journey/journey.integration.test.ts`
- Modify: `backend/src/modules/reports/report.service.ts`
- Modify: `backend/src/modules/reports/report.integration.test.ts`

**Interfaces:**
- Daily summary exposes supplier CASH payments/refunds/reversals separately and includes them exactly once in expected cash.
- Cash Day close rejects unresolved commands and every non-zero variance after a transactional recheck; exceptional variance closure stays deferred.
- Supplier outstanding uses net allocations, not gross payments.

- [x] Add RED tests for cash formula, close race, zero-variance requirement, branch scope, and report reconciliation.
- [x] Extend the existing projections without creating Expense or Cash Movement rows.
- [x] Run Journey/Reports PostgreSQL suites and confirm GREEN.

### Task 5: Owner Supplier UI and Recovery

**Files:**
- Modify: `frontend/src/features/suppliers/api/supplierApi.ts`
- Modify: `frontend/src/features/suppliers/pages/SuppliersPage.tsx`
- Create: `frontend/src/features/suppliers/model/supplierFinancialCommand.ts`
- Create: `frontend/src/features/suppliers/model/supplierFinancialCommand.test.ts`
- Modify/Create: relevant supplier Playwright specification under `frontend/e2e/`

**Interfaces:**
- Produces compact RTL Owner workflow for invoice branch, payment date/method, allocations, unallocated amount, review, recovery, corrections, and actual refunds.
- Persists pending command identity in sessionStorage and verifies before any retry.

- [x] Add RED unit tests for pending command identity/storage and stale outcome handling.
- [x] Implement the API/model and make unit tests GREEN.
- [x] Add RED Playwright coverage for CASH/electronic impact, overpayment, response loss, unauthorized role, and 390px layout.
- [x] Implement the compact existing-surface UI and make the browser journey GREEN.

### Task 6: Regression and Independent QA Handoff

**Files:**
- Modify only files proven necessary by a failing regression; each fix requires its own RED test first.

- [x] Run migration fresh/upgrade checks in disposable `_test` databases.
- [x] Run Supplier, Finance, Journey, Patient Finance, Reports, authorization, CRM, lifecycle, and orthodontic gates.
- [x] Run Backend TypeScript/build and full PostgreSQL suite.
- [x] Run Frontend unit tests, lint, typecheck/build, supplier browser tests, and relevant full-stack Playwright gates.
- [x] Run Impeccable detector once over changed UI targets.
- [x] Run `git diff --check`, create SHA-256 manifest/fingerprint, and request independent financial QA.
- [x] Do not commit; stop with `READY FOR INDEPENDENT QA` or exact blockers.
