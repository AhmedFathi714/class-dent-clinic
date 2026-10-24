export type PatientStatus = 'ACTIVE' | 'INACTIVE'
export type PatientGender = 'male' | 'female'

export interface Patient {
  id: string
  clinicId: string
  fileNumber: string | null
  fileNumberIssuedAt: string | null
  fileNumberIssuedBy: string | null
  fullName: string
  phone: string
  normalizedPhone: string
  secondaryPhone: string | null
  email: string | null
  dateOfBirth: string | null
  gender: PatientGender | null
  address: string | null
  emergencyContactName: string | null
  emergencyContactPhone: string | null
  emergencyContactRelationship: string | null
  occupation: string | null
  referralSource: 'GOOGLE' | 'INSTAGRAM' | 'FACEBOOK' | 'ADVERTISEMENT' | 'PERSON_REFERRAL' | 'OTHER' | null
  referralSourceNote: string | null
  status: PatientStatus
  createdBy: string
  updatedBy: string | null
  createdAt: string
  updatedAt: string
}

export interface PatientFormInput {
  fullName: string
  phone: string
  secondaryPhone?: string
  email?: string
  dateOfBirth?: string
  gender?: PatientGender | ''
  address?: string
  emergencyContactName?: string
  emergencyContactPhone?: string
  emergencyContactRelationship?: string
  occupation?: string
  referralSource?: Patient['referralSource'] | ''
  referralSourceNote?: string
}

export type DuplicateReason = 'SAME_PHONE' | 'SAME_NAME' | 'SAME_DATE_OF_BIRTH'

export interface DuplicateCandidate {
  patient: Pick<Patient, 'id' | 'fileNumber' | 'fullName' | 'phone' | 'dateOfBirth'>
  reasons: DuplicateReason[]
}

export interface PatientPage {
  items: Patient[]
  page: number
  limit: number
  total: number
  totalPages: number
}

export type PatientHistoryType = 'PATIENT_CREATED' | 'PATIENT_FILE_ISSUED' | 'PATIENT_UPDATED' | 'PATIENT_DEACTIVATED' | 'PATIENT_REACTIVATED' | 'PATIENT_MEDICAL_SAFETY_UPDATED' | 'PATIENT_HEALTH_INTAKE_CAPTURED' | 'PATIENT_HEALTH_INTAKE_CONFIRMED' | 'DENTAL_CHART_EVENT_ADDED'

export interface PatientHistoryItem {
  id: string
  type: PatientHistoryType
  occurredAt: string
  actor: { id: string; displayName: string } | null
  changes: Array<{ field: string; from: unknown; to: unknown }>
  reason: string | null
}

export interface PatientHistoryPage {
  items: PatientHistoryItem[]
  page: number
  limit: number
  total: number
  totalPages: number
}
