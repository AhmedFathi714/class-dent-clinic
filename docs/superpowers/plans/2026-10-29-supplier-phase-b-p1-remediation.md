# Supplier Phase B P1 Remediation Plan

**Goal:** Close the four independently reproduced supplier-finance P1 defects without expanding the approved V1 accounting scope.

**Architecture:** Keep the Supplier module as the deep module. Add one forward-only Migration 74 for durable payment-evidence claims and cross-supplier replacement identity. Revalidate live Owner/permission/branch authorization inside every supplier-finance transaction before replay or mutation. Preserve immutable payment, allocation, reversal, refund, audit, and Cash Day history.

## Disaster Review

- Stale authorization could allow a revoked user to commit a financial write.
- Different idempotency keys could post one real-world handoff twice and reduce physical cash twice.
- Wrong-supplier correction could create a second cash effect or lose invoice history.
- Refunding allocated money could leave an invoice shown as paid after the money returned.
- An unresolved CASH command could race Cash Day close unless both paths serialize on the same Cash Day lock.

## Tasks

- [x] Add RED PostgreSQL tests for live revocation, permission/user/branch deactivation, two independent Owners, and authorization-before-replay.
- [x] Add RED concurrency tests for mandatory evidence reference, duplicate evidence claims, legitimate similar payments, and suspicious-similarity projection.
- [x] Add RED tests for wrong-supplier correction with CASH/electronic payments and existing allocations.
- [x] Restore the approved unallocated-only refund rule with concurrent allocation/refund DB guards.
- [x] Add Migration 74 without modifying Migrations 1–73.
- [x] Implement live authorization and payment-evidence claims behind the Supplier repository interface.
- [x] Extend correction atomically for a target supplier while preserving original history and once-only cash effect.
- [x] Add the minimal Arabic Owner UI for required payment evidence, duplicate-risk acknowledgement, and target supplier selection.
- [x] Verify Cash Day lock serialization and normal zero-variance closure.
- [x] Run focused RED→GREEN, full regression twice, browser gates, builds, lint, migration upgrade, diff check, independent financial safety review, and final manifest.
