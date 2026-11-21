import express from "express";
import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "../../shared/errors/appError";
import { requireAuth } from "../../shared/middleware/auth.middleware";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { configureTrustedProxy } from "../../shared/config/trusted-proxy";
import { createClinicAccessMiddleware } from "../../shared/middleware/clinic-access.middleware";
import { AccountAdminService } from "./application/account-admin.service";
import { AuthService } from "./application/auth.service";
import { createAuthRouter } from "./auth.routes";
import type {
  AdminUserSummary,
  AuthContext,
  AuthUserRecord,
  OneTimeTokenRecord,
  RefreshSessionRecord,
  UserStatus,
} from "./auth.types";
import { EmailDeliveryError, type EmailSender } from "./contracts/email-sender";
import type { AuthRepository } from "./contracts/auth.repository";
import type { OneTimeTokenService } from "./contracts/one-time-token-service";
import type { PasswordHasher } from "./contracts/password-hasher";
import type { RateLimiter } from "./contracts/rate-limiter";
import type { SecurityAuditEvent, SecurityAuditWriter } from "./contracts/security-audit-writer";
import type { CreatedRefreshToken, RefreshTokenPayload, TokenService } from "./contracts/token-service";
import { AuthIdentityConflictError } from "./contracts/auth-identity-conflict.error";
import { BcryptPasswordHasher } from "./infrastructure/bcrypt-password-hasher";
import { CryptoOneTimeTokenService } from "./infrastructure/crypto-one-time-token.service";
import { JwtTokenService } from "./infrastructure/jwt-token.service";

class MemoryAuthRepository implements AuthRepository {
  audit?: SecurityAuditWriter;
  users = new Map<string, AuthUserRecord>();
  sessions = new Map<string, RefreshSessionRecord>();
  invitations = new Map<string, OneTimeTokenRecord>();
  resets = new Map<string, OneTimeTokenRecord>();
  roleIds = new Map<string, string[]>([["owner-1", ["role-owner"]], ["user-1", ["role-reception"]]]);
  branchIds = new Map<string, string[]>([["owner-1", ["branch-1"]], ["user-1", ["branch-1"]]]);
  employeeBranchIds = new Map<string, string[]>([["owner-1", ["branch-1"]], ["user-1", ["branch-1"]]]);
  permissionOverrides = new Map<string, string[]>();

  async findUserByIdentifier(identifier: string) {
    const value = identifier.toLowerCase();
    return [...this.users.values()].find((user) => user.username === value || user.email === value) ?? null;
  }

  async findUserByEmail(email: string) {
    return [...this.users.values()].find((user) => user.email === email.toLowerCase()) ?? null;
  }

  async findUserById(userId: string) {
    return this.users.get(userId) ?? null;
  }

  async findUserForCredentialToken(kind: "INVITATION" | "RESET", tokenHash: string) {
    const token = (kind === "INVITATION" ? this.invitations : this.resets).get(tokenHash);
    return token && !token.usedAt ? this.users.get(token.userId) ?? null : null;
  }

  async getAuthContext(userId: string) {
    const user = this.users.get(userId);
    if (!user) return null;
    const assignedRoleIds = this.roleIds.get(userId) ?? [];
    const roles = assignedRoleIds.map((id) => id === "role-owner" ? "OWNER" : id === "role-confirmation" ? "CONFIRMATION_AGENT" : id === "role-finance-viewer" ? "FINANCE_VIEWER" : "RECEPTION");
    return {
      user: { id: user.id, username: user.username, email: user.email, name: user.name, initials: user.initials, status: user.status, mustChangePassword: user.mustChangePassword, temporaryPasswordExpiresAt: user.temporaryPasswordExpiresAt },
      clinic: { id: user.clinicId, name: "Class Dent" },
      branches: [{ id: "branch-1", name: "الشيخ زايد" }],
      roles,
      permissions: this.permissionOverrides.get(userId) ?? (assignedRoleIds.includes("role-owner") ? ["users.manage", "appointments.view"] : assignedRoleIds.includes("role-finance-viewer") ? ["finance.viewer.read"] : ["appointments.view"]),
      isActive: user.status === "ACTIVE",
    };
  }

  async getAuthorizationStatus(userId: string, sessionId: string, now: Date) {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId || session.revokedAt || session.expiresAt <= now) return null;
    return this.getAuthContext(userId);
  }

  async createRefreshSession(session: RefreshSessionRecord, expectedPasswordHash: string) { if (this.users.get(session.userId)?.passwordHash !== expectedPasswordHash) return false; this.sessions.set(session.id, session); return true; }
  async findRefreshSession(sessionId: string) { return this.sessions.get(sessionId) ?? null; }

  async rotateRefreshSession(currentId: string, next: RefreshSessionRecord, revokedAt: Date) {
    const current = this.sessions.get(currentId);
    if (!current || current.revokedAt || current.expiresAt <= revokedAt) return false;
    current.revokedAt = revokedAt;
    current.revokedReason = "ROTATED";
    this.sessions.set(next.id, next);
    return true;
  }

  async revokeRefreshSession(sessionId: string, revokedAt: Date) {
    const session = this.sessions.get(sessionId);
    if (!session || session.revokedAt) return false;
    session.revokedAt = revokedAt;
    session.revokedReason = "LOGOUT";
    return true;
  }

  async revokeAllRefreshSessions(userId: string, revokedAt: Date, reason: string) {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.userId === userId && !session.revokedAt) {
        session.revokedAt = revokedAt;
        session.revokedReason = reason;
        count += 1;
      }
    }
    return count;
  }

  async touchRefreshSession(sessionId: string, userId: string, now: Date) {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId || session.revokedAt || session.expiresAt <= now) return false;
    session.lastActiveAt = now;
    return true;
  }

  async recordFailedLogin(userId: string, maximumAttempts: number, _now: Date) {
    const user = this.users.get(userId)!;
    user.failedLoginAttempts += 1;
    if (user.failedLoginAttempts >= maximumAttempts) user.status = "LOCKED";
    return user.status;
  }

  async clearFailedLogins(userId: string, _now: Date) { this.users.get(userId)!.failedLoginAttempts = 0; }
  async listAdminUsers(_clinicId: string) { return [...this.users.values()].map((item) => this.summary(item)); }
  async listActiveSessions(userId: string, clinicId: string, now: Date) {
    const user = this.users.get(userId);
    if (!user || user.clinicId !== clinicId) return null;
    return [...this.sessions.values()]
      .filter((session) => session.userId === userId && !session.revokedAt && session.expiresAt > now)
      .map((session) => ({
        id: session.id,
        device: session.userAgent?.includes("Mac") ? "Mac" : "جهاز غير معروف",
        browser: session.userAgent?.includes("Chrome") ? "Chrome" : "متصفح غير معروف",
        createdAt: session.createdAt,
        lastActiveAt: session.lastActiveAt,
        expiresAt: session.expiresAt,
      }));
  }
  async revokeUserSession(sessionId: string, userId: string, clinicId: string, revokedAt: Date, actorUserId: string) {
    const user = this.users.get(userId);
    const session = this.sessions.get(sessionId);
    if (!user || user.clinicId !== clinicId || !session || session.userId !== userId || session.revokedAt) return false;
    session.revokedAt = revokedAt;
    session.revokedReason = "OWNER_TERMINATED";
    await this.audit?.record({clinicId, actorUserId, targetUserId: userId, action: "SESSION_TERMINATED"});
    return true;
  }
  async getAccountReferenceData(_clinicId: string) { return { roles: [{ id: "role-owner", code: "OWNER", name: "Owner" }, { id: "role-reception", code: "RECEPTION", name: "Reception" }, { id: "role-confirmation", code: "CONFIRMATION_AGENT", name: "Confirmation Agent" }, { id: "role-finance-viewer", code: "FINANCE_VIEWER", name: "Finance Viewer" }], branches: [{ id: "branch-1", name: "الشيخ زايد" }] }; }
  async roleIdsBelongToClinic(_clinicId: string, roleIds: string[]) { return roleIds.every((id) => ["role-owner", "role-reception", "role-confirmation", "role-finance-viewer"].includes(id)); }
  async branchIdsBelongToClinic(_clinicId: string, branchIds: string[]) { return branchIds.every((id) => id === "branch-1"); }
  async userIdentityExists(clinicId: string, username: string, email: string) {
    return [...this.users.values()].some((user) => (user.clinicId === clinicId && user.username === username) || user.email === email);
  }

  async correctInvitedIdentity(input: import("./auth.types").CorrectInvitedIdentityInput) {
    const actor = this.users.get(input.createdByUserId);
    const target = this.users.get(input.userId);
    const actorPermissions = this.permissionOverrides.get(input.createdByUserId) ??
      ((this.roleIds.get(input.createdByUserId) ?? []).includes("role-owner") ? ["users.manage", "appointments.view"] : ["appointments.view"]);
    const actorBranches = new Set(this.branchIds.get(input.createdByUserId) ?? []);
    const targetBranches = new Set([
      ...(this.branchIds.get(input.userId) ?? []),
      ...(this.employeeBranchIds.get(input.userId) ?? this.branchIds.get(input.userId) ?? []),
    ]);
    if (!actor || actor.status !== "ACTIVE" || !actorPermissions.includes("users.manage") ||
      !target || target.clinicId !== input.clinicId || targetBranches.size === 0 ||
      [...targetBranches].some((branchId) => !actorBranches.has(branchId))) return null;
    if (target.status !== "INVITED" && !target.mustChangePassword) return { blockedReason: "NOT_INVITED" } as const;
    const username = input.username ?? target.username;
    const email = input.email ?? target.email;
    const changedFields: Array<"username" | "email"> = [];
    if (username !== target.username) changedFields.push("username");
    if (email !== target.email) changedFields.push("email");
    if (changedFields.length === 0) return { blockedReason: "UNCHANGED" } as const;
    const conflict = [...this.users.values()].some((user) => user.id !== target.id &&
      ((user.clinicId === input.clinicId && user.username.toLowerCase() === username.toLowerCase()) || user.email.toLowerCase() === email.toLowerCase()));
    if (conflict) throw new AuthIdentityConflictError();
    target.username = username;
    target.email = email;
    if (changedFields.includes("email")) {
      for (const invitation of this.invitations.values()) if (invitation.userId === target.id) invitation.usedAt = input.now;
      for (const reset of this.resets.values()) if (reset.userId === target.id) reset.usedAt = input.now;
    }

    await this.audit?.record({clinicId: input.clinicId, actorUserId: input.createdByUserId, targetUserId: input.userId, action: "INVITED_ACCOUNT_IDENTITY_CORRECTED", metadata: {changedFields}});
    return { value: this.summary(target), changedFields };
  }

  async createInvitation(record: OneTimeTokenRecord & { createdByUserId: string }) {
    for (const invitation of this.invitations.values()) if (invitation.userId === record.userId) invitation.usedAt = new Date();
    this.invitations.set(record.tokenHash, record);
    return this.users.get(record.userId)!;
  }

  async acceptInvitation(tokenHash: string, passwordHash: string, now: Date) {
    const invitation = this.invitations.get(tokenHash);
    const user = invitation ? this.users.get(invitation.userId) : null;
    if (!invitation || invitation.usedAt || invitation.expiresAt <= now || user?.status !== "INVITED") return null;
    invitation.usedAt = now;
    user.passwordHash = passwordHash;
    user.status = "ACTIVE";
    return user.id;
  }

  async createPasswordReset(record: OneTimeTokenRecord) {
    for (const reset of this.resets.values()) if (reset.userId === record.userId) reset.usedAt = new Date();
    this.resets.set(record.tokenHash, record);
    return true;
  }

  async completePasswordReset(tokenHash: string, passwordHash: string, now: Date) {
    const reset = this.resets.get(tokenHash);
    const user = reset ? this.users.get(reset.userId) : null;
    if (!reset || reset.usedAt || reset.expiresAt <= now || !user || !["ACTIVE", "LOCKED"].includes(user.status)) return null;
    reset.usedAt = now;
    user.passwordHash = passwordHash;
    user.status = "ACTIVE";
    user.failedLoginAttempts = 0;
    await this.revokeAllRefreshSessions(user.id, now, "PASSWORD_RESET");
    return user.id;
  }

  async changeOwnPassword(userId: string, passwordHash: string, now: Date, expectedPasswordHash: string) {
    const user = this.users.get(userId)!;
    if (user.passwordHash !== expectedPasswordHash) return false;
    user.passwordHash = passwordHash;
    user.mustChangePassword = false;
    user.temporaryPasswordExpiresAt = null;
    await this.revokeAllRefreshSessions(userId, now, "PASSWORD_CHANGED");
    return true;
  }

  async issueTemporaryCredential(input: import("./auth.types").IssueTemporaryCredentialInput) {
    const user = this.users.get(input.userId)!;
    user.passwordHash = input.passwordHash;
    user.status = "ACTIVE";
    user.mustChangePassword = true;
    user.temporaryPasswordExpiresAt = input.expiresAt.toISOString();
    await this.revokeAllRefreshSessions(user.id, input.now, "TEMPORARY_CREDENTIAL_ISSUED");
  }

  async setUserStatus(userId: string, clinicId: string, status: UserStatus, now: Date, actorUserId: string) {
    const user = this.users.get(userId);
    if (!user || user.clinicId !== clinicId) return null;
    if (user.status === "ACTIVE" && status !== "ACTIVE" && this.roleIds.get(userId)?.includes("role-owner") && this.activeOwnerCount() <= 1) return { blockedReason: "LAST_ACTIVE_OWNER" } as const;
    user.status = status === "ACTIVE" && !user.passwordHash ? "INVITED" : status;
    if (user.status !== "ACTIVE") await this.revokeAllRefreshSessions(userId, now, user.status);
    await this.audit?.record({clinicId, actorUserId, targetUserId: userId, action: status === "DISABLED" ? "ACCOUNT_DISABLED" : "ACCOUNT_REACTIVATED"});
    return { value: this.summary(user) };
  }

  async setUserRoles(userId: string, clinicId: string, roleIds: string[], actorUserId: string) {
    const target = this.users.get(userId);
    if (!target || target.clinicId !== clinicId) return null;
    if (target.status === "ACTIVE" && this.roleIds.get(userId)?.includes("role-owner") && !roleIds.includes("role-owner") && this.activeOwnerCount() <= 1) return { blockedReason: "LAST_ACTIVE_OWNER" } as const;
    this.roleIds.set(userId, roleIds);
    await this.audit?.record({clinicId, actorUserId, targetUserId: userId, action: "ROLES_CHANGED", metadata: {roleIds}});
    return { value: this.summary(target) };
  }

  async setUserBranches(userId: string, clinicId: string, branchIds: string[], actorUserId: string) {
    const target = this.users.get(userId);
    if (!target || target.clinicId !== clinicId) return null;
    this.branchIds.set(userId, branchIds);
    await this.audit?.record({clinicId, actorUserId, targetUserId: userId, action: "BRANCH_ACCESS_CHANGED", metadata: {branchIds}});
    return { value: this.summary(target) };
  }

  private activeOwnerCount() { return [...this.users.values()].filter((item) => item.status === "ACTIVE" && this.roleIds.get(item.id)?.includes("role-owner")).length; }

  private summary(user: AuthUserRecord): AdminUserSummary {
    const roles = (this.roleIds.get(user.id) ?? []).map((id) => ({ id, code: id === "role-owner" ? "OWNER" : id === "role-confirmation" ? "CONFIRMATION_AGENT" : id === "role-finance-viewer" ? "FINANCE_VIEWER" : "RECEPTION" }));
    const branches = (this.branchIds.get(user.id) ?? []).map((id) => ({ id, name: "الشيخ زايد" }));
    return { id: user.id, username: user.username, email: user.email, name: user.name, status: user.status, mustChangePassword: user.mustChangePassword, temporaryPasswordExpiresAt: user.temporaryPasswordExpiresAt, roles, branches };
  }
}

class FakePasswordHasher implements PasswordHasher {
  async hash(password: string) { return `hashed:${password}`; }
  async compare(password: string, hash: string) { return hash === `hashed:${password}`; }
}

class FakeTokenService implements TokenService {
  private sequence = 0;
  createAccessToken(userId: string, sessionId: string) { return `access:${userId}:${sessionId}`; }
  createRefreshToken(userId: string): CreatedRefreshToken {
    const sessionId = `session-${++this.sequence}`;
    return { sessionId, token: `refresh:${userId}:${sessionId}`, expiresAt: new Date(Date.now() + 60_000) };
  }
  verifyAccessToken(token: string) {
    const [type, userId, sessionId] = token.split(":");
    if (type !== "access" || !userId || !sessionId) throw this.unauthenticated();
    return { userId, sessionId };
  }
  verifyRefreshToken(token: string): RefreshTokenPayload {
    const [type, userId, sessionId] = token.split(":");
    if (type !== "refresh" || !userId || !sessionId) throw this.unauthenticated();
    return { userId, sessionId };
  }
  private unauthenticated() { return new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"); }
}

class FakeOneTimeTokens implements OneTimeTokenService {
  private sequence = 0;
  create() { const value = `opaque-${++this.sequence}`; return { value, hash: this.hash(value) }; }
  hash(value: string) { return `hash:${value}`; }
}

class FakeNotifier implements EmailSender {
  deliveryMode: "MANUAL_ONLY" | "SMTP" = "SMTP";
  invitations: Array<{ email: string; token: string }> = [];
  resets: Array<{ email: string; token: string }> = [];
  invitationFailure?: Error;
  resetFailure?: Error;
  async sendInvitation(input: { email: string; name: string; token: string }) {
    if (this.invitationFailure) throw this.invitationFailure;
    this.invitations.push(input);
  }
  async sendPasswordReset(input: { email: string; name: string; token: string }) {
    if (this.resetFailure) throw this.resetFailure;
    this.resets.push(input);
  }
  async sendPasswordChanged(_input: { email: string; name: string }) {}
}

class FakeAudit implements SecurityAuditWriter {
  events: SecurityAuditEvent[] = [];
  async record(event: SecurityAuditEvent) { this.events.push(event); }
}

class AllowRateLimiter implements RateLimiter {
  async consume() { return { allowed: true, retryAfterSeconds: 0 }; }
}

function user(id: string, username: string, status: UserStatus = "ACTIVE"): AuthUserRecord {
  return {
    id,
    clinicId: "clinic-1",
    username,
    email: `${username}@classdent.local`,
    name: username === "owner" ? "مدير Class Dent" : "سارة محمد",
    initials: username === "owner" ? "م" : "س",
    passwordHash: status === "INVITED" ? null : "hashed:ReceptionDev!2026",
    status,
    failedLoginAttempts: 0,
    mustChangePassword: false,
    temporaryPasswordExpiresAt: null,
  };
}

describe("complete auth lifecycle", () => {
  let repository: MemoryAuthRepository;
  let notifier: FakeNotifier;
  let oneTimeTokens: FakeOneTimeTokens;
  let audit: FakeAudit;
  let authService: AuthService;
  let adminService: AccountAdminService;
  let app: express.Express;

  beforeAll(() => {
    process.env.JWT_ACCESS_SECRET = "test-access-secret-with-at-least-32-characters";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret-with-at-least-32-characters";
  });

  beforeEach(() => {
    repository = new MemoryAuthRepository();
    repository.users.set("user-1", user("user-1", "reception"));
    repository.users.set("owner-1", user("owner-1", "owner"));
    notifier = new FakeNotifier();
    audit = new FakeAudit();
    repository.audit = audit;
    oneTimeTokens = new FakeOneTimeTokens();
    authService = new AuthService(repository, new FakePasswordHasher(), new FakeTokenService(), oneTimeTokens, notifier, audit);
    adminService = new AccountAdminService(repository, oneTimeTokens, notifier, audit);
    app = express();
    app.use(express.json());
    app.use("/api/auth", createAuthRouter({ authService, accountAdminService: adminService, rateLimiter: new AllowRateLimiter() }));
    app.get("/api/business", requireAuth(authService), (_req, res) => res.json({ ok: true }));
    app.use(errorMiddleware);
  });

  async function login(identifier = "reception") {
    return request(app).post("/api/auth/login").send({ identifier, password: "ReceptionDev!2026" });
  }

  it("blocks every business route for a temporary session while allowing minimal auth", async () => {
    Object.assign(repository.users.get("user-1")!, { mustChangePassword: true, temporaryPasswordExpiresAt: new Date(Date.now() + 48 * 3600000).toISOString() });
    const session = await login();
    expect(session.status).toBe(200);
    expect(session.body.data.user.mustChangePassword).toBe(true);
    const header = `Bearer ${session.body.data.accessToken}`;
    await request(app).get("/api/auth/me").set("Authorization", header).expect(200);
    await request(app).get("/api/auth/status").set("Authorization", header).expect(200);
    const denied = await request(app).get("/api/business").set("Authorization", header);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("AUTH_PASSWORD_CHANGE_REQUIRED");
    await request(app).post("/api/auth/logout").set("Authorization", header).expect(204);
  });

  it("fails closed on temporary expiry during login, refresh and restoration", async () => {
    const session = await login();
    Object.assign(repository.users.get("user-1")!, { mustChangePassword: true, temporaryPasswordExpiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await login()).status).toBe(401);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.body.data.accessToken}`).expect(401);
    await request(app).get("/api/auth/status").set("Authorization", `Bearer ${session.body.data.accessToken}`).expect(401);
    await request(app).post("/api/auth/refresh").set("Cookie", session.headers["set-cookie"][0].split(";")[0]).expect(401);
  });

  it("issues an Owner-only one-time credential without sending mail or exposing a retrieval route", async () => {
    repository.users.set("user-1", user("user-1", "reception", "INVITED"));
    const owner = await login("owner");
    const issued = await request(app).post("/api/auth/users/user-1/temporary-credential")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ identityVerified: true, handoffConfirmed: true, reason: "Verified staff handoff" });
    expect(issued.status).toBe(200);
    expect(issued.headers["cache-control"]).toContain("no-store");
    expect(typeof issued.body.data.temporaryPassword).toBe("string");
    expect(issued.body.data.temporaryPassword.length).toBe(24);
    const session = await request(app).post("/api/auth/login").send({ identifier: "reception", password: issued.body.data.temporaryPassword });
    expect(session.status).toBe(200);
    expect(session.body.data.user.mustChangePassword).toBe(true);
    await request(app).get("/api/auth/users/user-1/temporary-credential").set("Authorization", `Bearer ${owner.body.data.accessToken}`).expect(404);
    expect(notifier.invitations).toHaveLength(0);
  });

  it("logs in an active user and returns roles, permissions, branch and an access token", async () => {
    const response = await login();
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ roles: ["RECEPTION"], permissions: ["appointments.view"] });
    expect(response.body.data.accessToken).toContain("access:user-1:");
    expect(response.body.data.refreshToken).toBeUndefined();
    expect(response.headers["set-cookie"][0]).toContain("HttpOnly");
  });

  it("marks the refresh cookie secure and scoped when running behind production HTTPS", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const response = await login();
      expect(response.status).toBe(200);
      const cookie = response.headers["set-cookie"][0];
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Path=/api/auth");
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it("locks an account after repeated bad passwords", async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) expect((await request(app).post("/api/auth/login").send({ identifier: "reception", password: "wrong" })).status).toBe(401);
    const locked = await request(app).post("/api/auth/login").send({ identifier: "reception", password: "wrong" });
    expect(locked.status).toBe(423);
    expect(repository.users.get("user-1")?.status).toBe("LOCKED");
  });

  it("returns the same safe 401 for an unknown login identifier", async () => {
    const response = await request(app).post("/api/auth/login").send({ identifier: "missing@classdent.local", password: "WrongPassword1" });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("AUTH_INVALID_CREDENTIALS");
  });

  it("rejects invited and disabled accounts", async () => {
    repository.users.set("invited-1", user("invited-1", "invited", "INVITED"));
    repository.users.set("disabled-1", user("disabled-1", "disabled", "DISABLED"));
    expect((await login("invited")).status).toBe(401);
    expect((await login("disabled")).status).toBe(403);
  });

  it("requires an active server-side session for /auth/me", async () => {
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
    const session = await login();
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.body.data.accessToken}`)).status).toBe(200);
  });

  it("checks current authorization without touching session activity", async () => {
    const session = await login();
    const accessToken = session.body.data.accessToken;
    const sessionId = accessToken.split(":")[2];
    const lastActiveAt = repository.sessions.get(sessionId)?.lastActiveAt;
    const response = await request(app).get("/api/auth/status").set("Authorization", `Bearer ${accessToken}`);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store, max-age=0");
    expect(response.body.data.roles).toEqual(["RECEPTION"]);
    expect(repository.sessions.get(sessionId)?.lastActiveAt).toBe(lastActiveAt);
  });

  it("rotates refresh credentials and rejects reuse", async () => {
    const session = await login();
    const oldCookie = session.headers["set-cookie"][0].split(";")[0];
    await request(app).post("/api/auth/refresh").set("Cookie", oldCookie).expect(200);
    await request(app).post("/api/auth/refresh").set("Cookie", oldCookie).expect(401);
  });

  it("rejects an invalid refresh credential", async () => {
    await request(app).post("/api/auth/refresh").set("Cookie", "class_dent_refresh=invalid").expect(401);
  });

  it("logout revokes both refresh use and access through its session", async () => {
    const session = await login();
    const cookie = session.headers["set-cookie"][0].split(";")[0];
    const access = session.body.data.accessToken;
    await request(app).post("/api/auth/logout").set("Cookie", cookie).set("Authorization", `Bearer ${access}`).expect(204);
    await request(app).post("/api/auth/refresh").set("Cookie", cookie).expect(401);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${access}`).expect(401);
  });

  it("lets an Owner terminate one employee session without revoking the others", async () => {
    const owner = await login("owner");
    const first = await request(app).post("/api/auth/login").set("User-Agent", "Mozilla Mac Chrome/123").send({ identifier: "reception", password: "ReceptionDev!2026" });
    const second = await login();
    const firstSessionId = first.body.data.accessToken.split(":")[2];
    const listed = await request(app).get("/api/auth/users/user-1/sessions").set("Authorization", `Bearer ${owner.body.data.accessToken}`).expect(200);
    expect(listed.body.data).toHaveLength(2);
    expect(listed.body.data.find((session: { id: string }) => session.id === firstSessionId)).toMatchObject({ device: "Mac", browser: "Chrome" });
    await request(app).delete(`/api/auth/users/user-1/sessions/${firstSessionId}`).set("Authorization", `Bearer ${owner.body.data.accessToken}`).expect(204);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${first.body.data.accessToken}`).expect(401);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${second.body.data.accessToken}`).expect(200);
    expect(audit.events.at(-1)?.action).toBe("SESSION_TERMINATED");
  });

  it("applies account-specific password blocklisting to invitation and reset", async () => {
    const invited = user("invited-context", "longsyntheticidentity", "INVITED");
    repository.users.set(invited.id, invited);
    const invitationToken = oneTimeTokens.create().value;
    repository.invitations.set(oneTimeTokens.hash(invitationToken), { userId: invited.id, tokenHash: oneTimeTokens.hash(invitationToken), expiresAt: new Date(Date.now() + 60000), usedAt: null });
    const accepted = await request(app).post("/api/auth/invitations/accept").send({ token: invitationToken, password: "longsyntheticidentity2026!" });
    expect(accepted.status).toBe(400);
    expect(accepted.body.error.code).toBe("AUTH_PASSWORD_BLOCKED");
    repository.users.get("user-1")!.username = "longsyntheticidentity";
    await request(app).post("/api/auth/forgot-password").send({ email: "reception@classdent.local" }).expect(202);
    const reset = await request(app).post("/api/auth/reset-password").send({ token: notifier.resets[0].token, password: "longsyntheticidentity2026!" });
    expect(reset.status).toBe(400);
    expect(reset.body.error.code).toBe("AUTH_PASSWORD_BLOCKED");
  });

  it("accepts an invitation once", async () => {
    const invited = user("invited-1", "invited", "INVITED");
    repository.users.set(invited.id, invited);
    const invitationToken = oneTimeTokens.create().value;
    repository.invitations.set(oneTimeTokens.hash(invitationToken), {
      userId: invited.id,
      tokenHash: oneTimeTokens.hash(invitationToken),
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });
    await request(app).post("/api/auth/invitations/accept").send({ token: invitationToken, password: "NewSecure1Passphrase" }).expect(204);
    await request(app).post("/api/auth/invitations/accept").send({ token: invitationToken, password: "NewSecure1Passphrase" }).expect(400);
    expect(repository.users.get(invited.id)?.status).toBe("ACTIVE");
  });

  it("lets an Owner correct an invited identity and replaces every old one-time token", async () => {
    const invited = user("invited-1", "mistyped", "INVITED");
    invited.email = "mistyped@classdent.local";
    repository.users.set(invited.id, invited);
    repository.roleIds.set(invited.id, ["role-reception"]);
    repository.branchIds.set(invited.id, ["branch-1"]);
    repository.invitations.set("hash:old-invitation", {
      userId: invited.id,
      tokenHash: "hash:old-invitation",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });
    repository.resets.set("hash:old-reset", {
      userId: invited.id,
      tokenHash: "hash:old-reset",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });
    const owner = await login("owner");

    const response = await request(app)
      .patch(`/api/auth/users/${invited.id}/invited-identity`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ username: "  Corrected.User  ", email: "  Corrected.User@Example.Invalid  " });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      id: invited.id,
      username: "corrected.user",
      email: "corrected.user@example.invalid",
      status: "INVITED",
    });
    expect(repository.invitations.get("hash:old-invitation")?.usedAt).toBeInstanceOf(Date);
    expect(repository.resets.get("hash:old-reset")?.usedAt).toBeInstanceOf(Date);
    expect(notifier.invitations).toHaveLength(0);
    expect(repository.invitations.size).toBe(1);
    expect(JSON.stringify(audit.events)).not.toContain("corrected.user@example.invalid");
    expect(JSON.stringify(audit.events)).not.toContain("opaque-");
  });

  it("conceals a cross-branch invited employee and performs no identity, token, audit, or SMTP side effect", async () => {
    const invited = user("invited-branch-b", "branch-b-invited", "INVITED");
    invited.email = "branch-b-invited@example.invalid";
    repository.users.set(invited.id, invited);
    repository.roleIds.set(invited.id, ["role-reception"]);
    repository.branchIds.set(invited.id, ["branch-2"]);
    repository.employeeBranchIds.set(invited.id, ["branch-2"]);
    repository.invitations.set("hash:branch-b-old-invitation", {
      userId: invited.id,
      tokenHash: "hash:branch-b-old-invitation",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });
    repository.resets.set("hash:branch-b-old-reset", {
      userId: invited.id,
      tokenHash: "hash:branch-b-old-reset",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });
    const owner = await login("owner");
    const invitationCount = repository.invitations.size;
    const resetCount = repository.resets.size;
    const auditCount = audit.events.length;
    const deliveryCount = notifier.invitations.length;

    await request(app)
      .patch(`/api/auth/users/${invited.id}/invited-identity`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ username: "unauthorized-change", email: "unauthorized-change@example.invalid" })
      .expect(404)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_USER_NOT_FOUND"));

    expect(repository.users.get(invited.id)).toMatchObject({
      username: "branch-b-invited",
      email: "branch-b-invited@example.invalid",
    });
    expect(repository.invitations.size).toBe(invitationCount);
    expect(repository.resets.size).toBe(resetCount);
    expect(repository.invitations.get("hash:branch-b-old-invitation")?.usedAt).toBeNull();
    expect(repository.resets.get("hash:branch-b-old-reset")?.usedAt).toBeNull();
    expect(notifier.invitations).toHaveLength(deliveryCount);
    expect(audit.events).toHaveLength(auditCount);
  });

  it("requires authority over every user and employee branch before correcting an invited identity", async () => {
    const invited = user("invited-multi-branch", "multi-branch-invited", "INVITED");
    repository.users.set(invited.id, invited);
    repository.roleIds.set(invited.id, ["role-reception"]);
    repository.branchIds.set(invited.id, ["branch-1", "branch-2"]);
    repository.employeeBranchIds.set(invited.id, ["branch-1", "branch-2"]);
    const owner = await login("owner");

    await request(app)
      .patch(`/api/auth/users/${invited.id}/invited-identity`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ email: "multi-branch-corrected@example.invalid" })
      .expect(404);

    repository.branchIds.set("owner-1", ["branch-1", "branch-2"]);
    await request(app)
      .patch(`/api/auth/users/${invited.id}/invited-identity`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ email: "multi-branch-corrected@example.invalid" })
      .expect(200);
    expect(repository.users.get(invited.id)?.email).toBe("multi-branch-corrected@example.invalid");
  });

  it("rejects invited identity correction for active accounts and non-admin callers", async () => {
    const owner = await login("owner");
    const reception = await login();

    await request(app)
      .patch("/api/auth/users/user-1/invited-identity")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ username: "replacement", email: "replacement@example.invalid" })
      .expect(409)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_IDENTITY_CORRECTION_NOT_AVAILABLE"));

    repository.users.set("invited-2", user("invited-2", "invited-two", "INVITED"));
    await request(app)
      .patch("/api/auth/users/invited-2/invited-identity")
      .set("Authorization", `Bearer ${reception.body.data.accessToken}`)
      .send({ username: "replacement", email: "replacement@example.invalid" })
      .expect(403);
  });

  it("saves identity without dispatching mail even when SMTP is unavailable", async () => {
    const invited = user("invited-correction-failure", "mistyped-again", "INVITED");
    repository.users.set(invited.id, invited);
    repository.roleIds.set(invited.id, ["role-reception"]);
    repository.branchIds.set(invited.id, ["branch-1"]);
    notifier.invitationFailure = new EmailDeliveryError("AUTHENTICATION", false);
    const owner = await login("owner");

    await request(app)
      .patch(`/api/auth/users/${invited.id}/invited-identity`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ email: "corrected-failure@example.invalid" })
      .expect(200);

    expect(repository.users.get(invited.id)?.email).toBe("corrected-failure@example.invalid");
    expect(notifier.invitations).toHaveLength(0);
    expect(repository.invitations.size).toBe(0);
    expect(JSON.stringify(audit.events)).not.toContain("corrected-failure@example.invalid");
  });

  it("does not expose the legacy account-only provisioning route", async () => {
    const owner = await login("owner");
    await request(app).post("/api/auth/users")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ username: "orphan", email: "orphan@classdent.local" })
      .expect(404);
  });

  it("uses identical forgot-password responses and never sends for an unknown email", async () => {
    const known = await request(app).post("/api/auth/forgot-password").send({ email: "reception@classdent.local" });
    const unknown = await request(app).post("/api/auth/forgot-password").send({ email: "missing@classdent.local" });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    expect(notifier.resets).toHaveLength(1);
  });

  it("keeps MANUAL_ONLY recovery generic and rejects email actions before token or audit mutation", async () => {
    notifier.deliveryMode = "MANUAL_ONLY";
    const invited = user("manual-only-invited", "manual-only-invited", "INVITED");
    repository.users.set(invited.id, invited);
    const owner = await login("owner");
    const resetCount = repository.resets.size;
    const invitationCount = repository.invitations.size;
    const auditCount = audit.events.length;

    await request(app).post("/api/auth/forgot-password")
      .send({ email: "reception@classdent.local" })
      .expect(202);
    await request(app).post(`/api/auth/users/${invited.id}/invitation`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .expect(409)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_EMAIL_DELIVERY_DISABLED"));
    await request(app).post("/api/auth/users/user-1/password-reset")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .expect(409)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_EMAIL_DELIVERY_DISABLED"));

    expect(repository.resets.size).toBe(resetCount);
    expect(repository.invitations.size).toBe(invitationCount);
    expect(audit.events).toHaveLength(auditCount);
    expect(notifier.resets).toHaveLength(0);
    expect(notifier.invitations).toHaveLength(0);
    expect(await adminService.getReferenceData(await authService.authenticateAccessToken(owner.body.data.accessToken)))
      .toMatchObject({ emailDeliveryMode: "MANUAL_ONLY" });
  });

  it("keeps forgot-password anti-enumeration while recording a bounded delivery failure", async () => {
    notifier.resetFailure = new EmailDeliveryError("CONNECTION", true);

    const response = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "reception@classdent.local" });

    expect(response.status).toBe(202);
    expect(audit.events.at(-1)).toMatchObject({
      actorUserId: null,
      targetUserId: "user-1",
      action: "PASSWORD_RESET_DELIVERY_FAILED",
      metadata: {
        deliveryPurpose: "PASSWORD_RESET",
        deliveryAttempt: "SELF_SERVICE",
        failureClass: "CONNECTION",
        retryable: true,
      },
    });
    expect(JSON.stringify(audit.events)).not.toContain("reception@classdent.local");
  });

  it("audits resend failure and success without provider diagnostics or invitation secrets", async () => {
    const invited = user("invited-resend", "invited-resend", "INVITED");
    repository.users.set(invited.id, invited);
    const owner = await login("owner");
    notifier.invitationFailure = new EmailDeliveryError("TIMEOUT", true);

    await request(app)
      .post(`/api/auth/users/${invited.id}/invitation`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .expect(503);

    expect(audit.events.at(-1)).toMatchObject({
      actorUserId: "owner-1",
      targetUserId: invited.id,
      action: "INVITATION_DELIVERY_FAILED",
      metadata: {
        deliveryPurpose: "INVITATION",
        deliveryAttempt: "RESEND",
        failureClass: "TIMEOUT",
        retryable: true,
      },
    });
    expect(JSON.stringify(audit.events)).not.toContain("invited-resend@classdent.local");
    expect(JSON.stringify(audit.events)).not.toContain("opaque-");

    notifier.invitationFailure = undefined;
    await request(app)
      .post(`/api/auth/users/${invited.id}/invitation`)
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .expect(204);
    expect(audit.events.at(-1)).toMatchObject({
      action: "INVITATION_RESENT",
      metadata: { deliveryPurpose: "INVITATION", deliveryAttempt: "RESEND" },
    });
  });

  it("uses reset tokens once and revokes existing sessions", async () => {
    const session = await login();
    await request(app).post("/api/auth/forgot-password").send({ email: "reception@classdent.local" }).expect(202);
    const token = notifier.resets[0].token;
    await request(app).post("/api/auth/reset-password").send({ token, password: "ResetSecure1Pass" }).expect(204);
    await request(app).post("/api/auth/reset-password").send({ token, password: "ResetSecure1Pass" }).expect(400);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.body.data.accessToken}`).expect(401);
  });

  it("rejects an expired password reset token", async () => {
    await request(app).post("/api/auth/forgot-password").send({ email: "reception@classdent.local" }).expect(202);
    const token = notifier.resets[0].token;
    repository.resets.get(oneTimeTokens.hash(token))!.expiresAt = new Date(Date.now() - 1);
    await request(app).post("/api/auth/reset-password").send({ token, password: "ResetSecure1Pass" }).expect(400);
  });

  it("changes only the authenticated user's password and rejects target identity fields", async () => {
    const session = await login();
    const ownerHash = repository.users.get("owner-1")?.passwordHash;
    await request(app).post("/api/auth/change-password")
      .set("Authorization", `Bearer ${session.body.data.accessToken}`)
      .send({ currentPassword: "wrong", newPassword: "ChangedSecure1Passphrase" })
      .expect(401);
    await request(app).post("/api/auth/change-password")
      .set("Authorization", `Bearer ${session.body.data.accessToken}`)
      .send({
        currentPassword: "ReceptionDev!2026",
        newPassword: "ChangedSecure1Passphrase",
        userId: "owner-1",
        email: "owner@classdent.local",
        username: "owner",
      })
      .expect(400);
    expect(repository.users.get("user-1")?.passwordHash).toBe("hashed:ReceptionDev!2026");
    expect(repository.users.get("owner-1")?.passwordHash).toBe(ownerHash);

    await request(app).post("/api/auth/change-password")
      .set("Authorization", `Bearer ${session.body.data.accessToken}`)
      .send({ currentPassword: "ReceptionDev!2026", newPassword: "ChangedSecure1Passphrase" })
      .expect(204);
    expect(repository.users.get("user-1")?.passwordHash).toBe("hashed:ChangedSecure1Passphrase");
    expect(repository.users.get("owner-1")?.passwordHash).toBe(ownerHash);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.body.data.accessToken}`).expect(401);
  });

  it("allows only a permitted admin to request an employee reset and never accepts a replacement password", async () => {
    const owner = await login("owner");
    const reception = await login();
    const originalHash = repository.users.get("user-1")?.passwordHash;

    await request(app).post("/api/auth/users/owner-1/password-reset")
      .set("Authorization", `Bearer ${reception.body.data.accessToken}`)
      .send({ password: "AttackerChosen1" })
      .expect(403);

    await request(app).post("/api/auth/users/user-1/password-reset")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ password: "AdminChosen1", newPassword: "AdminChosen2" })
      .expect(400);

    await request(app).post("/api/auth/users/user-1/password-reset")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .expect(204);

    expect(repository.users.get("user-1")?.passwordHash).toBe(originalHash);
    expect(notifier.resets).toHaveLength(1);
  });

  it("records a bounded administrator password-reset delivery failure", async () => {
    const owner = await login("owner");
    notifier.resetFailure = new EmailDeliveryError("TLS", false);

    await request(app)
      .post("/api/auth/users/user-1/password-reset")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .expect(503)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_RESET_DELIVERY_FAILED"));

    expect(audit.events.at(-1)).toMatchObject({
      actorUserId: "owner-1",
      targetUserId: "user-1",
      action: "PASSWORD_RESET_DELIVERY_FAILED",
      metadata: {
        deliveryPurpose: "PASSWORD_RESET",
        deliveryAttempt: "ADMIN",
        failureClass: "TLS",
        retryable: false,
      },
    });
  });

  it("disables an account, revokes sessions, and allows administrative reactivation", async () => {
    const owner = await login("owner");
    const reception = await login();
    const disabled = await request(app).patch("/api/auth/users/user-1/status")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ enabled: false });
    expect(disabled.body.data.status).toBe("DISABLED");
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${reception.body.data.accessToken}`).expect(401);
    const reactivated = await request(app).patch("/api/auth/users/user-1/status")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ enabled: true });
    expect(reactivated.body.data.status).toBe("ACTIVE");
  });

  it("keeps two Owners equal and protects the final active Owner", async () => {
    repository.users.set("owner-2", user("owner-2", "secondowner"));
    repository.roleIds.set("owner-2", ["role-owner"]);
    repository.branchIds.set("owner-2", ["branch-1"]);
    const firstOwner = await login("owner");
    const secondOwner = await login("secondowner");
    expect(firstOwner.body.data.roles).toEqual(["OWNER"]);
    expect(secondOwner.body.data.roles).toEqual(["OWNER"]);
    expect(secondOwner.body.data.permissions).toEqual(firstOwner.body.data.permissions);
    expect(secondOwner.body.data.accessToken).not.toBe(firstOwner.body.data.accessToken);

    await request(app).patch("/api/auth/users/owner-1/status")
      .set("Authorization", `Bearer ${secondOwner.body.data.accessToken}`)
      .send({ enabled: false })
      .expect(200);
    await request(app).put("/api/auth/users/owner-2/roles")
      .set("Authorization", `Bearer ${secondOwner.body.data.accessToken}`)
      .send({ roleIds: ["role-reception"] })
      .expect(409);
    expect(repository.users.get("owner-1")?.status).toBe("DISABLED");
    expect(repository.roleIds.get("owner-2")).toContain("role-owner");
    expect(audit.events.find((event) => event.action === "ACCOUNT_DISABLED")).toMatchObject({ actorUserId: "owner-2", targetUserId: "owner-1" });
  });

  it("allows authorized role and branch changes and records secret-free audit events", async () => {
    const owner = await login("owner");
    await request(app).put("/api/auth/users/user-1/roles")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ roleIds: ["role-reception"] })
      .expect(200);
    await request(app).put("/api/auth/users/user-1/branches")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ branchIds: ["branch-1"] })
      .expect(200);
    expect(audit.events.map((event) => event.action)).toEqual(expect.arrayContaining(["ROLES_CHANGED", "BRANCH_ACCESS_CHANGED"]));
    expect(JSON.stringify(audit.events)).not.toContain("opaque-");
  });

  it("rejects FINANCE_VIEWER mixed with an operational or Owner role", async () => {
    const owner = await login("owner");
    await request(app).put("/api/auth/users/user-1/roles")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ roleIds: ["role-finance-viewer", "role-reception"] })
      .expect(409)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_FINANCE_VIEWER_ROLE_EXCLUSIVE"));
    await request(app).put("/api/auth/users/user-1/roles")
      .set("Authorization", `Bearer ${owner.body.data.accessToken}`)
      .send({ roleIds: ["role-finance-viewer", "role-owner"] })
      .expect(409);
    expect(repository.roleIds.get("user-1")).toEqual(["role-reception"]);
  });

  it("fails closed when persisted FINANCE_VIEWER roles are already mixed", async () => {
    repository.roleIds.set("user-1", ["role-finance-viewer", "role-reception"]);
    await request(app).post("/api/auth/login")
      .send({ identifier: "reception", password: "ReceptionDev!2026" })
      .expect(403)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_FINANCE_VIEWER_ROLE_EXCLUSIVE"));
  });

  it("fails closed when the persisted FINANCE_VIEWER template contains another permission", async () => {
    repository.roleIds.set("user-1", ["role-finance-viewer"]);
    repository.permissionOverrides.set("user-1", ["finance.viewer.read", "reports.view"]);
    await request(app).post("/api/auth/login")
      .send({ identifier: "reception", password: "ReceptionDev!2026" })
      .expect(403)
      .expect(({ body }) => expect(body.error.code).toBe("AUTH_FINANCE_VIEWER_PERMISSION_SCOPE_INVALID"));
  });

  it("returns 429 with Retry-After when a sensitive operation is rate limited", async () => {
    const denied: RateLimiter = { consume: async () => ({ allowed: false, retryAfterSeconds: 60 }) };
    const limitedApp = express();
    limitedApp.use(express.json());
    limitedApp.use("/api/auth", createAuthRouter({ authService, accountAdminService: adminService, rateLimiter: denied }));
    limitedApp.use(errorMiddleware);
    const response = await request(limitedApp).post("/api/auth/login").send({ identifier: "reception", password: "wrong" });
    expect(response.status).toBe(429);
    expect(response.headers["retry-after"]).toBe("60");
  });

  it("rate-limits and attributes sessions by the closest real client IP instead of a spoofed forwarding value", async () => {
    const consumed: Array<Parameters<RateLimiter["consume"]>[0]> = [];
    const attempts = new Map<string, number>();
    const perClientLimiter: RateLimiter = {
      async consume(input) {
        consumed.push(input);
        const count = attempts.get(input.key) ?? 0;
        attempts.set(input.key, count + 1);
        return count === 0 ? { allowed: true, retryAfterSeconds: 0 } : { allowed: false, retryAfterSeconds: 60 };
      },
    };
    const publicApp = express();
    configureTrustedProxy(publicApp, { TRUST_PROXY: "true" });
    publicApp.use(express.json());
    publicApp.use(createClinicAccessMiddleware({
      CLASS_DENT_ENVIRONMENT: "production",
      CLINIC_NETWORK_ACCESS_MODE: "PUBLIC_AUTHENTICATED",
    }));
    publicApp.use("/api/auth", createAuthRouter({ authService, accountAdminService: adminService, rateLimiter: perClientLimiter }));
    publicApp.use(errorMiddleware);

    await request(publicApp).post("/api/auth/login")
      .set("X-Forwarded-For", "192.0.2.10, 198.51.100.10")
      .send({ identifier: "reception", password: "ReceptionDev!2026" })
      .expect(200);
    await request(publicApp).post("/api/auth/login")
      .set("X-Forwarded-For", "2001:db8::20")
      .send({ identifier: "reception", password: "ReceptionDev!2026" })
      .expect(200);
    await request(publicApp).post("/api/auth/login")
      .set("X-Forwarded-For", "192.0.2.99, 198.51.100.10")
      .send({ identifier: "reception", password: "ReceptionDev!2026" })
      .expect(429)
      .expect("Retry-After", "60");

    expect(consumed.filter((item) => item.action === "LOGIN").map((item) => item.key)).toEqual([
      "198.51.100.10:reception",
      "2001:db8::20:reception",
      "198.51.100.10:reception",
    ]);
    expect([...repository.sessions.values()].map((session) => session.ipAddress)).toEqual([
      "198.51.100.10",
      "2001:db8::20",
    ]);
  });
});

describe("security infrastructure", () => {
  it("hashes passwords with bcrypt", async () => {
    const hasher = new BcryptPasswordHasher(4);
    const hash = await hasher.hash("example-password");
    expect(hash).not.toBe("example-password");
    expect(await hasher.compare("example-password", hash)).toBe(true);
  });

  it("binds access JWTs to a session and refresh JWTs to a jti", () => {
    const tokens = new JwtTokenService();
    const access = tokens.createAccessToken("user-1", "session-1");
    const refresh = tokens.createRefreshToken("user-1");
    expect(tokens.verifyAccessToken(access)).toEqual({ userId: "user-1", sessionId: "session-1" });
    expect(tokens.verifyRefreshToken(refresh.token)).toEqual({ userId: "user-1", sessionId: refresh.sessionId });
  });

  it("creates high-entropy opaque tokens and stores only deterministic hashes", () => {
    const tokens = new CryptoOneTimeTokenService();
    const first = tokens.create();
    const second = tokens.create();
    expect(first.value).not.toBe(second.value);
    expect(first.value.length).toBeGreaterThanOrEqual(40);
    expect(first.hash).toHaveLength(64);
    expect(tokens.hash(first.value)).toBe(first.hash);
    expect(first.hash).not.toContain(first.value);
  });
});
