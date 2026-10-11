export type SecurityAuditAction =
  | "USER_CREATED"
  | "INVITATION_SENT"
  | "INVITATION_ACCEPTED"
  | "PASSWORD_RESET_COMPLETED"
  | "PASSWORD_RESET_REQUESTED_BY_ADMIN"
  | "PASSWORD_CHANGED"
  | "ACCOUNT_DISABLED"
  | "ACCOUNT_REACTIVATED"
  | "ROLES_CHANGED"
  | "BRANCH_ACCESS_CHANGED"
  | "SESSION_TERMINATED";

export interface SecurityAuditEvent {
  clinicId: string;
  actorUserId: string | null;
  targetUserId: string | null;
  action: SecurityAuditAction;
  metadata?: { roleIds?: string[]; branchIds?: string[] };
}

export interface SecurityAuditWriter {
  record(event: SecurityAuditEvent): Promise<void>;
}
