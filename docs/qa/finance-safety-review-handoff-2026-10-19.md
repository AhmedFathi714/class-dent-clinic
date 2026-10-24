# Finance Safety Review Handoff — 2026-10-19

Status: ready for independent review; this document is evidence, not an approval.

## Review scope

The review target is the current V1 money path in:

- `backend/src/shared/money.ts`: `moneyToCents`, `centsToMoney`, `normalizeMoney`.
- `backend/src/modules/finance/application/finance.service.ts`: payments, credits, allocations, refunds, corrections, approval requests, and execution.
- `backend/src/modules/finance/infrastructure/knex-finance.repository.ts`: transactional persistence and monetary API projection.
- `backend/src/modules/finance/agreements/agreement-schedule.ts` and `agreement.service.ts`: agreement schedule and balance projection.
- `backend/src/modules/compensation/monthly-compensation.read-model.ts`: monthly salary statement.
- `backend/src/modules/reports/report.service.ts`: cross-domain monetary totals.
- `backend/database/migrations/202610130007_finance_v1.js`, `202610150001_prepayments_wallet_approvals.js`, and `202610150002_orthodontic_financial_agreements.js`: database constraints and balance views.

## Conversion behavior

The unsafe behavior being replaced is binary floating-point arithmetic (`Number`, `parseFloat`, or business calculations followed by `toFixed`). The canonical behavior now accepts only a signed base-10 string with at most two fractional digits, converts it to integer minor units using `bigint`, performs arithmetic in minor units, and serializes it as a two-decimal string.

Examples:

| Input / operation | Canonical result |
|---|---:|
| `"0.10" + "0.20"` | `"0.30"` |
| `"11700.00" - "900.00"` | `"10800.00"` |
| `"10000.00" + "500.00" + "400.00" - "300.00" - "1000.00"` | `"9600.00"` |

Values with exponent notation, more than two fractional digits, separators, `NaN`, or `Infinity` are rejected. Monetary API values are strings such as `"150.00"`; JSON numbers are not the canonical financial contract.

## Formula evidence

- Patient charge balance: `effective amount - allocated payments + allocated refunds`.
- A payment is fully allocated: `sum(payment_allocations.amount) = payment.amount`.
- A refund is fully allocated: `sum(refund_allocations.amount) = refund.amount`.
- No charge may have `net_paid > effective_amount`.
- Agreement remaining: `sum(obligation outstanding_amount)`.
- Monthly compensation payable: `base + bonus + overtime + corrections - deductions - advanceRecovery`.
- Monthly compensation remaining: `max(payable - salaryPayments, 0)`.
- `ADVANCE` is reported separately as issued cash and is not silently deducted; only explicit `ADVANCE_RECOVERY` reduces payable.

The controlled compensation fixture proves:

`10000.00 + 500.00 + 400.00 - 300.00 - 1000.00 = 9600.00`, paid `3000.00`, remaining `6600.00`; issued advance `2000.00` stays a separate component.

## Precision and boundaries

Patient finance and agreements use PostgreSQL `numeric(12,2)`; compensation and supplier totals use `numeric(14,2)`. The application does not convert those values to JavaScript floating point for canonical calculation. PostgreSQL range/check constraints remain the final persistence boundary. Values exceeding the column range fail at the database and the transaction rolls back; they are not rounded or truncated by the application.

## Transactions, idempotency, and immutability

- Payment creation, patient locking, balance validation, allocation creation, and audit creation share one repository transaction.
- `payments (clinic_id, idempotency_key)` and equivalent credit/refund/request keys prevent duplicates.
- Allocation pairs are unique and allocation rows are immutable after insertion.
- Deferred database triggers verify full allocation and charge/refund balance before commit.
- Approval request creation does not move money. Approval and execution are separate permission-protected steps; execution records `resulting_entity_id`, and retry returns the prior result.
- Financial corrections append `financial_adjustments`, reversals, or refunds. Historical payment/charge rows are not deleted or silently overwritten.
- The isolated lifecycle gate proved a double payment request produces one `150.00` payment, failed/stale checkout can be retried safely, and a pending refund request leaves the account at `150.00 / 150.00 / 0.00`.

## Safe reconciliation queries

Run only with a known synthetic `:clinic_id` and `:patient_id` on an isolated/read-only review connection.

```sql
SELECT id, source, amount, effective_amount, net_paid, outstanding_amount
FROM charge_financial_balances
WHERE clinic_id = :clinic_id AND patient_id = :patient_id
ORDER BY created_at, id;

SELECT p.id, p.reference_number, p.amount,
       COALESCE(SUM(a.amount), 0) AS allocated
FROM payments p
LEFT JOIN payment_allocations a
  ON a.clinic_id = p.clinic_id AND a.payment_id = p.id
WHERE p.clinic_id = :clinic_id AND p.patient_id = :patient_id
GROUP BY p.id, p.reference_number, p.amount
ORDER BY p.occurred_at, p.id;

SELECT r.id, r.reference_number, r.amount,
       COALESCE(SUM(a.amount), 0) AS allocated
FROM refunds r
LEFT JOIN refund_allocations a
  ON a.clinic_id = r.clinic_id AND a.refund_id = r.id
WHERE r.clinic_id = :clinic_id AND r.patient_id = :patient_id
GROUP BY r.id, r.reference_number, r.amount
ORDER BY r.occurred_at, r.id;

SELECT agreement.agreement_number, version.agreed_total,
       COALESCE(SUM(obligation.amount), 0) AS scheduled_total
FROM orthodontic_financial_agreements agreement
JOIN orthodontic_agreement_versions version
  ON version.clinic_id = agreement.clinic_id
 AND version.agreement_id = agreement.id
 AND version.version = agreement.current_version
LEFT JOIN orthodontic_agreement_obligations obligation
  ON obligation.clinic_id = agreement.clinic_id
 AND obligation.agreement_id = agreement.id
WHERE agreement.clinic_id = :clinic_id AND agreement.patient_id = :patient_id
GROUP BY agreement.agreement_number, version.agreed_total;
```

## Independent reviewer checklist

1. Re-run `npm run test:integration:isolated`, `npm run test:fullstack:finance-agreements`, and `npm run test:fullstack:lifecycle` from `backend/`.
2. Confirm monetary API fields remain two-decimal strings.
3. Confirm the controlled salary result above.
4. Confirm overpayment, cross-patient allocation, duplicate request, closed cash day, and stale approval execution all fail atomically.
5. Confirm no persistent Development or Human UAT rows change during these guarded runs.
