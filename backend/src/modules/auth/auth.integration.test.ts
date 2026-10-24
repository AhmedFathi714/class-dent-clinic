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
});
