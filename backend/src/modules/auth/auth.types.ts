export const USER_STATUSES = ["INVITED", "ACTIVE", "LOCKED", "DISABLED"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export type OnboardingMethod = "INVITATION" | "TEMPORARY_PASSWORD";

export interface AuthUserRecord {
  onboardingMethod?: OnboardingMethod | null;
  id: string;
  clinicId: string;
  username: string;
  email: string;
  name: string;
  initials: string;
  passwordHash: string | null;
  status: UserStatus;
  mustChangePassword: boolean;
  temporaryPasswordExpiresAt: string | null;
  failedLoginAttempts: number;
}

export interface AuthContext {
  user: {
    id: string;
    username: string;
    email: string;
    name: string;
    initials: string;
    status: UserStatus;
    mustChangePassword: boolean;
    temporaryPasswordExpiresAt: string | null;
  };
  clinic: { id: string; name: string };
  branches: Array<{ id: string; name: string }>;
  roles: string[];
  permissions: string[];
}

export interface RefreshSessionRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  lastActiveAt: Date;
  createdAt: Date;
}

export interface SessionClientInfo {
  userAgent: string | null;
  ipAddress: string | null;
}

export interface ActiveSessionSummary {
  id: string;
  device: string;
  browser: string;
  createdAt: Date;
  lastActiveAt: Date;
  expiresAt: Date;
}

export interface AuthSession extends AuthContext {
  accessToken: string;
  refreshToken: string;
}

export interface OneTimeTokenRecord {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface CreateInvitedUserInput {
  onboardingMethod?: OnboardingMethod;
  clinicId: string;
  username: string;
  email: string | null;
  displayName: string;
  phone?: string;
  roleIds: string[];
  branchIds: string[];
  invitation?: Omit<OneTimeTokenRecord, "userId"> & { createdByUserId: string };
}

export interface AdminUserSummary {
  canResendInvitation?: boolean;
  onboardingMethod?: OnboardingMethod | null;
  id: string;
  username: string;
  email: string;
  name: string;
  status: UserStatus;
  mustChangePassword: boolean;
  temporaryPasswordExpiresAt: string | null;
  roles: Array<{ id: string; code: string }>;
  branches: Array<{ id: string; name: string }>;
}

export interface AccountReferenceData {
  emailDeliveryMode?: "MANUAL_ONLY" | "SMTP";
  roles: Array<{ id: string; code: string; name: string }>;
  branches: Array<{ id: string; name: string }>;
}

export type AccountMutationResult<T> =
  | { value: T; blockedReason?: never }
  | { value?: never; blockedReason: "LAST_ACTIVE_OWNER" | "EMPLOYEE_INACTIVE" | "BRANCH_ACCESS_OUTSIDE_WORK" };

export interface CorrectInvitedIdentityInput {
  userId: string;
  clinicId: string;
  username?: string;
  email?: string;
  createdByUserId: string;
  now: Date;
}

export type InvitedIdentityCorrectionResult =
  | { value: AdminUserSummary; changedFields: Array<"username" | "email">; blockedReason?: never }
  | { value?: never; changedFields?: never; blockedReason: "NOT_INVITED" | "UNCHANGED" };

export interface IssueTemporaryCredentialInput {
  clinicId: string;
  actorUserId: string;
  userId: string;
  passwordHash: string;
  expiresAt: Date;
  now: Date;
  reason: string;
  allowCompletedAccount: boolean;
}
