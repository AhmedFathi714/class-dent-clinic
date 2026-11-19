import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../shared/database/knex";
import { errorMiddleware } from "../shared/middleware/error.middleware";
import type { RequestAuthenticator } from "../shared/middleware/auth.middleware";
import type { AuthContext } from "./auth/auth.types";
import { CompensationService } from "./compensation/compensation.service";
import { createCompensationRouter } from "./compensation/compensation.routes";
import { InventoryService } from "./inventory/application/inventory.service";
import { KnexInventoryRepository } from "./inventory/infrastructure/knex-inventory.repository";
import { createInventoryRouter } from "./inventory/inventory.routes";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("V1 deferred backend endpoint containment", () => {
  let owner: AuthContext;
  let accidental: AuthContext;
  let itemId = "";
  let employeeId = "";
  let storedAdjustmentId = "";
  let storedMovementId = "";
  const inventory = new InventoryService(new KnexInventoryRepository(db));
  const compensation = new CompensationService();

  const authenticator: RequestAuthenticator = {
    async authenticateRequest(token) {
      return { context: token === "accidental-permissions" ? accidental : owner, sessionId: `synthetic-${token}` };
    },
  };

  const app = express();
  app.use(express.json());
  app.use("/api/compensation", createCompensationRouter(authenticator));
  app.use("/api/inventory", createInventoryRouter(authenticator, inventory));
  app.use(errorMiddleware);

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    const user = await db("users").where({ clinic_id: clinic.id, username: "owner" }).first();
    const branches = await db("branches").select("id", "name").where({ clinic_id: clinic.id, is_active: true });
    owner = {
      user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: user.id, username: user.username, email: user.email, name: user.display_name, initials: "O", status: "ACTIVE" },
      clinic: { id: clinic.id, name: clinic.name },
      branches,
      roles: ["OWNER"],
      permissions: ["compensation.view", "compensation.manage", "inventory.view", "inventory.manage", "inventory.receive", "inventory.adjust", "inventory.count", "inventory.request"],
    };
    accidental = { ...owner, roles: ["RECEPTION"] };
    employeeId = (await db("employees").where({ clinic_id: clinic.id, user_id: user.id }).first()).id;
    itemId = randomUUID();
    await db("inventory_items").insert({ id: itemId, clinic_id: clinic.id, name: `Synthetic containment item ${itemId}`, unit: "box", minimum_level: "0.000", status: "ACTIVE" });
    await db("inventory_balances").insert({ clinic_id: clinic.id, branch_id: branches[0].id, item_id: itemId, quantity: "1.000" });
    [storedMovementId] = await db("stock_movements").insert({ clinic_id: clinic.id, branch_id: branches[0].id, item_id: itemId, movement_type: "PURCHASE_RECEIPT", quantity: "1.000", quantity_delta: "1.000", reason: "Synthetic stored command", idempotency_key: "stored-inventory-command", actor_user_id: user.id }).returning("id").then((rows) => rows.map((row) => row.id));
    [storedAdjustmentId] = await db("employee_compensation_adjustments").insert({ clinic_id: clinic.id, employee_id: employeeId, adjustment_type: "BONUS", amount: "1.00", business_date: "2026-11-13", reason: "Synthetic stored command", idempotency_key: "stored-compensation-command", created_by: user.id }).returning("id").then((rows) => rows.map((row) => row.id));
  });

  afterAll(async () => {
    await db("employee_compensation_adjustments").where({ clinic_id: owner.clinic.id, id: storedAdjustmentId }).delete();
    await db("stock_movements").where({ clinic_id: owner.clinic.id, id: storedMovementId }).delete();
    await db("inventory_balances").where({ clinic_id: owner.clinic.id, item_id: itemId }).delete();
    await db("inventory_items").where({ clinic_id: owner.clinic.id, id: itemId }).delete();
    await db.destroy();
  });

  const snapshot = async () => {
    const tables = ["employee_compensation", "employee_compensation_adjustments", "cash_days", "cash_movements", "stock_movements", "inventory_balances", "inventory_counts", "inventory_supply_requests", "inventory_supply_operations", "audit_logs"];
    const canonical = (row: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(row).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value])));
    return Object.fromEntries(await Promise.all(tables.map(async (table) => [table, (await db(table).where({ clinic_id: owner.clinic.id })).map(canonical).sort()])));
  };

  it("rejects every authenticated Compensation operation before reads, replay, or payout writes", async () => {
    const before = await snapshot();
    const paths: Array<{ method: "get" | "post"; path: string; body?: Record<string, unknown> }> = [
      { method: "get", path: "/api/compensation" },
      { method: "get", path: "/api/compensation/monthly?month=2026-11" },
      { method: "post", path: "/api/compensation", body: { employeeId: owner.user.id, amount: "999999.00", effectiveFrom: "2026-11-01" } },
      { method: "post", path: "/api/compensation/adjustments", body: { employeeId, type: "SALARY_PAYMENT", amount: "999999.00", businessDate: "2026-11-13", method: "CASH", branchId: owner.branches[0].id, idempotencyKey: "stored-compensation-command" } },
    ];
    for (const token of ["owner-all-permissions", "accidental-permissions"]) {
      for (const testCase of paths) {
        const response = await request(app)[testCase.method](testCase.path)
          .set("Authorization", `Bearer ${token}`)
          .send(testCase.body);
        expect(response.status).toBe(410);
        expect(response.body.error).toMatchObject({ code: "COMPENSATION_DEFERRED" });
        expect(response.body).not.toHaveProperty("data");
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  it("blocks deferred Inventory operations and replay while preserving Supplier item lookup", async () => {
    const before = await snapshot();
    const item = await db("inventory_items").where({ clinic_id: owner.clinic.id, id: itemId, status: "ACTIVE" }).first();
    expect(item).toBeTruthy();
    const branchId = owner.branches[0].id;
    const blocked: Array<{ method: "get" | "post"; path: string; body?: Record<string, unknown> }> = [
      { method: "post", path: "/api/inventory/items", body: { name: "Synthetic blocked item", unit: "box" } },
      { method: "get", path: "/api/inventory/movements" },
      { method: "post", path: "/api/inventory/movements", body: { branchId, itemId: item.id, type: "PURCHASE_RECEIPT", quantity: "9", reason: "changed intent", idempotencyKey: "stored-inventory-command" } },
      { method: "post", path: "/api/inventory/movements", body: { branchId: randomUUID(), itemId: item.id, type: "PURCHASE_RECEIPT", quantity: "1", reason: "cross-branch replay", idempotencyKey: "stored-inventory-command" } },
      { method: "post", path: "/api/inventory/counts", body: { branchId, itemId: item.id, countedQuantity: "9", idempotencyKey: "stored-inventory-command" } },
      { method: "get", path: "/api/inventory/supply-options" },
      { method: "get", path: "/api/inventory/supply-requests" },
      { method: "post", path: "/api/inventory/supply-requests", body: { branchId, date: "2026-11-13", lines: [{ itemId: item.id, quantity: "1" }], idempotencyKey: "stored-or-changed-intent" } },
      { method: "post", path: "/api/inventory/supply-requests/00000000-0000-4000-8000-000000000001/issue", body: { reason: "blocked", lines: [], idempotencyKey: "stored-or-changed-intent" } },
      { method: "post", path: "/api/inventory/supply-requests/00000000-0000-4000-8000-000000000001/return", body: { reason: "blocked", lines: [], idempotencyKey: "stored-or-changed-intent" } },
    ];
    for (const token of ["owner-all-permissions", "accidental-permissions"]) {
      for (const testCase of blocked) {
        const response = await request(app)[testCase.method](testCase.path)
          .set("Authorization", `Bearer ${token}`)
          .send(testCase.body);
        expect(response.status).toBe(410);
        expect(response.body.error).toMatchObject({ code: "INVENTORY_OPERATIONS_DEFERRED" });
        expect(response.body).not.toHaveProperty("data");
      }
    }
    const lookup = await request(app).get("/api/inventory/items").set("Authorization", "Bearer owner-all-permissions");
    expect(lookup.status).toBe(200);
    expect(lookup.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: item.id })]));
    expect(await snapshot()).toEqual(before);
  });

  it("also fails closed at service boundaries used by future internal or scheduled callers", async () => {
    await expect(compensation.monthly(owner, "2026-11")).rejects.toMatchObject({ statusCode: 410, code: "COMPENSATION_DEFERRED" });
    await expect(inventory.recordMovement(owner, {})).rejects.toMatchObject({ statusCode: 410, code: "INVENTORY_OPERATIONS_DEFERRED" });
  });
});
