import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { CompensationService } from "../compensation/compensation.service";
import { BookingWindowService } from "./booking-window.service";
import { SettingsService } from "./settings.service";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Settings and compensation PostgreSQL integration", () => {
  let clinicId = "";
  let branchId = "";
  let ownerId = "";
  let employeeId = "";
  let roleId = "";
  let categoryId = "";
  const compensationIds: string[] = [];
  let adjustmentId = "";
  let bookingWindowId = "";
  const settings = new SettingsService();
  const bookingWindow = new BookingWindowService();
  // Historical/deferred compensation behavior remains covered independently
  // of the disabled V1 API and service defaults.
  const compensation = new CompensationService(undefined, () => undefined);
  const context = (): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: ownerId, username: "owner", email: "owner@example.invalid", name: "Owner", initials: "O", status: "ACTIVE" },
    clinic: { id: clinicId, name: "Class Dent" },
    branches: [{ id: branchId, name: "الشيخ زايد" }],
    roles: ["OWNER"],
    permissions: ["settings.manage", "users.manage", "compensation.view", "compensation.manage"],
  });

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    clinicId = clinic.id;
    branchId = (await db("branches").where({ clinic_id: clinicId, code: "MAIN" }).first()).id;
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    employeeId = (await db("employees").where({ clinic_id: clinicId, user_id: ownerId }).first()).id;
    const [role] = await db("roles").insert({
      clinic_id: clinicId,
      code: `FIXTURE_${randomUUID().slice(0, 8)}`,
      name: "Fixture Role",
      is_active: true,
    }).returning("*");
    roleId = role.id;
  });

  afterAll(async () => {
    if (bookingWindowId) await db("clinic_booking_window_versions").where({ id: bookingWindowId }).delete();
    if (adjustmentId) await db("employee_compensation_adjustments").where({ id: adjustmentId }).delete();
    if (compensationIds.length) await db("employee_compensation").whereIn("id", compensationIds).delete();
    if (categoryId) await db("expense_categories").where({ id: categoryId }).delete();
    if (roleId) {
      await db("role_permissions").where({ role_id: roleId }).delete();
      await db("roles").where({ id: roleId }).delete();
    }
    await db("audit_logs").whereIn("entity_id", [roleId, categoryId, ...compensationIds, adjustmentId, bookingWindowId].filter(Boolean)).delete();
    await db.destroy();
  });

  it("groups and audits role permissions while protecting OWNER", async () => {
    const overview = await settings.overview(context()) as any;
    expect(overview.permissionGroups.Finance.length).toBeGreaterThan(0);
    await settings.setRolePermissions(context(), roleId, { permissions: ["patients.view", "patients.search"] });
    expect(await db("role_permissions").where({ role_id: roleId }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "2" });
    const ownerRole = await db("roles").where({ clinic_id: clinicId, code: "OWNER" }).first();
    await expect(settings.setRolePermissions(context(), ownerRole.id, { permissions: [] })).rejects.toMatchObject({ code: "OWNER_ROLE_PROTECTED" });
    const financeViewerRole = await db("roles").where({ clinic_id: clinicId, code: "FINANCE_VIEWER" }).first();
    await expect(settings.setRolePermissions(context(), financeViewerRole.id, { permissions: ["finance.viewer.read", "reports.view"] })).rejects.toMatchObject({ code: "FINANCE_VIEWER_ROLE_PROTECTED" });
    await expect(settings.setRolePermissions(context(), roleId, { permissions: ["patients.view", "finance.viewer.read"] })).rejects.toMatchObject({ code: "FINANCE_VIEWER_PERMISSION_RESERVED" });
    expect(await db("role_permissions as mapping").join("permissions as permission", "permission.id", "mapping.permission_id").where({ "mapping.role_id": financeViewerRole.id }).pluck("permission.code")).toEqual(["finance.viewer.read"]);
  });

  it("manages expense categories and preserves effective-dated salary history with manual adjustments", async () => {
    const projectedOwner = (await compensation.list(context()) as any[]).find((row) => row.employeeId === employeeId);
    expect(projectedOwner).toMatchObject({ employeeId, accountStatus: "ACTIVE" });
    expect(projectedOwner.roles).toContain("OWNER");
    const category = await settings.createCategory(context(), { name: `تصنيف ${randomUUID()}` }) as any;
    categoryId = category.id;
    const renamed = `تصنيف معدل ${randomUUID()}`;
    await settings.updateCategory(context(), category.id, { name: renamed });
    expect((await db("expense_categories").where({ id: category.id }).first()).name).toBe(renamed);
    await settings.categoryStatus(context(), category.id, false);
    expect((await db("expense_categories").where({ id: category.id }).first()).status).toBe("INACTIVE");
    const row = await compensation.create(context(), { employeeId, amount: "10000.00", effectiveFrom: "2026-01-01" }) as any;
    const next = await compensation.create(context(), { employeeId, amount: "13000.00", effectiveFrom: "2026-12-01" }) as any;
    compensationIds.push(row.id, next.id);
    expect((await db("employee_compensation").select(db.raw("effective_to::text as effective_to")).where({ id: row.id }).first()).effective_to).toBe("2026-11-30");
    expect((await db("employee_compensation").where({ id: next.id }).first()).effective_to).toBeNull();
    const adjustment = await compensation.createAdjustment(context(), { employeeId, type: "BONUS", amount: "500.00", businessDate: "2026-12-10", reason: "Fixture performance bonus" }) as any;
    adjustmentId = adjustment.id;
    expect(adjustment.adjustment_type).toBe("BONUS");
    const audit = await db("audit_logs").where({ entity_id: row.id }).first();
    expect(audit.metadata).not.toHaveProperty("amount");
    expect(audit.actor_role_codes).toContain("OWNER");
  });

  it("creates an audited effective-dated booking window with optimistic concurrency", async () => {
    const current = await bookingWindow.get(context());
    const row = await bookingWindow.createVersion(context(), {
      expectedCurrentRevision: current.latestRevision,
      effectiveFrom: "2028-01-01",
      startMinute: 600,
      endMinute: 1260,
    });
    bookingWindowId = row.id;
    expect(row).toMatchObject({ revision: current.latestRevision + 1, startMinute: 600, endMinute: 1260 });
    await expect(bookingWindow.createVersion(context(), {
      expectedCurrentRevision: current.latestRevision,
      effectiveFrom: "2028-02-01",
      startMinute: 600,
      endMinute: 1260,
    })).rejects.toMatchObject({ code: "BOOKING_WINDOW_REVISION_CONFLICT" });
    expect(await db("audit_logs").where({ entity_id: row.id, action: "CLINIC_BOOKING_WINDOW_CREATED" }).first()).toBeTruthy();
  });
});
