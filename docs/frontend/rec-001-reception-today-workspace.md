# REC-001 — Reception Today Workspace

> **Superseded implementation brief.** Patient drawer و`CONFIRMED` ضمن V1 والتدفقات المحلية الموضحة أدناه لا تعبّر عن القرار الحالي أو الكود الحالي. المرجع الحالي: [Reception contract](../product/reception.md) و[Appointment contract](../product/appointments.md).

## Status

Frontend complete with realistic local mock state. API integration and persistence are intentionally deferred.

## Reception workflow

The page is operational-first. It shows today's counts, a compact financial snapshot, quick patient search, and then the appointment queue. The whole patient row/card opens a right-side reception drawer; there is no separate “Open file” action.

Supported appointment states:

`Scheduled → Confirmed → Arrived → Waiting → With Doctor → Finished → Checkout/Payment → Completed`

Alternative outcomes are `Cancelled` and `No-show`. Each row exposes one contextual primary action plus a small secondary-actions menu.

## Patient drawer

The drawer is deliberately reception-only and contains:

- Patient name, file number, and mobile.
- Today's time, doctor, visit type, and current status.
- Total due, paid, remaining, due today, and last payment.
- Last visit, appointment, payment, and administrative note.
- Check-in, collect, reschedule, and no-show actions.

Clinical details and medical records are excluded.

## No-show and call-center handoff

Marking a patient as no-show requires confirmation. Reception may select an optional reason and notes. The “Send to call center” checkbox is off by default; only when explicitly enabled does the frontend create a local mocked follow-up task with today, tomorrow, or a custom follow-up date.

The page separately counts no-shows and items sent to follow-up. Nothing is automatically sent.

## Data contract

```ts
type AppointmentStatus =
  | 'SCHEDULED' | 'CONFIRMED' | 'ARRIVED' | 'WAITING'
  | 'WITH_DOCTOR' | 'READY_FOR_CHECKOUT' | 'COMPLETED'
  | 'CANCELLED' | 'NO_SHOW'

interface TodayAppointment {
  id: string
  time: string
  patientName: string
  fileNumber: string
  phone: string
  doctorName: string
  visitType: string
  status: AppointmentStatus
  financial: {
    totalDue: number
    totalPaid: number
    remaining: number
    dueToday: number
    lastPayment: { amount: number; date: string; method: string } | null
  }
  recentActivity: {
    lastVisit: string
    lastAppointment: string
    lastPayment: string
    lastAdminNote: string
  }
}
```

## Reusable UI

- `PatientDrawer` — compact reception context and actions.
- `NoShowDialog` — confirmation and optional follow-up handoff.
- `FinancialStatusBadge` — Paid, Partial, Unpaid, or No amount due.

## Out of scope

- API calls and server persistence.
- Real payment or appointment forms.
- Clinical/medical-record data.
- Full call-center workspace or owner dashboard.
