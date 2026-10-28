export const leadStatusLabel = {
  NEW: 'جديد',
  ACTIVE: 'قيد المتابعة',
  CONVERTED: 'تم التحويل لمريض',
  CLOSED: 'مغلق',
} as const

export const leadOutcomeLabel = {
  BOOKED: 'تم الحجز',
  NO_ANSWER: 'لم يرد',
  NO_BOOKING: 'لم يتم الحجز',
  FOLLOW_UP_REQUIRED: 'متابعة مطلوبة',
  DO_NOT_CONTACT: 'لا يرغب في التواصل',
} as const

export const leadChannelLabel = { CALL: 'مكالمة', WHATSAPP: 'WhatsApp' } as const

export function followUpTiming(value: string | null, now = new Date()): 'OVERDUE' | 'UPCOMING' | 'NONE' {
  if (!value) return 'NONE'
  return new Date(value).getTime() < now.getTime() ? 'OVERDUE' : 'UPCOMING'
}

export function formatLeadDate(value: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' })
}
