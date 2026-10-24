# CLASS DENT — INDEPENDENT RE-REVIEW RESULTS

**Audit date:** 2026-10-20 EEST  
**Cut-off:** 2026-10-20 00:18 EEST / 2026-10-19 21:18 UTC  
**Role:** Independent Principal QA / Release Safety  
**Final status:** **IMPLEMENTATION REQUIRED — VERIFIED DEFECTS**

Human UAT acceptance and Production approval remain separate Owner decisions. This audit does not grant either approval.

## 1. Executive decision

Release sign-off is refused for the tested state.

Two release-blocking facts remain:

1. **FIN-ATT-001 (P0):** activating a `QUALIFYING_ATTENDANCE` orthodontic agreement creates canonical charges for all future attendance installments. Those not-yet-earned installments enter the Patient Account balance, outstanding-charge list, ledger, and generic outstanding-balance report immediately. The agreement/collection views separately call them `awaitingAttendance` and suppress them from collection. The system therefore presents two incompatible answers to “what is collectible debt now?”
2. **QA-001 (P1):** the default Playwright regression gate is red: 5 failed, 39 passed, 19 skipped. Some failures are stale assertions, but an unreliable release gate is still a verified release defect until each failure is classified and closed.

Production document handling also remains **BLOCKED / P0**: durable object storage, malware scanning, retention/legal hold, encryption/key management, and a matched database/object restore drill are not configured. The current production startup guard requires only a private path; it does not disable uploads whose scan state is `NOT_CONFIGURED`.

The Ahmed Salem schedule correction itself is consistent and auditable. The original 27 appointments were byte-for-byte unchanged in the independently restored backup comparison. The new 30-minute exam and 10-minute follow-up respect the corrected schedule, and the overlapping attempt left no appointment. Human interaction later advanced the two accepted synthetic appointments, so the current UAT state is no longer a booking-only fixture.

## 2. Scope freeze and tested state

- Repository: `/Users/ahmedfathi/Desktop/class-dent-project`
- Branch: `feature/backend-setup`
- HEAD: `b6b15520ddf9311ca22f0d14305509243405fa6e`
- Backend: `http://127.0.0.1:3108`, PID observed at cut-off `48268`
- Frontend: `http://127.0.0.1:5188`, PID observed at cut-off `48264`
- Human UAT database: `class_dent_v1_human_uat`
- PostgreSQL identity: `postgres@::1:5432`
- Human UAT audit transaction: `transaction_read_only=on`
- Migrations: 58 applied, 0 pending; last `202610170006_catalog_v2_restoration_pricing.js`
- Isolated test databases: disposable names ending in `_test`; guard and explicit destructive opt-in used by the existing runners
- Implementation thread `01a12201-f6fa-7a81-8b10-85d92efa3cab` was explicitly told to stop code and Human UAT changes before re-review.

No app code, migration, commit, push, deploy, reset, or destructive Human UAT cleanup was performed by this audit. The only repository change made by the auditor is this report.

### Freeze proof

The implementation state did not drift during the audit:

- tracked diff SHA-256 at start and before report creation: `ab2a29a2341c0df95534a2abc195c5ea3769980ac62e129a7492f6c304f8e50d`
- aggregate untracked-content SHA-256 at start and before report creation: `f3591a82a5411b860f88a02a5368af68dfa3bf39fa7955cd30ba35de914f4cba`
- `git diff --check`: PASS

The worktree is intentionally very dirty: 66 tracked paths differ and a large implementation is untracked. A commit hash alone is therefore not a reproducible release artifact. The two content fingerprints above are part of the tested identity.

## 3. Plan and disaster review

The re-review sequence was: freeze and fingerprint; read current product/architecture rules and prior audit; inspect runtime/database guards; read-only Human UAT audit; independent backup restore/compare in a disposable database; isolated unit/integration/full-stack gates; persistent read-only browser checks; source-to-database financial reconciliation; final read-only cut-off.

Disaster risks considered before execution:

- wrong database/reset: mitigated with explicit environment identity, `_test` guard, and read-only Human UAT transactions;
- hidden UAT mutation: no mutating audit command was run; later changes were traced to live role sessions and are reported below;
- migration history loss: no migration or baseline command was run;
- financial-history destruction: no cleanup/delete/reversal was run;
- backup restore collision: a unique disposable `_test` database was created, compared, and dropped; the Human UAT database was never a restore target;
- evidence invalidation by concurrent use: final state was re-read and concurrent movement is called out rather than silently treated as auditor-produced evidence.

## 4. Previous defect re-grades

| ID | Previous | Re-review | Evidence / reason |
|---|---:|---:|---|
| ENV-001 | P1 FAIL | **PASS** | Explicit `CLASS_DENT_ENVIRONMENT`, production-label consistency, Human UAT DB-name check, `_test` destructive guard, and exact migration compatibility gate execute before listen. Unit and isolated integration runs passed. |
| DOC-001 | P1 FAIL | **PASS** | Documents full-stack gate passed twice across backend restart; bytes/checksum and signed agreement version survived; financial rows stayed unchanged. |
| QA-001 | P1 FAIL | **FAIL — P1** | Default `npm run test:e2e`: 5 failed / 39 passed / 19 skipped. See section 10. |
| CAT-001 | P1 FAIL | **BLOCKED — P1** | Selector now shows category, pricing mode, source, and exact ID; UI ambiguity is materially reduced. Human UAT still has active same-name legacy/current services. Product has not decided merge/deactivate/retain semantics, so semantic identity cannot be accepted. |
| ORTHO-001 | P1 FAIL | **PASS** | Orthodontic case draft is route-keyed in memory and protected by unsaved-change guard; doctor workspace tests passed. Persistence is session-memory, not a server draft. |
| DOC-002 | P2 FAIL | **PASS** | Upload dialog has dirty guard/confirmation and retryable failed-upload behavior; relevant default Playwright scenario passed. |
| CLN-001 | P2 FAIL | **PASS** | The orthodontic follow-up is now an explicit suggestion and changes state only after “use suggestion”; current saved/dirty state uses matching defaults. Doctor workspace assertion passed. |
| SCH-001 | P2 FAIL | **PASS** | Save is gated by live availability, API error codes are typed/mapped, purpose changes recalculate duration, and availability is re-fetched. Backend remains authoritative. |
| FIN-001 | P1 risk | **PASS for the original defect** | Compensation and monthly arithmetic use the shared exact bigint/cents primitive; unit, integration, finance full-stack, and reconciliation gates passed. This does not close new FIN-ATT-001. |

## 5. Ahmed Salem schedule/data migration audit

### Version chain

| Revision | Effective | Status | Weekly intervals | Actor/evidence |
|---|---|---|---|---|
| 1 | 2026-10-18 | historical applicable before correction | 7 days, MAIN, 12:00–22:00 | preserved |
| 2 | 2026-10-20 | **cancelled** | 7 days, MAIN, 12:00–22:00 | created by Owner; cancelled 2026-10-19 20:53:19 UTC |
| 3 | 2026-10-20 | **active** | 7 days, MAIN, 16:00–22:00 | created by Owner; audit action `DOCTOR_HOURS_POLICY_RECONCILED` |

Revision 3 ID is `81c174bf-7ec0-415b-aa0d-31cb7a76d378`; superseded revision 2 ID is `2c749e71-54b0-4be1-b0a7-f8eec73b2a88`. Exactly one non-cancelled version is applicable from 2026-10-20. All seven weekday assignments and branch `MAIN` were preserved. Audit metadata records old/new hours and `preservedWeekdayAssignments=7` with Owner actor/role.

The correction script has a deterministic `ALREADY_APPLIED` path for the matching active revision and audit event. A second mutating execution against Human UAT was intentionally not performed. Idempotency is therefore **PASS by database state + static control path**, not by a destructive rerun.

### Independent pre/post comparison

Backup `backend/.db-backups/human-uat-2026-10-19T20-53-05-549Z.dump` was restored to a disposable database and compared with Human UAT:

- appointments: 27 before, 29 after;
- all 27 existing appointment rows: **unchanged** across the complete operational projection;
- additions only: `0ca242e7-ca67-4a9e-8fe9-8388956e7c65` and `80a37d5f-dd2f-4f47-89d6-279acc39a1d6`;
- patients: 21 before, 24 after;
- schedule exceptions: 0 → 0;
- at the immediate post-booking comparison, visits/payments/charges/allocations and clinical/ortho/document tables were unchanged.

Later live Human UAT activity created visit/finance history only for the two new synthetic appointments. It did not modify the prior 27 appointments.

### Staff weekday audit

- Salma: Wednesday/Saturday — matches current instruction.
- Safi: Monday/Thursday — matches current instruction.
- Bilal: historical revision is Sunday/Tuesday, but a later active revision covers all 7 days. **BLOCKED pending Owner decision; not silently corrected.**
- Ahmed Salem: 7 days is synthetic/current fixture behavior, not accepted as a real clinic staffing rule.

## 6. Synthetic booking audit and cleanup recommendation

Final read-only cut-off at `2026-10-19T21:17:56.913Z`:

| Synthetic patient | File | Appointment | Final observed state | Downstream state |
|---|---|---|---|---|
| `4ad0b1dc-f044-4c6c-86ae-5cff1619ad0a` | `CD-000017` | exam `0ca242e7...`, 16:00–16:30, 30m | `READY_FOR_CHECKOUT`, v5 | one completed Visit; charge 150; payment 150; allocation present; 5 history events |
| `0873d7ad-ffd3-4342-97c6-779726f0e13c` | `CD-000016` | follow-up `80a37d5f...`, 16:30–16:40, 10m | `READY_FOR_CHECKOUT`, v5 | one completed Visit; no charge/payment; 5 history events |
| `dc7aed44-56af-4ce2-96f5-7f87b6647dc2` | none | rejected overlap | no appointment | no visit/charge/payment/history |

The rejected overlap produced no appointment/history row. The two accepted appointments were originally created by Reception and Call Center, then advanced by Owner/Reception/Doctor sessions while this review was in progress. Total Human UAT at cut-off: 24 patients, 29 appointments, 19 visits, 74 charges, 20 payments, 21 allocations, 3 follow-ups, 0 schedule exceptions.

**Cleanup recommendation — requires Owner approval:**

- do not hard-delete either accepted appointment, patient file, Visit, charge, payment, allocation, or audit history;
- for `CD-000017`, use only approved append-only reversal/refund/correction workflows if the Owner wants to neutralize the synthetic 150 EGP history;
- because both Visits are completed/ready for checkout, preserve them and mark/exclude them as synthetic only through an approved auditable mechanism; no such dedicated test-data flag is currently verified;
- the third patient has no file or downstream dependency and may be archived/deactivated only through a supported patient workflow after a fresh dependency check; if no archive workflow exists, leave it visibly synthetic;
- re-query dependencies at cleanup time because this UAT environment was demonstrably active.

## 7. Scheduling policy re-test

| Control | Result | Evidence |
|---|---:|---|
| 16:00 10m follow-up | **PASS** | isolated PostgreSQL integration |
| 16:10 30m exam | **PASS** | isolated PostgreSQL integration |
| 16:40 10m follow-up | **PASS** | isolated PostgreSQL integration |
| 21:50 10m follow-up | **PASS** | isolated PostgreSQL integration |
| 21:40 30m exam | **PASS — rejected** | full interval must fit before 22:00 |
| before 16:00 | **PASS — rejected** | corrected effective schedule enforced |
| overlap/concurrency | **PASS** | concurrent competing requests: only one persisted |
| existing reservation blocks entire interval | **PASS** | half-open interval rules covered |
| non-working weekday | **PASS — rejected** | schedule service integration |
| client duration override | **PASS — ignored** | server derives 10/30 from purpose |
| purpose change recalculates duration | **PASS** | frontend unit/component behavior + server authority |
| timezone/weekday | **PASS** | `Africa/Cairo`, ISO weekdays, date-boundary schedule tests |
| Owner/Reception/Call Center consistency and refresh | **PASS** | fresh persistent read-only browser check, 3/3 |
| Doctor role authorization/view | **PASS API; persistent browser NOT VERIFIED** | integration role checks passed; no fresh Doctor schedule browser scenario |

Fresh evidence:

- `.uat-evidence/screenshots/doctor-hours/owner-ahmed-effective-schedule.png`
- `.uat-evidence/screenshots/doctor-hours/call-center-ahmed-exam-30.png`
- `.uat-evidence/screenshots/doctor-hours/call-center-ahmed-followup-10.png`
- `.uat-evidence/screenshots/doctor-hours/reception-ahmed-bookings.png`

## 8. Orthodontic attendance-finance audit

Confirmed intended rule: a proposed follow-up is not collectible; activation must not make all future attendance installments current debt; one qualifying attendance matures one installment; no catch-up; retry/concurrency is idempotent; a fully paid agreement creates no new due event; unpaid attendance remains `OUTSTANDING`, not calendar `OVERDUE`.

| Rule | Result | Evidence |
|---|---:|---|
| Proposed follow-up/recommended date is not collectible | **PASS** | no due event on proposal or initial fitting |
| Activation does not create immediate debt for all future attendance installments | **FAIL — P0** | 13 canonical charges are inserted at activation; generic Patient Account balance includes future 12 |
| No catch-up for missed appointments | **PASS** | no-show creates no due event; obligations remain 13 |
| One installment per qualifying attendance | **PASS** | exactly one due event/appointment |
| Retry/concurrency idempotency | **PASS** | concurrent check-in returns same appointment and one due event |
| Fully paid agreement creates no additional installment | **PASS** | full-payment check-in leaves zero triggered attendance obligations |
| Unpaid attendance remains OUTSTANDING, not OVERDUE | **PASS** | next-day agreement and collection views show OUTSTANDING; overdue list excludes it |
| Down payment/installment/receipt reconciliation | **PASS** | isolated finance gate and lifecycle gate reconcile |
| Planned vs collectible values are consistent across canonical surfaces | **FAIL — P0** | agreement/collection say planned; Patient Account/ledger/generic balance say outstanding debt |

### Concrete 13-obligation evidence

For active attendance agreements such as `ORT-000002` and `ORT-000005`:

- planned obligations = 13 (1 down payment + 12 attendance installments);
- activated attendance due events = 0;
- canonical charges = 13;
- canonical outstanding = 10,800 EGP after the down payment;
- collectible outstanding by due-event policy = 0 EGP.

For `ORT-000003`, one attendance event is activated, yet canonical outstanding is still 10,800 EGP while collectible outstanding is 900 EGP. The repository marks rows with `payableNow`, but `patient_financial_balances`, Patient Account `summary.remaining`, generic `outstandingCharges`, ledger charge events, patient list balance, and `OUTSTANDING_BALANCE` report do not apply that distinction.

This is not a rounding defect. It is a canonical recognition/presentation defect and can misstate a patient's current debt by the value of all future attendance installments.

## 9. Independent finance safety review

The following controls passed in isolated real PostgreSQL runs: shared exact-money parsing/arithmetic; overpayment rejection; allocation equality; cash vs non-cash movement; prepayment application without a second receipt; refund/reversal/correction preservation; idempotency and optimistic concurrency; included orthodontic service does not double-charge; excluded performed service creates one charge; patient/clinic scoping; authorization; immutable finalized clinical/financial history.

Finance full-stack reconciliation passed with 13 agreement obligations, 20 approval requests in the request-list fixture, 1 actual request in the tested journey, 13 canonical agreement charges, 3 executed refunds, and 4 prepayment receipts. That gate currently treats all 13 attendance-schedule charges as expected, which is why it did not catch FIN-ATT-001. A release fix needs an independent finance safety review and regression assertions against every balance/ledger/report surface, not only the agreement collection view.

## 10. Automated checks

| Check | Result |
|---|---:|
| Backend typecheck | **PASS** |
| Backend unit tests | **PASS:** 17 files / 139 tests; 16 files / 120 tests skipped by design |
| Backend isolated integration | **PASS:** 33 files / 259 tests |
| Frontend lint | **PASS** |
| Frontend build | **PASS** |
| Frontend unit tests | **PASS:** 21 files / 59 tests |
| Finance agreement full-stack | **PASS:** 4 tests across two projects |
| Documents full-stack, including restart | **PASS:** 2 executions |
| Clinic lifecycle gate | **PASS:** 2 tests, with lifecycle limitation below |
| Persistent doctor-hours browser check | **PASS:** 3/3 |
| Default Playwright E2E | **FAIL:** 5 failed / 39 passed / 19 skipped |

Default E2E failures:

1. two Call Center assertions still expect a 15-minute suggestions label while the accepted grid is 10 minutes;
2. patient-first Call Center flow expected a 10-minute follow-up but observed the 30-minute exam default, so purpose-selection intent is not reliably asserted;
3. Reception finance scenario did not find the expected heading;
4. finance reference-search input detached/re-rendered until timeout.

The first two appear substantially test drift, but they must be repaired and re-run. The latter two require classification as test defect versus product defect. No failure was ignored or globally skipped by this audit.

PostgreSQL emitted a repeated driver warning about calling `client.query()` while the client was already executing. It did not fail the tests, but the runner should be corrected before it becomes a future driver incompatibility.

## 11. Lifecycle verification

### General dentistry

**PASS in an isolated real stack.** React + Express + disposable PostgreSQL exercised patient/appointment/visit, 150 EGP exam charge/payment, same-visit transitions, completion/checkout, and refund request. Database reconciliation showed one completed appointment/Visit, charge 150, payment 150, and a pending refund request at the asserted cut-off.

### Orthodontics

**NOT VERIFIED as one independent complete browser lifecycle.** The real-stack gate verifies important connected segments: an existing accepted agreement, 900 EGP down payment, same Visit after cashier, document upload, diagnosis/treatment plan/finalized note, covered-service non-duplication, follow-up proposal, one attendance installment, no-show behavior, full-payment behavior, and refunds. However, it pre-seeds the case/agreement/appointments and drives many state changes through direct API calls before browser assertions. It does not independently prove one continuous React journey from first examination → case creation → agreement drafting/review/acceptance/activation → fitting → follow-up → closure. Segment integration is strong; the requested end-to-end claim is not met.

## 12. Documents, print, and production safety

- Development/private local storage integrity and restart persistence: **PASS**.
- Generated clinical file, orthodontic notebook, account statement, installment schedule, and signed-agreement-version linkage: **PASS in isolated gate**.
- Field-by-field comparison to the requested two-page patient-file reference: **NOT VERIFIED** because the source reference images/file were not supplied or identifiable in the repository.
- Production private attachments: **BLOCKED / P0**. Product documentation explicitly says durable storage and malware scanning are not configured. The startup guard accepts any explicit `PRIVATE_STORAGE_ROOT`; the upload service records `malware_scan_status=NOT_CONFIGURED` and can make the attachment available. Keep document upload disabled for production until the complete provider, quarantine, monitoring, retention, encryption, and matched restore controls are implemented and tested.
- Payment gateway: correctly fails closed and production activation is rejected without an approved provider adapter.
- The deployment decision document correctly states that Production is not authorized.

## 13. Updated defects and blockers

| ID | Severity | Status | Release action |
|---|---:|---:|---|
| FIN-ATT-001 | **P0** | VERIFIED | Define one canonical planned-vs-collectible model; fix every Patient Account/balance/ledger/report/payment-allocation surface; migrate/reconcile existing synthetic UAT data only under approved finance plan; independent safety re-review required. |
| DOC-003 | **P0** | BLOCKED | Disable production document upload or implement approved durable storage + malware quarantine + restore/retention/security controls. |
| QA-001 | **P1** | VERIFIED | Classify and close all five default E2E failures; gate must be green without blanket skips. |
| UAT-DATA-001 | **P1 process/data** | VERIFIED | Human UAT changed during independent review and booking fixtures now contain clinical/financial history. Owner-approved append-only cleanup/classification is required. |
| CAT-001 | **P1** | BLOCKED | Product/Owner must decide treatment of active same-name legacy/current services. Do not infer merge/deactivation. |
| BILAL-SCHEDULE | Decision | BLOCKED | Owner must accept 7-day active revision or restore Sunday/Tuesday through an audited change. |
| ORTHO-E2E | Coverage | NOT VERIFIED | Add one continuous real React+Express+PostgreSQL lifecycle without pre-seeded case/agreement. |
| PRINT-REF | Evidence | NOT VERIFIED | Supply the exact two-page reference for field/placement/overflow comparison. |

## 14. Human review scenarios

Use synthetic data only. Do not treat these links as approval and do not mutate Human UAT until the Owner accepts the cleanup plan.

1. Owner schedule: `http://127.0.0.1:5188/doctors/b46040d1-6243-4f62-a315-b0e40cd0be58?tab=schedule`
   - confirm Ahmed revision 3 is 16:00–22:00 from 2026-10-20;
   - confirm revision 2 is visibly historical/cancelled if the UI exposes history;
   - decide Bilal's active 7-day revision.
2. Call Center schedule/booking: `http://127.0.0.1:5188/call-center/schedule`
   - choose Ahmed, switch exam/follow-up, verify 30/10-minute intervals and no before-16:00/overflow options.
3. Reception appointments: `http://127.0.0.1:5188/reception/appointments`
   - inspect the two synthetic bookings and their audit trail; do not delete them.
4. Attendance finance inconsistency:
   - `http://127.0.0.1:5188/patients/739331cb-75ee-45fc-b38a-ffcca7332058?tab=account`
   - compare agreement `awaitingAttendance`/`dueNow` against Patient Account `remaining`, outstanding charges, ledger, and outstanding-balance report.
5. Full-paid control:
   - `http://127.0.0.1:5188/patients/1a50032b-0711-4669-a304-246300750b1d?tab=account`
   - confirm arrival does not create an attendance due event.
6. Doctor finalized exam evidence:
   - `http://127.0.0.1:5188/doctor/appointments/f2230576-5057-49ad-9db2-4141405e5cff`
   - confirm completed immutable summary and no extra charge after paid exam.

## 15. Required re-test order

1. Owner/Product decide the attendance accounting model, catalog duplicates, Bilal schedule, and synthetic-data cleanup.
2. Implement FIN-ATT-001 under an independent finance safety plan; reconcile all affected read models and existing fixtures without deleting history.
3. Keep production documents disabled or close DOC-003 with infrastructure/security evidence.
4. Fix/classify the five default E2E failures and the PostgreSQL runner warning.
5. Add the continuous Orthodontic real-stack lifecycle and attendance-balance cross-surface assertions.
6. Re-run unit, full isolated integration, finance, documents, lifecycle, default E2E, persistent read-only role smoke, and a fresh independent DB reconciliation.
7. Conduct Human UAT acceptance separately; only then conduct a separate Production readiness/security/operations approval.

## 16. Final classification

**IMPLEMENTATION REQUIRED — VERIFIED DEFECTS**

The corrected doctor-hours migration is acceptable on current evidence. The product as a release is not: future attendance installments are represented as current canonical debt on important surfaces, the default regression gate is red, production documents are unsafe to enable, and the requested continuous Orthodontic browser lifecycle remains unverified.
