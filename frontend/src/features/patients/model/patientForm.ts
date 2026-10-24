import type { PatientFormInput } from './types'

export type PatientFormErrors = Partial<Record<keyof PatientFormInput, string>>

export const EMPTY_PATIENT_FORM: PatientFormInput = {
  fullName: '', phone: '', secondaryPhone: '', email: '', dateOfBirth: '', gender: '', address: '',
  emergencyContactName: '', emergencyContactPhone: '', emergencyContactRelationship: '', occupation: '', referralSource: '', referralSourceNote: '',
}

export function validatePatientForm(form: PatientFormInput): PatientFormErrors {
  const errors: PatientFormErrors = {}
  if (!form.fullName.trim()) errors.fullName = 'الاسم الكامل مطلوب.'
  if (!form.phone.trim()) errors.phone = 'رقم الهاتف مطلوب.'
  if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errors.email = 'أدخل بريدًا إلكترونيًا صحيحًا.'
  if (form.dateOfBirth) {
    const [year, month, day] = form.dateOfBirth.split('-').map(Number)
    const date = new Date(Date.UTC(year, month - 1, day))
    const isValidDate = Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day)
      && date.getUTCFullYear() === year
      && date.getUTCMonth() === month - 1
      && date.getUTCDate() === day
    if (!isValidDate) errors.dateOfBirth = 'أدخل تاريخ ميلاد صحيحًا.'
    else if (date > new Date()) errors.dateOfBirth = 'تاريخ الميلاد لا يمكن أن يكون في المستقبل.'
  }
  return errors
}
