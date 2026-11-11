# Connected Clinic Operations

## Rule classification

| Requirement | Classification | Current source of truth | Delivery rule |
| --- | --- | --- | --- |
| Fixed orthodontic total and approved schedule | CLIENT/DOCTOR-APPROVED RULE | `orthodontic_financial_agreements` + version + obligations | Clinical activity never rewrites the active commercial version. |
| 28-day orthodontic / 14-day prosthodontic follow-up | CLIENT/DOCTOR-APPROVED RULE | Explicit Visit recommendation; defaults are editable | Calendar-date proposal only. No automatic booking. |
| Work-center grouping and snooze | PROPOSED TECHNICAL DEFAULT | Existing source tasks plus per-user snooze metadata | Snooze never changes the source state and must be revalidated when it expires. |
| Provider delivery | UNRESOLVED POLICY | No approved provider is configured | Persist intent/history, but keep external sending disabled. A guarded test sink is not provider sandbox proof. |
| Refund payout method | OWNER-APPROVED V1 RULE | Source-linked Refund request + Cash Day or protected InstaPay settlement evidence | Payout is `CASH` or `INSTAPAY`. Cash collections refund to Cash, InstaPay collections refund to InstaPay, and unknown Card/Wallet/Bank policies fail closed; V1 has no manual Owner policy override. InstaPay stays pending until manual evidence and independent statement reconciliation pass. |
| Competitor workflow patterns | COMPETITOR REFERENCE | External help material | May inform hierarchy and interaction only; never overrides Class Dent rules. |

## Finance formula/source map

- `Charge effective amount` comes from `charge_financial_balances.effective_amount`: immutable Charge plus append-only financial adjustments.
- `Net paid` comes from posted Payment allocations, less posted Refund allocations, plus explicit Credit Applications.
- `Outstanding` is `effective_amount - net_paid`; DB constraint triggers reject over-allocation.
- `Agreement remaining` is the sum of remaining obligation Charges. The agreement header is not another Charge.
- `Due now` is remaining obligations whose approved effective date is `<= clinic business date`.
- `Overdue` is the subset whose approved effective date is `< clinic business date`.
- `Future remaining` is undated/future remaining, therefore `remaining = due now + future remaining`.
- `Money received` is posted ordinary receipts plus Prepayment Receipts, less neither applications nor accounting-only adjustments.
- `Credit application` reduces available credit and debt but is not another receipt or cash movement.
- `Unused credit refund`, ordinary Refund, Payment Reversal, Discount and Write-off remain separate event types.
- `Expected physical cash` is derived only from cash-bearing events and their reversals; it is not revenue or profit.

## Implementation checklist

| Requirement | Existing implementation | Actual gap | Planned correction | Test/evidence |
| --- | --- | --- | --- | --- |
| Financial invariants | Exact-money helpers, balance views, DB guards, agreement obligations | No unified collection read model | Read-only collection projection from canonical balances/requests | Isolated Finance reconciliation |
| Current reported UX defects | Dedicated orthodontic workspace, two-method Refund payout, actual request list | Must remain regression-covered | Keep scoped DOM/API regression assertions | Doctor + Finance Playwright |
| Connected work center | Follow-ups, Reception handoffs and notifications exist separately | No role-scoped combined queue or snooze | Aggregate sources without duplicating task state | Tenant/role/dedup/snooze integration |
| Delivery lifecycle | Human contact attempts only | No durable outbound intent/provider status | Outbox + append-only events; disabled provider outside guarded tests | Restart/dedup/failure/opt-out tests |
| Appointment waitlist | Missing | Suitable-slot queue absent | Explicit waitlist request, match and booking handoff | Concurrent booking test |
| Laboratory workflow | Historical work-order records and Backend audit remain preserved | Standalone Lab Center is removed from the active V1 product | Supplier payments and external laboratory expenses continue through Finance/Suppliers; no active Lab Center UI or route | Navigation/build plus Supplier Finance regression |
| Patient action links | Payment gateway disabled; no public link model | Scoped link capability absent | Hashed expiring/revocable purpose links; preview GET is read-only | GET-no-mutation and stale-version tests |

## Explicit boundaries

- Reading a notification never completes a source task.
- A message status never confirms an Appointment.
- Historical laboratory records are retained read-only at the data/API boundary; the standalone Lab Center is not an active V1 workflow. Supplier payments and external laboratory expenses remain in Finance/Suppliers.
- Waitlist matching never moves/cancels an existing Appointment before explicit agreement and successful replacement booking.
- Public-link distribution, real messaging, hosted payment activation, malware scanning, legal agreement wording and MFA are independent launch prerequisites.
