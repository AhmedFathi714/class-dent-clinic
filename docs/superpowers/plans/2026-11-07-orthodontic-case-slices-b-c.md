# Orthodontic Case Slices B + C — Implementation Plan

1. Add RED PostgreSQL tests for proposal-bound agreement versions, unresolved acceptance, zero financial side effects, historical ACTIVE compatibility, clinical status independence, covered follow-ups, and additional-service billing.
2. Add one forward-only migration for proposal provenance, acceptance-policy state, and clinical progress state. Rehearse fresh and 80→81 upgrade paths.
3. Deepen the existing Agreement module: validate and lock the current proposal, persist an immutable version reference, expose a minimal readiness projection, and fail closed on acceptance/activation for unresolved policy.
4. Extend the existing Journey module with audited, optimistic clinical progress transitions and automatic missed/scheduled follow-up updates where the existing Appointment workflow already has the necessary case identity.
5. Update the existing Patient Finance and Doctor Orthodontic screens with proposal context, pending-policy explanation, clinical progress controls, loading/error/empty states, and no new parallel workflow.
6. Add real browser coverage for agreement preparation pending acceptance and for an existing ACTIVE agreement across repeated follow-ups, covered/additional services, completion, and financial reconciliation.
7. Run focused RED→GREEN gates, full Backend/Frontend suites, Playwright, fresh/upgrade migrations, TypeScript, lint, builds, whitespace checks, manifest, and independent final review.

No staging, commit, push, deployment, or persistent database mutation is part of this plan.
