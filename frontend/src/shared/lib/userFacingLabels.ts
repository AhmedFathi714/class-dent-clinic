export const PATIENT_CLASSIFICATION_LABELS = {
  NEW: 'مريض جديد',
  RETURNING: 'مريض عائد',
} as const

export const JOURNEY_STATUS_LABELS: Record<string, string> = {
  NOT_STARTED: 'قادم',
  ARRIVED: 'وصل',
  WAITING: 'في الانتظار',
  WITH_DOCTOR: 'مع الطبيب',
  AWAITING_PAYMENT: 'بانتظار الدفع قبل العلاج',
  READY_TO_RETURN_TO_DOCTOR: 'جاهز للعودة للطبيب',
  READY_FOR_CHECKOUT: 'جاهز للحساب',
  COMPLETED: 'مكتمل',
  CANCELLED: 'ملغي',
  NO_SHOW: 'لم يحضر',
}

export const DENTAL_SURFACE_LABELS = {
  MESIAL: 'أنسي',
  DISTAL: 'وحشي',
  OCCLUSAL: 'إطباقي',
  BUCCAL: 'شدقي',
  LINGUAL: 'لساني',
} as const

export type DentalSurface = keyof typeof DENTAL_SURFACE_LABELS

export function dentalSurfaceLabel(value: string) {
  return DENTAL_SURFACE_LABELS[value as DentalSurface] ?? value
}
