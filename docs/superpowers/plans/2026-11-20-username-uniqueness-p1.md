# Username Uniqueness P1 Implementation Plan

**Goal:** Make lowercase ASCII usernames canonical at every write boundary and enforce login-compatible global case-insensitive uniqueness in PostgreSQL.

**Architecture:** Reuse one shared username-policy module from application services and first-Owner operator tooling. Add one forward-only migration that refuses legacy collisions before replacing the case-sensitive clinic constraint with a global `lower(username)` unique index.

**Constraints:** Preserve migrations 1–89 byte-for-byte; use synthetic disposable PostgreSQL only; keep all work unstaged; no deployment, commit, push, UAT, Production, finance, or agreement changes.

## Disaster Review

- Legacy collisions must abort Migration 90 before any DDL; never rename, merge, delete, or change credentials.
- Duplicate and concurrent creates/updates must roll back User, Employee, branches, roles, invitations, credentials, email, and audit together.
- The encrypted first-Owner handoff username must exactly match the canonical stored username.
- Login remains identifier-based and case-insensitive; email semantics and recovery behavior remain unchanged.
- Global username uniqueness is required because login has no Clinic selector.

## Tasks

- [x] Add RED tests for `Mixed.Owner` bootstrap normalization, encrypted handoff parity, and the confirmed employee collision with zero side effects.
- [x] Add RED PostgreSQL migration tests for clean 89→90 upgrade and explicit rejection of legacy `lower(username)` collisions.
- [x] Add a shared lowercase ASCII username policy and apply it to bootstrap, employee creation, account provisioning, invited-account correction, and username lookups/checks.
- [x] Add Migration 90 with a preflight collision check and global functional unique index; translate its constraint violation to `AUTH_USER_EXISTS`.
- [x] Verify case variants, concurrent create/update, direct database uniqueness, MANUAL_ONLY onboarding/recovery, SMTP onboarding, sessions, two Owners, and last-Owner protection.
- [x] Run full affected regressions, build/typecheck, production artifact scan, migration integrity, whitespace checks, diff review, and final fingerprint.
