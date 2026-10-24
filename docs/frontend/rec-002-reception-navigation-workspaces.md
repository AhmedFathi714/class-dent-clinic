# REC-002 — Reception Navigation & Workspaces

> **Superseded implementation brief.** قائمة الخمس صفحات و`/reception/patients` واليومية المستقلة وMock actions أدناه تاريخية. المرجع الحالي: [Reception contract](../product/reception.md). القائمة الحالية أربع وجهات، وPatients في `/patients`.

## Status

Frontend-only implementation complete with local mock state. No backend, API, Owner/Admin, Doctor, or Call Center module was added.

## Final reception navigation

1. استقبال اليوم — `/reception/today`
2. الحجوزات — `/reception/appointments`
3. المرضى — `/reception/patients`
4. الحسابات — `/reception/accounts`
5. اليومية — `/reception/daily-closing`

Reception defaults to `/reception/today`. The generic home item and separate payments/expenses navigation items are not visible to Reception.

## Workspace responsibilities

### Reception Today

Today's operational queue, patient status, one contextual action, quick financial state, patient drawer, and optional No-show → Call Center handoff.

### Appointments

Read-only doctor availability, available/booked slots, current bookings, new appointment, Walk-in, reschedule, and cancellation with a mandatory stored reason. Reception cannot configure doctors' weekly schedules.

### Patients

Non-clinical patient search by name, phone, or Class Dent file number. Cards expose basic information, appointments, and financial status.

### Accounts

- Payments are patient-linked money received for a specific service.
- Expenses are operating costs such as supplies, laboratory work, or maintenance.
- Cash movements are drawer transfers that are neither automatically revenue nor expense, such as owner funding, withdrawal, or a bank deposit.

Reception can record normal operations but receives no edit/delete actions. `FinancialAuditChange` demonstrates how an authorized future correction remains visible with original value, changed value, actor, and reason.

### Daily closing

The expected cash equation is:

`Opening Cash + Cash Patient Payments + Cash In − Cash Expenses − Cash Out = Expected Cash`

Reception enters Actual Cash; the UI calculates the difference. Closing the day locks inputs and displays the result as read-only.

## Patient drawer boundary

The drawer keeps the receptionist on the daily queue. It exposes patient identity, today’s appointment, financial summary, recent/next appointments, administrative timeline, and deliberately shared “Reception Instructions.” It does not expose diagnoses, X-rays, treatment notes, private medical notes, or internal technical IDs.
