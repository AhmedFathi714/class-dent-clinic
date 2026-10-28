import { PatientService } from "./application/patient.service";
import { KnexPatientRepository } from "./infrastructure/knex-patient.repository";
import { KnexPatientUnitOfWork } from "./infrastructure/knex-patient-unit-of-work";
import { PostgresPatientHistoryReader } from "./infrastructure/postgres-patient-history-reader";
import type { Knex } from "knex";
import { db } from "../../shared/database/knex";

export function createPatientModule(connection: Knex | Knex.Transaction = db) {
  return new PatientService(
    new KnexPatientRepository(connection),
    new KnexPatientUnitOfWork(connection),
    new PostgresPatientHistoryReader(connection),
  );
}
