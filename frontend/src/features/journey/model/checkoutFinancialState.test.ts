import { describe, expect, it } from 'vitest'
import { checkoutFinancialState } from './checkoutFinancialState'

const line = (financialStatus: 'PENDING'|'COVERED'|'OWNER_PRICING_REQUIRED'|'ACTIVATED', authorizedAmount: string|null = null) => ({
  id: `line-${financialStatus}`,
  visitId: 'visit-1',
  branchId: 'branch-1',
  serviceId: 'service-1',
  serviceName: 'Snap On',
  clinicalStatus: 'COMPLETED' as const,
  quantity: 1,
  toothNumbers: [],
  surfaces: [],
  note: null,
  completedAt: '2026-11-12T10:00:00.000Z',
  financialStatus,
  authorizedAmount,
  pricingSource: authorizedAmount ? 'APPROVED_DEFAULT' as const : null,
})

describe('checkoutFinancialState', () => {
  it('does not interpret an approved completed service awaiting activation as paid', () => {
    expect(checkoutFinancialState({
      visitId: 'visit-1',
      accountState: 'READY',
      queueState: 'READY',
      outstandingCharges: [],
      completedServices: [line('PENDING', '4000.00')],
    })).toEqual({
      kind: 'AWAITING_ACTIVATION',
      amountDue: 0,
      unresolved: [expect.objectContaining({ serviceName: 'Snap On', authorizedAmount: '4000.00' })],
    })
  })

  it.each([
    ['LOADING', 'LOADING'],
    ['ERROR', 'ERROR'],
  ] as const)('fails closed while canonical finance state is %s', (accountState, kind) => {
    expect(checkoutFinancialState({
      visitId: 'visit-1', accountState, queueState: 'READY', outstandingCharges: [], completedServices: [],
    }).kind).toBe(kind)
  })

  it('distinguishes amount due, partial payment, paid, covered, and no additional treatment', () => {
    const amountDue = checkoutFinancialState({
      visitId: 'visit-1', accountState: 'READY', queueState: 'READY',
      outstandingCharges: [{ visitId: 'visit-1', remaining: '4000.00', payableNow: true }],
      completedServices: [line('ACTIVATED', '4000.00')],
    })
    expect(amountDue).toMatchObject({ kind: 'AMOUNT_DUE', amountDue: 4000 })

    const partial = checkoutFinancialState({
      visitId: 'visit-1', accountState: 'READY', queueState: 'READY',
      outstandingCharges: [{ visitId: 'visit-1', remaining: '2500.00', payableNow: true }],
      completedServices: [line('ACTIVATED', '4000.00')],
    })
    expect(partial).toMatchObject({ kind: 'PARTIALLY_PAID', amountDue: 2500 })

    expect(checkoutFinancialState({ visitId: 'visit-1', accountState: 'READY', queueState: 'READY', outstandingCharges: [], completedServices: [line('ACTIVATED', '4000.00')] }).kind).toBe('PAID')
    expect(checkoutFinancialState({ visitId: 'visit-1', accountState: 'READY', queueState: 'READY', outstandingCharges: [], completedServices: [line('COVERED')] }).kind).toBe('COVERED')
    expect(checkoutFinancialState({ visitId: 'visit-1', accountState: 'READY', queueState: 'READY', outstandingCharges: [], completedServices: [] }).kind).toBe('NO_ADDITIONAL_BILLING')
  })

  it('recognizes a completed plan item whose ordinary-treatment agreement is fully settled', () => {
    expect(checkoutFinancialState({
      visitId: 'visit-1', accountState: 'READY', queueState: 'READY', outstandingCharges: [], completedServices: [],
      settledPlanItemIds: ['plan-item-1'],
    }).kind).toBe('PAID')
  })
})
