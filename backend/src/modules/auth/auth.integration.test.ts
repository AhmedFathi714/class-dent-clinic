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
  const statusSessionId = randomUUID();
  const email = "identity.case@example.invalid";

  beforeAll(async () => {
    await db("clinics").insert([
      { id: clinicA, name: "Identity Test A", code: `IDENTITY_A_${clinicA.slice(0, 8)}` },
      { id: clinicB, name: "Identity Test B", code: `IDENTITY_B_${clinicB.slice(0, 8)}` },
    ]);
    await db("users").insert({
      id: primaryUserId,
      clinic_id: clinicA,
      username: "identity.primary",
      display_name: "Identity Primary",
      email,
      password_hash: null,
      status: "INVITED",
    });
  });

  afterAll(async () => {
    await db("auth_sessions").where({ id: statusSessionId }).delete();
    await db("users").whereIn("clinic_id", [clinicA, clinicB]).delete();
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
