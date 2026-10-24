export interface WeeklyInterval {
  weekdayIso: number
  startMinute: number
  endMinute: number
}

export interface AvailableInterval {
  start: string
  end: string
}

export const weekdayIsoForDate = (date: string) => {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
  return weekday === 0 ? 7 : weekday
}

export const intervalsForDate = <T extends WeeklyInterval>(intervals: T[], date: string) =>
  intervals.filter((interval) => interval.weekdayIso === weekdayIsoForDate(date))

export const suggestedStarts = (intervals: AvailableInterval[], durationMinutes: number, stepMinutes = 10) => {
  const durationMs = durationMinutes * 60_000
  const stepMs = stepMinutes * 60_000
  return intervals.flatMap((interval) => {
    const starts: string[] = []
    const start = new Date(interval.start).getTime()
    const end = new Date(interval.end).getTime()
    if (start + durationMs <= end) starts.push(new Date(start).toISOString())
    const firstCadenceStart = Math.ceil(start / stepMs) * stepMs
    for (let cursor = firstCadenceStart === start ? start + stepMs : firstCadenceStart; cursor + durationMs <= end; cursor += stepMs) {
      starts.push(new Date(cursor).toISOString())
    }
    return starts
  })
}
