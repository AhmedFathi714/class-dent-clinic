type FinancialMovementInput = {
  receiptMethods?: Record<string, string | number | null | undefined>
  moneyReceived: string | number
  netExpenseOutflow: string | number
  refunds: string | number
  creditRefunds?: string | number
  approvedUnexecutedRequests?: { count?: number; amount?: string | number; financialEffect?: string | number }
  expectedCash: string | number
}

const cents = (value: string | number | null | undefined) => {
  const normalized = String(value ?? 0).trim()
  const match = normalized.match(/^(-?)(\d+)(?:\.(\d{0,2}))?$/)
  if (!match) return 0
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0')))
}

const money = (value: number) => `${value < 0 ? '-' : ''}${Math.floor(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, '0')}`

export function financialMovementPresentation(input: FinancialMovementInput) {
  const cashReceived = cents(input.receiptMethods?.CASH)
  const grossReceived = cents(input.moneyReceived)
  const expenseOutflow = cents(input.netExpenseOutflow)
  const executedRefunds = cents(input.refunds) + cents(input.creditRefunds)
  return {
    cashReceived: money(cashReceived),
    noncashReceived: money(grossReceived - cashReceived),
    grossReceived: money(grossReceived),
    expenseOutflow: money(expenseOutflow),
    executedRefunds: money(executedRefunds),
    pendingRefundRequests: money(cents(input.approvedUnexecutedRequests?.amount)),
    pendingRequestCount: input.approvedUnexecutedRequests?.count ?? 0,
    expectedPhysicalCash: money(cents(input.expectedCash)),
    netMovement: money(grossReceived - expenseOutflow - executedRefunds),
  }
}
