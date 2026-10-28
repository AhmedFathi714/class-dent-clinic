import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type { PatientAuditEvent, PatientAuditWriter } from "../contracts/patient-audit-writer";

export class PostgresPatientAuditWriter implements PatientAuditWriter {
  constructor(private readonly knex: Knex | Knex.Transaction = db) {}

  async record(event: PatientAuditEvent): Promise<void> {
    await this.knex("audit_logs").insert({
      clinic_id: event.clinicId,
      branch_id: event.branchId ?? null,
      actor_user_id: event.actorUserId,
      action: event.action,
      entity_type: "PATIENT",
      entity_id: event.patientId,
      reason: event.reason ?? null,
      metadata: JSON.stringify(event.metadata ?? {}),
    });
  }
}
