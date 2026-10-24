import { CryptoOneTimeTokenService } from "../auth/infrastructure/crypto-one-time-token.service";
import { PostgresSecurityAuditWriter } from "../auth/infrastructure/postgres-security-audit-writer";
import { SmtpEmailSender } from "../auth/infrastructure/smtp-email-sender";
import { EmployeeService } from "./application/employee.service";
import { KnexEmployeeRepository } from "./infrastructure/knex-employee.repository";
import { KnexEmployeeUnitOfWork } from "./infrastructure/knex-employee-unit-of-work";

export function createEmployeeModule() {
  return new EmployeeService(
    new KnexEmployeeRepository(),
    new KnexEmployeeUnitOfWork(),
    new CryptoOneTimeTokenService(),
    new SmtpEmailSender(),
    new PostgresSecurityAuditWriter(),
  );
}
