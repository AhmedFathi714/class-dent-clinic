import { describe, expect, it } from 'vitest'
import { defaultFollowUpDate } from './followUpDefaults'

describe('defaultFollowUpDate', () => {
  it('keeps Sunday after the 28-day orthodontic default', () => {
    expect(defaultFollowUpDate('2026-10-11', 'ORTHODONTICS')).toBe('2026-11-08')
    expect(new Date('2026-11-08T00:00:00Z').getUTCDay()).toBe(0)
  })

  it('keeps Wednesday after the 14-day prosthodontic default', () => {
    expect(defaultFollowUpDate('2026-10-14', 'PROSTHODONTICS_OTHER')).toBe('2026-10-28')
    expect(new Date('2026-10-28T00:00:00Z').getUTCDay()).toBe(3)
  })
})
