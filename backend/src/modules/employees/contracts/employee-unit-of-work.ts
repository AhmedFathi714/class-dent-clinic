import type { AccountProvisioner } from "../../auth/contracts/account-provisioner";
import type { EmployeeAuditWriter } from "./employee-audit-writer";
import type { EmployeeRepository } from "./employee.repository";

export interface EmployeeTransaction {
  employees: EmployeeRepository;
  accounts: AccountProvisioner;
  audit: EmployeeAuditWriter;
}

export interface EmployeeUnitOfWork {
  execute<T>(work: (transaction: EmployeeTransaction) => Promise<T>): Promise<T>;
}
