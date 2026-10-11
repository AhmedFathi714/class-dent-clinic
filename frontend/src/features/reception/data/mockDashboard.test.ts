import { describe, expect, it } from 'vitest'
import { dashboardSummary, paymentBreakdown, recentTransactions } from './mockDashboard'

describe('reception dashboard mock data', () => {
  it('keeps net equal to revenue minus expenses', () => {
    expect(dashboardSummary.net).toBe(dashboardSummary.revenue - dashboardSummary.expenses)
  })

  it('keeps payment-method revenue equal to total revenue', () => {
    const paymentTotal = paymentBreakdown.reduce((total, item) => total + item.amount, 0)
    expect(paymentTotal).toBe(dashboardSummary.revenue)
  })

  it('keeps current cash consistent with opening cash and cash movement', () => {
    const cashRevenue = paymentBreakdown.find((item) => item.method === 'كاش')?.amount ?? 0
    expect(dashboardSummary.currentCash).toBe(
      dashboardSummary.openingCash + cashRevenue - dashboardSummary.expenses,
    )
  })

  it('uses unique identifiers for the visible transactions', () => {
    const ids = recentTransactions.map((transaction) => transaction.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
