import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { localDateAt } from "../schedules/domain/clinic-time";
import { CompensationService } from "./compensation.service";

const enabled = process.env.RUN_DB_INTEGRATION === "true";

describe.skipIf(!enabled)("Deferred Compensation PostgreSQL contract", () => {
  // Deferred-domain contract suite: exercises the preserved implementation
  // explicitly without opening the V1 runtime feature gate.
  const service = new CompensationService(undefined, () => undefined);
  let clinicId = "";
  let branchId = "";
  let ownerId = "";
  let employeeId = "";
  let payrollEmployeeId = "";
  let today = "";

  const context = (): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: ownerId, username: "uat2.compensation", email: "uat2.compensation@example.invalid", name: "UAT2 Compensation", initials: "U", status: "ACTIVE" },
    clinic: { id: clinicId, name: "Class Dent" },
    branches: [{ id: branchId, name: "UAT2 Payroll" }],
    roles: ["OWNER"],
    permissions: ["compensation.view", "compensation.manage"],
  });

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    const owner = await db("users").where({ clinic_id: clinic.id }).orderBy("created_at").first();
    clinicId = clinic.id;
    ownerId = owner.id;
    employeeId = randomUUID();
    payrollEmployeeId = randomUUID();
    branchId = randomUUID();
    today = localDateAt(new Date(), clinic.timezone ?? "Africa/Cairo");
    await db("branches").insert({ id: branchId, clinic_id: clinicId, name: "UAT2 Payroll Branch", code: `UAT2_PAY_${randomUUID().slice(0, 8)}`, is_active: true });
    await db("employees").insert({ id: employeeId, clinic_id: clinicId, full_name: "UAT2 Compensation Employee", employment_status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    await db("employees").insert({ id: payrollEmployeeId, clinic_id: clinicId, full_name: "Synthetic Monthly Statement", employment_status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: branchId, business_date: today, opening_cash: "1000.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: new Date() });
  });

  afterAll(async () => {
    const compensationIds = (await db("employee_compensation").select("id").where({ clinic_id: clinicId }).whereIn("employee_id", [employeeId, payrollEmployeeId])).map((row) => row.id);
    const adjustmentIds = (await db("employee_compensation_adjustments").select("id").where({ clinic_id: clinicId }).whereIn("employee_id", [employeeId, payrollEmployeeId])).map((row) => row.id);
    await db("audit_logs").whereIn("entity_id", [...compensationIds, ...adjustmentIds]).delete();
    await db("employee_compensation_adjustments").where({ clinic_id: clinicId, employee_id: employeeId }).delete();
    await db("employee_compensation_adjustments").where({ clinic_id: clinicId, employee_id: payrollEmployeeId }).delete();
    await db("employee_compensation").where({ clinic_id: clinicId, employee_id: employeeId }).delete();
    await db("employee_compensation").where({ clinic_id: clinicId, employee_id: payrollEmployeeId }).delete();
    await db("cash_day_events").where({ clinic_id: clinicId, branch_id: branchId }).delete();
    await db("cash_movements").where({ clinic_id: clinicId, branch_id: branchId }).delete();
    await db("cash_days").where({ clinic_id: clinicId, branch_id: branchId }).delete();
    await db("employees").where({ clinic_id: clinicId, id: employeeId }).delete();
    await db("employees").where({ clinic_id: clinicId, id: payrollEmployeeId }).delete();
    await db("branches").where({ clinic_id: clinicId, id: branchId }).delete();
    await db.destroy();
  });

  it("posts one current-date salary payment and keeps an advance separate", async () => {
    const key = `uat2-salary-${randomUUID()}`;
    const payment = await service.createAdjustment(context(), { employeeId, type: "SALARY_PAYMENT", amount: "5600.00", businessDate: today, reason: "UAT2 monthly payroll", method: "CASH", branchId, idempotencyKey: key });
    const retry = await service.createAdjustment(context(), { employeeId, type: "SALARY_PAYMENT", amount: "5600.00", businessDate: today, reason: "UAT2 monthly payroll", method: "CASH", branchId, idempotencyKey: key });
    expect(retry.id).toBe(payment.id);
    expect(await db("employee_compensation_adjustments").where({ clinic_id: clinicId, idempotency_key: key }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: `staff:${key}` }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });

    const advance = await service.createAdjustment(context(), { employeeId, type: "ADVANCE", amount: "2000.00", businessDate: today, reason: "UAT2 separate advance balance" });
    expect(advance.cash_movement_id).toBeNull();
    const listed = await service.list(context());
    const employee = listed.find((row) => row.employeeId === employeeId);
    expect(employee?.adjustments).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "SALARY_PAYMENT", amount: "5600.00", paymentMethod: "CASH" }),
      expect.objectContaining({ type: "ADVANCE", amount: "2000.00", paymentMethod: null }),
    ]));
  });

  it("uses one monthly read model and deducts only explicit advance recovery", async () => {
    const month = "2039-05";
    await db("employee_compensation").insert({ clinic_id: clinicId, employee_id: payrollEmployeeId, amount: "10000.00", currency: "EGP", effective_from: `${month}-01`, created_by: ownerId });
    await db("employee_compensation_adjustments").insert([
      { clinic_id: clinicId, employee_id: payrollEmployeeId, adjustment_type: "BONUS", amount: "500.00", business_date: `${month}-02`, reason: "Synthetic bonus", created_by: ownerId },
      { clinic_id: clinicId, employee_id: payrollEmployeeId, adjustment_type: "OVERTIME_ADJUSTMENT", amount: "400.00", business_date: `${month}-03`, reason: "Synthetic manual overtime", created_by: ownerId },
      { clinic_id: clinicId, employee_id: payrollEmployeeId, adjustment_type: "DEDUCTION", amount: "300.00", business_date: `${month}-04`, reason: "Synthetic deduction", created_by: ownerId },
      { clinic_id: clinicId, employee_id: payrollEmployeeId, adjustment_type: "ADVANCE", amount: "2000.00", business_date: `${month}-05`, reason: "Synthetic advance issuance", created_by: ownerId },
      { clinic_id: clinicId, employee_id: payrollEmployeeId, adjustment_type: "ADVANCE_RECOVERY", amount: "1000.00", business_date: `${month}-06`, reason: "Synthetic approved recovery", created_by: ownerId },
      { clinic_id: clinicId, employee_id: payrollEmployeeId, adjustment_type: "SALARY_PAYMENT", amount: "3000.00", business_date: `${month}-07`, reason: "Synthetic salary payment", created_by: ownerId },
    ]);
    const statement = (await service.monthly(context(), month)).find((row) => row.employeeId === payrollEmployeeId);
    expect(statement).toMatchObject({ base: "10000.00", bonus: "500.00", overtime: "400.00", deductions: "300.00", advancesIssued: "2000.00", advanceRecovery: "1000.00", payable: "9600.00", paid: "3000.00", remaining: "6600.00" });
    expect(statement?.sourceLedgerIds).toHaveLength(6);
  });

  it("rejects a financial staff payment outside the current clinic date", async () => {
    const previous = new Date(`${today}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    await expect(service.createAdjustment(context(), {
      employeeId,
      type: "SALARY_PAYMENT",
      amount: "100.00",
      businessDate: previous.toISOString().slice(0, 10),
      reason: "UAT2 backdated payment attempt",
      method: "BANK_TRANSFER",
      branchId,
      idempotencyKey: `uat2-backdated-${randomUUID()}`,
    })).rejects.toMatchObject({ code: "COMPENSATION_BACKDATED_PAYMENT_NOT_ALLOWED" });
  });

  it("previews actual-calendar salary periods without changing ledger settlement or writing on reads", async () => {
    const missing = (await service.monthly(context(), "2038-10")).find(row => row.employeeId === employeeId);
    expect(missing?.baseSalaryPreview).toMatchObject({ status: "UNAVAILABLE", reason: "MISSING_HIRE_DATE", postingAllowed: false });
    await db("employees").where({ id: employeeId, clinic_id: clinicId }).update({ hire_date: "2038-10-16" });
    await db("employee_compensation").insert([
      { clinic_id: clinicId, employee_id: employeeId, amount: "6200.00", currency: "EGP", effective_from: "2038-10-01", effective_to: "2038-10-23", created_by: ownerId },
      { clinic_id: clinicId, employee_id: employeeId, amount: "9300.00", currency: "EGP", effective_from: "2038-10-24", effective_to: "2038-10-31", created_by: ownerId },
    ]);
    const snapshot = async () => Promise.all(["employee_compensation", "employee_compensation_adjustments", "cash_movements", "audit_logs"].map(table => db(table).where({ clinic_id: clinicId }).orderBy("id")));
    const before = await snapshot();
    const result = (await service.monthly(context(), "2038-10")).find(row => row.employeeId === employeeId);
    expect(result).toMatchObject({ base: "9300.00", payable: "9300.00", paid: "0.00", baseSalaryPreview: { status: "PREVIEW_ONLY", postingAllowed: false, calculation: { total: "4000.00", daysInMonth: 31, lines: [ { monthlyBase: "6200.00", eligibleDays: 8, amount: "1600.00" }, { monthlyBase: "9300.00", eligibleDays: 8, amount: "2400.00" } ] } } });
    expect(await snapshot()).toEqual(before);
    expect(await service.monthly({ ...context(), clinic: { id: randomUUID(), name: "Other synthetic clinic" } }, "2038-10")).toEqual([]);
    await expect(service.monthly({ ...context(), roles: ["RECEPTION"] }, "2038-10")).rejects.toMatchObject({ code: "AUTH_FORBIDDEN" });
    await db("employees").where({ id: employeeId }).update({ employment_status: "INACTIVE" });
    expect((await service.monthly(context(), "2038-10")).find(row => row.employeeId === employeeId)?.baseSalaryPreview).toMatchObject({ status: "UNAVAILABLE", reason: "EMPLOYMENT_DATES_REQUIRE_REVIEW" });
    await db("employees").where({ id: employeeId }).update({ employment_status: "ACTIVE" });
  });

  it("creates an effective-dated salary version once, preserves history, and explains conflicts", async () => {
    const start = "2040-01-01";
    const next = "2040-02-01";
    const first = await service.create(context(), { employeeId, amount: "9000.00", effectiveFrom: start });
    const retry = await service.create(context(), { employeeId, amount: "9000.00", effectiveFrom: start });
    expect(retry.id).toBe(first.id);

    const second = await service.create(context(), { employeeId, amount: "10000.00", effectiveFrom: next });
    expect(second.id).not.toBe(first.id);
    const rows = await db("employee_compensation")
      .select("id", "effective_from", db.raw("effective_to::text as effective_to"))
      .where({ clinic_id: clinicId, employee_id: employeeId })
      .whereIn("effective_from", [start, next])
      .orderBy("effective_from");
    expect(rows).toHaveLength(2);
    expect(rows[0].effective_to).toBe("2040-01-31");
    expect(rows[1].effective_to).toBeNull();

    await expect(service.create(context(), { employeeId, amount: "11000.00", effectiveFrom: next }))
      .rejects.toMatchObject({ code: "COMPENSATION_EFFECTIVE_DATE_CONFLICT" });
  });
});
