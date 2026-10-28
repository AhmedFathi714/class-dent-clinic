# Prompt 03 — V1 CRM Scope Simplification Plan

1. Add a failing CRM integration test reproducing same-phone suppression bypass through a different name and ordinary `identityConfirmed` input.
2. Bind consent events and idempotency fingerprints to the current material `identityKey`; implement `IDENTITY_AMBIGUOUS` Backend eligibility with exact OWNER restoration override.
3. Remove V2-only Family Group tables and all Family application/API/UI code from the uncommitted candidate while retaining Migration 71 for identity and consent.
4. Simplify recognition to separate records with Lead reference, Patient file number, and optional DOB; preserve branch authorization and read-only behavior.
5. Replace Family tests with V1 shared-phone recognition, suppression, restoration, inbound, idempotency, and branch-scope coverage.
6. Validate Migration 71 load, fresh migration chain, and 70→71 upgrade in disposable `_test` databases.
7. Run focused CRM/Booking/Patient checks, Backend and Frontend type/lint/build/tests, real browser CRM regression, `git diff --check`, source inventory, and SHA-256 manifest.

No staging, commit, push, deployment, persistent database mutation, or Prompt 04 work is permitted.
