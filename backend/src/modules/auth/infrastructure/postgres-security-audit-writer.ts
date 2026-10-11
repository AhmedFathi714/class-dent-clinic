import { db } from "../../../shared/database/knex";
import type { SecurityAuditEvent, SecurityAuditWriter } from "../contracts/security-audit-writer";

export class PostgresSecurityAuditWriter implements SecurityAuditWriter {
  async record(event: SecurityAuditEvent): Promise<void> {
    const metadata = {
      ...(event.metadata?.roleIds ? { roleIds: event.metadata.roleIds } : {}),
      ...(event.metadata?.branchIds ? { branchIds: event.metadata.branchIds } : {}),
    };
    await db("security_audit_events").insert({
      clinic_id: event.clinicId,
      actor_user_id: event.actorUserId,
      target_user_id: event.targetUserId,
      action: event.action,
      metadata: JSON.stringify(metadata),
    });
  }
}
