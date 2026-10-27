import type { PatientStatus } from "../patient.types";

export type PatientAuditAction =
  | "PATIENT_CREATED"
  | "PATIENT_FILE_ISSUED"
  | "PATIENT_UPDATED"
  | "PATIENT_MEDICAL_SAFETY_UPDATED"
  | "PATIENT_HEALTH_INTAKE_CAPTURED"
  | "PATIENT_HEALTH_INTAKE_CONFIRMED"
  | "DENTAL_CHART_EVENT_ADDED"
  | "PATIENT_DEACTIVATED"
  | "PATIENT_REACTIVATED";

export interface PatientAuditEvent {
  clinicId: string;
  branchId?: string;
  actorUserId: string;
  patientId: string;
  action: PatientAuditAction;
  reason?: string;
  metadata?: {
    fileNumber?: string | null;
    changes?: Record<string, { before: unknown; after: unknown }>;
    status?: PatientStatus;
    duplicateOverride?: {
      confirmed: true;
      candidateCount: number;
      reasons: string[];
    };
    changedFields?: string[];
    toothNumber?: number;
    eventType?: string;
    condition?: string;
    appointmentId?: string;
    intakeId?: string;
    changeStatus?: string;
    source?: "PATIENT_REPORTED";
    officialMedicalHistoryVersion?: number;
  };
}

export interface PatientAuditWriter {
  record(event: PatientAuditEvent): Promise<void>;
}
