import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { requireAuth } from "../../shared/middleware/auth.middleware";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { AuthService } from "./application/auth.service";
import { AccountAdminService } from "./application/account-admin.service";
import { createAuthRouter } from "./auth.routes";
import { BcryptPasswordHasher } from "./infrastructure/bcrypt-password-hasher";
import { CryptoOneTimeTokenService } from "./infrastructure/crypto-one-time-token.service";
import { JwtTokenService } from "./infrastructure/jwt-token.service";
import { KnexAuthRepository } from "./infrastructure/knex-auth.repository";
import { PostgresSecurityAuditWriter } from "./infrastructure/postgres-security-audit-writer";
import { EmployeeService } from "../employees/application/employee.service";
import { KnexEmployeeRepository } from "../employees/infrastructure/knex-employee.repository";
import { KnexEmployeeUnitOfWork } from "../employees/infrastructure/knex-employee-unit-of-work";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("temporary staff credentials PostgreSQL", () => {
  const clinicId = randomUUID();
  const branchId = randomUUID();
  const ownerId = randomUUID();
  const staffId = randomUUID();
  const ownerRoleId = randomUUID();
  const staffRoleId = randomUUID();
  const hasher = new BcryptPasswordHasher();
  const tokens = new CryptoOneTimeTokenService();
  const repository = new KnexAuthRepository();
  const audit = new PostgresSecurityAuditWriter();
  const mail: string[] = [];
  const email = { deliveryMode: "MANUAL_ONLY" as const, async sendInvitation() { mail.push("invitation"); }, async sendPasswordReset() { mail.push("reset"); }, async sendPasswordChanged() { mail.push("changed"); } };
  const auth = new AuthService(repository, hasher, new JwtTokenService(), tokens, email, audit);
  const admin = new AccountAdminService(repository, tokens, email, audit);
  const app = express();
  app.use(express.json());
  app.use("/api/auth", createAuthRouter({ authService: auth, accountAdminService: admin, rateLimiter: { async consume() { return { allowed: true, retryAfterSeconds: 0 }; } } }));
  app.get("/api/business", requireAuth(auth), (_req, res) => res.json({ ok: true }));
  app.use(errorMiddleware);
  const ownerPassword = "separate orchard violets across dawn";
  const finalPassword = "  quiet clouds float beyond mountains  ";
  let ownerAccess: string;

  beforeAll(async () => {
    await db("clinics").insert({ id: clinicId, name: "Synthetic Onboarding Clinic", code: `ONBOARD_${clinicId.slice(0, 8)}` });
    await db("branches").insert({ id: branchId, clinic_id: clinicId, code: "MAIN", name: "Synthetic Main" });
    await db("roles").insert([{ id: ownerRoleId, clinic_id: clinicId, code: "OWNER", name: "Owner" }, { id: staffRoleId, clinic_id: clinicId, code: "RECEPTION", name: "Reception" }]);
    const permissions = await db("permissions").whereIn("code", ["users.manage", "employees.create"]);
    await db("role_permissions").insert(permissions.map((permission) => ({ clinic_id: clinicId, role_id: ownerRoleId, permission_id: permission.id })));
    await db("users").insert([
      { id: ownerId, clinic_id: clinicId, username: `onboarding.owner.${ownerId}`, email: `${ownerId}@example.invalid`, display_name: "Synthetic Owner", status: "ACTIVE", password_hash: await hasher.hash(ownerPassword) },
      { id: staffId, clinic_id: clinicId, username: `onboarding.staff.${staffId}`, email: `${staffId}@example.invalid`, display_name: "Synthetic Staff", status: "INVITED" },
    ]);
    for (const [id, roleId] of [[ownerId, ownerRoleId], [staffId, staffRoleId]]) {
      await db("user_roles").insert({ clinic_id: clinicId, user_id: id, role_id: roleId });
      await db("user_branches").insert({ clinic_id: clinicId, user_id: id, branch_id: branchId });
      const [employee] = await db("employees").insert({ clinic_id: clinicId, user_id: id, full_name: "Synthetic Staff", created_by: ownerId, updated_by: ownerId }).returning("id");
      await db("employee_branches").insert({ clinic_id: clinicId, employee_id: employee.id, branch_id: branchId });
    }
  });
  beforeEach(async () => {
    await db("users").where({ id: staffId }).update({ status: "INVITED", password_hash: null, must_change_password: false, temporary_password_expires_at: null, failed_login_attempts: 0 });
    await db("employees").where({ user_id: staffId }).update({ employment_status: "ACTIVE" });
    await db("user_roles").where({ user_id: staffId }).update({ role_id: staffRoleId });
    await db("auth_sessions").where({ user_id: staffId }).delete();
    await db("auth_invitations").where({ user_id: staffId }).delete();
    await db("password_reset_tokens").where({ user_id: staffId }).delete();
    await db("security_audit_events").where({ clinic_id: clinicId }).delete();
    const session = await auth.login(`${ownerId}@example.invalid`, ownerPassword, { userAgent: null, ipAddress: null });
    ownerAccess = session.accessToken;
    mail.length = 0;
  });
  afterAll(async () => {
    const userIds = await db("users").where({ clinic_id: clinicId }).pluck("id");
    for (const table of ["auth_sessions", "auth_invitations", "password_reset_tokens"]) await db(table).whereIn("user_id", userIds).delete();
    await db("security_audit_events").where({ clinic_id: clinicId }).delete();
    await db("employee_branches").where({ clinic_id: clinicId }).delete();
    await db("employees").where({ clinic_id: clinicId }).delete();
    await db("user_branches").where({ clinic_id: clinicId }).delete();
    await db("user_roles").where({ clinic_id: clinicId }).delete();
    await db("role_permissions").where({ clinic_id: clinicId }).delete();
    await db("audit_logs").where({ clinic_id: clinicId }).delete();
    await db("users").where({ clinic_id: clinicId }).delete();
    await db("roles").where({ clinic_id: clinicId }).delete();
    await db("branches").where({ clinic_id: clinicId }).delete();
    await db("clinics").where({ id: clinicId }).delete();
    await db.destroy();
  });
  async function issue() {
    const result = await request(app).post(`/api/auth/users/${staffId}/temporary-credential`).set("Authorization", `Bearer ${ownerAccess}`).send({ identityVerified: true, handoffConfirmed: true, reason: "Verified protected staff handoff" });
    expect(result.status).toBe(200);
    expect(result.headers["cache-control"]).toContain("no-store");
    return result.body.data as { temporaryPassword: string; expiresAt: string };
  }
  async function login(password: string) { return request(app).post("/api/auth/login").send({ identifier: `${staffId}@example.invalid`, password }); }

  it("creates manual pending employee without an invitation or email", async () => {
    const employeeService = new EmployeeService(new KnexEmployeeRepository(db), new KnexEmployeeUnitOfWork(), tokens, email, audit);
    const actor = await auth.authenticateAccessToken(ownerAccess);
    const created = await employeeService.createWithAccount(actor, { fullName: "Synthetic Manual Staff", username: `manual.${randomUUID()}`, email: "", roleIds: [staffRoleId], accessBranchIds: [branchId], workBranchIds: [branchId], onboardingMethod: "TEMPORARY_PASSWORD" });
    expect(created.account.status).toBe("INVITED");
    expect(created.account.email).toBe("");
    expect((await db("users").where({ id: created.account.id }).first()).email).toBeNull();
    expect(await db("auth_invitations").where({ user_id: created.account.id }).first()).toBeUndefined();
    expect(mail).toEqual([]);
  });

  it("issues 24 characters, audits attribution, and exposes only safe onboarding status", async () => {
    const issued = await issue();
    expect(issued.temporaryPassword.length).toBe(24);
    expect(Date.parse(issued.expiresAt) - Date.now()).toBeGreaterThan(47 * 3600000);
    const row = await db("users").where({ id: staffId }).first();
    expect(row.must_change_password).toBe(true);
    expect(await hasher.compare(issued.temporaryPassword, row.password_hash)).toBe(true);
    const event = await db("security_audit_events").where({ target_user_id: staffId, action: "TEMPORARY_CREDENTIAL_ISSUED" }).first();
    expect(event.actor_user_id).toBe(ownerId);
    expect(JSON.stringify(event).includes(issued.temporaryPassword)).toBe(false);
    const list = await request(app).get("/api/auth/users").set("Authorization", `Bearer ${ownerAccess}`).expect(200);
    expect(list.body.data.find((item: { id: string }) => item.id === staffId).mustChangePassword).toBe(true);
    expect(JSON.stringify(list.body).includes(issued.temporaryPassword)).toBe(false);
    expect(mail).toEqual([]);
  });

  it("permits only minimal auth before change, preserves spaces and invalidates every old session", async () => {
    const issued = await issue();
    const first = await login(issued.temporaryPassword);
    const second = await login(issued.temporaryPassword);
    expect(first.status).toBe(200);
    const access = first.body.data.accessToken;
    const denied = await request(app).get("/api/business").set("Authorization", `Bearer ${access}`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("AUTH_PASSWORD_CHANGE_REQUIRED");
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${access}`).expect(200);
    await request(app).post("/api/auth/change-password").set("Authorization", `Bearer ${access}`).send({ currentPassword: "incorrect", newPassword: finalPassword }).expect(401);
    await request(app).post("/api/auth/change-password").set("Authorization", `Bearer ${access}`).send({ currentPassword: issued.temporaryPassword, newPassword: issued.temporaryPassword }).expect(400);
    await request(app).post("/api/auth/change-password").set("Authorization", `Bearer ${access}`).send({ currentPassword: issued.temporaryPassword, newPassword: finalPassword }).expect(204);
    for (const session of [first, second]) {
      await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.body.data.accessToken}`).expect(401);
      await request(app).post("/api/auth/refresh").set("Cookie", session.headers["set-cookie"][0].split(";")[0]).expect(401);
    }
    expect((await login(issued.temporaryPassword)).status).toBe(401);
    const final = await login(finalPassword);
    expect(final.status).toBe(200);
    expect(final.body.data.user.mustChangePassword).toBe(false);
    await request(app).get("/api/business").set("Authorization", `Bearer ${final.body.data.accessToken}`).expect(200);
    expect((await db("security_audit_events").where({ target_user_id: staffId, action: "PASSWORD_CHANGED" }).first()).metadata.completedOnboarding).toBe(true);
  });

  it("rejects expired credentials on login, refresh, status and change", async () => {
    const issued = await issue();
    const session = await login(issued.temporaryPassword);
    await db("users").where({ id: staffId }).update({ temporary_password_expires_at: new Date(Date.now() - 1000) });
    expect((await login(issued.temporaryPassword)).status).toBe(401);
    for (const endpoint of ["me", "status"]) await request(app).get(`/api/auth/${endpoint}`).set("Authorization", `Bearer ${session.body.data.accessToken}`).expect(401);
    await request(app).post("/api/auth/refresh").set("Cookie", session.headers["set-cookie"][0].split(";")[0]).expect(401);
    await request(app).post("/api/auth/change-password").set("Authorization", `Bearer ${session.body.data.accessToken}`).send({ currentPassword: issued.temporaryPassword, newPassword: finalPassword }).expect(401);
  });

  it("reissue consumes invitations/resets, invalidates old sessions and prevents stale password writes", async () => {
    const issued = await issue();
    const session = await login(issued.temporaryPassword);
    const old = await repository.findUserById(staffId);
    const invitation = tokens.create(); const reset = tokens.create();
    await db("auth_invitations").insert({ user_id: staffId, created_by_user_id: ownerId, token_hash: invitation.hash, expires_at: new Date(Date.now() + 60000) });
    await db("password_reset_tokens").insert({ user_id: staffId, token_hash: reset.hash, expires_at: new Date(Date.now() + 60000) });
    const next = await issue();
    expect(next.temporaryPassword === issued.temporaryPassword).toBe(false);
    expect((await login(issued.temporaryPassword)).status).toBe(401);
    expect((await login(next.temporaryPassword)).status).toBe(200);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.body.data.accessToken}`).expect(401);
    expect(await repository.changeOwnPassword(staffId, await hasher.hash(finalPassword), new Date(), old!.passwordHash!)).toBe(false);
    expect(await repository.acceptInvitation(invitation.hash, await hasher.hash(finalPassword), new Date())).toBeNull();
    expect(await repository.completePasswordReset(reset.hash, await hasher.hash(finalPassword), new Date())).toBeNull();
  });

  it("rejects unauthorized, unverified, disabled and inactive issuance without side effects", async () => {
    const url = `/api/auth/users/${staffId}/temporary-credential`;
    await request(app).post(url).send({ identityVerified: true, handoffConfirmed: true, reason: "Verified handoff" }).expect(401);
    await request(app).post(url).set("Authorization", `Bearer ${ownerAccess}`).send({ identityVerified: false, handoffConfirmed: true, reason: "Verified handoff" }).expect(400);
    await db("users").where({ id: staffId }).update({ status: "DISABLED" });
    await request(app).post(url).set("Authorization", `Bearer ${ownerAccess}`).send({ identityVerified: true, handoffConfirmed: true, reason: "Verified handoff" }).expect(409);
    await db("users").where({ id: staffId }).update({ status: "INVITED" });
    await db("employees").where({ user_id: staffId }).update({ employment_status: "INACTIVE" });
    await request(app).post(url).set("Authorization", `Bearer ${ownerAccess}`).send({ identityVerified: true, handoffConfirmed: true, reason: "Verified handoff" }).expect(409);
    expect(await db("security_audit_events").where({ target_user_id: staffId, action: "TEMPORARY_CREDENTIAL_ISSUED" }).first()).toBeUndefined();
  });

  it("uses audited manual reissue to recover a completed internal account while SMTP mode stays email-only", async () => {
    await db("users").where({ id: staffId }).update({ status: "ACTIVE", password_hash: await hasher.hash(finalPassword) });
    const established = await login(finalPassword);
    expect(established.status).toBe(200);
    const actor = await auth.authenticateAccessToken(ownerAccess);
    const smtpAuth = new AuthService(repository, hasher, new JwtTokenService(), tokens, { ...email, deliveryMode: "SMTP" as const }, audit);
    await expect(smtpAuth.issueTemporaryCredential(actor, staffId, { identityVerified: true, handoffConfirmed: true, reason: "Verified SMTP handoff" })).rejects.toMatchObject({ statusCode: 409, code: "AUTH_TEMPORARY_CREDENTIAL_NOT_AVAILABLE" });
    expect((await login(finalPassword)).status).toBe(200);

    const issued = await issue();
    expect((await login(finalPassword)).status).toBe(401);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${established.body.data.accessToken}`).expect(401);
    const temporary = await login(issued.temporaryPassword);
    expect(temporary.status).toBe(200);
    expect(temporary.body.data.user.mustChangePassword).toBe(true);
    const event = await db("security_audit_events").where({ target_user_id: staffId, action: "TEMPORARY_CREDENTIAL_ISSUED" }).orderBy("created_at", "desc").first();
    expect(event.metadata.completedAccountReset).toBe(true);
  });

  it("requires Owner reissue instead of emailing a temporary-account reset", async () => {
    await issue();
    await request(app).post("/api/auth/forgot-password").send({ email: `${staffId}@example.invalid` }).expect(202);
    expect(mail).toEqual([]);
    expect(await db("password_reset_tokens").where({ user_id: staffId }).whereNull("used_at").first()).toBeUndefined();
    await request(app).post(`/api/auth/users/${staffId}/password-reset`).set("Authorization", `Bearer ${ownerAccess}`).expect(409);
  });

  it("rejects a token reset while temporary onboarding is outstanding", async () => {
    await issue();
    const reset = tokens.create();
    await db("password_reset_tokens").insert({ user_id: staffId, token_hash: reset.hash, expires_at: new Date(Date.now() + 60000) });
    expect(await repository.completePasswordReset(reset.hash, await hasher.hash(finalPassword), new Date())).toBeNull();
  });

  it("serializes two simultaneous password changes so only one can win", async () => {
    const issued = await issue();
    const context = (await auth.login(`${staffId}@example.invalid`, issued.temporaryPassword, { userAgent: null, ipAddress: null }));
    const changes = await Promise.allSettled([
      auth.changeOwnPassword(context, issued.temporaryPassword, "first distinct meadow passphrase"),
      auth.changeOwnPassword(context, issued.temporaryPassword, "second distinct garden passphrase"),
    ]);
    expect(changes.filter((change) => change.status === "fulfilled")).toHaveLength(1);
    expect(changes.filter((change) => change.status === "rejected")).toHaveLength(1);
    expect(await db("auth_sessions").where({ user_id: staffId }).whereNull("revoked_at").first()).toBeUndefined();
    expect((await db("security_audit_events").where({ target_user_id: staffId, action: "PASSWORD_CHANGED" })).length).toBe(1);
  });

  it("rejects a stale login credential when issuance completes before session insert", async () => {
    const issued = await issue();
    const old = await repository.findUserById(staffId);
    const session = new JwtTokenService().createRefreshToken(staffId);
    await issue();
    const now = new Date();
    expect(await repository.createRefreshSession({ id: session.sessionId, userId: staffId, expiresAt: session.expiresAt, revokedAt: null, revokedReason: null, userAgent: null, ipAddress: null, lastActiveAt: now, createdAt: now }, old!.passwordHash!)).toBe(false);
    expect((await login(issued.temporaryPassword)).status).toBe(401);
  });

  it("rolls back credential issuance when its audit insert fails", async () => {
    const before = await repository.findUserById(staffId);
    const actor = await auth.authenticateAccessToken(ownerAccess);
    await db.raw(`CREATE FUNCTION reject_onboarding_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'TEMPORARY_CREDENTIAL_ISSUED' THEN RAISE EXCEPTION 'synthetic audit outage'; END IF; RETURN NEW; END $$`);
    await db.raw(`CREATE TRIGGER reject_onboarding_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION reject_onboarding_audit()`);
    try {
      await expect(auth.issueTemporaryCredential(actor, staffId, { identityVerified: true, handoffConfirmed: true, reason: "Synthetic audit rollback" })).rejects.toThrow();
      const after = await repository.findUserById(staffId);
      expect(after?.passwordHash === before?.passwordHash).toBe(true);
      expect(after?.status).toBe("INVITED");
      expect(after?.mustChangePassword).toBe(false);
    } finally {
      await db.raw("DROP TRIGGER reject_onboarding_audit ON security_audit_events");
      await db.raw("DROP FUNCTION reject_onboarding_audit()");
    }
  });

  it("serializes reissue against password completion without overwriting a final password", async () => {
    const issued = await issue();
    const context = await auth.login(`${staffId}@example.invalid`, issued.temporaryPassword, { userAgent: null, ipAddress: null });
    const owner = await auth.authenticateAccessToken(ownerAccess);
    const results = await Promise.allSettled([
      auth.changeOwnPassword(context, issued.temporaryPassword, finalPassword),
      auth.issueTemporaryCredential(owner, staffId, { identityVerified: true, handoffConfirmed: true, reason: "Synthetic race reissue" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const final = await repository.findUserById(staffId);
    if (results[0].status === "fulfilled") {
      expect(final?.mustChangePassword).toBe(false);
      expect(await hasher.compare(finalPassword, final!.passwordHash!)).toBe(true);
    } else {
      expect(final?.mustChangePassword).toBe(true);
      expect(await hasher.compare(finalPassword, final!.passwordHash!)).toBe(false);
    }
    expect(await db("auth_sessions").where({ user_id: staffId }).whereNull("revoked_at").first()).toBeUndefined();
  });

  it("rechecks live Owner role and target branch scope inside issuance", async () => {
    const owner = await auth.authenticateAccessToken(ownerAccess);
    const input = { identityVerified: true, handoffConfirmed: true, reason: "Synthetic stale authorization" };
    await db("user_roles").where({ user_id: ownerId }).update({ role_id: staffRoleId });
    try {
      await expect(auth.issueTemporaryCredential(owner, staffId, input)).rejects.toMatchObject({ code: "AUTH_FORBIDDEN" });
    } finally {
      await db("user_roles").where({ user_id: ownerId }).update({ role_id: ownerRoleId });
    }
    const otherBranch = randomUUID();
    await db("branches").insert({ id: otherBranch, clinic_id: clinicId, name: "Synthetic inaccessible branch", code: "OTHER" });
    await db("user_branches").where({ user_id: staffId }).update({ branch_id: otherBranch });
    try {
      await expect(auth.issueTemporaryCredential(owner, staffId, input)).rejects.toMatchObject({ code: "AUTH_FORBIDDEN" });
      expect((await repository.findUserById(staffId))?.status).toBe("INVITED");
      expect(await db("security_audit_events").where({ target_user_id: staffId, action: "TEMPORARY_CREDENTIAL_ISSUED" }).first()).toBeUndefined();
    } finally {
      await db("user_branches").where({ user_id: staffId }).update({ branch_id: branchId });
      await db("branches").where({ id: otherBranch }).delete();
    }
  });

  it("rechecks temporary expiry after waiting for a credential mutation lock", async () => {
    await issue();
    const old = await repository.findUserById(staffId);
    const nextHash = await hasher.hash(finalPassword);
    let release!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const blocker = db.transaction(async (transaction) => {
      await transaction("users").where({ id: staffId }).forUpdate().first();
      await transaction("users").where({ id: staffId }).update({ temporary_password_expires_at: new Date(Date.now() + 100) });
      locked();
      await hold;
    });
    await ready;
    const change = repository.changeOwnPassword(staffId, nextHash, new Date(), old!.passwordHash!);
    await new Promise((resolve) => setTimeout(resolve, 250));
    release();
    await blocker;
    expect(await change).toBe(false);
    expect((await repository.findUserById(staffId))?.mustChangePassword).toBe(true);
  });

  it("allows disabling a restricted Owner while the usable Owner remains", async () => {
    await db("user_roles").where({ user_id: staffId }).update({ role_id: ownerRoleId });
    await issue();
    const result = await repository.setUserStatus(staffId, clinicId, "DISABLED", new Date(), ownerId);
    expect(result && "value" in result ? result.value?.status : null).toBe("DISABLED");
    expect((await repository.findUserById(ownerId))?.status).toBe("ACTIVE");
  });

  it("does not count a restricted Owner as a usable replacement for the last Owner", async () => {
    await db("user_roles").where({ user_id: staffId }).update({ role_id: ownerRoleId });
    await issue();
    const result = await repository.setUserStatus(ownerId, clinicId, "DISABLED", new Date(), ownerId);
    expect(result).toMatchObject({ blockedReason: "LAST_ACTIVE_OWNER" });
  });
});
