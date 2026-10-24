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

## Doctor workflow

1. Open `ملفات تقويم اليوم`, which is derived from the Doctor's assigned real Appointments.
2. Create the active orthodontic case when the Patient does not have one.
3. Start the normal Visit after medical-safety review.
4. Review the last finalized orthodontic note and write today's free-text note.
5. Save/reload the draft through the Visit draft endpoint.
6. Finalize the note and Visit together.
7. Add an addendum later when clarification is required; never edit the finalized original.

## Call Center handoff

The routed task carries only administrative context: Patient identity, Clinic/Branch, source Visit and case, responsible Doctor, target date, booking purpose, preferred booked time, and a safe reason. The task does not create an Appointment. Call Center or Reception books through the existing Appointment engine only after explicit patient agreement.

Agreement-version print/binding and orthodontic A4 notebook rules are documented in [Patient Documents and Private Attachments](patient-documents.md).
