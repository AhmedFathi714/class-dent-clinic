# Prompt 06 — Digital Doctor Workflow and Clinical Documentation

**Goal:** Close only verified gaps in the existing Doctor workflow while preserving the canonical Appointment, Visit, Patient, Treatment Plan, Document, and Finance contracts.

**Architecture:** Reuse the Journey and Patient modules as the clinical orchestration boundary. Keep Doctor authorization in Backend services and repositories, keep finalized clinical history append-only, and keep financial recognition inside the existing Visit completion transaction. Do not create a parallel clinical record or booking flow.

## Source-backed inventory

| Surface | Current evidence | Classification |
| --- | --- | --- |
| Doctor worklist and start | `DoctorWorklistPage.tsx`, `JourneyService.listAppointments/startVisit`, Doctor-scoped repository queries, Doctor consultation lock | Implemented and verified; regression only |
| Clinical Patient Profile | Doctor-safe Patient projection and relationship-scoped lookup with uniform `404` | Implemented and verified; regression only |
| Medical History / Safety / Intake | Versioned snapshots, explicit review at Visit start, branch/Doctor scope, audit | Implemented and verified; regression only |
| Dental Chart | Append-only findings, Visit/Plan links, condition/surface rules, author/timestamp | Implemented; one confirmed contextual-action defect |
| Diagnosis and notes | Draft Visit ownership, optimistic version, private Doctor notes, administrative-safe handoff | Implemented and verified; regression only |
| Treatment Plans | Existing active plan, revision history, item execution identity and status | Implemented; Prompt 07 expansion deferred |
| Performed procedures | Draft lines, explicit plan execution outcome, clinical execution identity, finalized history | Incomplete UI safety: chart action preselects a catalog service without Doctor choice |
| Visit completion | Assigned Doctor, row locks, transaction, rollback, idempotent retry, immutable completed Visit/addenda | Implemented and verified; regression only |
| Documents / X-rays | Existing Documents module, category permissions, live Doctor relationship, revocation checks | Implemented; production storage/malware infrastructure remains outside this prompt |
| Clinical audit | Visit, Medical Safety, Dental Chart, Plan revision, execution and addendum audit events | Implemented and verified; regression only |
| Finance triggers | Existing completion-time Charge/term recognition and DB uniqueness; no Charge from chart finding or plan proposal | Implemented and verified; no finance code change planned |
| Doctor assignment authorization | Assigned Doctor and live Doctor–Patient relationship enforced in Backend | Implemented and verified; regression only |

## Disaster review

- Automatically choosing a catalog service can record the wrong procedure and later create an unauthorized Charge when the Visit is completed.
- Fixing only the visible label would leave the unsafe draft mutation intact; the state transition itself must start without a selected service.
- Clearing all draft service lines when entering the contextual action would destroy legitimate unsaved work; append one explicit empty line and preserve existing lines.
- Applying selected tooth context to a general service would create clinically false tooth linkage; the existing service-choice rule must clear tooth data for non-tooth-specific services.
- Moving financial recognition into the UI or chart action would bypass canonical approval, coverage, idempotency, and completion transactions; finance code remains unchanged.
- Weakening Doctor relationship or branch checks to make the UI convenient would recreate Prompt 05 privacy defects; Backend authorization remains authoritative.
- Reopening completed Visits would overwrite finalized history; corrections continue through addenda only.

## Task 1 — RED: contextual performed-service selection

**Files:**
- `frontend/src/features/clinical/model/dentalChartWorkflow.test.ts`

Add a focused test proving a chart action creates an unselected performed-service draft, preserves the selected tooth as context, and cannot invent a service, name, or price. Run the focused test and record the expected RED failure.

## Task 2 — GREEN: explicit Doctor service choice

**Files:**
- `frontend/src/features/clinical/model/dentalChartWorkflow.ts`
- `frontend/src/features/clinical/pages/DoctorVisitPage.tsx`
- `frontend/e2e/dental-chart-human-uat.spec.ts`

Create the smallest pure draft factory and use it from the existing chart action. The action sets `PERFORMED_SERVICES` and adds one blank line with the selected tooth. The Doctor must then explicitly choose the actual service; selecting a general service clears tooth/surface context through the existing editor rule. Update the real-browser journey to make the service choice explicit.

## Task 3 — Clinical and privacy regression evidence

**Files:**
- Existing Journey, Patient, Document, Finance, and Playwright tests; production changes only if a focused RED test proves another defect.

Verify worklist scope, assigned-Doctor start, concurrent start protection, Medical Safety versioning, Dental Chart append-only history, draft save/reload, explicit partial/complete plan execution, immutable completion/addenda, completion retry, rollback, document authorization/revocation, uniform non-disclosing Patient access, contact redaction, mixed-role behavior, and no duplicate financial effects.

## Task 4 — Verification and review

Run focused Frontend tests first, then Backend isolated PostgreSQL gates, Frontend unit tests, relevant real-browser Doctor/Patient flows, TypeScript, lint, production builds, and `git diff --check`. Use disposable `_test` databases only. Run the Impeccable detector on changed UI targets. Inspect the complete diff, compute the changed-source fingerprint, and request an independent code review. Do not stage, commit, push, deploy, mutate persistent databases, change Migrations 68–72, or start Prompt 07.

## Execution result

- RED reproduced: the focused workflow test failed because no safe contextual performed-service draft existed.
- GREEN implemented: `تسجيل إجراء تم اليوم` now opens an unselected service line carrying only the selected-tooth context. The Doctor explicitly chooses the service; general services clear tooth/surface context through the existing editor rule.
- Both existing performed-service editors now synchronize their local display from the shared `serviceId`, preventing one editor from showing a stale blank selection after the other editor changes the same line.
- No Backend, Finance, database schema, permission, migration, or canonical completion behavior changed.
- The isolated Journey suite passed 40/40; the full isolated Backend suite passed 404/404.
- Frontend unit tests passed 87/87; Doctor/Patient Playwright passed 25/25.
- The isolated real-browser lifecycle passed 3/3 and reconciled examination, additional treatment, clinical execution, duplicate-Charge protection, concurrency, orthodontic coverage, and checkout against PostgreSQL with `persistentDatabaseChanged: false`.
- The isolated Document/live-authorization gate passed private restart and all sensitive-surface revocation checks; one setup phase intentionally skipped the revocation scenario before the restart phase, then the normal-token phase passed it.
- Backend TypeScript/build, Frontend lint/build, Impeccable detector, and `git diff --check` passed.
- Independent code review found one important cross-editor display-state defect and one evidence gap. Both were closed in one RED→GREEN pass; the scoped re-review returned `No findings`.
