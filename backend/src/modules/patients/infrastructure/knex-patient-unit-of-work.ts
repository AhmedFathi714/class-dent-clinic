import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type { PatientTransaction, PatientUnitOfWork } from "../contracts/patient-unit-of-work";
import { KnexPatientRepository } from "./knex-patient.repository";
import { PostgresPatientAuditWriter } from "./postgres-patient-audit-writer";

export class KnexPatientUnitOfWork implements PatientUnitOfWork {
  constructor(private readonly knex: Knex | Knex.Transaction = db) {}

  execute<T>(work: (transaction: PatientTransaction) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.knex && this.knex.isTransaction) {
      return work({
        patients: new KnexPatientRepository(this.knex),
        audit: new PostgresPatientAuditWriter(this.knex),
      });
    }
    return (this.knex as Knex).transaction((trx) => work({
      patients: new KnexPatientRepository(trx),
      audit: new PostgresPatientAuditWriter(trx),
    }));
  }
}
