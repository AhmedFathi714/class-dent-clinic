# Orthodontic Clinical File

## Scope

The orthodontic file belongs to the existing Patient. It is not a second patient record and it does not replace the Visit or Treatment Plan.

## Approved rules

- A Patient may have at most one `ACTIVE` orthodontic case per clinic.
- The case records the responsible Doctor, optional linked active Treatment Plan, diagnosis summary, actual start date, clinical stage, and estimated duration.
- A same-day `ORTHODONTIC_FOLLOW_UP` Appointment remains the operational entry point and creates/uses a normal Visit.
- The authenticated assigned Doctor is the only actor allowed to create the case, write the current note, finalize it with the Visit, or add an addendum.
- The browser never selects the responsible Doctor or clinic.
- Draft note persistence and Visit draft persistence use the same transaction and Visit optimistic version.
- Visit completion finalizes the orthodontic note in the same transaction. A finalized note is immutable.
- Corrections are append-only addenda with author, reason, and timestamp.
- Reception and Call Center projections never include private orthodontic note text.
- Clinical services and charges are created only from explicit performed service lines. An orthodontic note has no automatic financial effect.
- When an ACTIVE financial agreement exists, its explicit service scope decides billing: `INCLUDED_IN_AGREEMENT` links the performed line to agreement coverage without a second Charge, while `SEPARATE_BILLABLE_SERVICE` creates the ordinary performed-service Charge. An unclassified service cannot be financially finalized silently.
- Clinical target date يظل منفصلًا عن الاستحقاق المالي. الاتفاق التاريخي `CALENDAR_DATE` يحتفظ بتواريخه، بينما الاتفاق الجديد `QUALIFYING_ATTENDANCE` يجعل Check-in لمتابعة مؤهلة — بعد أول fitting وبعد سداد المقدم — يفتح obligation واحدة موجودة مسبقًا عبر due event واحد؛ لا ينشئ obligation جديدة ولا catch-up عن الشهور الغائبة.
- An ongoing orthodontic Visit proposes a follow-up after `28 calendar days` from the actual local clinical date. This is a draft default only: the Doctor confirms, changes, or removes it.
- Finalizing the Visit with an explicit recommendation creates exactly one linked `ORTHODONTICS` follow-up task. Saving a draft never creates a task or Appointment.
- The ACTIVE orthodontic case is the source of truth for the responsible Doctor. An unrelated later Visit with another Doctor does not change continuity, and linked booking/rescheduling cannot silently select another Doctor.
- The preferred time is the prior booked local time, not a delayed actual Visit start time.
- Follow-up task projections never include orthodontic notebook text or financial data.
- Diagnostic requests, linked results, Doctor findings, and clinical treatment proposals belong to the existing active Orthodontic Case. They never create a Patient, Charge, Agreement, installment, or payment.
- A diagnostic result must be an `AVAILABLE` `RADIOGRAPH` or `DIAGNOSTIC_IMAGE` already authorized for the same Clinic, Patient, Case, and Branch. Under the current V1 RBAC, the responsible Doctor links it through the Doctor's live Patient relationship and document permissions. Linking does not copy or weaken document permissions. A request may carry multiple views/results, and a quarantined result cannot be reviewed; an available replacement is appended without deleting the prior link history.
- Review validity depends on at least one currently `AVAILABLE` linked result. If every supporting result becomes unavailable, the stored review remains historical but is no longer effective for a new Proposal. The responsible Doctor may append replacement evidence, but the request returns to explicit review-required state and a new append-only review event is required.
- The Doctor records the requested study and clinical reason, reviews each linked result, and may propose treatment only after every active diagnostic request has a currently valid review. Proposal/review validation locks supporting attachments so a concurrent quarantine cannot create a proposal from evidence that became unavailable first.
- A treatment proposal contains clinical scope, expected case duration, follow-up interval, and expected appointment duration only. It must not contain prices, balances, installment terms, or patient contact data.
- Proposal revisions are append-preserving: the prior `CURRENT` proposal becomes `SUPERSEDED`, and the new proposal receives the next version. Final financial acceptance remains a separate authorized workflow.
- Every new financial agreement version is bound to the exact current clinical proposal ID and version. A stale proposal cannot be substituted or silently rebound after review.
- The clinical case progress is explicit and audited: `PREPARATION`, `ACTIVE_TREATMENT`, `FOLLOW_UP_SCHEDULED`, `FOLLOW_UP_MISSED`, `COMPLETED`, or `DISCONTINUED`. Clinical progress changes never create, settle, cancel, or rewrite a financial obligation.
- Booking the next linked follow-up marks the active case `FOLLOW_UP_SCHEDULED`; an orthodontic no-show marks it `FOLLOW_UP_MISSED`. The preserved finalized notes and performed-service records remain the clinical history.
- Every diagnostic and proposal mutation requires the current Orthodontic Case version. Stale or concurrent commands fail without partial writes.

## Doctor workflow

1. Open `ملفات تقويم اليوم`, which is derived from the Doctor's assigned real Appointments.
2. Create the active orthodontic case when the Patient does not have one.
3. Request required diagnostic studies with the clinical reason.
4. Link only results uploaded through the authorized private-document workflow, then record the Doctor's findings. If all supporting evidence later becomes unavailable, link a replacement and explicitly re-review it; prior links and review events remain historical. A future non-Doctor result-linking role requires a separate approved RBAC decision.
5. Record the clinical treatment proposal and follow-up timing after all requested results are reviewed.
6. Start the normal Visit after medical-safety review.
7. Review the last finalized orthodontic note and write today's free-text note.
8. Save/reload the draft through the Visit draft endpoint.
9. Finalize the note and Visit together.
10. Add an addendum later when clarification is required; never edit the finalized original.

## Call Center handoff

The routed task carries only administrative context: Patient identity, Clinic/Branch, source Visit and case, responsible Doctor, target date, booking purpose, preferred booked time, and a safe reason. The task does not create an Appointment. Call Center or Reception books through the existing Appointment engine only after explicit patient agreement.

Agreement-version print/binding and orthodontic A4 notebook rules are documented in [Patient Documents and Private Attachments](patient-documents.md).
