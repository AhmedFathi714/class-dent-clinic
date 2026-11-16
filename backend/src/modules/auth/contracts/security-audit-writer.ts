export type SecurityAuditAction =
  | "USER_CREATED"
  | "INVITED_ACCOUNT_IDENTITY_CORRECTED"
  | "INVITATION_SENT"
  | "INVITATION_RESENT"
  | "INVITATION_DELIVERY_FAILED"
  | "INVITATION_ACCEPTED"
  | "PASSWORD_RESET_DELIVERY_FAILED"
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
  metadata?: {
    roleIds?: string[];
    branchIds?: string[];
    changedFields?: Array<"username" | "email">;
    deliveryPurpose?: "INVITATION" | "PASSWORD_RESET";
    deliveryAttempt?: "INITIAL" | "RESEND" | "IDENTITY_CORRECTION" | "ADMIN" | "SELF_SERVICE";
    failureClass?: "CONFIGURATION" | "TIMEOUT" | "TLS" | "AUTHENTICATION" | "CONNECTION" | "PROVIDER_REJECTION" | "UNKNOWN";
    retryable?: boolean;
  };
}

export interface SecurityAuditWriter {
  record(event: SecurityAuditEvent): Promise<void>;
}
