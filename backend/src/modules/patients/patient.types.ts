export const PATIENT_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type PatientStatus = (typeof PATIENT_STATUSES)[number];

export const PATIENT_GENDERS = ["male", "female"] as const;
export type PatientGender = (typeof PATIENT_GENDERS)[number];

export interface Patient {
  id: string;
  clinicId: string;
  fileNumber: string | null;
  fileNumberIssuedAt: Date | null;
  fileNumberIssuedBy: string | null;
  fullName: string;
  phone: string;
  normalizedPhone: string;
  secondaryPhone: string | null;
  email: string | null;
  dateOfBirth: string | null;
  gender: PatientGender | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelationship: string | null;
  occupation: string | null;
  referralSource: "GOOGLE" | "INSTAGRAM" | "FACEBOOK" | "ADVERTISEMENT" | "PERSON_REFERRAL" | "OTHER" | null;
  referralSourceNote: string | null;
  status: PatientStatus;
  createdBy: string;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PatientWriteFields {
  fullName: string;
  phone: string;
  normalizedPhone: string;
  secondaryPhone: string | null;
  email: string | null;
  dateOfBirth: string | null;
  gender: PatientGender | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelationship: string | null;
  occupation: string | null;
  referralSource: "GOOGLE" | "INSTAGRAM" | "FACEBOOK" | "ADVERTISEMENT" | "PERSON_REFERRAL" | "OTHER" | null;
  referralSourceNote: string | null;
}

export type PatientUpdateFields = Partial<PatientWriteFields>;

export interface PatientSearchCriteria {
  query?: string;
  normalizedPhoneQuery?: string;
  status?: PatientStatus;
  page: number;
  limit: number;
}

export interface PatientPage {
  items: Patient[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export type DuplicateReason = "SAME_PHONE" | "SAME_NAME" | "SAME_DATE_OF_BIRTH";

export interface DuplicatePatientCandidate {
  patient: Pick<Patient, "id" | "fileNumber" | "fullName" | "phone" | "dateOfBirth">;
  reasons: DuplicateReason[];
}

export interface PatientHistoryItem {
  id: string;
  type: "PATIENT_CREATED" | "PATIENT_FILE_ISSUED" | "PATIENT_UPDATED" | "PATIENT_DEACTIVATED" | "PATIENT_REACTIVATED" | "PATIENT_MEDICAL_SAFETY_UPDATED" | "PATIENT_HEALTH_INTAKE_CAPTURED" | "PATIENT_HEALTH_INTAKE_CONFIRMED" | "DENTAL_CHART_EVENT_ADDED";
  occurredAt: Date;
  actor: { id: string; displayName: string } | null;
  changes: Array<{ field: string; from: unknown; to: unknown }>;
  reason: string | null;
}

export interface PatientHistoryPage {
  items: PatientHistoryItem[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
