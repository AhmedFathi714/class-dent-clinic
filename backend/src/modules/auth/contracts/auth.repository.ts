import type {
  AuthContext,
  IssueTemporaryCredentialInput,
  ActiveSessionSummary,
  AccountMutationResult,
  AccountReferenceData,
  AdminUserSummary,
  AuthUserRecord,
  CorrectInvitedIdentityInput,
  InvitedIdentityCorrectionResult,
  OneTimeTokenRecord,
  RefreshSessionRecord,
  UserStatus,
} from "../auth.types";

export interface AuthRepository {
  findUserByIdentifier(identifier: string): Promise<AuthUserRecord | null>;
  findUserByEmail(email: string): Promise<AuthUserRecord | null>;
  findUserById(userId: string): Promise<AuthUserRecord | null>;
  findUserForCredentialToken(kind: "INVITATION" | "RESET", tokenHash: string): Promise<AuthUserRecord | null>;
  getAuthContext(userId: string): Promise<(AuthContext & { isActive: boolean }) | null>;
  getAuthorizationStatus(userId: string, sessionId: string, now: Date): Promise<(AuthContext & { isActive: boolean }) | null>;
  createRefreshSession(session: RefreshSessionRecord, expectedPasswordHash: string): Promise<boolean>;
  findRefreshSession(sessionId: string): Promise<RefreshSessionRecord | null>;
  rotateRefreshSession(
    currentSessionId: string,
    nextSession: RefreshSessionRecord,
    revokedAt: Date,
  ): Promise<boolean>;
  revokeRefreshSession(sessionId: string, revokedAt: Date): Promise<boolean>;
  revokeAllRefreshSessions(userId: string, revokedAt: Date, reason: string): Promise<number>;
  touchRefreshSession(sessionId: string, userId: string, now: Date): Promise<boolean>;
  recordFailedLogin(userId: string, maximumAttempts: number, now: Date): Promise<UserStatus>;
  clearFailedLogins(userId: string, now: Date): Promise<void>;

  listAdminUsers(clinicId: string): Promise<AdminUserSummary[]>;
  listActiveSessions(userId: string, clinicId: string, now: Date): Promise<ActiveSessionSummary[] | null>;
  revokeUserSession(sessionId: string, userId: string, clinicId: string, revokedAt: Date, actorUserId: string): Promise<boolean>;
  getAccountReferenceData(clinicId: string, actorUserId: string): Promise<AccountReferenceData>;
  roleIdsBelongToClinic(clinicId: string, roleIds: string[]): Promise<boolean>;
  branchIdsBelongToClinic(clinicId: string, branchIds: string[]): Promise<boolean>;
  userIdentityExists(clinicId: string, username: string, email: string): Promise<boolean>;
  correctInvitedIdentity(input: CorrectInvitedIdentityInput): Promise<InvitedIdentityCorrectionResult | null>;
  createInvitation(record: OneTimeTokenRecord & { createdByUserId: string }): Promise<AuthUserRecord>;
  acceptInvitation(tokenHash: string, passwordHash: string, now: Date): Promise<string | null>;

  createPasswordReset(record: OneTimeTokenRecord, actor?: { clinicId: string; actorUserId: string }): Promise<boolean>;
  completePasswordReset(tokenHash: string, passwordHash: string, now: Date): Promise<string | null>;
  changeOwnPassword(userId: string, passwordHash: string, now: Date, expectedPasswordHash: string): Promise<boolean>;
  issueTemporaryCredential(input: IssueTemporaryCredentialInput): Promise<void>;
  setUserStatus(userId: string, clinicId: string, status: UserStatus, now: Date, actorUserId: string): Promise<AccountMutationResult<AdminUserSummary> | null>;
  setUserRoles(userId: string, clinicId: string, roleIds: string[], actorUserId: string): Promise<AccountMutationResult<AdminUserSummary> | null>;
  setUserBranches(userId: string, clinicId: string, branchIds: string[], actorUserId: string): Promise<AccountMutationResult<AdminUserSummary> | null>;
}
