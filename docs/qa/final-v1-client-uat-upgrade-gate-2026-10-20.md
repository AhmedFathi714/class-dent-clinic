# CLASS DENT — FINAL V1 QA / CLIENT UAT UPGRADE GATE

**Date:** 2026-10-20 EEST  
**Role:** Independent Principal QA Engineer / Release Safety Reviewer  
**Final recommendation:** **IMPLEMENTATION REQUIRED — VERIFIED DEFECTS**

The connected Orthodontic browser lifecycle and the 58→60 database upgrade both pass independently. Client UAT must not be upgraded yet because two P1 finance-safety defects remain: an assigned Doctor can create financial terms and Charges through a clinical permission, contrary to the current product authorization contract; and a branch-scoped Finance read can mature FIXED_DATE debt in other branches with no attributable actor. Client UAT approval would not constitute Production approval.

## 1. Reviewed release candidate

- Repository: `/Users/ahmedfathi/Desktop/class-dent-project`
- Branch: `feature/backend-setup`
- HEAD: `b6b15520ddf9311ca22f0d14305509243405fa6e`
- Tracked diff SHA-256 before this report: `b536d39116699febf9ce185b698ca4192876a711aee27b1bd4644b4fe50a608c`
- Aggregate non-ignored untracked-content SHA-256 before this report: `dbfe853bf1e63638ef73244e99829b43bdfab180046eb370b4255df30ca7d194`
- Migration 59 SHA-256: `7c7b9b7b3438d0dd91766fd2f9839be9cac39dc067d9c672a5fddc52f24a66fe`
- Migration 60 SHA-256: `7f8c98f37912758892714fa6817e2087184eb5cef965cc7fae5fd3eccdc0bb60`
- ORTHO-E2E-001 spec SHA-256: `ccd2b40bc01f32048821b772a928dc28745f9d305722635df8e1f51abe063217`
- ORTHO-E2E runner SHA-256: `662578c5fffb00af964d87c29e9eeaaabf8b3a379a2cd21de56011867bc8e8e1`
- 58→60 runner SHA-256: `06b48bdeca1f1283a9cac0bc60f38e7fa32e51272ce83615ff9b7c84b2c84ab9`
- `git diff --check`: PASS

HEAD alone does not identify this release candidate because the implementation is a large uncommitted worktree. The fingerprints above are required for review and any later authorization.

No application code, migration, persistent Human UAT row, commit, push, reset, deployment, or Production state was changed. QA created an ignored local backup and ignored evidence artifacts, used disposable `_test` databases, and added only this report to the reviewable worktree.

## 2. Environment and persistent Human UAT state

The persistent Human UAT database was accessed only inside read-only transactions:

- database: `class_dent_v1_human_uat`
- server: local PostgreSQL on port 5432
- database user: `postgres`
- transaction mode: `read_only=on`
- migrations: 58
- last migration: `202610170006_catalog_v2_restoration_pricing.js`
- Charges: 74
- Payments: 20
- Payment Allocations: 21
- Visits: 19
- Audit rows: 461
- Orthodontic attendance Due Events: 2

The final snapshot matched the opening snapshot. Persistent Human UAT was not mutated.

### Fresh current backup

- file: `backend/.db-backups/human-uat-2026-10-20T19-13-47-877Z.dump`
- local creation time: `2026-10-20T22:13:48+0300`
- size: 672,037 bytes
- SHA-256: `cfa8d0dd5952875f37061742142f3c0738aaf44e80fa87661e4107331cddc1bb`
- restore verification: PASS against nine source/restored table counts

The older 2026-10-19 snapshot independently restored with 73 Charges and 19 Payments. The current backup restored with 74 Charges and 20 Payments. The additional current records are one matched 150 EGP Charge and one matched 150 EGP Payment; total outstanding remains 48,800 EGP before Migration 59 in both snapshots. The reported difference is therefore snapshot age, not a current database inconsistency.

## 3. ORTHO-E2E-001 independent result

**PASS.** The test was executed twice on independently created disposable PostgreSQL databases with the real React/Vite frontend and Express backend. Business operations were performed through visible UI actions and real HTTP endpoints; no patient, Orthodontic Case, Agreement, Appointment, or Visit was pre-seeded. Seed data supplied only clinic configuration, users, roles, Doctor schedule, and Service catalog references.

### Browser evidence

The UI performed this continuous sequence:

1. Call Center registered a synthetic Patient and booked an Orthodontic examination from real availability.
2. Reception checked in, issued the Patient file, and collected the 150 EGP examination Charge.
3. The assigned Doctor created the Orthodontic Case, reviewed health information, started the Visit, and created the Treatment Plan.
4. Reception drafted and recorded acceptance of the 11,700 EGP Orthodontic Agreement; Owner activated it.
5. Doctor sent the same Visit to cashier; Reception collected the 900 EGP down payment and returned the same Visit to Doctor.
6. Doctor recorded a PARTIAL Clinical Execution, completed the Visit, and requested Orthodontic follow-up.
7. Reception completed checkout without a second checkout action.
8. Owner assigned the unassigned follow-up; Call Center booked it through real availability.
9. Reception checked in the qualifying follow-up, creating one attendance Due Event, and collected one 900 EGP installment.
10. Owner opened the real Finance Reports surface and saw down-payment and follow-up settlement sections.

The test contains no direct `fetch` business mutation, request-context mutation, or mocked business endpoint. `waitForResponse` observes responses initiated by clicks; it does not create them.

### Independent SQL reconciliation

| Evidence | Actual |
|---|---:|
| Synthetic Patient rows | 1 |
| Issued Patient files | 1 |
| Posted receipts | 3 |
| Receipt references | exam 150, down payment 900, attendance installment 900 |
| Total collected | **1,950.00 EGP** |
| Payment Allocations | 3 |
| Initial examination Charges | 1 |
| Agreement Charges | 2 |
| Performed-service Charges | **0** |
| Clinical Executions | 1 |
| Attendance Due Events | **1** |
| Reception handoffs | 1 |
| Follow-up tasks | 1 |
| Appointments | 2 |
| Overlapping follow-up Appointments | 0 |
| File-issuance audit rows | 1 |
| Follow-up reassignment audit rows | 1 |
| Finance review requests | 0 |
| Completed initial Appointments | 1 |

This confirms no duplicate clinical Charge, receipt, allocation, attendance maturity, Appointment overlap, review request, or checkout completion. The initial Appointment finished once; the follow-up remained correctly `ARRIVED` after installment collection because the test stops before a second clinical Visit.

## 4. Migration 60 and Treatment Billing Unit review

### Clinical identity and partial execution

| Requirement | Result | Evidence |
|---|---:|---|
| Same Service on different teeth/Plan Items | PASS | Plan Item identity replaces Service-only identity; DB accepts three independently identified lines for the same Service, including two different teeth and an explicitly separate repeat item. |
| PARTIAL across multiple Visits | PASS | Three executions persisted as PARTIAL → PARTIAL → COMPLETE. |
| Durable Plan Item identity | PASS | Clinical Execution links Visit line, Plan Item, plan version, Patient, author, and optional Billing Unit. |
| No continuation Charge | PASS | UPFRONT Charge remained one; PARTIAL continuation produced no new Charge; completion produced the one completion-term Charge. |
| Completion state | PASS | Plan Item moved PLANNED → IN_PROGRESS → COMPLETED with revisions and optimistic plan versioning. |
| UPFRONT | PASS | Created once on Billing Unit activation and blocked clinical execution until fully settled. |
| PLAN_ITEM_COMPLETION | PASS | Matured once only on COMPLETE, not PARTIAL. |
| FIXED_DATE | PASS for idempotency/timezone | Matured at Cairo calendar-date boundary once; concurrent reads created one Charge. |
| Orthodontic attendance isolation | PASS | Clinical Execution does not create an attendance Due Event; the E2E produced exactly one event only at qualifying follow-up check-in. |
| Prepayment/Credit Application | PASS through canonical Finance path | Treatment-term Charges use the same outstanding Charge projection; Credit Application creates no second receipt. No automatic future-credit application was added. |
| Refund/history compatibility | PASS by shared immutable Finance model | The new Charge source participates in existing allocations, Refunds, adjustments, ledger, and reports without rewriting old rows. |
| Transaction boundaries | PASS except read-trigger design below | Activation, Visit completion, and each lazy maturity operation are transactional. |
| Concurrent activation | PASS | Two concurrent identical activations returned one Billing Unit and one UPFRONT Charge. |

Migration 60 is additive on upgrade. Existing Visit lines remain valid with null new identity columns; existing Charges retain null `treatment_payment_term_id`. New tables were empty on the current restored Human UAT snapshot.

## 5. Verified P1 finance defects

### FIN-AUTH-001 — Doctor can create debt through a clinical permission

**P1 — release blocker.** `TreatmentBillingService.activate` requires only `treatment_plans.manage`, a Doctor permission. It then requires the actor to be the assigned Doctor and inserts the Billing Unit, payment terms, and an immediate UPFRONT Charge. The Doctor UI exposes “اعتماد السعر وشروط السداد” and calls this endpoint.

This conflicts with the current Finance product contract: Doctor and Call Center have no financial mutation authority. It also prevents Owner or Reception from performing the activation because the service requires the assigned Doctor profile. A Treatment Plan permission must not authorize creating financial debt.

Required resolution: Owner/Product must explicitly confirm who records administrative acceptance and activates financial terms. Backend must enforce a dedicated financial permission and the approved role rule; Frontend visibility must follow that rule. Existing clinical Plan management must remain separate.

### FIN-MAT-001 — Branch-scoped read mutates debt outside the actor's branch

**P1 — release blocker.** A fresh-database probe created a due FIXED_DATE term in Branch B and called `collectionOverview` with a Reception context scoped only to Branch A and with view permission only.

Actual result:

- returned Branch B collection rows: 0;
- Branch B term changed `PLANNED → DUE`;
- one Branch B Charge was inserted;
- a concurrent retry inserted no duplicate;
- one maturity audit row was created with `actor_user_id = null`.

The endpoint performs a clinic-wide maturity scan before applying branch filtering to the returned read model. Patient Account similarly mutates during a read. A context with no Finance view permission was rejected before mutation, but a branch-scoped authorized viewer can mutate financial state outside their authorized branch.

Reports do not invoke the maturity operation. Therefore a due FIXED_DATE term can be absent from Reports until someone opens Patient Account or Collection, after which the same Reports change. This makes read-model consistency depend on unrelated user navigation.

Required resolution: move calendar maturity to an explicit authorized system operation/job with attributable system execution and branch-safe scope, or obtain a documented alternative Product/Architecture decision. Reads must not silently create cross-branch financial history.

## 6. Owner permission review

**PASS.** A freshly migrated and seeded database contained exactly one `followups.assign` mapping for Owner and zero mappings for non-Owner roles. Backend reassignment requires `followups.assign`, locks the task, validates the target employee against active account, CALL_CENTER role, `followups.manage`, employee branch, user branch, and task branch, then audits the reassignment.

Call Center can manage only assigned tasks and cannot view unassigned work. Reception can book a task but cannot reassign it. ORTHO-E2E confirmed one Owner reassignment and one audit row. The UI gate is supplementary; Backend permission remains authoritative.

## 7. Current Human UAT 58→60 rehearsal

The fresh current backup was restored only into disposable `_test` databases.

### Successful upgrade

- migration count: 58 → 59 → 60;
- original financial and clinical tables changed by row count/content: none;
- preserved Charges: 74 / 97,800 EGP;
- preserved posted Payments: 20 / 44,000 EGP;
- preserved Refunds: 1 / 150 EGP;
- preserved Patients, Appointments, Visits, Visit service lines, Plans, Plan Items, Plan revisions, Orthodontic Cases, notes, and audit rows: byte-canonical fingerprints unchanged after excluding only new nullable columns;
- new Billing Units, Payment Terms, and Clinical Executions: 0 / 0 / 0;
- legacy premature attendance Charges: 46 / 41,400 EGP, physically preserved;
- derived effective Charges: 97,650 → 56,250 EGP;
- derived net paid: 48,850 EGP unchanged;
- derived outstanding: 48,800 → 7,400 EGP;
- exact reduction: 41,400 EGP, matching the excluded 46 legacy premature attendance Charges.

No receipt, allocation, Refund, Visit, clinical history, or audit row was lost or duplicated. Migration 59 changes projection semantics according to Option A without deleting the compatibility Charges. Migration 60 adds empty structures and nullable links for future Treatment Billing activity.

### Failure and recovery

A deliberate `clinical_executions` name conflict forced Migration 60 to fail after earlier statements in its SQL body. PostgreSQL/Knex rolled back the migration transaction:

- migration count remained 59;
- `treatment_billing_units` did not remain;
- `treatment_payment_terms` did not remain;
- no new Visit-line column remained.

Forward migration failure is transaction-safe. Application rollback after successful new-schema writes is **not** verified or safe: Migration 59 does not reconstruct future attendance Charges for Option-A agreements, and Migration 60 down cannot safely remove new Treatment-term Charges/Executions. `migrate:down` must not be the Client UAT rollback plan.

## 8. Full regression evidence

| Suite | Result |
|---|---:|
| Backend TypeScript | PASS |
| Backend unit | **18 files / 140 passed; 17 files / 124 environment-gated skipped** |
| Backend isolated PostgreSQL integration | **35 files / 264 passed** |
| Frontend lint | PASS |
| Frontend production build | PASS |
| Frontend unit | **22 files / 66 passed** |
| Finance + Reports full-stack | **4 executions passed across restart/repeat** |
| Documents full-stack | **2 executions passed across restart** |
| Clinic lifecycle | **2 passed** |
| ORTHO-E2E-001 | **2 independent executions passed** |
| Default Playwright | **44 passed / 20 intentionally skipped / 0 failed** |
| Current-backup 58→60 | PASS |
| Forced Migration 60 rollback | PASS |

The 20 default Playwright skips are explicit environment gates: persistent Human UAT, Catalog UAT, full-stack, documents, lifecycle, and ORTHO-E2E. Relevant isolated gates were run separately. No failure was hidden with a blanket skip.

Browser evidence is complete for ORTHO-E2E-001. Several older lifecycle scenarios still use API mutations with browser verification; they are supporting regression evidence, not substitutes for the connected Orthodontic flow.

Non-failing hygiene warnings remain:

- `pg` warns that some test setup calls `client.query()` while a query is already executing; all 264 integration tests and gates passed, but the concurrent setup helper should be corrected before the future pg@9 upgrade.
- mocked Playwright tests emit a few expected `ECONNREFUSED` proxy logs for unmocked background requests to absent port 3003; assertions pass.

## 9. Production upload safety

**Fail-closed code: PASS. Production readiness: BLOCKED.**

Current production configuration rejects `ALLOW_UNSCANNED_DOCUMENT_UPLOADS=true`. Production upload construction leaves unscanned uploads disabled, and the Document Service returns HTTP 503 / `DOCUMENT_UPLOAD_NOT_CONFIGURED` before patient lookup or metadata/file creation. The focused production-safety tests passed in the Backend unit suite.

Production remains blocked independently of Client UAT by durable private object storage, malware scanning/quarantine, encryption and key management, retention/legal hold, monitoring, and matched database/object restore evidence. Client UAT upgrade approval must not be interpreted as Production approval.

## 10. Remaining P0/P1 blockers

| ID | Severity | State | Required before Client UAT upgrade |
|---|---:|---:|---|
| FIN-AUTH-001 | P1 | VERIFIED | Separate financial acceptance/activation permission from Doctor Plan management and implement the approved role rule. |
| FIN-MAT-001 | P1 | VERIFIED | Remove cross-branch write-on-read maturity and provide attributable, consistent FIXED_DATE recognition. |

No P0 product defect was reproduced in the isolated candidate. Production infrastructure/security gaps remain external P0 deployment blockers, not Client UAT code blockers.

## 11. Owner and Product decisions

1. Confirm which role records Patient acceptance and activates a Treatment Billing Unit. The current documented rule excludes Doctor financial mutation.
2. Confirm the authorized execution model for FIXED_DATE recognition: scheduled system operation, explicit Owner/Finance operation, or another documented design. It must define branch scope, actor attribution, retries, observability, and Report consistency.
3. Retain the prior Option A decision for the 46 pristine historical attendance Charges: projection-only compatibility or a separately approved immutable recognition ledger. No historical correction was executed.
4. Confirm whether advance credit stays manually applied per recognized Charge. Automatic future application is not implemented.

## 12. Conditional safe Client UAT upgrade procedure

This procedure is **not authorized while the two P1 blockers remain**.

1. Fix FIN-AUTH-001 and FIN-MAT-001; add backend authorization, branch, concurrency, audit-actor, and Report-consistency tests plus browser coverage for the approved workflow.
2. Freeze a new RC using HEAD plus tracked/untracked fingerprints and migration hashes.
3. Stop Client UAT writes and verify the exact database/environment target.
4. Take a fresh PostgreSQL backup and matching private-document storage snapshot; verify restore into a guarded `_test` database.
5. Rehearse 58→59→60 with the new RC and compare canonical financial, clinical, receipt, allocation, Visit, and audit fingerprints.
6. Record a go/no-go checkpoint. If approved by Owner, apply migrations 59 and 60 to Client UAT once.
7. Verify migration count 60, health/readiness, 46 preserved compatibility Charges, 41,400 EGP exclusion, canonical balances, role mappings, and zero unintended new Billing Unit rows.
8. Run read-only smoke checks for login, Patient Account, Reception Collection, Ledger, Reports, Doctor Plan/Execution, follow-up assignment, and production-style upload fail-closed behavior.
9. Resume Client UAT and monitor Finance/audit errors. Do not run destructive fixtures or seeds.

If failure occurs before any post-upgrade write, restore the complete pre-upgrade database and matching private-storage snapshot. After any new-schema write, do not use `migrate:down`; stop writes and use an explicitly reviewed forward fix or a coordinated full restore that accounts for all post-upgrade activity.

## 13. Final recommendation

- ORTHO-E2E-001: **PASS**
- Migration 58→60 on fresh current backup: **PASS**
- Financial/clinical preservation: **PASS**
- Owner follow-up assignment authorization: **PASS**
- Production uploads fail-closed: **PASS**, Production readiness still blocked
- Treatment Billing financial authorization: **FAIL — P1**
- FIXED_DATE maturity branch/audit/read consistency: **FAIL — P1**
- Persistent Client UAT upgrade: **NO-GO**

**Final recommendation: IMPLEMENTATION REQUIRED — VERIFIED DEFECTS**
