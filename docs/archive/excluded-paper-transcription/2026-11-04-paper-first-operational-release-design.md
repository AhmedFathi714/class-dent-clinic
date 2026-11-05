# EXCLUDED WIP — Class Dent Paper-First Operational Design

## Objective

Deliver the smallest operational path that lets authorized Reception or Owner staff move an attended Patient into the assigned Doctor, transcribe the Doctor's paper instructions, and finish the existing Journey and Finance workflow without using or impersonating the Doctor's account.

The digital Doctor workflow remains supported. This design adds a narrow administrative transcription boundary inside the existing Journey module; it does not add a second clinical record, billing engine, or appointment engine.

## Product boundary

The paper workflow records two different identities:

- `responsible_doctor_id`: the assigned Doctor whose paper is the source.
- `actor_user_id`: the authenticated Reception/Owner employee who performed the system action.

The UI and read models must say that the record was entered by the employee from the Doctor's paper. They must never imply that the Doctor authenticated, reviewed, or signed electronically.

Reception/Owner receive one dedicated permission, `visits.paper_transcribe`. They do not receive `visits.start`, `visits.edit`, `visits.complete`, Dental Chart editing, diagnosis editing, or general Doctor Note editing.

## Use cases

### Start a paper Visit

`POST /api/appointments/:id/paper-visit/start`

The use case:

1. Requires `visits.paper_transcribe` and a Reception or Owner role.
2. Locks the stored Appointment and verifies Clinic and Branch access.
3. Reads Patient, Doctor, Branch and purpose from the Appointment; the client cannot choose them.
4. Preserves the existing Doctor occupancy lock and one-active-consultation rule.
5. Preserves existing Medical Safety records and alerts without exposing or editing them from Reception. Absence of an official Doctor-reviewed snapshot does not force Reception to fabricate a review or block this explicitly paper-first boundary; patient-reported intake remains clearly non-official until a Doctor reviews it through the existing digital workflow.
6. Preserves the existing first-examination payment gate.
7. Creates one Visit and one paper-transcription record, then moves `WAITING` to `WITH_DOCTOR` atomically.
8. Uses a paper-specific audit/history event, not `VISIT_STARTED` by the Doctor.
9. Treats an identical retry as success and rejects a conflicting Digital/Paper start.

### Finalize a paper Visit

`POST /api/visits/:id/paper-finalize`

The request contains:

- expected Visit and Appointment versions;
- an idempotency key;
- a non-sensitive paper reference and paper date;
- service lines selected from the active Service Catalog;
- tooth/surface details only where required by the selected Service;
- an existing Treatment Plan Item and explicit `PARTIAL`/`COMPLETE` outcome where applicable;
- the explicit price source and price written on paper, or the identity of an already authorized Treatment/Agreement source;
- administrative handoff, follow-up and optional paper-derived Plan/Orthodontic details in their existing structured fields.

The server rejects:

- a Catalog reference price used as an unapproved fallback;
- a zero amount used to bypass a missing price source;
- an unapproved Treatment Plan Item;
- ambiguous Orthodontic coverage;
- a paper source that omits required tooth/restoration scope;
- a Paper/Digital double completion;
- a reused idempotency key whose semantic request fingerprint differs.

Before calling the existing draft writer, the paper boundary persists and validates an immutable authorization snapshot for every service line. A directly billable line must use `DOCTOR_PAPER` and include the exact written amount. Equality with `reference_price` never proves authorization and cannot be reclassified as `APPROVED_DEFAULT`. `AUTHORIZED_TREATMENT` and `AGREEMENT_COVERED` are server-resolved from the supplied Plan Item and the current active Billing Unit/Agreement; a client assertion alone is rejected. A new paper Plan or case cannot create or activate those financial sources inside finalization.

The semantic fingerprint covers paper reference/date, Service IDs, treatment-source identities, written amounts, teeth, surfaces, execution outcome and every restoration pricing field. Retry authorization and Branch scope are rechecked before returning the saved result.

The use case saves the structured draft, records paper provenance, invokes the existing canonical completion logic, completes the initial examination where applicable, creates the existing Reception handoff, and moves the Appointment to `READY_FOR_CHECKOUT` in one database transaction.

Charges, Treatment Payment Terms, Agreement coverage, Clinical Execution and follow-up tasks remain owned by the current canonical completion logic. Reception does not receive a direct Charge API.

### New Plan and Orthodontic case from paper

The same paper-finalization boundary may create or revise the existing active Treatment Plan only from explicit paper fields. The Plan revision keeps `source_visit_id`, the authenticated transcriber and the assigned Doctor.

For a new Orthodontic case, the boundary may create the existing Orthodontic case using the assigned Doctor and explicit paper diagnosis summary. It records `PAPER_TRANSCRIPTION` provenance and never infers a case from a Payment. Agreement drafting, patient acceptance and Owner activation remain separate existing Finance use cases.

An Orthodontic follow-up may store the paper note in the existing note model, linked to the paper Visit and transcription provenance. It must not present the Reception employee as the clinical author; the assigned Doctor remains the source Doctor and the employee remains the transcriber.

### Corrections

Before completion, the authorized transcriber may replace the paper draft through optimistic concurrency.

After completion, the original record is immutable. A paper-transcription correction is append-only and stores the original Visit, optional service line, corrected paper reference, reason, employee and timestamp. It cannot directly alter Charges, Payments or Plan execution. Any financial consequence must use the existing authorized Finance correction/refund/reversal workflows.

## Data changes — forward-only Migration 76

The migration is additive and leaves Migrations 1–75 unchanged.

1. Add permission `visits.paper_transcribe`; grant it only to existing `OWNER` and `RECEPTION` roles.
2. Add `documentation_source` to `visits`, defaulting existing and digital records to `DIGITAL_DOCTOR`, constrained to `DIGITAL_DOCTOR | PAPER_TRANSCRIPTION`.
3. Create `paper_visit_transcriptions` with Clinic, Visit, Appointment, responsible Doctor, paper reference/date, transcriber, lifecycle status, idempotency identity and timestamps. Unique Visit/Appointment constraints prevent parallel paper records.
4. Add paper provenance fields to `visit_service_lines`, while keeping existing financial snapshots and service identity.
5. Add explicit paper provenance to Orthodontic records created through this boundary where the current Visit link is insufficient.
6. Create append-only `paper_transcription_corrections`.
7. Add the minimum indexes for Clinic/Visit/Appointment and idempotency lookups.

The down migration refuses to erase business history if paper records exist. It may remove the empty schema only when no paper history would be lost.

## Authorization and privacy

- Backend permission and role checks are authoritative.
- Every mutation uses stored Clinic/Branch/Patient/Doctor relationships.
- Patient and Appointment not-found behavior remains non-disclosing where required.
- Doctor contact-data restrictions remain unchanged.
- Audit and technical logs use opaque IDs and safe error codes; paper references must not contain clinical details.
- Read projections expose paper provenance only to roles already authorized to see the Visit or Reception handoff.

## UI

Reception Today adds two contextual actions:

- `دخل للطبيب` for a `WAITING` Appointment.
- `تسجيل الخدمات من ورقة الدكتور` for its active paper Visit.

The compact RTL dialog displays the Patient, assigned Doctor and paper provenance, and asks only for fields relevant to the chosen Service. It uses existing polling and query invalidation. It prevents double submit, preserves unsaved input after field validation, and shows a clear success state only after the database transaction succeeds.

The V1 navigation hides Inventory, Daily Supplies, Suppliers, Team, Payroll, Laboratory, site/automation and unfinished surfaces. Backend authorization and historical data remain unchanged. Owner Reports, Finance and Settings stay available; Supplier transactions remain included in canonical cash/report projections.

Finance approval requests remain high in the Accounts workspace, with status text plus color and the existing 15-second polling. Approval and execution remain separate.

Document upload remains visible only when its capability is configured. Production remains fail-closed without durable private storage and malware scanning; the paper workflow does not depend on upload.

## Release package

The release documentation will cover:

- secret-free environment templates and separate credentials/databases per environment;
- build, start, readiness and migration-ledger verification;
- backup plus restore rehearsal on isolated synthetic data;
- safe invitation/reset-based real-user onboarding;
- application rollback with forward-only migration rules;
- Excel import staging, validation, dry-run and reconciliation without assuming unknown columns or recording historical balances as today's receipts.

No hosting, paid telemetry, persistent database, real user or real Patient data is created by this task.

## Disaster review

| Failure | Protection |
| --- | --- |
| Reception gains general clinical authority | Dedicated permission and use-case-specific endpoints; no general Doctor permissions are granted. |
| Employee appears to be the Doctor | Separate responsible Doctor/source and authenticated transcriber in schema, audit and UI copy. |
| Duplicate Visit or Charge after retry | Unique Appointment/Visit constraints, semantic idempotency fingerprint and existing Charge/service-line constraints. |
| Paper and Digital completion race | Row locks, optimistic versions, one Visit per Appointment and source/status checks in one transaction. |
| Partial writes when Finance or Audit fails | Draft save, canonical completion, audit, handoff and Appointment transition execute in the same PostgreSQL transaction. |
| Reference price becomes debt | Explicit price-source validation; reference price cannot be an implicit fallback. |
| Orthodontic included service is billed again | Existing agreement classification and coverage path remains authoritative. |
| Reception invents a Plan or diagnosis | Required paper reference, assigned Doctor provenance, structured limited fields and no general diagnosis/Doctor Notes editor. |
| Correction rewrites history | Append-only correction; financial effect stays in canonical Finance correction flows. |
| New navigation hiding weakens security | UI removal is release-scope presentation only; Backend permissions stay unchanged. |
| Production document shortcut leaks files | Upload remains fail-closed until private storage and scanning are configured and verified. |
| Rollback loses paper history | Forward-only migration; down refuses destructive rollback when rows exist. |

## Acceptance

The real-browser acceptance path uses React, Express and a randomized disposable PostgreSQL database ending in `_test`. Reception registers/books/checks in, records Doctor entry and paper services, collects the single correct obligation and checks out. Owner sees the account/cash results; Finance Viewer reads only. No Doctor login is used.

Focused tests also cover follow-up, Orthodontic Agreement coverage, concurrent Paper/Digital attempts, double click/lost response, branch/role denial, transaction rollback, document security, refund approval versus execution and 390px RTL.
