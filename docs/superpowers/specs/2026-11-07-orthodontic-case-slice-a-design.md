# Orthodontic Case Slice A Design

## Intent

Complete the clinical intake and diagnostic part of the existing longitudinal Orthodontic Case. The same Patient, Appointment, Visit, private Document storage, Doctor identity, and branch authorization remain authoritative.

## Scope

- The responsible Doctor creates an active Orthodontic Case from an authorized orthodontic examination.
- The Doctor records one or more diagnostic study requests with a clinical reason.
- A result is linked only from an existing `AVAILABLE` `RADIOGRAPH` or `DIAGNOSTIC_IMAGE` attachment already linked to the same Patient, Case, Clinic, and authorized Branch.
- Under the current V1 RBAC, the responsible Doctor may append one or more available results to the request through the Doctor's live Patient relationship and clinical-document permissions.
- The responsible Doctor records findings after at least one currently available result is linked. A quarantined or unavailable result cannot support review, and a replacement result preserves the prior link history.
- After every open diagnostic request is reviewed, the Doctor records a versioned clinical treatment proposal, expected duration, and follow-up interval/duration.
- The Doctor workspace exposes no prices, balances, installments, contact information, or financial mutations.

## Non-goals

- No Agreement, Charge, Payment, installment, acceptance, completion, or cancellation behavior in Slice A.
- No parallel Patient, Appointment, Visit, Document, or Treatment Plan model.
- No new document upload path and no weakening of the production fail-closed upload policy.

## Architecture and interfaces

The existing Journey module remains the clinical orchestration module. Appointment-scoped commands reuse its live Doctor authorization seam. A forward-only migration adds append-preserving diagnostic requests/results and versioned clinical proposals. Workspace reads project those records beside the current Case without joining Finance tables.

The workflow stage is derived from durable records:

- `ASSESSMENT`: no diagnostic request.
- `WAITING_FOR_DIAGNOSTICS`: at least one request has no linked result.
- `DIAGNOSTICS_READY`: every request has a result and at least one is not reviewed.
- `ASSESSMENT_COMPLETE`: every request is reviewed and there is no current proposal.
- `TREATMENT_PROPOSED`: a current clinical proposal exists.

## Authorization and integrity

- Doctor decisions require the live active Doctor account, Doctor role, branch assignment, employee assignment, and existing clinical edit permission.
- Result linking requires the responsible Doctor's live account, Doctor role, active employment and branch assignment, assigned Appointment, Patient relationship, and `patient_documents.list`, `patient_documents.upload_clinical`, and `patient_documents.download_clinical` permissions. No non-Doctor permission is introduced in Slice A; that requires a separate approved RBAC decision. Review requires Doctor authority plus list/download access. Unauthorized workspaces do not query or project diagnostic attachment metadata.
- Case, Patient, responsible Doctor, Appointment, Branch, Attachment, and request identities are verified inside one transaction.
- Every command requires `expectedCaseVersion`; stale commands fail without partial writes.
- Results remain private attachments. The workflow stores only attachment identity and safe metadata in projections.
- Proposals contain no monetary fields and revisions are append-preserving.

## Disaster Review

- Cross-patient or cross-branch result linkage could disclose clinical data: prevent it with composite Clinic/Patient/Case/Branch checks before insert.
- Concurrent review/proposal commands could overwrite history: lock the Case, check its version, and append/supersede atomically.
- A proposal before diagnostic review could create a clinically false workflow: require at least one request and all requests `REVIEWED`.
- A GET projection could leak Finance or Patient contact data: use an explicit clinical projection and regression assertions for forbidden keys.
- A failed command could leave an audit without the business change, or vice versa: write both in the same transaction.

## Deferred Slices

Slice B consumes the current proposal to prepare and explicitly accept a financial Agreement. Slice C covers longitudinal follow-ups, covered versus additional services, completion/cancellation, and reconciliation. Both remain unchanged in this slice.
