import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SmtpEmailSender } from "./infrastructure/smtp-email-sender";
import { createEmployeeRouter } from "../employees/employee.routes";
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

describe.skipIf(!enabled)("targeted onboarding QA PostgreSQL and local SMTP", () => {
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
  let smtp: { listen: () => Promise<{port: number}>; close: () => Promise<void>; messages: unknown[] };
  let smtpDirectory: string;
  let sender: SmtpEmailSender;
  const email = {
    sendInvitation: (input: {email: string; name: string; token: string}) => sender.sendInvitation(input),
    sendPasswordReset: (input: {email: string; name: string; token: string}) => sender.sendPasswordReset(input),
    sendPasswordChanged: (input: {email: string; name: string}) => sender.sendPasswordChanged(input),
  };
  const auth = new AuthService(repository, hasher, new JwtTokenService(), tokens, email, audit);
  const admin = new AccountAdminService(repository, tokens, email, audit);
  const app = express();
  app.use(express.json());
  app.use("/api/auth", createAuthRouter({ authService: auth, accountAdminService: admin, rateLimiter: { async consume() { return { allowed: true, retryAfterSeconds: 0 }; } } }));
  app.get("/api/business", requireAuth(auth), (_req, res) => res.json({ ok: true }));
  const employees = new EmployeeService(new KnexEmployeeRepository(db), new KnexEmployeeUnitOfWork(), tokens, email, audit);
  app.use("/api/employees", createEmployeeRouter(auth, employees));
  app.use(errorMiddleware);
  const ownerPassword = "separate orchard violets across dawn";
  const finalPassword = "  quiet clouds float beyond mountains  ";
  let ownerAccess: string;

  beforeAll(async () => {
    smtpDirectory = await mkdtemp(join(tmpdir(), "class-dent-targeted-smtp-"));
    smtp = require("../../../scripts/smtp-capture-server").createSmtpCaptureServer({messageDirectory: smtpDirectory});
    const address = await smtp.listen();
    sender = new SmtpEmailSender({NODE_ENV: "test", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(address.port), SMTP_FROM: "synthetic@example.invalid", AUTH_APP_URL: "http://127.0.0.1:5999"});
    await db("clinics").insert({ id: clinicId, name: "Synthetic Onboarding Clinic", code: `ONBOARD_${clinicId.slice(0, 8)}` });
    await db("branches").insert({ id: branchId, clinic_id: clinicId, code: "MAIN", name: "Synthetic Main" });
    await db("roles").insert([{ id: ownerRoleId, clinic_id: clinicId, code: "OWNER", name: "Owner" }, { id: staffRoleId, clinic_id: clinicId, code: "RECEPTION", name: "Reception" }]);
    const permissions = await db("permissions").where({is_active: true}).whereNot({code: "finance.viewer.read"});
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
    smtp.messages.length = 0;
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
    await smtp.close();
    await rm(smtpDirectory, {recursive: true, force: true});
    await db.destroy();
  });

  const input = (extra = {}) => ({ fullName: "Synthetic Manual Staff", username: `manual.${randomUUID()}`, email: `${randomUUID()}@example.invalid`, roleIds: [staffRoleId], accessBranchIds: [branchId], workBranchIds: [branchId], onboardingMethod: "TEMPORARY_PASSWORD", ...extra });
  const actor = () => auth.authenticateAccessToken(ownerAccess);
  const snapshot = async () => {
    const result: Record<string, number> = {};
    for (const table of ["users", "employees", "user_branches", "employee_branches", "auth_invitations", "password_reset_tokens", "auth_sessions", "security_audit_events", "audit_logs"]) {
      result[table] = Number((await db(table).count({count: "*"}).first())!.count);
    }
    return result;
  };

  it("RED reproduction: manual username correction creates no invitation and emits zero SMTP", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input());
    expect(await db("auth_invitations").where({user_id: created.account.id})).toHaveLength(0);
    await admin.correctInvitedIdentity(owner, created.account.id, {username: `corrected.${randomUUID()}`});
    expect(smtp.messages.length).toBe(0);
    expect(await db("auth_invitations").where({user_id: created.account.id})).toHaveLength(0);
  });

  it("RED reproduction: Owner A cannot create work/access on same-clinic branch B", async () => {
    const branchB = randomUUID();
    await db("branches").insert({id: branchB, clinic_id: clinicId, code: `B_${branchB.slice(0,8)}`, name: "Synthetic B"});
    const before = await snapshot();
    const outcome = await employees.createWithAccount(await actor(), input({workBranchIds: [branchB], accessBranchIds: [branchB]})).then(() => 200, (error) => error.statusCode);
    expect(outcome).toBe(403);
    expect(await snapshot()).toEqual(before);
    expect(smtp.messages.length).toBe(0);
  });
  it("manual issued credentials survive username, name and ordinary profile edits with no SMTP/session changes", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input());
    const issued = await auth.issueTemporaryCredential(owner, created.account.id, {identityVerified: true, handoffConfirmed: true, reason: "Synthetic protected handoff"});
    const session = await auth.login(created.account.username, issued.temporaryPassword, {userAgent: null, ipAddress: null});
    const before = await db("users").where({id: created.account.id}).first();
    const sessions = await db("auth_sessions").where({user_id: created.account.id});
    const username = `corrected.${randomUUID()}`;
    await admin.correctInvitedIdentity(owner, created.account.id, {username});
    let employee = await employees.get(owner, created.employee.id);
    employee = await employees.update(owner, employee.id, {fullName: "Synthetic Corrected Name", expectedVersion: employee.version});
    await employees.update(owner, employee.id, {jobTitle: "Synthetic Administrator", department: "Synthetic Department", expectedVersion: employee.version});
    const after = await db("users").where({id: created.account.id}).first();
    expect(after.password_hash === before.password_hash).toBe(true);
    expect(after.temporary_password_expires_at).toEqual(before.temporary_password_expires_at);
    expect(after.must_change_password).toBe(true);
    expect(after.onboarding_method).toBe("TEMPORARY_PASSWORD");
    expect(await hasher.compare(issued.temporaryPassword, after.password_hash)).toBe(true);
    expect(await db("auth_sessions").where({user_id: created.account.id})).toEqual(sessions);
    expect(await db("auth_invitations").where({user_id: created.account.id})).toHaveLength(0);
    expect(smtp.messages.length).toBe(0);
    const events = await db("security_audit_events").where({target_user_id: created.account.id}).pluck("action");
    expect(events.filter((action) => action === "INVITED_ACCOUNT_IDENTITY_CORRECTED")).toHaveLength(1);
    expect(events.some((action) => action.startsWith("INVITATION_") || action === "PASSWORD_CHANGED")).toBe(false);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.accessToken}`).expect(200);
    expect((await auth.login(username, issued.temporaryPassword, {userAgent: null, ipAddress: null})).user.mustChangePassword).toBe(true);
  });

  it("manual pending and unknown legacy accounts reject explicit email resend without side effects", async () => {
    const owner = await actor();
    for (const method of ["TEMPORARY_PASSWORD", null]) {
      const created = await employees.createWithAccount(owner, input());
      await db("users").where({id: created.account.id}).update({onboarding_method: method});
      const before = await snapshot();
      await expect(admin.resendInvitation(owner, created.account.id)).rejects.toMatchObject({code: "AUTH_INVITATION_NOT_AVAILABLE"});
      expect(await snapshot()).toEqual(before);
    }
    expect(smtp.messages.length).toBe(0);
  });

  it("intentional email onboarding saves corrections silently and requires separate explicit resend", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input({onboardingMethod: "INVITATION"}));
    expect(smtp.messages.length).toBe(1);
    const original = await db("auth_invitations").where({user_id: created.account.id}).first();
    await admin.correctInvitedIdentity(owner, created.account.id, {username: `email.${randomUUID()}`});
    expect(smtp.messages.length).toBe(1);
    expect(await db("auth_invitations").where({user_id: created.account.id})).toHaveLength(1);
    expect((await db("auth_invitations").where({id: original.id}).first()).used_at).toBeNull();
    await admin.correctInvitedIdentity(owner, created.account.id, {email: `${randomUUID()}@example.invalid`});
    expect(smtp.messages.length).toBe(1);
    expect((await db("auth_invitations").where({id: original.id}).first()).used_at).not.toBeNull();
    await admin.resendInvitation(owner, created.account.id);
    expect(smtp.messages.length).toBe(2);
    expect(await db("auth_invitations").where({user_id: created.account.id}).whereNull("used_at")).toHaveLength(1);
    expect((await db("users").where({id: created.account.id}).first()).onboarding_method).toBe("INVITATION");
  });

  it("evidenced legacy invitation can explicitly resend, while temporary issuance persists manual intent", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input({onboardingMethod: "INVITATION"}));
    await db("users").where({id: created.account.id}).update({onboarding_method: null});
    await admin.resendInvitation(owner, created.account.id);
    expect((await repository.findUserById(created.account.id))?.onboardingMethod).toBe("INVITATION");
    await auth.issueTemporaryCredential(owner, created.account.id, {identityVerified: true, handoffConfirmed: true, reason: "Synthetic manual reissue"});
    expect((await repository.findUserById(created.account.id))?.onboardingMethod).toBe("TEMPORARY_PASSWORD");
    const messages = smtp.messages.length;
    await expect(admin.resendInvitation(owner, created.account.id)).rejects.toMatchObject({code: "AUTH_INVITATION_NOT_AVAILABLE"});
    expect(smtp.messages.length).toBe(messages);
  });

  it.each(["work", "access", "mixed"])("denies crafted %s branch escalation before any write or credential", async (kind) => {
    const other = randomUUID();
    await db("branches").insert({id: other, clinic_id: clinicId, code: `B_${other.slice(0,8)}`, name: "Synthetic B"});
    const body = input({roleIds: [ownerRoleId], workBranchIds: kind === "access" ? [branchId] : [branchId, other], accessBranchIds: kind === "work" ? [branchId] : [branchId, other], onboardingMethod: "INVITATION"});
    const before = await snapshot();
    const result = await request(app).post("/api/employees").set("Authorization", `Bearer ${ownerAccess}`).send(body);
    expect(result.status).toBe(403);
    expect(await snapshot()).toEqual(before);
    expect(smtp.messages.length).toBe(0);
  });

  it("live references expose only permitted active branches and multi-branch Owner remains functional", async () => {
    const owner = await actor();
    const other = randomUUID();
    await db("branches").insert({id: other, clinic_id: clinicId, code: `B_${other.slice(0,8)}`, name: "Synthetic B"});
    expect((await admin.getReferenceData(owner)).branches.map((branch) => branch.id)).toEqual([branchId]);
    await db("user_branches").insert({clinic_id: clinicId, user_id: ownerId, branch_id: other});
    try {
      expect(new Set((await admin.getReferenceData(owner)).branches.map((branch) => branch.id))).toEqual(new Set([branchId, other]));
      const created = await employees.createWithAccount(owner, input({workBranchIds: [branchId, other], accessBranchIds: [branchId, other]}));
      expect(created.employee.workBranches).toHaveLength(2);
    } finally { await db("user_branches").where({user_id: ownerId, branch_id: other}).delete(); }
  });

  it.each(["branch", "permission", "role", "inactive"])("rejects stale actor after live %s revocation without writes", async (kind) => {
    const owner = await actor();
    const permission = await db("permissions").where({code: "employees.create"}).first();
    if (kind === "branch") await db("user_branches").where({user_id: ownerId}).delete();
    if (kind === "permission") await db("role_permissions").where({role_id: ownerRoleId, permission_id: permission.id}).delete();
    if (kind === "role") await db("roles").where({id: ownerRoleId}).update({is_active: false});
    if (kind === "inactive") await db("employees").where({user_id: ownerId}).update({employment_status: "INACTIVE"});
    try {
      const before = await snapshot();
      await expect(employees.createWithAccount(owner, input())).rejects.toMatchObject({code: "AUTH_FORBIDDEN"});
      expect(await snapshot()).toEqual(before);
      expect(smtp.messages.length).toBe(0);
    } finally {
      if (kind === "branch") await db("user_branches").insert({clinic_id: clinicId, user_id: ownerId, branch_id: branchId});
      if (kind === "permission") await db("role_permissions").insert({clinic_id: clinicId, role_id: ownerRoleId, permission_id: permission.id});
      if (kind === "role") await db("roles").where({id: ownerRoleId}).update({is_active: true});
      if (kind === "inactive") await db("employees").where({user_id: ownerId}).update({employment_status: "ACTIVE"});
    }
  });

  it("denies requested and old target scope escalation across employee and account mutations", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input({roleIds: [ownerRoleId]}));
    const other = randomUUID();
    await db("branches").insert({id: other, clinic_id: clinicId, code: `B_${other.slice(0,8)}`, name: "Synthetic B"});
    const before = await snapshot();
    await expect(employees.update(owner, created.employee.id, {workBranchIds: [branchId, other], expectedVersion: 1})).rejects.toMatchObject({code: "AUTH_FORBIDDEN"});
    await expect(admin.setBranches(owner, created.account.id, [branchId, other])).rejects.toMatchObject({code: "AUTH_FORBIDDEN"});
    expect(await snapshot()).toEqual(before);
    await db("employee_branches").where({employee_id: created.employee.id}).update({branch_id: other});
    const oldScope = await snapshot();
    for (const operation of [
      () => employees.update(owner, created.employee.id, {workBranchIds: [branchId], expectedVersion: 1}),
      () => employees.deactivate(owner, created.employee.id),
      () => admin.setRoles(owner, created.account.id, [staffRoleId]),
      () => admin.setBranches(owner, created.account.id, [branchId]),
      () => admin.setAccountEnabled(owner, created.account.id, false),
      () => admin.resendInvitation(owner, created.account.id),
      () => auth.issueTemporaryCredential(owner, created.account.id, {identityVerified: true, handoffConfirmed: true, reason: "Synthetic unauthorized handoff"}),
    ]) await expect(operation()).rejects.toMatchObject({code: "AUTH_FORBIDDEN"});
    expect(await snapshot()).toEqual(oldScope);
    expect(smtp.messages.length).toBe(0);
  });

  it("scope locks observe revocation committed while mutation waits", async () => {
    const owner = await actor();
    let release!: () => void;
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => {locked = resolve;});
    const hold = new Promise<void>((resolve) => {release = resolve;});
    const blocker = db.transaction(async (transaction) => {
      await transaction("user_branches").where({user_id: ownerId}).forUpdate();
      locked(); await hold;
      await transaction("user_branches").where({user_id: ownerId}).delete();
    });
    await ready;
    const before = await snapshot();
    const pending = employees.createWithAccount(owner, input()).then(() => "unexpected success", (error) => error.code);
    try {
      await expect.poll(async () => Number((await db.raw("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%user_branches%' AND pid<>pg_backend_pid()")).rows[0].n)).toBeGreaterThan(0);
    } finally { release(); }
    await blocker;
    expect(await pending).toBe("AUTH_FORBIDDEN");
    await db("user_branches").insert({clinic_id: clinicId, user_id: ownerId, branch_id: branchId});
    expect(await snapshot()).toEqual(before);
    expect(smtp.messages.length).toBe(0);
  });

  it("identity audit failure rolls back correction and leaves credentials, invitations and sessions unchanged", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input());
    const before = await db("users").where({id: created.account.id}).first();
    await db.raw("CREATE FUNCTION reject_targeted_identity_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'INVITED_ACCOUNT_IDENTITY_CORRECTED' THEN RAISE EXCEPTION 'synthetic audit outage'; END IF; RETURN NEW; END $$");
    await db.raw("CREATE TRIGGER reject_targeted_identity_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION reject_targeted_identity_audit()");
    try {
      const counts = await snapshot();
      await expect(admin.correctInvitedIdentity(owner, created.account.id, {username: `rollback.${randomUUID()}`})).rejects.toThrow();
      expect(await db("users").where({id: created.account.id}).first()).toEqual(before);
      expect(await snapshot()).toEqual(counts);
      expect(smtp.messages.length).toBe(0);
    } finally {
      await db.raw("DROP TRIGGER reject_targeted_identity_audit ON security_audit_events");
      await db.raw("DROP FUNCTION reject_targeted_identity_audit()");
    }
  });

  it("cross-branch admin reset and session termination leave tokens, sessions, audit and SMTP unchanged", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input());
    await db("users").where({id: created.account.id}).update({status: "ACTIVE", password_hash: await hasher.hash(finalPassword)});
    const session = await auth.login(created.account.username, finalPassword, {userAgent: null, ipAddress: null});
    const sessionRow = await db("auth_sessions").where({user_id: created.account.id}).first();
    const other = randomUUID();
    await db("branches").insert({id: other, clinic_id: clinicId, code: `B_${other.slice(0,8)}`, name: "Synthetic B"});
    await db("employee_branches").where({employee_id: created.employee.id}).update({branch_id: other});
    const before = await snapshot();
    await expect(admin.adminRequestPasswordReset(owner, created.account.id)).rejects.toMatchObject({code: "AUTH_FORBIDDEN"});
    await expect(admin.terminateSession(owner, created.account.id, sessionRow.id)).rejects.toMatchObject({code: "AUTH_FORBIDDEN"});
    expect(await snapshot()).toEqual(before);
    expect((await db("auth_sessions").where({id: sessionRow.id}).first()).revoked_at).toBeNull();
    expect(smtp.messages.length).toBe(0);
    await request(app).get("/api/auth/me").set("Authorization", `Bearer ${session.accessToken}`).expect(200);
  });

  it("account branch mutation and provisioning roll back when mandatory audit fails", async () => {
    const owner = await actor();
    const created = await employees.createWithAccount(owner, input());
    await db.raw("CREATE FUNCTION reject_targeted_mutation_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action IN ('BRANCH_ACCESS_CHANGED', 'USER_CREATED') THEN RAISE EXCEPTION 'synthetic audit outage'; END IF; RETURN NEW; END $$");
    await db.raw("CREATE TRIGGER reject_targeted_mutation_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION reject_targeted_mutation_audit()");
    try {
      const before = await snapshot();
      const links = await db("user_branches").where({user_id: created.account.id});
      await expect(admin.setBranches(owner, created.account.id, [branchId])).rejects.toThrow();
      await expect(employees.createWithAccount(owner, input({onboardingMethod: "INVITATION"}))).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
      expect(await db("user_branches").where({user_id: created.account.id})).toEqual(links);
      expect(smtp.messages.length).toBe(0);
    } finally {
      await db.raw("DROP TRIGGER reject_targeted_mutation_audit ON security_audit_events");
      await db.raw("DROP FUNCTION reject_targeted_mutation_audit()");
    }
  });

  it("projects explicit resend eligibility for evidenced legacy invitations while unknown and manual accounts fail closed", async () => {
    const owner = await actor();
    for (const scenario of [
      {method: null, historicalInvitation: true, allowed: true},
      {method: null, historicalInvitation: false, allowed: false},
      {method: "TEMPORARY_PASSWORD", historicalInvitation: true, allowed: false},
      {method: "INVITATION", historicalInvitation: true, allowed: true},
    ]) {
      const created = await employees.createWithAccount(owner, input());
      await db("users").where({id: created.account.id}).update({onboarding_method: scenario.method});
      if (scenario.historicalInvitation) await db("auth_invitations").insert({user_id: created.account.id, created_by_user_id: ownerId, token_hash: tokens.create().hash, expires_at: new Date(Date.now() - 60000), used_at: new Date()});
      const before = await snapshot();
      const employee = await employees.get(owner, created.employee.id);
      const account = (await admin.listUsers(owner)).find((user) => user.id === created.account.id);
      expect(employee.account).toMatchObject({onboardingMethod: scenario.method, canResendInvitation: scenario.allowed});
      expect(account).toMatchObject({onboardingMethod: scenario.method, canResendInvitation: scenario.allowed});
      expect((await db("users").where({id: created.account.id}).first()).onboarding_method).toBe(scenario.method);
      expect(await snapshot()).toEqual(before);
    }
    expect(smtp.messages.length).toBe(0);
  });

});
