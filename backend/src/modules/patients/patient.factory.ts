import { PatientService } from "./application/patient.service";
import { KnexPatientRepository } from "./infrastructure/knex-patient.repository";
import { KnexPatientUnitOfWork } from "./infrastructure/knex-patient-unit-of-work";
import { PostgresPatientHistoryReader } from "./infrastructure/postgres-patient-history-reader";

export function createPatientModule() {
  return new PatientService(
    new KnexPatientRepository(),
    new KnexPatientUnitOfWork(),
    new PostgresPatientHistoryReader(),
  );
}
