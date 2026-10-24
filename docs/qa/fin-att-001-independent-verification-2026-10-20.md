# CLASS DENT — FIN-ATT-001 INDEPENDENT VERIFICATION

**Date:** 2026-10-20 EEST  
**Role:** Independent Principal QA Engineer / Finance Safety Reviewer  
**Final status:** **IMPLEMENTATION REQUIRED — VERIFIED DEFECTS**

The FIN-ATT-001 Option A accounting core is **CODE VERIFIED**. Persistent Human UAT is **NOT VERIFIED / UPGRADE PENDING** because migration `202610200001_attendance_charge_recognition.js` has not been applied there. The overall status remains implementation-required because the independent clinical review found a separate P1 Plan-versus-Performed defect, and the requested continuous Orthodontic browser lifecycle is still not present.

## 1. Frozen code identity

- Repository: `/Users/ahmedfathi/Desktop/class-dent-project`
- Branch: `feature/backend-setup`
- HEAD: `b6b15520ddf9311ca22f0d14305509243405fa6e`
- Tracked diff SHA-256: `7831c64a562572ddb8f8baab1307212ca8a99487bd01e693a6a216cb1915f31f`
- Aggregate untracked-content SHA-256: `69860866ac494320a0f3bdfbfdafcc9d0d1313cddb4e1fc8fe0b1abacc9b0094`
- New migration SHA-256: `7c7b9b7b3438d0dd91766fd2f9839be9cac39dc067d9c672a5fddc52f24a66fe`
- Historical proposal SHA-256: `c300685fca92bba9915120f3959c6e0bccfce423a5083f6a621d721d776f9376`
- `git diff --check`: PASS

The repository remains a large uncommitted/untracked implementation. HEAD alone does not identify the reviewed release candidate; the two worktree fingerprints are required.

No application code, migration, commit, push, deployment, Development data, or persistent Human UAT record was modified by this verification. Only this report was added.

## 2. Environment separation

### CODE VERIFIED environment

- Fresh disposable PostgreSQL databases with names ending in `_test`.
- Real Express APIs, React/Vite UI, Playwright browser, and PostgreSQL.
- Fresh schema runs applied all 59 migrations.
- A permitted synthetic Human UAT backup was restored to separate disposable databases for upgrade, rollback, and cross-surface reconciliation.
- Every disposable database was dropped after the run.

### PERSISTENT HUMAN UAT state

Final read-only snapshot at `2026-10-19T22:06:10.544Z`:

- database: `class_dent_v1_human_uat`
- transaction: `read_only=on`
- applied migrations: **58**
- last migration: `202610170006_catalog_v2_restoration_pricing.js`
- `202610200001_attendance_charge_recognition.js`: **not applied**
- charges: 74
- payments: 20
- payment allocations: 21
- credit allocations: 2
- adjustments: 1
- attendance due events: 2

These values matched the pre-test snapshot. Persistent Human UAT financial history was unchanged by this audit.

## 3. Option A accounting model

The actual implementation was traced from agreement activation through attendance, charge recognition, payment/prepayment application, Patient Account, collection, and reporting.

- Activation persists the complete contractual obligation schedule.
- Activation creates a Charge for dated/down-payment obligations only.
- A future `ATTENDANCE` obligation has no Charge in newly created agreements.
- A qualifying check-in, after a prior finalized fitting note and down-payment settlement, selects exactly one untriggered attendance obligation under lock.
- The same transaction creates one Due Event and one matching 900 EGP Charge.
- Deferred constraint triggers require Due Event count and agreement Charge count to match at commit.
- Existing pristine legacy Charges are reused by identity. A legacy Charge with settlement or adjustment fails closed with `ORTHODONTIC_LEGACY_CHARGE_REQUIRES_REVIEW`, rolling back the Due Event.
- Patient Account and collection projections exclude attendance Charges without a Due Event.
- Agreement `remaining` stays contractual; `dueNow` is collectible; `awaitingAttendance` is planned contract value.

## 4. Acceptance results — 11,700 EGP agreement

| Acceptance item | Grade | Independent evidence |
|---|---:|---|
| Contract = 11,700; down payment = 900; 12 × 900 attendance obligations | **PASS** | schedule unit test, integration DB rows, real-stack gate |
| Before down-payment settlement: current due 900 | **PASS** | agreement `dueNow=900`; Patient Account charges/remaining = 900 |
| Before down-payment settlement: no future attendance Charges | **PASS** | fresh activation produced 13 obligations but only 1 Charge; all attendance `chargeId=null` |
| After down-payment settlement: contractual remaining 10,800 | **PASS** | Agreement projection |
| After down-payment settlement: collectible attendance debt 0 | **PASS** | Patient Account `900 charges / 900 paid / 0 remaining`; no collection row |
| First qualifying attendance: one Due Event | **PASS** | integration DB assertion and concurrent retry |
| First qualifying attendance: one 900 Charge only | **PASS** | recognized charges become down + one attendance; remaining future obligations have no Charge in fresh state |
| Before installment payment: current unpaid = 900 | **PASS** | Patient Account `1,800 charges / 900 paid / 900 remaining`; Collection = one `OUTSTANDING` attendance row |
| After settlement: current debt 0; agreement remaining 9,900 | **PASS** | payment/allocation and Agreement reconciliation |
| Duplicate collection/allocation absent | **PASS** | idempotent payment/check-in and unique DB constraints |
| No-show and mere calendar passage create no installment | **PASS** | integration no-show and next-day assertions |
| Repeated same request | **PASS** | same result IDs; one event/charge/allocation |
| Concurrent same attendance | **PASS** | concurrent check-in yielded one Due Event and one Charge |
| Separate concurrent qualifying attendances | **PASS** | agreement lock + next-untriggered obligation ordering; two legitimate appointments mature sequential obligations |
| Fully paid agreement creates no new attendance installment | **PASS** | real-stack full-payment arrival: zero triggered attendance obligations |
| Included clinical service creates no duplicate Charge | **PASS** | one coverage link; zero performed-service Charges for included line |
| Separate billable service still creates its own Charge | **PASS** | integration DB assertion |

## 5. Prepayment and recognized-Charge consistency

**PASS, with explicit model:** a Prepayment Receipt is cash received once and remains available credit until a recognized Charge exists. Credit Application can target only Charges returned by the canonical outstanding-charge query; planned attendance obligations are absent and additionally fail `payableNow` checks. When attendance later recognizes a Charge, an explicit Credit Application can settle it without a new Payment receipt or cash movement.

Independent evidence:

- existing prepayment integration: one `patient_credits` receipt, one application, no second receipt, `dueNow=0`;
- full-stack finance reconciliation separates `prepaymentReceipts` from `creditApplied`;
- application code locks credit and recognized outstanding Charges, requires source/allocation totals to match, and creates an application rather than a Payment;
- an attendance Charge without a Due Event is rejected as `AGREEMENT_INSTALLMENT_NOT_DUE`/not outstanding;
- idempotency keys prevent duplicate receipt and application.

There is no valid “apply the whole 10,800 future contract now” operation under Option A. A 10,800 advance remains available credit and must be applied explicitly as each Charge is recognized. Owner should confirm that this operational behavior is intended; automatic future credit application is not implemented.

## 6. Migration verification

### Fresh disposable databases

**PASS.** The full isolated integration and full-stack runners built fresh databases with all 59 migrations. Activation, Due Event/Charge atomicity, payment, reports, and cleanup completed successfully.

### Upgrade rehearsal from old schema

Backup `backend/.db-backups/human-uat-2026-10-19T20-53-05-549Z.dump` was restored to a unique `_test` database:

- migrations: 58 → 59;
- new migration recorded once in batch 6;
- migration completed successfully;
- hashes/counts for Charges, Payments, payment allocations, credits, credit applications/allocations, Refunds, adjustments, agreements, agreement versions/obligations, and Due Events were identical before/after;
- only functions, deferred triggers, and the derived Patient Balance view changed;
- no backfill, update, delete, or allocation rewrite occurred.

### Transaction rollback

**PASS.** A second restored database was given a deliberate function-name conflict. Migration execution failed after entering the migration body. Knex/PostgreSQL rolled the transaction back:

- migration count remained 58;
- neither new constraint trigger existed;
- the old `patient_financial_balances` view definition remained active.

### Integrity and concurrency

**PASS for forward operation.** Unique obligation Charge, unique appointment Due Event, agreement locking, optimistic versions, and deferred pair guards passed the full integration suite. The upgrade intentionally leaves historical pre-recognition Charges physically present; they are compatibility records and do not satisfy the new global invariant until their attendance event occurs. New transactions cannot create a one-sided Due Event/Charge pair.

### Down migration limitation

**NOT VERIFIED as a safe application rollback.** The `down` function restores the old schema/view/function but does not backfill Charges for Option-A agreements activated after upgrade. Database rollback syntax exists, but rolling code and schema back after new Option-A data has been created needs a separate operational plan. Do not treat `knex migrate:down` as a production rollback procedure.

## 7. Existing Human UAT impact

Read-only current-state verification:

| Agreement | Premature attendance Charges | Due Events | Premature amount | Allocations/credit allocations/adjustments on premature rows |
|---|---:|---:|---:|---:|
| `ORT-000002` | 12 | 0 | 10,800 | 0 / 0 / 0 |
| `ORT-000003` | 11 | 1 | 9,900 | 0 / 0 / 0 |
| `ORT-000005` | 12 | 0 | 10,800 | 0 / 0 / 0 |
| `ORT-000006` | 11 | 1 | 9,900 | 0 / 0 / 0 |

Total compatibility set: **46 pristine premature Charges, 41,400 EGP**. They have no payment allocation, credit allocation, or adjustment. The following must remain untouched:

- all four down-payment Charges;
- the two attendance Charges already paired with Due Events;
- every Payment, Payment Allocation, prepayment, Credit Application/Allocation, Refund, and adjustment;
- agreement headers, versions, obligation rows, Charge IDs, and audit/clinical history.

On the restored upgraded database, the four canonical results were:

| Agreement | Contract remaining | Current collectible debt | Patient Account Charges/Paid | Collection row |
|---|---:|---:|---:|---|
| `ORT-000002` | 10,800 | 0 | 900 / 900 | none |
| `ORT-000003` | 10,800 | 900 | 1,800 / 900 | one attendance `OUTSTANDING` 900 |
| `ORT-000005` | 10,800 | 0 | 900 / 900 | none |
| `ORT-000006` | 9,900 | 0 | 1,800 / 1,800 | none |

## 8. Historical correction proposal

| Property | Grade | Result |
|---|---:|---|
| Impact assessment | **PASS** | four agreements and 46 pristine rows confirmed independently |
| Append-only concept | **PASS conceptually** | proposed recognition-event ledger does not rewrite Charges/receipts |
| Compatible with receipts/allocations | **PASS for current manifest** | no premature row currently has a financial effect |
| Idempotent executable correction | **NOT VERIFIED** | no migration/script, unique event constraint, batch manifest, or rerun test exists |
| Safe rehearsal | **BLOCKED** | there is nothing executable to rehearse |
| Safe for Patient Account/report history | **BLOCKED on Owner decision** | migration changes projection immediately while physical legacy Charges remain; no explicit classification event is added |

The safest currently implemented path is **migration only, no historical data backfill**. Future attendance reuses the pristine Charge and emits `ORTHODONTIC_INSTALLMENT_MADE_PAYABLE` with `reusedExistingCharge=true`.

If Owner requires an explicit recognition ledger, implementation is still required. The exact future correction would need:

- 46 immutable `DEFERRED_PENDING_ATTENDANCE` events from a freshly approved manifest;
- a unique/idempotent key per Charge and event type;
- one batch-level audit record plus per-Charge evidence;
- one `RECOGNIZED_ON_ATTENDANCE` event when each legacy Charge matures;
- zero changes to all existing Charge, receipt, allocation, Refund, adjustment, agreement, and Due Event rows.

No correction was executed on persistent Human UAT.

## 9. Cross-surface reconciliation

| Surface | Grade | Result |
|---|---:|---|
| Patient Account summary | **PASS** | recognized Charges/Payments only |
| Patient financial timeline | **PASS** | legacy future attendance charge events are excluded until Due Event |
| Patient list balance | **PASS** | derives from corrected `patient_financial_balances` view |
| Physical Charge records | **PASS with compatibility note** | legacy rows remain immutable but are not collectible |
| Orthodontic Agreement | **PASS** | contractual remaining and `awaitingAttendance` stay visible separately |
| Reception Collection Center | **PASS** | only dated or attendance-triggered debt appears |
| Payment Workspace | **PASS** | consumes filtered Patient Account outstanding Charges |
| Owner Reports summary | **PASS** | `remaining = dueNow + futureRemaining`; attendance is never calendar-overdue |
| Generic outstanding-balance report | **PASS** | corrected Patient Balance view |
| Refunds/adjustments | **PASS backend** | only recognized outstanding Charges are eligible; existing history preserved |
| Credit allocations | **PASS** | only recognized payable Charges accepted; no receipt duplication |

### Historical UI defect

`FIN-ATT-UI-001` is a **P2** defect: the Agreement table correctly labels legacy future rows `AWAITING_ATTENDANCE`, but because their preserved historical `chargeId` is still returned, the secondary menu exposes “طلب خصم / تصحيح”. Backend then rejects it because the Charge is deliberately absent from canonical outstanding Charges. This is dead/confusing UI on the four upgraded legacy agreements. Fresh Option-A agreements do not have those future `chargeId` values.

## 10. DOC-003 fail-closed recheck

**Fail-closed control: PASS. Production readiness: NOT VERIFIED.**

A real production-mode Express process was started against a migrated disposable database and temporary private-storage root. An authenticated binary upload returned:

- HTTP 503;
- code `DOCUMENT_UPLOAD_NOT_CONFIGURED`;
- metadata rows before/after: 0 / 0;
- storage entries after request: none;
- private request bytes echoed in response: false.

The service rejects before patient lookup, metadata creation, file validation, stage write, or downloadability. Production also rejects `ALLOW_UNSCANNED_DOCUMENT_UPLOADS=true` at startup.

This does not prove real production document readiness. Durable provider, malware scanner, encryption/key management, monitoring, retention/legal hold, and matched database/object recovery evidence remain absent. Upload must remain unavailable in Production.

## 11. QA-001 recheck

**PASS.** Entire default Playwright suite:

- 44 passed;
- 0 failed;
- 19 skipped;
- duration: 39.2 seconds.

The 19 skips are explicit environment gates: persistent Human UAT, isolated full-stack, lifecycle, documents, finance/reports, and catalog UAT scenarios. They were executed separately where relevant; no failure was converted to a blanket skip.

Verified in the default suite:

- Call Center real schedule display uses 10-minute grid;
- purpose selection preserves 30-minute exam / 10-minute follow-up;
- Reception finance navigation and transaction reference search pass;
- login/session/logout/permission flows pass;
- selectors are stable in the previously failing scenarios;
- one-worker artifacts are isolated; full-stack runners use unique temp roots/databases;
- the previous PostgreSQL concurrent-query warning did not recur in 260 integration tests or any full-stack gate.

Non-failing test noise remains: mocked browser specs made a few unmocked proxy requests to absent port 3003 and logged `ECONNREFUSED`; assertions still passed. This is test hygiene, not an observed product failure.

## 12. Clinical journey verification

### General Dentistry

**PASS on a real disposable stack, but not every interaction is browser-driven.** The connected gate covered registration, booking/idempotency, health intake, check-in/file issuance, 150 EGP Charge/Payment, doctor Visit, optimistic conflict, completion, checkout retry, reports, and refund request. Several mutations use direct HTTP API calls while the browser verifies the live React surfaces.

### Orthodontics

**NOT VERIFIED as the requested continuous browser flow.** The gate starts from pre-seeded patients, cases, accepted agreements, and appointments. It proves real API/DB/browser segments—down payment, same Visit after cashier, document, plan/note, included service, follow-up attendance, full payment, no-show, and reconciliation—but not one browser journey from initial booking → case creation → agreement acceptance/activation → down payment → treatment → follow-up attendance.

### Doctor Plan versus Performed Service

**FAIL — P1 (`CLN-PLAN-001`).** Clicking “تم تنفيذه اليوم”:

- adds a performed service line but does not change or link the Treatment Plan item's `executionStatus`;
- deduplicates by `serviceId` only, not by Treatment Plan item/tooth/surface;
- can leave a billed performed service displayed as still `PLANNED`;
- can suppress a legitimate second plan item using the same service on another tooth;
- leaves no durable plan-item ↔ performed-line identity, so later visits can repeat the same planned item and create another explicit Charge without the system distinguishing intentional repeat treatment from duplicate execution.

Backend still creates at most one Charge per persisted Visit service line and agreement-covered lines do not double-charge. The defect is the missing semantic link/state transition, not duplicate insertion of the same service-line Charge.

## 13. Test inventory

| Check | Result |
|---|---:|
| Backend typecheck | **PASS** |
| Backend unit | **PASS:** 18 files / 140 tests; 16 files / 120 gated skips |
| Backend isolated integration | **PASS:** 34 files / 260 tests |
| Frontend lint | **PASS** |
| Frontend build | **PASS** |
| Frontend unit | **PASS:** 21 files / 59 tests |
| Finance + reports full-stack | **PASS:** 4 test executions across restart/repeat |
| Documents full-stack/restart | **PASS:** 2 executions |
| Lifecycle real stack | **PASS:** 2 tests, with browser-coverage limitation above |
| Default Playwright | **PASS:** 44 passed / 19 intentional skips / 0 failed |
| Restore + 58→59 upgrade | **PASS** |
| Forced migration rollback | **PASS** |
| Production-mode document probe | **PASS fail-closed** |

## 14. Remaining defects and blockers

| ID | Severity | State | Required action |
|---|---:|---:|---|
| CLN-PLAN-001 | **P1** | VERIFIED | Define item identity/partial-versus-complete semantics; link performed line to plan item; transition deliberately; test same service on different teeth and repeat visits. |
| ORTHO-E2E-001 | **P1 coverage/release evidence** | NOT VERIFIED | Add one continuous browser-driven real-stack Orthodontic lifecycle without pre-seeded case/agreement. |
| FIN-ATT-UI-001 | **P2** | VERIFIED | Hide adjustment/correction actions for `AWAITING_ATTENDANCE` legacy rows and add upgraded-history UI test. |
| FIN-ATT-HIST-001 | Decision blocker | BLOCKED | Owner chooses projection-only compatibility versus an explicit immutable 46-row recognition ledger. |
| DOC-PROD | Production blocker | BLOCKED | Keep upload disabled until provider/scanner/recovery controls are independently verified. |

No remaining P0 defect was reproduced in Option A code.

## 15. Exact Owner decisions required

1. Approve **migration-only compatibility** for the 46 pristine legacy Charges, or require an explicit recognition-event ledger before Human UAT upgrade.
2. If migration-only is approved, authorize a fresh Human UAT backup/restore verification, apply migration 59, and run read-only reconciliation. This audit does not provide that authorization.
3. Decide whether advance credit remains manually applied per recognized attendance Charge—the implemented behavior—or whether automatic application is a new business requirement.
4. Define Plan-item execution semantics: full completion, partial/in-progress treatment, repeat treatment, and the identity link to performed service lines.
5. Decide whether the P2 legacy adjustment dead UI must be fixed before Human UAT upgrade; QA recommends fixing it before users inspect the upgraded agreements.
6. Require the continuous Orthodontic browser lifecycle before release sign-off.

## 16. Final grading

- **FIN-ATT-001 Option A — CODE VERIFIED: PASS**
- **Migration on fresh/restore — CODE VERIFIED: PASS**
- **Persistent Human UAT — NOT VERIFIED / UPGRADE PENDING**
- **Historical optional correction — BLOCKED pending Owner decision and executable design**
- **DOC-003 fail-closed — PASS; production readiness NOT VERIFIED**
- **QA-001 — PASS**
- **Complete Orthodontic browser lifecycle — NOT VERIFIED**
- **Plan versus Performed workflow — FAIL (P1)**

**Overall final status: IMPLEMENTATION REQUIRED — VERIFIED DEFECTS**
