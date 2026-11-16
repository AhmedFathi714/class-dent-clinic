export const USER_STATUSES = ["INVITED", "ACTIVE", "LOCKED", "DISABLED"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export interface AuthUserRecord {
  id: string;
  clinicId: string;
  username: string;
  email: string;
  name: string;
  initials: string;
  passwordHash: string | null;
  status: UserStatus;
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
  clinicId: string;
  username: string;
  email: string;
  displayName: string;
  phone?: string;
  roleIds: string[];
  branchIds: string[];
  invitation: Omit<OneTimeTokenRecord, "userId"> & { createdByUserId: string };
}

export interface AdminUserSummary {
  id: string;
  username: string;
  email: string;
  name: string;
  status: UserStatus;
  roles: Array<{ id: string; code: string }>;
  branches: Array<{ id: string; name: string }>;
}

export interface AccountReferenceData {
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
  invitation: Omit<OneTimeTokenRecord, "userId">;
  now: Date;
}

export type InvitedIdentityCorrectionResult =
  | { value: AdminUserSummary; changedFields: Array<"username" | "email">; blockedReason?: never }
  | { value?: never; changedFields?: never; blockedReason: "NOT_INVITED" | "UNCHANGED" };
