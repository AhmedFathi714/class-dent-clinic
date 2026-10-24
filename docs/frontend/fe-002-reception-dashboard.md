# FE-002 — Reception Dashboard

> **Superseded implementation brief.** تصميم daily-accounting dashboard والقائمة القديمة ليسا اتجاه Reception الحالي. المرجع الحالي: [Reception contract](../product/reception.md). تظل التفاصيل المالية المستقبلية خاضعة لمراجعة Finance مستقلة.

## Status

Frontend complete with realistic mock data. API integration is intentionally deferred.

## Feature brief

### Goal

Give reception a fast, Arabic-first view of the current day's financial activity, with the most important numbers and actions available in a few seconds.

### Primary role

`RECEPTION`

### Business rules represented in the UI

1. The default view represents the current open daily cash session.
2. Revenue is broken down by Cash, Card, InstaPay, and Bank Transfer.
3. Net equals revenue minus expenses.
4. Current cash equals opening cash plus cash revenue minus cash expenses in the supplied mock.
5. Reception navigation remains limited to Home, Patients, Appointments, Payments, Expenses, and Daily Accounting.
6. The dashboard does not expose permission internals, engineering concepts, or role simulation controls.
7. No transaction is persisted in this slice; actions are visual entry points for later form slices.

## Data contract

```ts
interface ReceptionDashboard {
  date: string
  status: 'OPEN' | 'CLOSED'
  openedAt: string
  summary: {
    revenue: number
    expenses: number
    net: number
    openingCash: number
    currentCash: number
    transactionCount: number
  }
  revenueByPaymentMethod: Array<{
    method: 'CASH' | 'CARD' | 'INSTAPAY' | 'BANK_TRANSFER'
    amount: number
  }>
  recentTransactions: Array<{
    id: string
    patientName: string
    patientFile?: string
    description: string
    type: 'REVENUE' | 'EXPENSE'
    paymentMethod: 'CASH' | 'CARD' | 'INSTAPAY' | 'BANK_TRANSFER'
    time: string
    amount: number
  }>
}
```

## Out of scope

- Backend or database work.
- API integration.
- Revenue and expense form flows.
- Cash closing workflow implementation.
- Owner historical review.
