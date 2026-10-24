import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import { KnexAccountProvisioner } from "../../auth/infrastructure/knex-account-provisioner";
import type { EmployeeTransaction, EmployeeUnitOfWork } from "../contracts/employee-unit-of-work";
import { KnexEmployeeRepository } from "./knex-employee.repository";
import { PostgresEmployeeAuditWriter } from "./postgres-employee-audit-writer";

export class KnexEmployeeUnitOfWork implements EmployeeUnitOfWork {
  constructor(private readonly knex: Knex = db) {}

  execute<T>(work: (transaction: EmployeeTransaction) => Promise<T>): Promise<T> {
    return this.knex.transaction((trx) => work({
      employees: new KnexEmployeeRepository(trx),
      accounts: new KnexAccountProvisioner(trx),
      audit: new PostgresEmployeeAuditWriter(trx),
    }));
  }
}
