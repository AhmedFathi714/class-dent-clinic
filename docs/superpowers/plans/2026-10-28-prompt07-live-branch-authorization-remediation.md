# Prompt 07 Live Branch Authorization Remediation Plan

**Spec:** Prompt 07 P1 Security Remediation — Live Branch Authorization for Clinical Visit Mutations

**Scope:** Close the verified stale-authorization defect in existing Journey clinical mutations only. Preserve the current Treatment Plan, Orthodontic, Reception, Finance, RBAC, and audit contracts. No migration, new module, staging, commit, persistent database access, or Prompt 08 work.

## Plan

- [x] Reproduce the P1 through real Express HTTP and disposable PostgreSQL with a fresh/stale Doctor request context, proving the currently known Branch B Visit remains mutable after branch revocation.
- [x] Add one deep repository authorization boundary that derives the target branch from the locked Appointment/Visit/Orthodontic record and validates current database-backed user, Doctor, employee, role, permission, `user_branches`, and `employee_branches` state in the same transaction.
- [x] Apply that boundary to all Doctor clinical mutation paths: start, draft/notes/chart/plan save, case review, cashier handoff, completion, interruption, Visit addendum, Orthodontic case creation, and Orthodontic addendum.
- [x] Add direct HTTP PostgreSQL regressions for authorized, revoked, cross-branch, nonexistent, cross-clinic, inactive, permission-revoked, mixed-role, forged-input, no-write, concurrent-revocation, and Branch A continuity scenarios.
- [x] Run focused Journey/Treatment Plan/Finance/privacy regressions, then the applicable backend/frontend/browser gates and candidate integrity checks.

## Design seam

`JourneyService` remains the use-case orchestrator. `KnexJourneyRepository` owns the live database authorization query because it must join trusted target rows to current authorization records and participate in the existing transaction/row-lock boundary. Controllers continue to expose the current API contract and do not duplicate authorization logic.

Denied access will use the existing non-disclosing not-found contract. Existing early permission checks remain defense in depth; the database-backed mutation guard is authoritative for current branch and employment authorization.

## Disaster Review

- **Revocation race:** an authorization check outside the mutation transaction could pass immediately before access is revoked. The guard must lock the target and matching authorization rows inside the same transaction; a revocation that wins first causes denial, while a mutation already holding the locks completes under the authorization state that existed when it began.
- **Partial clinical/financial writes:** authorization must run before Visit versions, plans, executions, handoffs, audits, Charges, or Billing Units are written; rejection must roll back without side effects.
- **Information disclosure:** different errors for known and unknown Visit IDs could expose Patient/Visit existence. Both must return the same non-disclosing response shape.
- **Mixed-role bypass:** RECEPTION permissions on the same account must not satisfy a Doctor mutation. The live guard must require the active `DOCTOR` role and the exact clinical permission.
- **Wrong branch source:** trusting request payload or stale token branch lists would preserve the defect. The target branch must come only from the locked Appointment/Visit/Orthodontic database row.
- **Over-broad fix:** changing shared Reception or Owner operations could break check-in, cashier, or approved administrative workflows. Only Doctor clinical mutation entry points receive the new guard.
- **Deadlock/load risk:** broad or inconsistent lock ordering can deadlock under concurrent revocation. Queries will use one consistent target-to-authorization lock path and focused indexes already present; concurrency tests will verify the behavior.
- **Historical corruption:** no backfill or migration is needed because this is an authorization-boundary correction, not a schema or data-model change.

## Review focus

- The current database state, rather than stale `AuthContext`, is the final authorization source for every Doctor clinical mutation.
- The target branch is server-derived and locked.
- Denial is indistinguishable from a missing target and produces zero clinical, audit, or financial writes.
- Prompt 07 plan versioning, Treatment Billing idempotency, and existing Reception operations remain unchanged.
