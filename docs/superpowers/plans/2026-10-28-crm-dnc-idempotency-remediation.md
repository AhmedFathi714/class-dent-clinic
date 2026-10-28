# CRM DNC and Consent Idempotency Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. No commit is permitted by the governing task.

**Goal:** Close the cosmetic-identity DO_NOT_CONTACT bypass and cross-person consent-restoration idempotency leak without changing CRM business scope.

**Architecture:** Keep consent enforcement inside the CRM module. Treat normalized name/phone as a candidate identity, require explicit staff confirmation before a newly created contact subject is verified, and bind consent commands to a canonical hashed intent containing clinic, branch, subject, Lead/Patient association, actor, purpose, evidence, and channel. Persist the consent event and derived state inside the existing CRM unit-of-work transaction.

**Tech Stack:** Node.js, Express, TypeScript, PostgreSQL, Knex, Vitest, Supertest.

**Spec:** `/Users/ahmedfathi/.codex/attachments/94ee5cd4-f551-479c-a6e4-75318ae6e7ad/Pasted text.txt`

## Global Constraints

- Work on committed HEAD `9d66e3375c80b2934bda82cbeecb7a68aeba6acf` and preserve the current uncommitted Prompt 03 candidate.
- Use only random disposable PostgreSQL databases ending `_test`.
- No commit, staging, push, deployment, persistent database mutation, Prompt 04 work, or changes to `qa-evidence/`.
- Preserve clinic/branch authorization, separate Lead/Patient identities, atomic conversion/booking/audit, and migrations 68–71; Family Groups are deferred to V2.

## Review Focus

- Cosmetic Arabic/Latin punctuation and whitespace must converge without merging different family members.
- A new Lead without explicit identity confirmation must stay outbound-restricted.
- Same-key retries must never disclose or return another subject's consent event.
- Concurrent same-subject retries converge; concurrent cross-subject commands conflict.
- Failure after consent-event insertion must roll back both the event and derived consent state.

---

### Task 1: Reproduce both P1 defects

**Files:**
- Modify: `backend/src/modules/crm/domain/contact-identity.test.ts`
- Modify: `backend/src/modules/crm/crm.integration.test.ts`

**Interfaces:**
- Consumes: current `normalizePersonName`, `CrmService.create`, `communicate`, and `restoreContactConsent` behavior.
- Produces: failing behavioral tests for cosmetic identity equivalence and person-bound idempotency.

- [x] Add literal normalization cases for trailing punctuation, spacing, supported Arabic variants, and equivalent Egyptian phone formats.
- [x] Add PostgreSQL reproduction of suppressed `منى أحمد علي` followed by `منى أحمد علي.` and outbound contact.
- [x] Add PostgreSQL reproduction of two suppressed subjects reusing the same restoration key.
- [x] Run focused tests and record the expected unsafe RED results.

### Task 2: Harden contact identity verification

**Files:**
- Modify: `backend/src/modules/crm/domain/contact-identity.ts`
- Modify: `backend/src/modules/crm/application/crm.service.ts`
- Modify: `backend/src/modules/crm/infrastructure/knex-lead.repository.ts`
- Modify: `backend/src/modules/crm/contracts/lead.repository.ts`
- Modify: `backend/database/migrations/202610280002_crm_contact_identity_and_families.js`
- Modify: `frontend/src/features/call-center/pages/CallCenterLeadsPage.tsx`
- Modify: CRM test fixtures that create verified Leads.

**Interfaces:**
- Consumes: `contactIdentityKey(fullName, phone)` and `ensureContactSubject(...)`.
- Produces: canonical candidate identity plus explicit `identityConfirmed` creation contract.

- [x] Normalize cosmetic punctuation and safe Arabic variants while retaining name+phone identity separation.
- [x] Make new subjects unverified unless an authorized staff request explicitly confirms identity.
- [x] Preserve verification on cosmetic-equivalent edits; clear it when the identity key materially changes.
- [x] Require an explicit confirmation control in the existing Lead creation UI without redesigning the workflow.
- [x] Run domain and CRM integration tests GREEN.

### Task 3: Bind consent idempotency to person and intent

**Files:**
- Create: `backend/src/modules/crm/domain/contact-consent.ts`
- Create: `backend/src/modules/crm/domain/contact-consent.test.ts`
- Modify: `backend/src/modules/crm/crm.types.ts`
- Modify: `backend/src/modules/crm/contracts/lead.repository.ts`
- Modify: `backend/src/modules/crm/infrastructure/knex-lead.repository.ts`
- Modify: `backend/src/modules/crm/application/crm.service.ts`
- Modify: `backend/database/migrations/202610280002_crm_contact_identity_and_families.js`
- Modify: `backend/src/modules/crm/crm.integration.test.ts`

**Interfaces:**
- Produces: `contactConsentCommandFingerprint(input): string` and consent records bound to clinic, branch, subject, Lead/Patient, actor, channel, purpose, and canonical evidence.

- [x] Store only the SHA-256 intent fingerprint in the idempotency metadata.
- [x] Resolve authorization, scoped Lead, subject, and association before replay lookup.
- [x] Return the existing event only when key and fingerprint both match; otherwise return explicit conflict.
- [x] Verify concurrent identical convergence and cross-subject conflict.
- [x] Force a real PostgreSQL state-update failure and prove event/state/audit rollback.

### Task 4: Verification and handoff

**Files:**
- Review only the scoped diff and source inventory.

- [x] Run targeted domain, PostgreSQL, and HTTP tests.
- [x] Run the full isolated Backend suite, CRM browser gate, clinic lifecycle, Finance/Reports regressions, TypeScript/build, relevant Frontend tests/lint/build, and `git diff --check`.
- [x] Recompute tracked/untracked fingerprints and confirm `qa-evidence/` remains untouched.
- [x] Self-review the final diff because no subagent review was requested or permitted for this shared-state task.
