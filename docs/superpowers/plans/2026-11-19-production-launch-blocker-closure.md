# Production Launch Blocker Closure — Implementation Plan

> Execute in small RED → GREEN slices. Do not commit, deploy, or touch persistent UAT/production data.

## Task 1 — Explicit email mode and internal identities

- [x] Add failing tests for production `MANUAL_ONLY` startup without SMTP and strict `SMTP` startup.
- [x] Add failing service/API tests for email-less manual account creation, first-login password change, reissue/session revocation, and invitation rejection without writes.
- [x] Add `AUTH_EMAIL_DELIVERY_MODE` to validated configuration and expose a privacy-safe reference value to authorized staff UI.
- [x] Preserve invitation/recovery behavior in explicit SMTP mode and generic forgot-password behavior in manual mode.
- [x] Run focused auth, employee, authorization, and audit regressions.

## Task 2 — Manual onboarding UI

- [x] Add failing frontend tests for mode-specific account creation and manual handoff confirmation.
- [x] Make email required only for invitation mode; do not synthesize addresses.
- [x] Hide/disable email-only actions in manual mode and keep clear Arabic errors.
- [x] Verify login, forced first-password change, reset/reissue, disablement, and live session revocation in a synthetic browser journey.

## Task 3 — Production initialization and first Owner

- [x] Add failing tests for wrong environment/database/action, non-loopback PostgreSQL, existing business data, duplicate initialization/bootstrap, and partial rollback.
- [x] Add a separate production database guard without changing the existing `_test` guard.
- [x] Reuse initialization/bootstrap cores with injected guards; add local-only production operator entrypoints.
- [x] Replace operator-tool TypeScript-runtime hashing with a JavaScript implementation proven compatible with application hashes.
- [x] Verify encrypted temporary-credential output and recovery using synthetic identities only.

## Task 4 — Deployment security compatibility

- [x] Add failing production-safety tests for non-loopback binding, missing trust proxy, non-HTTPS public URL, invalid/missing clinic allowlist, and ambiguous email configuration.
- [x] Bind the production backend to the configured loopback host.
- [x] Add reviewed Nginx/systemd/environment templates separating public frontend files, backend source, secrets, private documents, and operator keys.
- [x] Add checks for forwarded-IP behavior and secure cookies behind one trusted proxy.

## Task 5 — Production package and verification

- [ ] Build a deterministic source/runtime package without secrets, UAT evidence, databases, uploads, logs, or generated test artifacts.
- [ ] Run migrations from scratch and initialization/bootstrap tests on disposable `_test` databases.
- [ ] Run targeted backend/frontend tests, affected regression suites, builds, lint/typechecks, and real-browser onboarding smoke.
- [ ] Run the production build and startup smoke under Node.js 22.22.1.
- [ ] Produce the changed-file SHA-256 manifest, candidate fingerprint, security scan evidence, and independent-QA handoff.

## Hard stop conditions

- Any persistent UAT/production database or real employee identity is targeted.
- Existing financial/clinical business policy would need to change.
- Deployment requires public backend/PostgreSQL ports or readable backend secrets for `www-data`.
- The candidate cannot be reproduced or verified under Node.js 22.22.1.
