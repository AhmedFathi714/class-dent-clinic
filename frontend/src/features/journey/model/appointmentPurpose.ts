import type { AppointmentPurpose } from '../api/journeyApi'

export const appointmentPurposeLabels: Record<AppointmentPurpose, string> = {
  DENTAL_EXAM: 'كشف أسنان',
  ORTHODONTIC_EXAM: 'كشف تقويم (حجز تاريخي)',
  GENERAL_FOLLOW_UP: 'متابعة عامة',
  ORTHODONTIC_FOLLOW_UP: 'متابعة تقويم',
  PROSTHODONTIC_FOLLOW_UP: 'متابعة تركيبات',
  IMPLANT_FOLLOW_UP: 'متابعة زراعة',
  TREATMENT_SESSION: 'جلسة استكمال علاج',
}

export const appointmentPurposeDurations: Record<Exclude<AppointmentPurpose, 'TREATMENT_SESSION'>, number> = {
  DENTAL_EXAM: 30,
  ORTHODONTIC_EXAM: 30,
  GENERAL_FOLLOW_UP: 10,
  ORTHODONTIC_FOLLOW_UP: 15,
  PROSTHODONTIC_FOLLOW_UP: 10,
  IMPLANT_FOLLOW_UP: 10,
}
