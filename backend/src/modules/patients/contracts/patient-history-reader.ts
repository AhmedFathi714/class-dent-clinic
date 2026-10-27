import type { PatientAuditAction } from "./patient-audit-writer";
import type { PatientHistoryPage } from "../patient.types";

export interface PatientHistoryReader {
  list(clinicId: string, patientId: string, page: number, limit: number, actions: PatientAuditAction[]): Promise<PatientHistoryPage>;
}
