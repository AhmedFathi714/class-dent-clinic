import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type { PatientTransaction, PatientUnitOfWork } from "../contracts/patient-unit-of-work";
import { KnexPatientRepository } from "./knex-patient.repository";
import { PostgresPatientAuditWriter } from "./postgres-patient-audit-writer";

export class KnexPatientUnitOfWork implements PatientUnitOfWork {
  constructor(private readonly knex: Knex = db) {}

  execute<T>(work: (transaction: PatientTransaction) => Promise<T>): Promise<T> {
    return this.knex.transaction((trx) => work({
      patients: new KnexPatientRepository(trx),
      audit: new PostgresPatientAuditWriter(trx),
    }));
  }
}
