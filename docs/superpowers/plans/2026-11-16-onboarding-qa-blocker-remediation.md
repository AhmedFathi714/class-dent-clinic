# Onboarding QA Blocker Remediation

## Scope

This batch closes only the verified onboarding findings: invited-account branch authorization, SMTP certificate classification, deterministic retired-CRM fixtures, and SMTP DATA dot-unstuffing. It preserves the existing onboarding flow, financial rules, and Staff UAT runtime.

## Plan

1. Add a PostgreSQL regression that proves an A-only account manager can currently mutate a B-only invited identity, then capture every forbidden side effect.
2. Move invited-identity authorization into the existing repository transaction. Re-read the actor permission and both target user/employee branch assignments under locks, require authority over the complete target branch set, and fail closed before any mutation.
3. Serialize branch assignment changes with the same clinic account-management lock so revocation and identity correction cannot race.
4. Add structured SMTP TLS-certificate classification tests, keeping ordinary `ESOCKET` failures retryable connection failures.
5. Replace the nondeterministic retired-CRM clinic fixture lookup with its explicit synthetic clinic identity.
6. Add a reusable isolated SMTP capture helper that implements DATA terminator handling and dot-unstuffing, plus representative tests.
7. Run focused RED/GREEN checks first, then the requested PostgreSQL, frontend, browser, build, lint, and whitespace gates without touching Staff UAT.

## Disaster review

- **Cross-branch mutation or identity disclosure:** authorize from fresh database state in the mutation transaction; return the existing concealed not-found result for unauthorized or ambiguous targets.
- **Revocation race:** use the existing clinic-scoped advisory account lock, lock actor/target rows deterministically, and make branch writers take the same lock.
- **Partial side effects:** deny before identity updates, invitation invalidation/creation, audit writes, or SMTP; keep the existing correction writes atomic.
- **Missing or inconsistent target ownership:** require one linked employee and non-empty, valid user and employee branch assignments; require the caller to cover their union.
- **Over-broad Owner bypass:** do not infer clinic-wide authority from the role name; clinic-wide access is represented by the caller's actual branch assignments.
- **SMTP outage misclassification:** recognize only structured certificate verification codes as non-retryable TLS failures; leave unrelated socket failures retryable.
- **Test-order contamination:** select the canonical synthetic CRM fixture explicitly and avoid relying on arbitrary `.first()` results.
- **Captured message corruption:** remove one transparency dot only from dot-stuffed DATA lines and never include the SMTP terminator in stored content.
- **UAT contamination:** use randomized disposable `_test` databases and isolated ports only; never connect to ports 5198/3118/55434.

## Review slices

- Slice 1: P1 authorization contract, repository transaction, and regression tests.
- Slice 2: SMTP classification and capture helper tests.
- Slice 3: deterministic CRM fixture and complete regression evidence.
