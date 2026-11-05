# EXCLUDED WIP — Class Dent Paper-First Implementation Plan

> Execute in this worktree without commits. Follow RED → GREEN for every behavioral slice and use only randomized disposable PostgreSQL databases ending in `_test`.

## Scope checkpoint

- Preserve Migrations 1–75.
- Do not touch the original Desktop checkout or evidence folders.
- Reuse Journey, Treatment Plan, Agreement and Finance completion paths.
- No Doctor impersonation, new financial ledger, broad UI redesign or production infrastructure.

## Slice 1 — Paper workflow schema and permission

**Files**

- Add `backend/database/migrations/202611040002_paper_first_visit_transcription.js`.
- Modify `backend/database/seeds/001_auth_foundation.js` only for fresh-database parity.
- Modify `frontend/src/shared/types/auth.ts`.
- Add/modify migration tests in the existing database test harness.

**RED**

- Fresh migration test expects permission, Owner/Reception grants, provenance tables/constraints and no grants to other roles.
- Upgrade test proves Migrations 1–75 unchanged and existing Visits become `DIGITAL_DOCTOR`.
- Down test proves paper history cannot be silently erased.

**GREEN**

- Implement only the additive schema and indexes described by the design.

## Slice 2 — Paper start boundary

**Files**

- Modify `backend/src/modules/journey/journey.routes.ts`.
- Modify `backend/src/modules/journey/journey.controller.ts`.
- Modify `backend/src/modules/journey/application/journey.service.ts`.
- Modify `backend/src/modules/journey/infrastructure/knex-journey.repository.ts`.
- Modify `backend/src/modules/journey/journey.types.ts`.
- Add focused unit/integration cases to `journey.service.test.ts` and `journey.integration.test.ts`.

**RED**

- Reception can start only a stored Branch Appointment in `WAITING`.
- Doctor occupancy and examination-payment gates are preserved. Existing Medical Safety records and alerts remain protected, while a missing Doctor-reviewed snapshot does not force Reception to invent a review or block the explicit paper-first boundary.
- Retry returns the same paper Visit; Digital/Paper race creates one winner.
- Call Center, Finance Viewer, Doctor-without-paper-permission and cross-branch actors are denied without disclosure.

**GREEN**

- Add the dedicated controller/service/repository path and paper-specific audit/history.

## Slice 3 — Paper draft, canonical finalization and corrections

**Files**

- Modify the Journey files from Slice 2.
- Add focused integration fixtures in `journey.integration.test.ts`.

**RED**

- Explicit paper price creates one performed-service Charge.
- Existing authorized Plan Item uses canonical term recognition without duplicate Charge.
- Orthodontic included Service creates coverage and no extra Charge.
- First-examination Charge is not duplicated.
- New paper Plan/Orthodontic case records provenance and does not activate finance from Payment alone.
- Missing/ambiguous/zero fallback price is rejected before writes.
- A direct line equal to the Catalog reference price is still rejected unless `DOCTOR_PAPER` contains that exact written amount; no Reception request is reclassified as `APPROVED_DEFAULT`.
- Agreement and authorized-treatment identities are resolved from locked server state; non-qualifying purposes cannot fall through to a direct Charge.
- Same idempotency key + same semantic input returns the original result; changed intent returns `409`.
- Audit/Finance failure rolls back Visit, service lines, Charge, handoff and Appointment transition.
- Post-completion correction is append-only and cannot mutate finance.

**GREEN**

- Reuse `saveVisitDraft` and canonical completion inside one outer transaction.
- Persist the immutable paper price/source snapshot before invoking `saveVisitDraft`, and override its digital price-source inference only for the validated paper path.
- Add only paper-specific validation/provenance and the limited correction use case.

## Independent financial safety checkpoint

Before implementing Slice 3 production code, review the design and RED tests independently. Confirm that no new Charge path, reference-price fallback, Reception pricing discretion, Agreement bypass or silent financial rewrite is introduced.

## Slice 4 — Reception UI

**Files**

- Read `reference/craft-floor.md` immediately before edits.
- Modify `frontend/src/features/reception/pages/ReceptionTodayWorkspacePage.tsx`.
- Add `frontend/src/features/reception/components/PaperVisitDialog.tsx` if the page would otherwise deepen poorly.
- Modify `frontend/src/features/reception/api/journeyApi.ts` or the actual shared Journey API module.
- Add focused component/model tests and a Playwright paper-workflow scenario.

**RED**

- Contextual actions appear only for authorized states/roles.
- Dialog asks for relevant fields, explicit source/outcome and blocks double submit.
- Provenance copy names transcriber and source Doctor correctly.
- Validation preserves input; success appears only after server success.
- 390px RTL layout has no clipped actions or horizontal overflow.

**GREEN**

- Implement the compact RTL dialog and query invalidation using existing UI primitives.

## Slice 5 — V1 navigation and operational wording

**Files**

- Modify `frontend/src/app/layout/navigation.ts` and `navigation.test.ts`.
- Modify Accounts/Reception copy only where required.
- Modify Document UI capability copy only if the current button is misleading.

**RED**

- Owner/Reception/Doctor navigation excludes deferred modules while required operational routes remain.
- Finance request statuses use text plus color and preserve separate approve/execute actions.
- Unconfigured production upload never presents an actionable broken control.

**GREEN**

- Hide release-deferred navigation only; do not remove routes, permissions, schema or history.
- Run `impeccable detect --json` once against the changed UI and resolve only scoped findings.

## Slice 6 — Release operations package

**Files**

- Update `README.md`, `backend/README.md` and `docs/release/v1-deployment-decision.md` where factual gaps exist.
- Add `docs/release/first-operational-release-runbook.md`.
- Add/update secret-free environment templates only when an actual variable is missing.

**Verification**

- Commands are executable from a Git-only clone.
- Health/readiness and migration count checks are explicit.
- Backup/restore rehearsal targets only a random `_test` database.
- Onboarding uses invitation/password-reset workflows.
- Rollback never promises reversing a forward-only business migration.
- Excel instructions require an input mapping/review step and never post historical balances as current receipts.

## Slice 7 — Full-stack acceptance and final regression

1. Create a clean randomized `_test` PostgreSQL database.
2. Apply all migrations from scratch and rehearse the 75→76 upgrade path on a disposable restored copy.
3. Run Backend targeted Journey/Finance/Document/Auth tests.
4. Run Backend full isolated suite twice.
5. Run Frontend unit tests, TypeScript, lint and production build.
6. Run general and targeted Playwright, including the no-Doctor-login paper path and 390px viewport.
7. Run Finance/Reports, privacy and lifecycle gates.
8. Run `git diff --check`.
9. Produce a C-locale path-sorted SHA-256 manifest and candidate fingerprint for every changed source/documentation file.

## Final review

Request an independent code review of the final candidate. Report every PASS/FAIL/SKIP, remaining P0/P1/P2, release prerequisites and exact changed-file manifest. Stop without staging or committing.
