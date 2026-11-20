import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { KnexAuthRepository } from "./infrastructure/knex-auth.repository";

const runDatabaseTests = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (runDatabaseTests) assertSafeTestDatabase();

describe.skipIf(!runDatabaseTests)("Auth email identity PostgreSQL integration", () => {
  const clinicA = randomUUID();
  const clinicB = randomUUID();
  const primaryUserId = randomUUID();
  const adminUserId = randomUUID();
  const primaryEmployeeId = randomUUID();
  const adminEmployeeId = randomUUID();
  const authorizationBranchId = randomUUID();
  const ownerRoleId = randomUUID();
  const statusSessionId = randomUUID();
  const email = "identity.case@example.invalid";

  beforeAll(async () => {
    await db("clinics").insert([
      { id: clinicA, name: "Identity Test A", code: `IDENTITY_A_${clinicA.slice(0, 8)}` },
      { id: clinicB, name: "Identity Test B", code: `IDENTITY_B_${clinicB.slice(0, 8)}` },
    ]);
    const usersManagePermission = await db("permissions").select("id").where({ code: "users.manage" }).first<{ id: string }>();
    expect(usersManagePermission).toBeTruthy();
    await db("branches").insert({ id: authorizationBranchId, clinic_id: clinicA, code: "IDENTITY_MAIN", name: "Identity Main" });
    await db("roles").insert({ id: ownerRoleId, clinic_id: clinicA, code: "OWNER", name: "Owner" });
    await db("role_permissions").insert({ clinic_id: clinicA, role_id: ownerRoleId, permission_id: usersManagePermission!.id });
    await db("users").insert([
      { id: adminUserId, clinic_id: clinicA, username: "identity.admin", display_name: "Identity Admin", email: "identity.admin@example.invalid", password_hash: "synthetic-not-a-login", status: "ACTIVE" },
      { id: primaryUserId, clinic_id: clinicA, username: "identity.primary", display_name: "Identity Primary", email, password_hash: null, status: "INVITED" },
    ]);
    await db("employees").insert([
      { id: adminEmployeeId, clinic_id: clinicA, user_id: adminUserId, full_name: "Identity Admin", created_by: adminUserId, updated_by: adminUserId },
      { id: primaryEmployeeId, clinic_id: clinicA, user_id: primaryUserId, full_name: "Identity Primary", created_by: adminUserId, updated_by: adminUserId },
    ]);
    await db("user_roles").insert({ clinic_id: clinicA, user_id: adminUserId, role_id: ownerRoleId });
    await db("user_branches").insert([
      { clinic_id: clinicA, user_id: adminUserId, branch_id: authorizationBranchId },
      { clinic_id: clinicA, user_id: primaryUserId, branch_id: authorizationBranchId },
    ]);
    await db("employee_branches").insert([
      { clinic_id: clinicA, employee_id: adminEmployeeId, branch_id: authorizationBranchId },
      { clinic_id: clinicA, employee_id: primaryEmployeeId, branch_id: authorizationBranchId },
    ]);
  });

  afterAll(async () => {
    await db("security_audit_events").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("auth_sessions").where({ id: statusSessionId }).delete();
    const clinicUserIds = await db("users").whereIn("clinic_id", [clinicA, clinicB]).pluck("id");
    await db("auth_invitations").whereIn("user_id", clinicUserIds).delete();
    await db("password_reset_tokens").whereIn("user_id", clinicUserIds).delete();
    const employeeIds = await db("employees").whereIn("clinic_id", [clinicA, clinicB]).pluck("id");
    await db("employee_branches").whereIn("employee_id", employeeIds).delete();
    await db("employees").whereIn("id", employeeIds).delete();
    await db("user_branches").whereIn("user_id", clinicUserIds).delete();
    await db("user_roles").whereIn("user_id", clinicUserIds).delete();
    await db("role_permissions").where({ role_id: ownerRoleId }).delete();
    await db("roles").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("users").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("clinics").whereIn("id", [clinicA, clinicB]).delete();
    await db.destroy();
  });

  it("rejects the same email case-insensitively across clinics", async () => {
    await expect(db("users").insert({
      id: randomUUID(),
      clinic_id: clinicB,
      username: "identity.duplicate",
      display_name: "Identity Duplicate",
      email: email.toUpperCase(),
      password_hash: null,
      status: "INVITED",
    })).rejects.toMatchObject({ code: "23505", constraint: "users_email_global_unique_idx" });
  });

  it("allows multiple null emails", async () => {
    await db("users").insert([
      { id: randomUUID(), clinic_id: clinicB, username: "identity.null.one", display_name: "Null One", email: null, password_hash: null, status: "INVITED" },
      { id: randomUUID(), clinic_id: clinicB, username: "identity.null.two", display_name: "Null Two", email: null, password_hash: null, status: "INVITED" },
    ]);
    const count = await db("users").where({ clinic_id: clinicB }).whereNull("email").count<{ count: string }[]>({ count: "id" }).first();
    expect(Number(count?.count)).toBe(2);
  });

  it("finds email globally and case-insensitively", async () => {
    const repository = new KnexAuthRepository();
    const found = await repository.findUserByEmail(email.toUpperCase());
    expect(found?.id).toBe(primaryUserId);
    await expect(repository.userIdentityExists(clinicB, "unused.username", email.toUpperCase())).resolves.toBe(true);
  });

  it("fails closed before side effects when an A-only account manager targets a B-only invited employee", async () => {
    const repository = new KnexAuthRepository();
    const branchAId = randomUUID();
    const branchBId = randomUUID();
    const actorUserId = randomUUID();
    const targetUserId = randomUUID();
    const actorEmployeeId = randomUUID();
    const targetEmployeeId = randomUUID();
    const ownerRoleId = randomUUID();
    const oldInvitationHash = `cross-branch-old-${randomUUID()}`;
    const oldResetHash = `cross-branch-reset-${randomUUID()}`;
    const attemptedInvitationHash = `cross-branch-attempt-${randomUUID()}`;
    const retryInvitationHash = `cross-branch-retry-${randomUUID()}`;
    const usersManagePermission = await db("permissions").select("id").where({ code: "users.manage" }).first<{ id: string }>();
    expect(usersManagePermission).toBeTruthy();

    await db.transaction(async (transaction) => {
      await transaction("branches").insert([
        { id: branchAId, clinic_id: clinicA, code: `AUTH_A_${branchAId.slice(0, 8)}`, name: "Authorization Branch A" },
        { id: branchBId, clinic_id: clinicA, code: `AUTH_B_${branchBId.slice(0, 8)}`, name: "Authorization Branch B" },
      ]);
      await transaction("roles").insert({ id: ownerRoleId, clinic_id: clinicA, code: "CROSS_BRANCH_MANAGER", name: "Cross Branch Manager" });
      await transaction("role_permissions").insert({ clinic_id: clinicA, role_id: ownerRoleId, permission_id: usersManagePermission!.id });
      await transaction("users").insert([
        { id: actorUserId, clinic_id: clinicA, username: "branch.a.owner", display_name: "Branch A Owner", email: "branch.a.owner@example.invalid", password_hash: "synthetic-not-a-login", status: "ACTIVE" },
        { id: targetUserId, clinic_id: clinicA, username: "branch.b.invited", display_name: "Branch B Invited", email: "branch.b.invited@example.invalid", password_hash: null, status: "INVITED" },
      ]);
      await transaction("employees").insert([
        { id: actorEmployeeId, clinic_id: clinicA, user_id: actorUserId, full_name: "Branch A Owner", created_by: actorUserId, updated_by: actorUserId },
        { id: targetEmployeeId, clinic_id: clinicA, user_id: targetUserId, full_name: "Branch B Invited", created_by: actorUserId, updated_by: actorUserId },
      ]);
      await transaction("user_roles").insert({ clinic_id: clinicA, user_id: actorUserId, role_id: ownerRoleId });
      await transaction("user_branches").insert([
        { clinic_id: clinicA, user_id: actorUserId, branch_id: branchAId },
        { clinic_id: clinicA, user_id: targetUserId, branch_id: branchBId },
      ]);
      await transaction("employee_branches").insert([
        { clinic_id: clinicA, employee_id: actorEmployeeId, branch_id: branchAId },
        { clinic_id: clinicA, employee_id: targetEmployeeId, branch_id: branchBId },
      ]);
      await transaction("auth_invitations").insert({
        user_id: targetUserId,
        created_by_user_id: actorUserId,
        token_hash: oldInvitationHash,
        expires_at: new Date(Date.now() + 60_000),
        used_at: null,
      });
      await transaction("password_reset_tokens").insert({
        user_id: targetUserId,
        token_hash: oldResetHash,
        expires_at: new Date(Date.now() + 60_000),
        used_at: null,
      });
    });

    const auditCountBefore = Number((await db("audit_logs").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count);
    try {
      const attempt = (tokenHash: string) => repository.correctInvitedIdentity({
        userId: targetUserId,
        clinicId: clinicA,
        username: "branch.b.changed",
        email: "branch.b.changed@example.invalid",
        createdByUserId: actorUserId,
        now: new Date(),
      });
      await expect(attempt(attemptedInvitationHash)).resolves.toBeNull();
      await expect(attempt(retryInvitationHash)).resolves.toBeNull();

      await expect(db("users").select("username", "email").where({ id: targetUserId }).first()).resolves.toEqual({
        username: "branch.b.invited",
        email: "branch.b.invited@example.invalid",
      });
      await expect(db("employees").select("user_id").where({ id: targetEmployeeId }).first()).resolves.toEqual({ user_id: targetUserId });
      await expect(db("user_branches").where({ user_id: targetUserId }).pluck("branch_id")).resolves.toEqual([branchBId]);
      await expect(db("employee_branches").where({ employee_id: targetEmployeeId }).pluck("branch_id")).resolves.toEqual([branchBId]);
      await expect(db("user_roles").where({ user_id: targetUserId }).pluck("role_id")).resolves.toEqual([]);
      expect((await db("auth_invitations").where({ token_hash: oldInvitationHash }).first()).used_at).toBeNull();
      expect((await db("password_reset_tokens").where({ token_hash: oldResetHash }).first()).used_at).toBeNull();
      await expect(db("auth_invitations").where({ token_hash: attemptedInvitationHash }).first()).resolves.toBeUndefined();
      await expect(db("auth_invitations").where({ token_hash: retryInvitationHash }).first()).resolves.toBeUndefined();
      expect(Number((await db("audit_logs").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count)).toBe(auditCountBefore);
    } finally {
      await db("auth_invitations").where({ user_id: targetUserId }).delete();
      await db("password_reset_tokens").where({ user_id: targetUserId }).delete();
      await db("employee_branches").whereIn("employee_id", [actorEmployeeId, targetEmployeeId]).delete();
      await db("employees").whereIn("id", [actorEmployeeId, targetEmployeeId]).delete();
      await db("user_branches").whereIn("user_id", [actorUserId, targetUserId]).delete();
      await db("user_roles").where({ user_id: actorUserId }).delete();
      await db("users").whereIn("id", [actorUserId, targetUserId]).delete();
      await db("role_permissions").where({ role_id: ownerRoleId }).delete();
      await db("roles").where({ id: ownerRoleId }).delete();
      await db("branches").whereIn("id", [branchAId, branchBId]).delete();
    }
  });

  it("corrects an invited identity transactionally and invalidates every previous one-time token", async () => {
    const repository = new KnexAuthRepository();
    const oldInvitationHash = `old-invitation-${randomUUID()}`;
    const oldResetHash = `old-reset-${randomUUID()}`;
    const newInvitationHash = `new-invitation-${randomUUID()}`;
    const now = new Date();
    await db("auth_invitations").insert({
      user_id: primaryUserId,
      created_by_user_id: adminUserId,
      token_hash: oldInvitationHash,
      expires_at: new Date(now.getTime() + 60_000),
      used_at: null,
    });
    await db("password_reset_tokens").insert({
      user_id: primaryUserId,
      token_hash: oldResetHash,
      expires_at: new Date(now.getTime() + 60_000),
      used_at: null,
    });

    const result = await repository.correctInvitedIdentity({
      userId: primaryUserId,
      clinicId: clinicA,
      username: "identity.corrected",
      email: "identity.corrected@example.invalid",
      createdByUserId: adminUserId,
      now,
    });

    expect(result).toMatchObject({ value: {
      id: primaryUserId,
      username: "identity.corrected",
      email: "identity.corrected@example.invalid",
      status: "INVITED",
    } });
    expect((await db("auth_invitations").where({ token_hash: oldInvitationHash }).first()).used_at).toBeTruthy();
    expect((await db("password_reset_tokens").where({ token_hash: oldResetHash }).first()).used_at).toBeTruthy();
    expect(await db("auth_invitations").where({ token_hash: newInvitationHash }).whereNull("used_at").first()).toBeUndefined();
    await expect(repository.acceptInvitation(oldInvitationHash, "unused", new Date())).resolves.toBeNull();

    await db("auth_invitations").where({ user_id: primaryUserId }).delete();
    await db("password_reset_tokens").where({ user_id: primaryUserId }).delete();
    await db("users").where({ id: primaryUserId }).update({ username: "identity.primary", email });
  });

  it("requires complete target-branch coverage and honors a live branch revocation on retries", async () => {
    const repository = new KnexAuthRepository();
    const branchBId = randomUUID();
    const correctedEmail = "identity.complete-coverage@example.invalid";
    await db("branches").insert({ id: branchBId, clinic_id: clinicA, code: `IDENTITY_B_${branchBId.slice(0, 8)}`, name: "Identity Branch B" });
    await db("user_branches").insert({ clinic_id: clinicA, user_id: primaryUserId, branch_id: branchBId });
    await db("employee_branches").insert({ clinic_id: clinicA, employee_id: primaryEmployeeId, branch_id: branchBId });

    const correction = (tokenHash: string) => repository.correctInvitedIdentity({
      userId: primaryUserId,
      clinicId: clinicA,
      email: correctedEmail,
      createdByUserId: adminUserId,
      now: new Date(),
    });
    try {
      await expect(correction(`coverage-denied-${randomUUID()}`)).resolves.toBeNull();
      await expect(correction(`coverage-retry-${randomUUID()}`)).resolves.toBeNull();
      expect((await db("users").select("email").where({ id: primaryUserId }).first()).email).toBe(email);

      await db("user_branches").insert({ clinic_id: clinicA, user_id: adminUserId, branch_id: branchBId });
      await expect(correction(`coverage-authorized-${randomUUID()}`)).resolves.toMatchObject({
        value: { email: correctedEmail },
        changedFields: ["email"],
      });

      await repository.setUserBranches(adminUserId, clinicA, [authorizationBranchId], adminUserId);
      await expect(correction(`coverage-revoked-${randomUUID()}`)).resolves.toBeNull();
      expect(Number((await db("auth_invitations").where({ user_id: primaryUserId }).whereNull("used_at").count<{ count: string }[]>({ count: "id" }).first())?.count)).toBe(0);
    } finally {
      await db("auth_invitations").where({ user_id: primaryUserId }).delete();
      await db("password_reset_tokens").where({ user_id: primaryUserId }).delete();
      await db("users").where({ id: primaryUserId }).update({ email });
      await db("user_branches").where({ user_id: adminUserId }).delete();
      await db("user_branches").insert({ clinic_id: clinicA, user_id: adminUserId, branch_id: authorizationBranchId });
      await db("user_branches").where({ user_id: primaryUserId, branch_id: branchBId }).delete();
      await db("employee_branches").where({ employee_id: primaryEmployeeId, branch_id: branchBId }).delete();
      await db("branches").where({ id: branchBId }).delete();
    }
  });

  it("fails closed when an invited account has no linked employee ownership", async () => {
    const repository = new KnexAuthRepository();
    const orphanUserId = randomUUID();
    await db("users").insert({
      id: orphanUserId,
      clinic_id: clinicA,
      username: "identity.orphan",
      display_name: "Identity Orphan",
      email: "identity.orphan@example.invalid",
      password_hash: null,
      status: "INVITED",
    });
    await db("user_branches").insert({ clinic_id: clinicA, user_id: orphanUserId, branch_id: authorizationBranchId });
    try {
      await expect(repository.correctInvitedIdentity({
        userId: orphanUserId,
        clinicId: clinicA,
        email: "identity.orphan.changed@example.invalid",
        createdByUserId: adminUserId,
        now: new Date(),
      })).resolves.toBeNull();
      expect((await db("users").select("email").where({ id: orphanUserId }).first()).email).toBe("identity.orphan@example.invalid");
    } finally {
      await db("user_branches").where({ user_id: orphanUserId }).delete();
      await db("users").where({ id: orphanUserId }).delete();
    }
  });

  it("serializes invited identity collisions and preserves one globally unique owner", async () => {
    const repository = new KnexAuthRepository();
    const firstUserId = randomUUID();
    const secondUserId = randomUUID();
    await db("users").insert([
      { id: firstUserId, clinic_id: clinicA, username: "identity.concurrent.one", display_name: "Concurrent One", email: "concurrent.one@example.invalid", password_hash: null, status: "INVITED" },
      { id: secondUserId, clinic_id: clinicA, username: "identity.concurrent.two", display_name: "Concurrent Two", email: "concurrent.two@example.invalid", password_hash: null, status: "INVITED" },
    ]);
    const employeeIds = [randomUUID(), randomUUID()];
    await db("employees").insert([
      { id: employeeIds[0], clinic_id: clinicA, user_id: firstUserId, full_name: "Concurrent One", created_by: adminUserId, updated_by: adminUserId },
      { id: employeeIds[1], clinic_id: clinicA, user_id: secondUserId, full_name: "Concurrent Two", created_by: adminUserId, updated_by: adminUserId },
    ]);
    await db("user_branches").insert([
      { clinic_id: clinicA, user_id: firstUserId, branch_id: authorizationBranchId },
      { clinic_id: clinicA, user_id: secondUserId, branch_id: authorizationBranchId },
    ]);
    await db("employee_branches").insert(employeeIds.map((employeeId) => ({ clinic_id: clinicA, employee_id: employeeId, branch_id: authorizationBranchId })));
    const sharedEmail = "identity.concurrent.target@example.invalid";
    const now = new Date();
    const attempts = await Promise.allSettled([firstUserId, secondUserId].map((userId, index) => repository.correctInvitedIdentity({
      userId,
      clinicId: clinicA,
      username: `identity.concurrent.corrected.${index + 1}`,
      email: sharedEmail,
      createdByUserId: adminUserId,
      now,
    })));

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);
    expect(Number((await db("users").whereRaw("LOWER(email) = ?", [sharedEmail]).count<{ count: string }[]>({ count: "id" }).first())?.count)).toBe(1);
    await db("auth_invitations").whereIn("user_id", [firstUserId, secondUserId]).delete();
    await db("employee_branches").whereIn("employee_id", employeeIds).delete();
    await db("employees").whereIn("id", employeeIds).delete();
    await db("user_branches").whereIn("user_id", [firstUserId, secondUserId]).delete();
    await db("security_audit_events").whereIn("target_user_id", [firstUserId, secondUserId]).delete();
    await db("users").whereIn("id", [firstUserId, secondUserId]).delete();
  });

  it("allows only one concurrent case-variant invited username correction", async () => {
    const repository = new KnexAuthRepository();
    const userIds = [randomUUID(), randomUUID()];
    const employeeIds = [randomUUID(), randomUUID()];
    await db("users").insert(userIds.map((id, index) => ({
      id,
      clinic_id: clinicA,
      username: `identity.username.pending.${index + 1}`,
      display_name: `Username Pending ${index + 1}`,
      email: `username.pending.${index + 1}@example.invalid`,
      password_hash: null,
      status: "INVITED",
    })));
    await db("employees").insert(employeeIds.map((id, index) => ({
      id,
      clinic_id: clinicA,
      user_id: userIds[index],
      full_name: `Username Pending ${index + 1}`,
      created_by: adminUserId,
      updated_by: adminUserId,
    })));
    await db("user_branches").insert(userIds.map((userId) => ({ clinic_id: clinicA, user_id: userId, branch_id: authorizationBranchId })));
    await db("employee_branches").insert(employeeIds.map((employeeId) => ({ clinic_id: clinicA, employee_id: employeeId, branch_id: authorizationBranchId })));

    const sharedUsername = `identity.username.target.${randomUUID()}`;
    try {
      const attempts = await Promise.allSettled(userIds.map((userId, index) => repository.correctInvitedIdentity({
        userId,
        clinicId: clinicA,
        username: index === 0 ? sharedUsername.toUpperCase() : sharedUsername,
        email: `username.corrected.${index + 1}@example.invalid`,
        createdByUserId: adminUserId,
        now: new Date(),
      })));

      expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
      expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);
      expect(attempts.find((attempt): attempt is PromiseRejectedResult => attempt.status === "rejected")?.reason)
        .toMatchObject({ name: "AuthIdentityConflictError" });
      expect(Number((await db("users").whereRaw("LOWER(username) = ?", [sharedUsername]).count<{ count: string }[]>({ count: "id" }).first())?.count)).toBe(1);
    } finally {
      await db("auth_invitations").whereIn("user_id", userIds).delete();
      await db("employee_branches").whereIn("employee_id", employeeIds).delete();
      await db("employees").whereIn("id", employeeIds).delete();
      await db("user_branches").whereIn("user_id", userIds).delete();
      await db("security_audit_events").whereIn("target_user_id", userIds).delete();
      await db("users").whereIn("id", userIds).delete();
    }
  });

  it("rejects a normalized username collision with a legacy mixed-case identity", async () => {
    const repository = new KnexAuthRepository();
    const legacyUserId = randomUUID();
    const invitedUserId = randomUUID();
    await db("users").insert([
      { id: legacyUserId, clinic_id: clinicA, username: "Legacy.MixedCase", display_name: "Legacy Identity", email: "legacy.mixed@example.invalid", password_hash: "test-hash", status: "ACTIVE" },
      { id: invitedUserId, clinic_id: clinicA, username: "identity.pending", display_name: "Pending Identity", email: "identity.pending@example.invalid", password_hash: null, status: "INVITED" },
    ]);
    const invitedEmployeeId = randomUUID();
    await db("employees").insert({
      id: invitedEmployeeId,
      clinic_id: clinicA,
      user_id: invitedUserId,
      full_name: "Pending Identity",
      created_by: adminUserId,
      updated_by: adminUserId,
    });
    await db("user_branches").insert({ clinic_id: clinicA, user_id: invitedUserId, branch_id: authorizationBranchId });
    await db("employee_branches").insert({ clinic_id: clinicA, employee_id: invitedEmployeeId, branch_id: authorizationBranchId });

    await expect(repository.correctInvitedIdentity({
      userId: invitedUserId,
      clinicId: clinicA,
      username: "legacy.mixedcase",
      email: "identity.corrected-again@example.invalid",
      createdByUserId: adminUserId,
      now: new Date(),
    })).rejects.toMatchObject({ name: "AuthIdentityConflictError" });

    expect((await db("users").select("username", "email").where({ id: invitedUserId }).first())).toEqual({
      username: "identity.pending",
      email: "identity.pending@example.invalid",
    });
    await db("employee_branches").where({ employee_id: invitedEmployeeId }).delete();
    await db("employees").where({ id: invitedEmployeeId }).delete();
    await db("user_branches").where({ user_id: invitedUserId }).delete();
    await db("users").whereIn("id", [legacyUserId, invitedUserId]).delete();
  });

  it("hydrates current authorization in one read-only status query and honors revocation", async () => {
    const activeUser = await db("users as user")
      .select("user.*")
      .join("user_branches as user_branch", "user_branch.user_id", "user.id")
      .join("branches as branch", "branch.id", "user_branch.branch_id")
      .where({ "user.status": "ACTIVE", "branch.code": "MAIN" })
      .whereNotNull("user.password_hash")
      .first<any>();
    expect(activeUser).toBeTruthy();
    const alternateBranchId = randomUUID();
    await db("branches").insert({
      id: alternateBranchId,
      clinic_id: activeUser.clinic_id,
      code: `AUTH_ALT_${alternateBranchId.slice(0, 8)}`,
      name: "000 Authorization Alternate",
    });
    await db("user_branches").insert({
      clinic_id: activeUser.clinic_id,
      user_id: activeUser.id,
      branch_id: alternateBranchId,
    });
    const lastActiveAt = new Date("2026-10-27T10:00:00.000Z");
    await db("auth_sessions").insert({
      id: statusSessionId,
      user_id: activeUser.id,
      expires_at: new Date("2099-01-01T00:00:00.000Z"),
      last_active_at: lastActiveAt,
    });
    const repository = new KnexAuthRepository();
    const canonicalContext = await repository.getAuthContext(activeUser.id);
    const context = await repository.getAuthorizationStatus(activeUser.id, statusSessionId, new Date());
    expect(context).toMatchObject({ user: { id: activeUser.id }, clinic: { id: activeUser.clinic_id }, isActive: true });
    expect(context?.branches).toEqual(canonicalContext?.branches);
    const persisted = await db("auth_sessions").select("last_active_at").where({ id: statusSessionId }).first<any>();
    expect(new Date(persisted.last_active_at).toISOString()).toBe(lastActiveAt.toISOString());
    await db("clinics").where({ id: activeUser.clinic_id }).update({ is_active: false });
    await expect(repository.getAuthorizationStatus(activeUser.id, statusSessionId, new Date())).resolves.toBeNull();
    await expect(repository.getAuthContext(activeUser.id)).resolves.toBeNull();
    await db("clinics").where({ id: activeUser.clinic_id }).update({ is_active: true });
    await db("auth_sessions").where({ id: statusSessionId }).update({ revoked_at: new Date(), revoked_reason: "TEST" });
    await expect(repository.getAuthorizationStatus(activeUser.id, statusSessionId, new Date())).resolves.toBeNull();
    await db("user_branches").where({ user_id: activeUser.id, branch_id: alternateBranchId }).delete();
    await db("branches").where({ id: alternateBranchId }).delete();
  });
});
