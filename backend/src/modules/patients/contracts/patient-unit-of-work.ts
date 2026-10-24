import type { PatientAuditWriter } from "./patient-audit-writer";
import type { PatientRepository } from "./patient.repository";

export interface PatientTransaction {
  patients: PatientRepository;
  audit: PatientAuditWriter;
}

export interface PatientUnitOfWork {
  execute<T>(work: (transaction: PatientTransaction) => Promise<T>): Promise<T>;
}
