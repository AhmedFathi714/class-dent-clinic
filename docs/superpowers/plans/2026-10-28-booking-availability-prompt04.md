# Prompt 04 Booking and Availability Hardening Plan

> **Spec:** `/Users/ahmedfathi/.codex/attachments/118667ac-9d8c-48ad-8c55-708a91f6bb72/Pasted text.txt`

## Context

Deepen the existing Journey/Schedule module interfaces. Do not add a parallel booking module. Preserve the PostgreSQL half-open doctor-time exclusion constraint, current schedule-conflict rejection policy, CRM conversion transaction, Prompt 02 authorization, and all financial/clinical boundaries.

## Global constraints

- Work only on `feature/backend-setup` from `14eafaa681775b46367b9266f71c8645c2ad5c52`.
- No staging, commit, push, deployment, or persistent database mutation.
- Tests may use only random disposable databases ending `_test`.
- Preserve `qa-evidence/` and do not start Prompt 05.
- Every behavioral change follows RED -> GREEN.

## Task 1: Reproduce changed-intent appointment replay

**Files:**
- Modify: `backend/src/modules/journey/journey.integration.test.ts`

1. Add a PostgreSQL integration test proving an identical retry returns the same Appointment without additional history/audit/communication writes.
2. Add a test reusing one key with changed duration/reference/confirmation intent and expect `IDEMPOTENCY_KEY_REUSED`.
3. Add a test proving an unauthorized branch cannot receive an idempotent replay.
4. Run the focused isolated Journey suite and confirm the changed-intent test fails for the current implementation while the authorization test documents current behavior.

## Task 2: Persist and enforce canonical booking intent

**Files:**
- Create: `backend/database/migrations/202610280003_appointment_request_fingerprints.js`
- Modify: `backend/src/modules/journey/application/journey.service.ts`
- Modify: `backend/src/modules/journey/infrastructure/knex-journey.repository.ts`
- Modify: `backend/src/modules/journey/journey.integration.test.ts`

1. Add nullable `request_canonical_version` and `request_fingerprint` columns with checks. Historical rows stay null and are never assigned fabricated fingerprints.
2. Canonicalize clinic, branch, patient, doctor, UTC start, resolved duration, source, purpose, service, follow-up, waitlist, patient agreement, and slot-exception identity; hash with SHA-256.
3. Validate permission and branch scope before lookup. For fingerprinted rows, only an exact fingerprint replays. For legacy null rows, fail closed with `IDEMPOTENCY_KEY_REUSED`; partial historical fields can never prove the complete original command intent.
4. Store fingerprint and version in the same Appointment transaction. Keep the existing unique idempotency key and exclusion constraint.
5. Re-run the focused Journey suite and migration load/fresh verification.

## Task 3: Scheduling, role, CRM, and fixture regressions

**Files:**
- Modify only existing focused tests when a missing assertion is confirmed.

1. Verify concurrent booking, cancellation slot release, reschedule rollback, weekly/branch availability, blocked time, Cairo boundaries, and schedule-change conflict rejection.
2. Verify Confirmation Agent cannot create/reschedule and can cancel only after recorded patient request with reason/audit.
3. Run Journey/Schedule and CRM suites twice and in reversed order where supported; verify isolated fixtures leave no shared scheduling state.
4. Run Patient, Finance/Reports, role-security, and full-stack CRM/lifecycle gates.

## Task 4: Minimal staff-facing error UX, only if required

**Files:**
- Modify: `frontend/src/features/journey/lib/appointmentBooking.ts`
- Modify: `frontend/src/features/journey/lib/appointmentBooking.test.ts`
- Modify UI callers only if a confirmed dead/error state exists.

1. Add a failing unit test for a missing staff-safe booking conflict message only if Backend verification exposes one.
2. Add the minimal Arabic RTL message/state correction.
3. Run the Impeccable detector once on changed UI targets, Frontend unit tests, lint, TypeScript, production build, and desktop/mobile Playwright.

## Task 5: Verification and handoff

1. Run backend TypeScript/build and full isolated backend suites; record PASS/FAIL/SKIP.
2. Run frontend TypeScript, lint, unit, build, and relevant Playwright; record PASS/FAIL/SKIP.
3. Run `git diff --check`, list exact changed files, compute SHA-256 source fingerprint, and confirm `qa-evidence/` untouched.
4. Perform a final focused diff review against Prompt 04. Do not commit.

## Disaster review

- A partial fingerprint can replay a different booking under the same key.
- Looking up by key before permission/branch validation can disclose another patient's Appointment.
- Backfilling legacy fingerprints would fabricate intent that was never stored.
- Changing the exclusion constraint risks double-booking under concurrency.
- Schedule updates that mutate appointments can silently lose operational history.
- Shared fixtures can produce order-dependent false greens.
- Any successful replay of a legacy null fingerprint can conceal historical communication, follow-up, waitlist, or slot-exception intent that the original command never persisted.

## Review focus

- Canonicalization stability across retries and Cairo/UTC conversion.
- Authorization occurs before replay and response projection.
- No duplicate audit/communication/history writes on identical retries.
- CRM confirmed-booking transaction remains atomic.
- No new Doctor-facing patient contact exposure.
