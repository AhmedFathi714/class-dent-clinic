import { describe, expect, it } from 'vitest'
import { intervalsForDate, suggestedStarts, weekdayIsoForDate } from './schedulePresentation'

describe('schedule presentation', () => {
  it('shows only the selected weekday from a weekly schedule', () => {
    const intervals = [
      { weekdayIso: 1, startMinute: 720, endMinute: 1320 },
      { weekdayIso: 2, startMinute: 720, endMinute: 1320 },
      { weekdayIso: 3, startMinute: 720, endMinute: 1320 },
    ]

    expect(weekdayIsoForDate('2026-10-12')).toBe(1)
    expect(intervalsForDate(intervals, '2026-10-12')).toEqual([intervals[0]])
  })

  it('derives ten-minute suggestions that fit the requested duration', () => {
    const starts = suggestedStarts([{ start: '2026-10-12T09:00:00.000Z', end: '2026-10-12T10:00:00.000Z' }], 10)

    expect(starts).toEqual([
      '2026-10-12T09:00:00.000Z',
      '2026-10-12T09:10:00.000Z',
      '2026-10-12T09:20:00.000Z',
      '2026-10-12T09:30:00.000Z',
      '2026-10-12T09:40:00.000Z',
      '2026-10-12T09:50:00.000Z',
    ])
  })

  it('keeps an off-cadence interval start before continuing on the ten-minute grid', () => {
    expect(suggestedStarts([{ start: '2026-10-12T09:05:00.000Z', end: '2026-10-12T10:00:00.000Z' }], 10)).toEqual([
      '2026-10-12T09:05:00.000Z',
      '2026-10-12T09:10:00.000Z',
      '2026-10-12T09:20:00.000Z',
      '2026-10-12T09:30:00.000Z',
      '2026-10-12T09:40:00.000Z',
      '2026-10-12T09:50:00.000Z',
    ])
  })

  it('offers adjacent fifteen-minute orthodontic slots and never offers a partial interval', () => {
    expect(suggestedStarts([{ start: '2026-10-12T14:00:00.000Z', end: '2026-10-12T14:30:00.000Z' }], 15, 15)).toEqual([
      '2026-10-12T14:00:00.000Z',
      '2026-10-12T14:15:00.000Z',
    ])
    expect(suggestedStarts([{ start: '2026-10-12T14:10:00.000Z', end: '2026-10-12T14:20:00.000Z' }], 15, 15)).toEqual([])
  })
})
