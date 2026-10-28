# Prompt 05 — Reception Check-in, Queue, Handoff, and Doctor Privacy

## Scope

Reuse the existing Patient and Journey modules. Close only verified gaps in the Reception daily workflow and Doctor-safe patient projections. Do not create a second queue, booking engine, Visit lifecycle, or financial workflow. Do not add a migration unless a failing PostgreSQL test proves the current schema cannot uphold an invariant.

## Current reuse assessment

- `JourneyService.checkIn()` already locks the Appointment and Patient in one database transaction, issues the clinic-scoped file number once, records audit, and moves `NOT_STARTED → ARRIVED`.
- `markWaiting()` separately moves `ARRIVED → WAITING`; check-in does not start a Visit.
- `startVisit()` restricts the action to the assigned Doctor, locks the Doctor consultation, reuses an existing Visit on retry, and prevents two active consultations.
- Reception Today already separates patients inside the clinic from upcoming appointments and uses the same Journey state machine and Doctor worklist.
- The confirmed defect is projection-level: Doctor requests receive contact fields through Patient Profile, Appointment lists, and the Orthodontic case list.

## Disaster review

- A projection-only UI fix would leave direct API access leaking phone/address data; redaction must happen in Backend services.
- Redacting the shared Patient object for all roles would break Reception/Call Center operations; the projection must be role-aware and preserve OWNER/RECEPTION contact access.
- Returning a previously authorized response after a role/branch change could repopulate contact data; existing authorization-scope cache invalidation must remain part of regression coverage.
- Splitting check-in and file issuance across transactions could leave a file number after failed arrival; retain the current single transaction and add rollback/concurrency evidence rather than refactor it.
- Retrying arrival/waiting/start could create duplicate history, queue entries, Visits, or initial-exam Charges; preserve row locks, optimistic versions, and idempotent replay paths.
- Client-side appointment filtering must not broaden Backend branch scope or make phone data available to Doctor responses.

## Task 1 — RED: Doctor contact privacy

**Files:**
- `backend/src/modules/patients/patient.test.ts`
- `backend/src/modules/journey/journey.integration.test.ts`

Add tests that prove a Doctor currently receives disallowed contact data from Patient Profile and Appointment/Orthodontic projections. Preserve Patient identity, file number, DOB/status, clinical access, assigned-patient authorization, and OWNER/RECEPTION contact visibility. Run the focused tests and record the expected failures.

## Task 2 — GREEN: role-safe Backend projections

**Files:**
- `backend/src/modules/patients/application/patient.service.ts`
- `backend/src/modules/journey/application/journey.service.ts`
- `backend/src/modules/journey/infrastructure/knex-journey.repository.ts` only if DOB is required in Appointment identity projection

Introduce small private projection helpers inside the owning services. For non-OWNER Doctors, omit phone, normalized phone, secondary phone, email, address, emergency contacts, occupation/referral data, and phone-based Orthodontic search. Keep clinically useful identity fields and all existing branch/Doctor relationship checks. Run focused tests to GREEN.

## Task 3 — Reception identity/search UX and Doctor UI cleanup

**Files:**
- `frontend/src/features/reception/pages/ReceptionTodayWorkspacePage.tsx`
- `frontend/src/features/clinical/pages/DoctorWorklistPage.tsx`
- `frontend/src/features/journey/api/journeyApi.ts` if response types need tightening
- focused frontend tests if behavior is extracted into a helper

Add one compact Reception appointment filter across both existing lists using patient name, permitted phone, file number, Appointment reference, and DOB where available. Show a short appointment reference and distinguishing identity without adding a new dashboard. Remove Doctor phone display/search copy and make absent contact fields render safely. Preserve Arabic RTL, mobile cards, keyboard labels, loading/error states, and double-submit guards.

## Task 4 — Existing invariants and regression evidence

No production changes unless a focused RED test proves a defect. Verify first/repeat/concurrent check-in, second visit, identical names/shared phones, cancelled/no-show denial, waiting uniqueness, concurrent Doctor start, completion, cross-branch/clinic, direct role enforcement, file-number rollback, no booking-time file number, and no duplicate examination Charge using existing real-PostgreSQL tests plus narrowly added cases.

## Task 5 — Verification and review

Run Backend/Frontend TypeScript, focused and full suites, lint/build, Patient/Journey/CRM/Schedule/Finance/document/privacy/live-authorization regressions, and relevant Playwright/full-stack flows using disposable `_test` databases only. Run `git diff --check`, inspect the complete diff, compute per-file SHA-256 plus a deterministic source fingerprint, and perform a final code review. No staging or commit.

## Review focus

- Doctor contact data through nested/alternate endpoints.
- OWNER/RECEPTION/CALL_CENTER contact visibility regression.
- Cross-branch and assigned-Doctor enforcement before projection.
- Concurrent check-in/file issuance and Doctor start.
- Stale React Query data after authorization changes.
- Initial-exam Charge duplication and any accidental Finance mutation.

## Execution result

- Task 1: RED reproduced on Doctor Patient Profile, Appointment worklist, and Orthodontic case projections.
- Task 2: GREEN with role-safe Backend projections; Reception/Owner contact visibility remains intact and no schema change was required.
- Independent review found and closed additional privacy paths: Doctor search is SQL-scoped to current clinical relationships and excludes phone matching; Doctor-only administrative Patient create/update is denied even if those permissions are added accidentally; mixed Doctor + Reception accounts preserve the authorized Reception workflow.
- Task 3: Reception Today now filters existing operational lists by name, permitted phone, file number, or short Appointment reference; Doctor contact display/search copy was removed.
- Task 4: Existing transaction/file-number/queue/Doctor-lock/initial-exam invariants passed the isolated PostgreSQL and full-stack gates.
- Task 5: Complete. Backend and Frontend unit suites, isolated PostgreSQL, focused real-browser tests, Backend/Frontend builds, and Frontend lint passed. `git diff --check` passed; no migration, staging, persistent database, or `qa-evidence/` change was made.

## P1 privacy remediation result

- RED reproduced over real Express HTTP and disposable PostgreSQL: an existing unassigned Patient returned `403 PATIENT_CLINICAL_ACCESS_FORBIDDEN`, while a nonexistent UUID returned `404 PATIENT_NOT_FOUND`.
- GREEN scopes Doctor-only Patient lookup inside the canonical current-Doctor relationship query. Missing, unassigned, cross-scope, and revoked-assignment records now share the same public `404 PATIENT_NOT_FOUND` response without a separate Patient-existence preflight.
- Assigned Doctor access and the redacted clinical identity projection remain available. Doctor phone search remains unavailable.
- Mixed `DOCTOR + RECEPTION` accounts retain explicitly authorized Reception profile/identity operations, while Medical Safety, Health Intakes, Dental Chart, and clinical audit events remain Doctor-relationship scoped.
- Additional PostgreSQL evidence covers concurrent first Check-in for two distinct Patients, a forced `PATIENT_FILE_ISSUED` audit-write failure, and a later Check-in failure after allocation. File-number, counter, Appointment, clinical, and financial writes roll back atomically on failure.
- No migration or new module was required.
