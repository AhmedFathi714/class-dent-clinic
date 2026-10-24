import type {
  DuplicatePatientCandidate,
  Patient,
  PatientPage,
  PatientSearchCriteria,
  PatientUpdateFields,
  PatientWriteFields,
} from "../patient.types";

export interface PatientRepository {
  healthIntakes(clinicId: string, patientId: string): Promise<Array<Record<string, unknown>>>;
  createHealthIntake(clinicId: string, patientId: string, actorUserId: string, input: { appointmentId: string; complaint: string | null; changeStatus: string; questionnaire: Record<string, { answer: "YES" | "NO" | "UNKNOWN"; details: string | null }> }): Promise<Record<string, unknown> | null>;
  lockHealthIntake(clinicId: string, patientId: string, intakeId: string): Promise<Record<string, any> | null>;
  confirmHealthIntake(clinicId: string, patientId: string, intakeId: string, actorUserId: string, officialVersion: number): Promise<Record<string, unknown> | null>;
  medicalSafety(clinicId: string, patientId: string): Promise<{ allergies: string | null; chronicConditions: string | null; currentMedications: string | null; importantMedicalNotes: string | null; questionnaire: Record<string, { answer: "YES" | "NO" | "NOT_RECORDED"; details: string | null }>; version: number; updatedAt: Date; lastReviewedAt: Date; reviewedBy: string; history: Array<{ version: number; reviewedAt: Date; reviewedBy: string }> } | null>;
  saveMedicalSafety(clinicId: string, patientId: string, actorUserId: string, expectedVersion: number, input: { allergies: string | null; chronicConditions: string | null; currentMedications: string | null; importantMedicalNotes: string | null; questionnaire: Record<string, { answer: "YES" | "NO" | "NOT_RECORDED"; details: string | null }> }): Promise<{ allergies: string | null; chronicConditions: string | null; currentMedications: string | null; importantMedicalNotes: string | null; questionnaire: Record<string, { answer: "YES" | "NO" | "NOT_RECORDED"; details: string | null }>; version: number; updatedAt: Date; lastReviewedAt: Date; reviewedBy: string; history: Array<{ version: number; reviewedAt: Date; reviewedBy: string }> } | null>;
  dentalChart(clinicId: string, patientId: string): Promise<Array<Record<string, unknown>>>;
  addDentalChartEvent(clinicId: string, patientId: string, actorUserId: string, input: { toothNumber: number; eventType: string; condition: string; surfaces: string[]; notes: string | null; visitId: string | null; treatmentPlanItemId: string | null }): Promise<Record<string, unknown> | null>;
  deactivationBlockers(clinicId: string, patientId: string, now: Date): Promise<{ inProgressVisits: number; futureAppointments: number; activeTreatmentPlans: number; financialBalance: string; openFollowUps: number }>;
  create(clinicId: string, actorUserId: string, input: PatientWriteFields): Promise<Patient>;
  search(clinicId: string, criteria: PatientSearchCriteria): Promise<PatientPage>;
  findById(clinicId: string, patientId: string): Promise<Patient | null>;
  update(clinicId: string, patientId: string, actorUserId: string, input: PatientUpdateFields): Promise<Patient | null>;
  setActiveState(
    clinicId: string,
    patientId: string,
    actorUserId: string,
    active: boolean,
  ): Promise<{ patient: Patient; changed: boolean } | null>;
  findDuplicateCandidates(clinicId: string, input: PatientWriteFields): Promise<DuplicatePatientCandidate[]>;
}
