import type { Knex } from "knex";
import type { EmployeeAuditEvent, EmployeeAuditWriter } from "../contracts/employee-audit-writer";

export class PostgresEmployeeAuditWriter implements EmployeeAuditWriter {
  constructor(private readonly connection: Knex | Knex.Transaction) {}

  async record(event: EmployeeAuditEvent): Promise<void> {
    await this.connection("audit_logs").insert({
      clinic_id: event.clinicId,
      branch_id: null,
      actor_user_id: event.actorUserId,
      action: event.action,
      entity_type: "EMPLOYEE",
      entity_id: event.employeeId,
      reason: null,
      metadata: JSON.stringify(event.changedFields ? { changedFields: event.changedFields } : {}),
    });
  }

  async recordAccountCreated(clinicId: string, actorUserId: string, userId: string): Promise<void> {
    await this.connection("security_audit_events").insert({
      clinic_id: clinicId,
      actor_user_id: actorUserId,
      target_user_id: userId,
      action: "USER_CREATED",
      metadata: JSON.stringify({ source: "EMPLOYEE_PROVISIONING" }),
    });
  }
}
