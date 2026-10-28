import { describe, expect, it } from 'vitest'
import { leadStatusLabel, leadOutcomeLabel, followUpTiming } from './leadPresentation'

describe('Lead presentation', () => {
  it('uses clear Arabic labels without mixing lifecycle and call outcomes', () => {
    expect(leadStatusLabel.NEW).toBe('جديد')
    expect(leadStatusLabel.ACTIVE).toBe('قيد المتابعة')
    expect(leadOutcomeLabel.NO_ANSWER).toBe('لم يرد')
    expect(leadOutcomeLabel.NO_ANSWER).not.toBe(leadStatusLabel.CLOSED)
  })

  it('distinguishes overdue and upcoming follow-ups', () => {
    const now = new Date('2026-10-28T10:00:00.000Z')
    expect(followUpTiming('2026-10-28T09:00:00.000Z', now)).toBe('OVERDUE')
    expect(followUpTiming('2026-10-28T11:00:00.000Z', now)).toBe('UPCOMING')
    expect(followUpTiming(null, now)).toBe('NONE')
  })
})
