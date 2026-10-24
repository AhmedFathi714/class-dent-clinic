# Live Reception Operations — Frontend Iteration

> **Superseded implementation brief.** Doctor side drawer وActivity Feed وCheckout الذي ينفّذ writes مستقلة و`CONFIRMED` ضمن V1 أدناه ليست قرارات حالية. المرجع الحالي: [Reception contract](../product/reception.md) و[Appointment contract](../product/appointments.md).

## Scope

Reception frontend only, using local mock data and React state. No APIs, backend, or other role modules are included.

## Live status model

`Scheduled → Confirmed → Arrived → Waiting → With Doctor → Ready for Checkout → Completed`

Alternative outcomes are `Cancelled` and `No-show`.

`Ready for Checkout` means the doctor has finished and the patient has returned to Reception for payment, follow-up booking, and shared administrative instructions. `Completed` means Reception has finished those tasks and the patient can leave.

## Two-second operational view

The top of Reception Today now combines:

- Eight compact flow counts: total, in clinic, waiting, with doctor, ready for Reception, completed, cancelled, and no-show.
- Compact doctor-load cards showing waiting, in-room, ready, completed, and no-show counts.
- A secondary financial mini-snapshot with a direct link to Accounts.

The page then follows the receptionist's working order: arrival search, live patients currently inside the clinic, financial summary, and a chronological activity feed.

This order makes patient flow and doctor capacity visible before financial context.

## Doctor → Reception handoff

The Patient Drawer and Checkout dialog show only deliberately shared reception instructions: amount to collect, follow-up timing, duration, preferred doctor, and administrative notes. Clinical notes, diagnosis, X-rays, and private medical information remain excluded.

## Doctor load and schedule

Each doctor card shows waiting, in-room, ready-for-Reception, completed, no-show, and nearest-available-slot context. Clicking the card opens today's schedule in a side drawer. Reception may start a mocked booking from an available slot but cannot change the doctor's weekly working schedule.

## Arrival search

The dedicated arrival search supports three states:

- A patient with a confirmed appointment can be checked in immediately.
- A known patient without a booking can be added as a Walk-in.
- An unknown patient can start “New patient + Walk-in.”

Successful check-in updates the live clinic list, summary, timeline, and activity feed in frontend state.

## Checkout

The contextual `إنهاء الزيارة` action appears only for `Ready for Checkout`. It opens a dedicated dialog with today’s amount, previous balance, total due, payment method, optional next appointment, duration, doctor, and reception instructions. Completion records a mocked payment and timeline events, optionally creates the next appointment, then transitions the patient to `Completed`.

## Preserved history

Reschedule and cancellation actions use a confirmation dialog. The resulting administrative timeline keeps the previous appointment, the new appointment or cancellation reason, actor, and role instead of silently replacing history.

## Today activity feed

Payments, patient-status changes, expenses, no-shows, and cash movements appear in a standalone chronological feed. Financial concepts remain labeled separately; the feed does not replace the Accounts workspace.
