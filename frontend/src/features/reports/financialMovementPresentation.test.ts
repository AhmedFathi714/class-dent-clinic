import { describe, expect, it } from 'vitest'
import { financialMovementPresentation } from './financialMovementPresentation'

describe('financial movement presentation', () => {
  it('separates physical cash, noncash, posted refunds and approved pending requests', () => {
    expect(financialMovementPresentation({
      receiptMethods: { CASH: '150.00', INSTAPAY: '75.00' },
      moneyReceived: '225.00',
      netExpenseOutflow: '122.00',
      refunds: '20.00',
      creditRefunds: '0.00',
      approvedUnexecutedRequests: { count: 1, amount: '122.00', financialEffect: '0.00' },
      expectedCash: '28.00',
    })).toEqual({
      cashReceived: '150.00',
      noncashReceived: '75.00',
      grossReceived: '225.00',
      expenseOutflow: '122.00',
      executedRefunds: '20.00',
      pendingRefundRequests: '122.00',
      pendingRequestCount: 1,
      expectedPhysicalCash: '28.00',
      netMovement: '83.00',
    })
  })
})
