# Legacy orthodontic lifecycle recovery implementation plan

> **For agentic workers:** Use executing-plans inline; user forbids staging, commits and UAT mutation.

**Goal:** Block legacy case terminal transitions when historical creation work may remain open, without inventing provenance.
**Architecture:** Extend the existing Journey read guard inside the live Doctor/case transaction locks. Keep source_visit_id authoritative for new cases; use explicit clinical relationships where available, otherwise classify a narrowly scoped unresolved legacy examination as ambiguous. No schema/history writes.
**Tech Stack:** Express, Knex/PostgreSQL, React, Vitest, Playwright.
**Spec:** /Users/ahmedfathi/.codex/attachments/e603a7a1-5242-4e19-b453-e759a7652d93/Pasted text.txt

## Constraints and disaster review

- Preserve HEAD 668ef5eebc87130dd8ca1c89628dab7ed55481a7 and existing45-file b116c47b51b15c327cc125db840ac1bfc4fa6a8569f447f1797248e45e93afff candidate.87 migrations remain byte-identical.
- No UAT5198/3118/55434 or Manual UAT access; isolated randomized _test databases on dedicated55440 only. Credentials private. No external email.
- False attribution: ambiguous time/person matches never become stored source_visit_id or a claim of confirmed authorship. Error wording must distinguish ambiguity.
- False block: later unrelated ordinary examinations and wrong patient/branch/Doctor must not be blanket-blocked.
- Concurrency: retain existing live Doctor then case lock; no reverse appointment lock acquisition. Test Visit finish/resume races.
- Privacy: recovery link only after live Visit authorization; no private identifiers for denied branch/role.
- Rollback: rejected transitions leave case, Visits, clinical history, finance and audit intact. No automatic completion or financial effects.

## Task1: prove and repair legacy transition guard

- [x] Preserve before manifest/migration hashes and read latest independent legacy-control evidence.
- [x] Add permanent isolated upgrade/browser runner using authentic Git HEAD Migration86 application source in a temporary directory. Create synthetic patients/bookings/check-in/Visit/case/diagnostics/proposal through supported APIs; setup-only staff/schedules are synthetic fixtures.
- [x] Apply migrations86 then87; compare every business table excluding the new NULL column. Show browser RED for completion and discontinuation409 expectations against current candidate.
- [x] Add PostgreSQL regressions for ambiguity, explicit plan/review/note links, unrelated Visits, authorization/revocation and concurrency.
- [x] Extend openVisitRequiringOrthodonticCase and transition error classification; reuse UI recovery for classified ambiguous409. No new migration.
- [x] GREEN upgrade/browser: unchanged rejection, refresh/restart, finish Visit legitimately, terminal success; closed legacy comparison succeeds.

## Task2: regression and handoff

- [x] Run focused Journey/authorization/finance tests, full Backend PostgreSQL, Frontend units, official ActiveV1 and relevant operational/lifecycle/finance/orthodontic/document gates sequentially where ports collide.
- [x] Run builds, typechecks, lint, tracked and untracked whitespace checks.
- [x] Fresh scoped engineering review of exact delta; address confirmed defects only with RED/GREEN.
- [x] Reconcile data; verify87 unchanged migrations and protected environments. Stop own cluster and clean own disposable databases.
- [x] Produce current full changed-path manifest/fingerprint and Egyptian Arabic handoff. No Git staging/commit/push/deployment.
