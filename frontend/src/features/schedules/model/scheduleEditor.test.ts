import { describe, expect, it } from 'vitest'
import { minuteToTime, nextWorkingDates, timeToMinute } from './scheduleEditor'

describe('schedule editor presentation', () => {
  it('converts local wall-clock values without timezone inference', () => {
    expect(timeToMinute('13:30')).toBe(810)
    expect(minuteToTime(1110)).toBe('18:30')
  })

  it('previews only selected working dates starting from the effective date', () => {
    expect(nextWorkingDates('2026-11-01', [7, 2], 4)).toEqual(['2026-11-01', '2026-11-03', '2026-11-08', '2026-11-10'])
  })
})
