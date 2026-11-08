# Orthodontic Case Slices B + C — Design

## Scope

Complete the financial-preparation handoff and longitudinal follow-up workflow without introducing a second Patient, calendar, clinical record, or finance engine.

## Design

- `orthodontic_cases` remains the clinical aggregate. A dedicated clinical progress status records preparation, active treatment, scheduled follow-up, missed follow-up, completion, and discontinuation independently from financial state.
- Every newly prepared Orthodontic Agreement version snapshots the exact `CURRENT` clinical proposal identity and version inside the same transaction. Finance sees only the proposal text and timing needed to prepare terms; it cannot edit clinical findings.
- New agreement versions carry `UNRESOLVED` acceptance policy. They may reach `REVIEW`, but Backend rejects acceptance and activation until Mahmoud approves a real acceptance procedure. Existing active agreements and historical acceptance remain unchanged.
- Existing Agreement schedule calculation, obligations, payments, attendance due-events, coverage, idempotency, and append-only amendments remain the only financial implementation.
- Follow-ups continue through existing Appointments, Visits, `orthodontic_follow_up_notes`, Follow-up Tasks, and performed-service billing. Covered service lines create coverage links only; additional work remains in the existing authorized Treatment Billing queue.

## Authorization

- Doctor owns diagnostic review, clinical proposal, progress notes, and clinical status transitions. Doctor responses never contain prices, balances, installments, or patient contact information.
- Reception/Owner with existing Finance permissions prepare and review an agreement. Only Backend-verified branch/patient/case/proposal relationships are accepted.
- Clinical completion or discontinuation never changes Charges, obligations, payments, refunds, or agreement state.

## Acceptance-policy dependency

Mahmoud has not selected paper, digital, or another acceptance method. The product therefore exposes agreement preparation and review, labels the policy as pending, and disables/blocks new acceptance and activation at both UI and Backend. No acceptance evidence is fabricated.

## Disaster review

- Premature activation could create enforceable debt and Charges without valid acceptance; new versions fail closed before any financial write.
- A stale proposal could bind finance to superseded clinical work; case/proposal locks plus expected proposal version prevent silent rebinding.
- Clinical completion could accidentally forgive debt or erase history; clinical transitions update only the case and append an audit event.
- Concurrent agreement drafts or revisions could duplicate obligations; the existing unique current-agreement constraint, agreement lock, expected version, and activation idempotency remain authoritative.
- Covered follow-ups could be charged again; the existing agreement coverage link and unique Charge/source constraints remain unchanged and are regression-tested.
