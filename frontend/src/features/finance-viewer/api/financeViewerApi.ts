export const FINANCE_VIEWER_EVENT_KINDS = [
  'PAYMENT_RECEIPT',
  'PREPAYMENT_RECEIPT',
  'PAYMENT_REVERSAL',
  'PAYMENT_REFUND',
  'CREDIT_REFUND',
  'CREDIT_APPLICATION',
  'FINANCIAL_ADJUSTMENT',
  'EXPENSE',
  'EXPENSE_REVERSAL',
  'CASH_MOVEMENT_IN',
  'CASH_MOVEMENT_OUT',
  'CASH_MOVEMENT_REVERSAL_IN',
  'CASH_MOVEMENT_REVERSAL_OUT',
  'SUPPLIER_PAYMENT',
  'SUPPLIER_PAYMENT_REVERSAL',
  'SUPPLIER_REFUND',
] as const

export type FinanceViewerEventKind = (typeof FINANCE_VIEWER_EVENT_KINDS)[number]

export interface FinanceViewerFilters {
  from: string
  to: string
  branchId?: string
}

export interface FinanceViewerOverview {
  moneyReceived: string
  eventTotals: Partial<Record<FinanceViewerEventKind, string>>
  pendingApprovals: Array<{ status: string; count: number }>
  cashDays: Array<{
    branchName: string
    businessDate: string
    status: string
    openingCash: string
    expectedCash: string | null
    actualCash: string | null
    variance: string | null
  }>
}

export interface FinanceViewerTransaction {
  id: string
  eventKind: FinanceViewerEventKind
  reference: string
  amount: string
  direction: 'INFLOW' | 'OUTFLOW' | 'NON_CASH'
  method: string | null
  status: string
  occurredAt: string
  branchName: string
  actorName: string
  patientName: string | null
  fileNumber: string | null
}

export interface FinanceViewerTransactionPage {
  items: FinanceViewerTransaction[]
  total: number
  page: number
  limit: number
  totalPages: number
}

type Envelope<T> = { data: T; error?: { message?: string } }

async function read<T>(token: string, path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/finance-viewer${path}`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  })
  const body = await response.json().catch(() => ({})) as Partial<Envelope<T>>
  if (!response.ok || !body.data) throw new Error(body.error?.message ?? 'تعذر تحميل البيانات المالية.')
  return body.data
}

function query(filters: FinanceViewerFilters, page?: number) {
  const params = new URLSearchParams({ from: filters.from, to: filters.to })
  if (filters.branchId) params.set('branchId', filters.branchId)
  if (page) {
    params.set('page', String(page))
    params.set('limit', '50')
  }
  return params.toString()
}

export const financeViewerApi = {
  overview: (token: string, filters: FinanceViewerFilters, signal?: AbortSignal) =>
    read<FinanceViewerOverview>(token, `/overview?${query(filters)}`, signal),
  transactions: (token: string, filters: FinanceViewerFilters, page: number, signal?: AbortSignal) =>
    read<FinanceViewerTransactionPage>(token, `/transactions?${query(filters, page)}`, signal),
}
