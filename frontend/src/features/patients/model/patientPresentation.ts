import type { DuplicateReason, PatientGender, PatientHistoryType, PatientStatus } from './types'

export const STATUS_LABELS: Record<PatientStatus, string> = { ACTIVE: 'نشط', INACTIVE: 'غير نشط' }
export const GENDER_LABELS: Record<PatientGender, string> = { male: 'ذكر', female: 'أنثى' }
export const DUPLICATE_REASON_LABELS: Record<DuplicateReason, string> = {
  SAME_PHONE: 'نفس رقم الهاتف',
  SAME_NAME: 'اسم مطابق',
  SAME_DATE_OF_BIRTH: 'نفس تاريخ الميلاد',
}
export const HISTORY_LABELS: Record<PatientHistoryType, string> = {
  PATIENT_CREATED: 'تم تسجيل بيانات المريض',
  PATIENT_FILE_ISSUED: 'تم فتح الملف بالعيادة',
  PATIENT_MEDICAL_SAFETY_UPDATED: 'تم تحديث ملخص السلامة الطبية',
  PATIENT_HEALTH_INTAKE_CAPTURED: 'تم تسجيل إفادة صحية من المريض',
  PATIENT_HEALTH_INTAKE_CONFIRMED: 'راجع الطبيب الإفادة الصحية',
  DENTAL_CHART_EVENT_ADDED: 'تمت إضافة تسجيل بخريطة الأسنان',
  PATIENT_UPDATED: 'تم تعديل بيانات المريض',
  PATIENT_DEACTIVATED: 'تم تعطيل ملف المريض',
  PATIENT_REACTIVATED: 'تم إعادة تفعيل ملف المريض',
}
export const FIELD_LABELS: Record<string, string> = {
  fullName: 'الاسم الكامل',
  phone: 'رقم الهاتف',
  secondaryPhone: 'رقم الهاتف الإضافي',
  email: 'البريد الإلكتروني',
  dateOfBirth: 'تاريخ الميلاد',
  gender: 'النوع',
  address: 'العنوان',
  emergencyContactName: 'اسم جهة اتصال الطوارئ',
  emergencyContactPhone: 'رقم هاتف الطوارئ',
  emergencyContactRelationship: 'صلة القرابة',
  occupation: 'المهنة',
  referralSource: 'مصدر معرفة العيادة',
  referralSourceNote: 'تفاصيل مصدر المعرفة',
}

export function formatArabicDate(value: string | null): string {
  if (!value) return 'غير مسجل'
  return new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${value}T00:00:00`))
}

export function formatArabicDateTime(value: string): string {
  return new Intl.DateTimeFormat('ar-EG', {
    day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(value))
}

export function patientAge(dateOfBirth: string | null): string {
  if (!dateOfBirth) return 'غير مسجل'
  const birth = new Date(`${dateOfBirth}T00:00:00`)
  const today = new Date()
  let age = today.getFullYear() - birth.getFullYear()
  if (today.getMonth() < birth.getMonth() || (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())) age -= 1
  return `${age} سنة`
}
