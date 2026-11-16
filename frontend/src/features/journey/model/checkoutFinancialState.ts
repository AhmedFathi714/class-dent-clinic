import type { ClinicalServiceFinanceItem } from '../api/journeyApi'

type LoadState = 'LOADING' | 'ERROR' | 'READY'
type OutstandingCharge = { visitId?: string | null; remaining: string; payableNow?: boolean }

type CheckoutFinancialState =
  | { kind: 'LOADING' | 'ERROR'; amountDue: 0; unresolved: [] }
  | { kind: 'AWAITING_ACTIVATION'; amountDue: 0; unresolved: ClinicalServiceFinanceItem[] }
  | { kind: 'AMOUNT_DUE' | 'PARTIALLY_PAID'; amountDue: number; unresolved: [] }
  | { kind: 'PAID' | 'COVERED' | 'NO_ADDITIONAL_BILLING'; amountDue: 0; unresolved: [] }

export function checkoutFinancialState(input: {
  visitId: string | null | undefined
  accountState: LoadState
  queueState: LoadState
  outstandingCharges: OutstandingCharge[]
  completedServices: ClinicalServiceFinanceItem[]
  settledPlanItemIds?: string[]
}): CheckoutFinancialState {
  if (input.accountState === 'ERROR' || input.queueState === 'ERROR') return { kind: 'ERROR', amountDue: 0, unresolved: [] }
  if (!input.visitId || input.accountState === 'LOADING' || input.queueState === 'LOADING') return { kind: 'LOADING', amountDue: 0, unresolved: [] }

  const completedServices = input.completedServices.filter((item) => item.visitId === input.visitId)
  const unresolved = completedServices.filter((item) => item.financialStatus === 'PENDING' || item.financialStatus === 'OWNER_PRICING_REQUIRED')
  if (unresolved.length) return { kind: 'AWAITING_ACTIVATION', amountDue: 0, unresolved }

  const amountDue = input.outstandingCharges
    .filter((charge) => charge.visitId === input.visitId && charge.payableNow !== false)
    .reduce((total, charge) => total + Number(charge.remaining), 0)
  if (amountDue > 0) {
    const activatedTotal = completedServices
      .filter((item) => item.financialStatus === 'ACTIVATED')
      .reduce((total, item) => total + Number(item.authorizedAmount ?? 0), 0)
    return { kind: activatedTotal > amountDue ? 'PARTIALLY_PAID' : 'AMOUNT_DUE', amountDue, unresolved: [] }
  }
  if (completedServices.some((item) => item.financialStatus === 'ACTIVATED')) return { kind: 'PAID', amountDue: 0, unresolved: [] }
  if ((input.settledPlanItemIds?.length ?? 0) > 0) return { kind: 'PAID', amountDue: 0, unresolved: [] }
  if (completedServices.some((item) => item.financialStatus === 'COVERED')) return { kind: 'COVERED', amountDue: 0, unresolved: [] }
  return { kind: 'NO_ADDITIONAL_BILLING', amountDue: 0, unresolved: [] }
}
