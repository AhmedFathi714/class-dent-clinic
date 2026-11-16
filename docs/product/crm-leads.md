# CRM Leads and Call Center — Historical / Deferred beyond V1

> Standalone Leads management is not part of the active V1 product surface. Historical schema and audit records remain preserved, while `/api/crm/*` returns `410 CRM_LEADS_RETIRED` and the frontend exposes no Leads route or navigation entry. Patient search, registration, appointments, confirmations and follow-ups continue through their canonical modules. The contract below is retained as historical design context only.

## Intent

The CRM records prospective contacts before they become clinical Patients. A Lead is clinic-owned, branch-scoped operational data and does not receive a Patient file number, Visit, Charge, clinical history, or Appointment merely by being created.

## Lifecycle

`NEW → ACTIVE → CONVERTED / CLOSED`

- `NEW`: no communication activity has been recorded.
- `ACTIVE`: communication, qualification, booking discussion, or follow-up is in progress.
- `CONVERTED`: explicitly associated with an existing or newly registered Patient.
- `CLOSED`: follow-up ended; `closed_reason` is mandatory.

An authorized user may reopen `CLOSED → ACTIVE`. Conversion, closure, and reopening are audited. Communication outcomes do not silently replace lifecycle state. `NO_ANSWER` never closes a Lead.

## Communication and Follow-up

Lead communication outcomes are `BOOKED`, `NO_ANSWER`, `NO_BOOKING`, `FOLLOW_UP_REQUIRED`, and `DO_NOT_CONTACT`.

- Every attempt is append-only and records actor, channel, time, outcome, optional reason/note, and next action.
- `FOLLOW_UP_REQUIRED` requires a future follow-up instant and moves a `NEW` Lead to `ACTIVE`.
- `DO_NOT_CONTACT` requires a reason, suppresses future outbound contact for the verified person identity, and closes the Lead without creating automated messages. Creating an exact duplicate Lead cannot bypass that suppression.
- If another identity on the same normalized phone has opted out, outbound contact is blocked as ambiguous until an `OWNER` documents consent for the exact distinct subject, identity, and channel. Ordinary identity confirmation cannot bypass the opt-out.
- Shared contact details never prove that records represent one person or a family relationship. An independently verified person may receive a subject-bound consent restoration without changing the opted-out person's state.
- Inbound contact remains recordable while outbound contact is suppressed, but inbound contact never restores consent by itself.
- Consent restoration is an `OWNER`-only, append-only event that records the provider, relationship, purpose, verification method, reason, actor, and time.
- No provider-backed WhatsApp or SMS sending is introduced by this contract.

The operational Call Center queue combines CRM Lead follow-ups with the existing Patient/Doctor-requested follow-up workflow at the presentation layer. Existing `follow_up_tasks` semantics remain unchanged.

## Conversion

Conversion is explicit and idempotent. The normal point is the first confirmed booking, but authorized staff may convert before booking.

Before creating a Patient, the system returns possible existing Patient candidates. The actor must choose an authorized existing Patient or explicitly confirm a new identity. New Patient creation reuses the Patient registration use case and Migration 68 branch provenance. File number issuance remains deferred until qualifying Check-in.

Conversion preserves Lead communication history, records actor/time, and cannot create a duplicate Patient on retry or concurrent requests. When conversion happens at first confirmed booking, Patient association, branch provenance, Appointment creation, Lead conversion, `BOOKED` communication, and mandatory audit events commit in one transaction through the existing Patient and Appointment use cases. Booking never issues a file number or creates a Visit or Charge.

## Recognition and Identity Selection

Authorized Call Center recognition searches branch-visible Patients and Leads by normalized Egyptian phone, name, and Patient file number. A shared phone returns each record separately and requires an explicit identity choice; it never silently merges records or infers relationships. Lead references, Patient file numbers, and existing Patient date of birth help authorized staff distinguish matches.

Family Groups, household relationships, guardian authority, primary family contact, and family-management UI are deferred to V2. They are not part of the V1 schema or API contract.

## Authorization and Privacy

- `OWNER`: full Lead permissions within authorized branches.
- `CALL_CENTER`: create, view, update, communicate, follow up, close, reopen, and convert within authorized branches.
- `RECEPTION`, `CONFIRMATION_AGENT`, and `DOCTOR`: no Lead permissions.

Backend clinic and branch scope is authoritative. CRM projections contain only operational contact data and never clinical or financial data. Direct IDs must not disclose Lead existence outside the caller's scope. Technical logs must not include contact data.
