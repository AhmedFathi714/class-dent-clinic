export type FollowUpSpecialization = 'ORTHODONTICS' | 'PROSTHODONTICS_OTHER'

export function addCalendarDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function defaultFollowUpDate(clinicalDate: string, specialization: FollowUpSpecialization) {
  return addCalendarDays(clinicalDate, specialization === 'ORTHODONTICS' ? 28 : 14)
}
