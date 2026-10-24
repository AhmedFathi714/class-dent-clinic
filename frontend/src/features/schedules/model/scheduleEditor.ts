export const WEEKDAYS = [
  [7, 'الأحد'], [1, 'الاثنين'], [2, 'الثلاثاء'], [3, 'الأربعاء'], [4, 'الخميس'], [5, 'الجمعة'], [6, 'السبت'],
] as const

export function timeToMinute(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) return Number.NaN
  const hour = Number(match[1]); const minute = Number(match[2])
  return hour * 60 + minute
}

export function minuteToTime(value: number) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

export function nextWorkingDates(effectiveFrom: string, weekdays: number[], count = 5) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) || !weekdays.length || count < 1) return []
  const selected = new Set(weekdays)
  const cursor = new Date(`${effectiveFrom}T12:00:00Z`)
  const result: string[] = []
  for (let offset = 0; offset < 45 && result.length < count; offset += 1) {
    const isoWeekday = cursor.getUTCDay() || 7
    if (selected.has(isoWeekday)) result.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return result
}
