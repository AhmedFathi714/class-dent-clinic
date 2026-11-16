import { describe, expect, it } from 'vitest'
import { orthodonticAttentionSummary } from './orthodonticAttention'

describe('orthodontic attention summary', () => {
  it('counts unique cases rather than appointments and separates diagnostic next actions', () => {
    const summary = orthodonticAttentionSummary({
      today: [
        { caseId: 'case-1', hasActiveCase: true },
        { caseId: 'case-1', hasActiveCase: true },
        { caseId: 'case-2', hasActiveCase: true },
        { caseId: null, hasActiveCase: false },
      ],
      cases: [
        { caseId: 'case-1', status: 'ACTIVE', pendingDiagnosticCount: 1, waitingReviewCount: 0, nextAppointmentAt: null },
        { caseId: 'case-2', status: 'ACTIVE', pendingDiagnosticCount: 0, waitingReviewCount: 1, nextAppointmentAt: null },
        { caseId: 'case-3', status: 'ACTIVE', pendingDiagnosticCount: 0, waitingReviewCount: 0, nextAppointmentAt: null },
      ],
    })

    expect(summary).toEqual({ attendingToday: 2, awaitingResult: 1, awaitingReview: 1, followUpAttention: 1 })
  })
})
