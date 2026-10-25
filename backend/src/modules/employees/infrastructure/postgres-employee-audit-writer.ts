import type { Knex } from "knex";
import { currentRequestContext } from "../../../shared/observability/request-context";
import type { EmployeeAuditEvent, EmployeeAuditWriter } from "../contracts/employee-audit-writer";

export class PostgresEmployeeAuditWriter implements EmployeeAuditWriter {
  constructor(private readonly connection: Knex | Knex.Transaction) {}

  async record(event: EmployeeAuditEvent): Promise<void> {
    const requestId = currentRequestContext()?.requestId;
    await this.connection("audit_logs").insert({
      clinic_id: event.clinicId,
      branch_id: null,
      actor_user_id: event.actorUserId,
      action: event.action,
      entity_type: "EMPLOYEE",
      entity_id: event.employeeId,
      reason: null,
      metadata: JSON.stringify({ ...(event.changedFields ? { changedFields: event.changedFields } : {}), ...(requestId ? { requestId } : {}) }),
    });
  }

  async recordAccountCreated(clinicId: string, actorUserId: string, userId: string): Promise<void> {
    const requestId = currentRequestContext()?.requestId;
    await this.connection("security_audit_events").insert({
      clinic_id: clinicId,
      actor_user_id: actorUserId,
      target_user_id: userId,
      action: "USER_CREATED",
      metadata: JSON.stringify({ source: "EMPLOYEE_PROVISIONING", ...(requestId ? { requestId } : {}) }),
    });
  }

  async recordAccountDisabled(clinicId: string, actorUserId: string, userId: string): Promise<void> {
    const requestId = currentRequestContext()?.requestId;
    await this.connection("security_audit_events").insert({
      clinic_id: clinicId,
      actor_user_id: actorUserId,
      target_user_id: userId,
      action: "ACCOUNT_DISABLED",
      metadata: JSON.stringify({ source: "EMPLOYEE_ARCHIVAL", ...(requestId ? { requestId } : {}) }),
    });
  }

  async recordDoctorArchived(clinicId: string, actorUserId: string, doctorProfileId: string): Promise<void> {
    const requestId = currentRequestContext()?.requestId;
    await this.connection("audit_logs").insert({
      clinic_id: clinicId,
      branch_id: null,
      actor_user_id: actorUserId,
      action: "DOCTOR_DEACTIVATED",
      entity_type: "DOCTOR",
      entity_id: doctorProfileId,
      reason: null,
      metadata: JSON.stringify({ changedFields: ["status"], source: "EMPLOYEE_ARCHIVAL", ...(requestId ? { requestId } : {}) }),
    });
  }
}
