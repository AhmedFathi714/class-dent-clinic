# Prompt 03 — V1 CRM Scope Simplification Design

## Approved scope

V1 keeps Lead/Patient recognition, Lead lifecycle, conversion, booking, contact history, contact suppression, and documented consent restoration. Family Groups, household relationships, primary family contact, guardian authority, and family-management UI are deferred to V2.

## Chosen design

Migration 71 remains the additive V1 contact-identity and consent migration, but does not create Family Group tables. Each Lead contact subject retains a stable internal UUID and a material identity key derived from normalized name and phone. Each consent event persists the identity key it applied to.

Outbound eligibility is evaluated at the Backend boundary:

1. An unverified subject is blocked as `IDENTITY_UNVERIFIED`.
2. A denied channel for the same identity is blocked as `DO_NOT_CONTACT`.
3. A denied channel for another identity on the same normalized phone blocks the subject as `IDENTITY_AMBIGUOUS`.
4. The ambiguity is cleared only when an OWNER records a documented `RESTORED` event for that exact subject, identity key, and channel.
5. Ordinary identity confirmation cannot clear phone-level ambiguity. Inbound activity remains recordable and never restores outbound consent.

This does not infer that shared-phone records are family members or the same person. It provides a narrow, auditable way to distinguish an independently verified person without merging identities.

Recognition continues to return every authorized match separately. Patient file number, Lead reference, and Patient date of birth (when present) help staff select the intended record. No recognition response creates, merges, or mutates a record.

## Deferred code removal

Remove uncommitted V2-only Family Group schema, repository methods, service/controller/routes, frontend API and panels, and Family-specific tests. Preserve contact subjects, consent events/states, atomic Lead conversion/booking, Patient branch provenance, audit, and idempotency.

## Disaster review

- Removing only the UI would leave callable Family APIs and unused schema in V1.
- Removing Migration 71 would remove durable suppression and consent history.
- Checking only the current identity key lets a name variant bypass a same-phone opt-out.
- Treating every shared phone as one person would suppress a legitimately distinct person indefinitely.
- Reusing a restoration after the subject's identity changes would authorize the wrong phone/name pair; consent events therefore bind to `identity_key`.
- Removing Family tables while retaining joins would fail recognition at runtime.
- Changing the uncommitted migration without testing both fresh and 70→71 paths could break source reproducibility.

## Acceptance

- Same phone + different name + ordinary identity confirmation remains blocked for outbound contact.
- OWNER-documented restoration for the exact distinct identity permits only that identity/channel.
- Original opted-out identity remains suppressed.
- Inbound contact remains possible without restoring outbound permission.
- Recognition shows separate authorized Lead/Patient matches with useful identifiers and no family inference.
- No Family routes, UI, contracts, or tables remain in the V1 candidate.
- Fresh and upgrade-path disposable PostgreSQL migrations pass; CRM, Patient, Booking, frontend, and browser regressions remain green.
