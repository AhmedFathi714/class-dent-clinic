import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { AuthContext } from "../auth/auth.types";
import { SupplierService } from "./application/supplier.service";
import { GoodsReceiptService } from "./goods-receipt.service";
import { KnexSupplierRepository } from "./infrastructure/knex-supplier.repository";
import { createSupplierRouter } from "./supplier.routes";
import { localDateAt } from "../schedules/domain/clinic-time";
import { JourneyService } from "../journey/application/journey.service";
import { KnexJourneyRepository } from "../journey/infrastructure/knex-journey.repository";
import { ScheduleService } from "../schedules/application/schedule.service";
import { KnexScheduleRepository } from "../schedules/infrastructure/knex-schedule.repository";
import { moneyToCents } from "../../shared/money";
import { calendarDate } from "../../shared/time/calendar-date";
import { FinanceService } from "../finance/application/finance.service";
import { KnexFinanceRepository } from "../finance/infrastructure/knex-finance.repository";

if (process.env.RUN_DB_INTEGRATION === "true") {
  const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as {
    assertSafeTestDatabase: () => string;
  };
  assertSafeTestDatabase();
}

const enabled = process.env.RUN_DB_INTEGRATION === "true";

describe.skipIf(!enabled)("Supplier finance PostgreSQL integration", () => {
  let clinicId = "";
  let branchId = "";
  let ownerId = "";
  let secondOwnerId = "";
  const supplierIds: string[] = [];
  const itemIds: string[] = [];
  const branchIds: string[] = [];
  const commandKeys: string[] = [];
  const cashDayIds: string[] = [];
  const expenseIds: string[] = [];
  let operationAt = new Date("2026-10-29T10:00:00.000Z");
  const setOperationDate = (value: unknown) => {
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value))
      operationAt = new Date(`${value}T12:00:00+02:00`);
  };
  const baseService = new SupplierService(new KnexSupplierRepository(db), () => new Date(operationAt));
  const service = new Proxy(baseService, {
    get(target, property) {
      if (property === "payment") return (actor: AuthContext, supplierId: string, input: Record<string, unknown>) => {
        setOperationDate(input.paymentDate);
        return target.payment(actor, supplierId, Object.hasOwn(input, "externalReference")
          ? input
          : { ...input, externalReference: `TEST-EVIDENCE-${randomUUID()}` });
      };
      if (property === "correctPayment") return (actor: AuthContext, supplierId: string, paymentId: string, input: Record<string, unknown>) => {
        const replacement = input.replacement as Record<string, unknown>;
        setOperationDate(replacement.paymentDate);
        return target.correctPayment(actor, supplierId, paymentId, {
          ...input,
          replacement: Object.hasOwn(replacement, "externalReference")
            ? replacement
            : { ...replacement, externalReference: `TEST-CORRECTION-${randomUUID()}` },
        });
      };
      if (property === "refundPayment") return (actor: AuthContext, supplierId: string, paymentId: string, input: Record<string, unknown>) => {
        setOperationDate(input.refundDate);
        return target.refundPayment(actor, supplierId, paymentId, input);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const goods = new GoodsReceiptService();

  const context = (): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: ownerId, username: "owner", email: "owner@example.invalid", name: "Owner", initials: "O", status: "ACTIVE" },
    clinic: { id: clinicId, name: "Class Dent" },
    branches: [{ id: branchId, name: "الشيخ زايد" }],
    roles: ["OWNER"],
    permissions: ["suppliers.view", "suppliers.manage", "supplier_invoices.create", "supplier_payments.create", "goods_receipts.view", "goods_receipts.create", "cash_day.view", "cash_day.close", "expenses.create", "cash_movements.create"],
  });

  const secondOwnerContext = (): AuthContext => ({
    ...context(),
    user: { ...context().user, id: secondOwnerId, username: "owner.supplier.fixture", email: "owner.supplier.fixture@example.invalid", name: "Second Owner" },
  });

  const evidence = (label: string) => `${label}-${randomUUID()}`;

  const createSupplier = async (label: string) => {
    const supplier = await service.create(context(), { name: `${label} ${randomUUID()}` }) as { id: string };
    supplierIds.push(supplier.id);
    return supplier;
  };

  const ensureCashDay = async (date: string, openingCash = "5000.00") => {
    const existing = await db("cash_days").where({ clinic_id: clinicId, branch_id: branchId, business_date: date }).first();
    if (existing) {
      await db("cash_days").where({ id: existing.id }).update({
        opening_cash: openingCash,
        expected_closing_cash: null,
        actual_counted_cash: null,
        variance: null,
        status: "OPEN",
        closed_by: null,
        closed_at: null,
      });
      return existing.id as string;
    }
    const id = randomUUID();
    cashDayIds.push(id);
    await db("cash_days").insert({
      id,
      clinic_id: clinicId,
      branch_id: branchId,
      business_date: date,
      opening_cash: openingCash,
      status: "OPEN",
      version: 1,
      opened_by: ownerId,
      opened_at: new Date(`${date}T08:00:00+02:00`),
    });
    return id;
  };

  const journeyAt = (date: string) => new JourneyService(
    new KnexJourneyRepository(db),
    new ScheduleService(new KnexScheduleRepository(db)),
    () => new Date(`${date}T12:00:00+02:00`),
  );

  const createInvoice = async (supplierId: string, amount: string) => {
    const key = randomUUID();
    commandKeys.push(key);
    return service.invoice(context(), supplierId, {
      branchId,
      invoiceNumber: `INV-${randomUUID()}`,
      invoiceDate: "2026-10-29",
      amount,
      idempotencyKey: key,
    }) as Promise<{ id: string }>;
  };

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    clinicId = clinic.id;
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    secondOwnerId = randomUUID();
    await db("users").insert({ id: secondOwnerId, clinic_id: clinicId, username: `owner.supplier.${secondOwnerId}`, email: `owner.supplier.${secondOwnerId}@example.invalid`, display_name: "Synthetic second Owner", password_hash: null, status: "ACTIVE" });
    branchId = randomUUID();
    branchIds.push(branchId);
    await db("branches").insert({ id: branchId, clinic_id: clinicId, name: "Synthetic Supplier Finance Branch", code: `SUP-FIN-${randomUUID()}`, is_active: true });
    const ownerRole = await db("roles").where({ clinic_id: clinicId, code: "OWNER" }).first();
    await db("user_roles").insert({ clinic_id: clinicId, user_id: secondOwnerId, role_id: ownerRole.id });
    await db("user_branches").insert([
      { clinic_id: clinicId, user_id: ownerId, branch_id: branchId },
      { clinic_id: clinicId, user_id: secondOwnerId, branch_id: branchId },
    ]);
  });

  afterAll(async () => {
    for (const supplierId of supplierIds) {
      const receiptIds = (await db("goods_receipts").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      const movementIds = receiptIds.length
        ? (await db("goods_receipt_items").whereIn("goods_receipt_id", receiptIds).select("stock_movement_id")).map((row) => row.stock_movement_id)
        : [];
      if (await db.schema.hasTable("supplier_payment_evidence_claims")) await db("supplier_payment_evidence_claims").where({ supplier_id: supplierId }).delete();
      if (await db.schema.hasTable("supplier_refunds")) await db("supplier_refunds").where({ supplier_id: supplierId }).delete();
      if (await db.schema.hasTable("supplier_payment_reversals")) await db("supplier_payment_reversals").where({ supplier_id: supplierId }).delete();
      if (await db.schema.hasTable("supplier_payment_allocation_reversals")) await db("supplier_payment_allocation_reversals").where({ supplier_id: supplierId }).delete();
      if (await db.schema.hasTable("supplier_payment_allocations")) await db("supplier_payment_allocations").where({ supplier_id: supplierId }).delete();
      if (receiptIds.length) {
        await db("goods_receipt_items").whereIn("goods_receipt_id", receiptIds).delete();
        await db("goods_receipts").whereIn("id", receiptIds).delete();
      }
      if (movementIds.length) await db("stock_movements").whereIn("id", movementIds).delete();
      const invoiceIds = (await db("supplier_invoices").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      const paymentIds = (await db("supplier_payments").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      await db("audit_logs").whereIn("entity_id", [supplierId, ...invoiceIds, ...paymentIds, ...receiptIds]).delete();
      await db("supplier_payments").where({ supplier_id: supplierId }).delete();
      await db("supplier_invoices").where({ supplier_id: supplierId }).delete();
      await db("suppliers").where({ id: supplierId }).delete();
    }
    for (const itemId of itemIds) {
      await db("inventory_balances").where({ item_id: itemId }).delete();
      await db("inventory_items").where({ id: itemId }).delete();
    }
    if (cashDayIds.length) await db("cash_day_events").whereIn("cash_day_id", cashDayIds).delete();
    if (cashDayIds.length) await db("cash_days").whereIn("id", cashDayIds).delete();
    if (expenseIds.length) await db("audit_logs").whereIn("entity_id", expenseIds).delete();
    if (expenseIds.length) await db("expenses").whereIn("id", expenseIds).delete();
    if (commandKeys.length) await db("finance_idempotency_commands").whereIn("idempotency_key", commandKeys).delete();
    if (branchIds.length && await db.schema.hasTable("finance_refund_source_policies")) {
      await db.raw("ALTER TABLE finance_refund_source_policies DISABLE TRIGGER finance_refund_source_policies_immutable");
      try {
        await db("finance_refund_source_policies").whereIn("branch_id", branchIds).delete();
      } finally {
        await db.raw("ALTER TABLE finance_refund_source_policies ENABLE TRIGGER finance_refund_source_policies_immutable");
      }
    }
    if (branchIds.length) await db("audit_logs").whereIn("branch_id", branchIds).delete();
    await db("user_branches").whereIn("user_id", [ownerId, secondOwnerId]).where({ branch_id: branchId }).delete();
    await db("user_roles").where({ user_id: secondOwnerId }).delete();
    await db("users").where({ id: secondOwnerId }).delete();
    if (branchIds.length) await db("branches").whereIn("id", branchIds).delete();
    await db.destroy();
  });

  it("increases stock only from the quantity actually received", async () => {
    const supplier = await service.create(context(), { name: `مورد ${randomUUID()}`, phone: "01000000000" }) as { id: string };
    supplierIds.push(supplier.id);
    const [item] = await db("inventory_items").insert({
      clinic_id: clinicId,
      name: `خامة ${randomUUID()}`,
      unit: "علبة",
      minimum_level: 0,
      status: "ACTIVE",
    }).returning("*");
    itemIds.push(item.id);
    await goods.create(context(), supplier.id, {
      branchId,
      reference: "Partial fixture",
      idempotencyKey: randomUUID(),
      items: [{ itemId: item.id, expectedQuantity: "10", receivedQuantity: "6" }],
    });
    expect(Number((await db("inventory_balances").where({ item_id: item.id, branch_id: branchId }).first()).quantity)).toBe(6);
  });

  it("accepts numeric(14,2) maximum invoices and rejects overflow with zero writes", async () => {
    const supplier = await createSupplier("مورد حدود مالية");
    const validKey = randomUUID(), overflowKey = randomUUID();
    commandKeys.push(validKey, overflowKey);
    await expect(service.invoice(context(), supplier.id, {
      branchId,
      invoiceNumber: `MAX-${randomUUID()}`,
      invoiceDate: "2026-10-29",
      amount: "999999999999.99",
      idempotencyKey: validKey,
    })).resolves.toMatchObject({ amount: "999999999999.99" });
    const before = {
      invoices: Number((await db("supplier_invoices").where({ supplier_id: supplier.id }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ idempotency_key: overflowKey }).count({ count: "*" }).first())!.count),
      audits: Number((await db("audit_logs").where({ entity_type: "SUPPLIER_INVOICE" }).count({ count: "*" }).first())!.count),
    };
    await expect(service.invoice(context(), supplier.id, {
      branchId,
      invoiceNumber: `OVER-${randomUUID()}`,
      invoiceDate: "2026-10-29",
      amount: "1000000000000.00",
      idempotencyKey: overflowKey,
    })).rejects.toMatchObject({ statusCode: 400, code: "SUPPLIER_INVALID_INPUT" });
    expect({
      invoices: Number((await db("supplier_invoices").where({ supplier_id: supplier.id }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ idempotency_key: overflowKey }).count({ count: "*" }).first())!.count),
      audits: Number((await db("audit_logs").where({ entity_type: "SUPPLIER_INVOICE" }).count({ count: "*" }).first())!.count),
    }).toEqual(before);
  });

  it("rejects a supplier cash payment above the reception drawer balance with zero writes", async () => {
    const date = "2026-10-20";
    await ensureCashDay(date, "0.00");
    const supplier = await createSupplier("مورد رفض رصيد الدرج");
    const key = randomUUID();
    commandKeys.push(key);
    const before = {
      payments: Number((await db("supplier_payments").where({ supplier_id: supplier.id }).count({ count: "*" }).first())!.count),
      allocations: Number((await db("supplier_payment_allocations").where({ supplier_id: supplier.id }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ operation_type: "SUPPLIER_PAYMENT", idempotency_key: key }).count({ count: "*" }).first())!.count),
      audits: Number((await db("audit_logs").where({ action: "SUPPLIER_PAYMENT_POSTED" }).count({ count: "*" }).first())!.count),
    };

    const api = express();
    api.use(express.json());
    api.use("/api/suppliers", createSupplierRouter({ authenticateRequest: async () => ({ context: context(), sessionId: randomUUID() }) }, service));
    api.use(notFoundMiddleware);
    api.use(errorMiddleware);
    await request(api)
      .post(`/api/suppliers/${supplier.id}/payments`)
      .set("Authorization", "Bearer synthetic-owner")
      .send({
        branchId,
        amount: "100.00",
        method: "CASH",
        paymentDate: date,
        externalReference: evidence("NO-CASH"),
        idempotencyKey: key,
        allocations: [],
      })
      .expect(409)
      .expect((response) => expect(response.body.error.code).toBe("CASH_DRAWER_INSUFFICIENT_FUNDS"));

    expect({
      payments: Number((await db("supplier_payments").where({ supplier_id: supplier.id }).count({ count: "*" }).first())!.count),
      allocations: Number((await db("supplier_payment_allocations").where({ supplier_id: supplier.id }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ operation_type: "SUPPLIER_PAYMENT", idempotency_key: key }).count({ count: "*" }).first())!.count),
      audits: Number((await db("audit_logs").where({ action: "SUPPLIER_PAYMENT_POSTED" }).count({ count: "*" }).first())!.count),
    }).toEqual(before);
    expect((await db("cash_days").where({ clinic_id: clinicId, branch_id: branchId, business_date: date }).first()).status).toBe("OPEN");
  });

  it("keeps exact and partial supplier cash payouts closable", async () => {
    const supplier = await createSupplier("مورد إغلاق اليومية");
    const exactDate = "2026-10-22";
    const partialDate = "2026-10-23";
    await ensureCashDay(exactDate, "1000.00");
    await ensureCashDay(partialDate, "1000.00");
    const exactKey = randomUUID();
    const partialKey = randomUUID();
    commandKeys.push(exactKey, partialKey);

    await service.payment(context(), supplier.id, {
      branchId,
      amount: "1000.00",
      method: "CASH",
      paymentDate: exactDate,
      externalReference: evidence("DRAWER-EXACT"),
      idempotencyKey: exactKey,
      allocations: [],
    });
    expect((await journeyAt(exactDate).dailySummary(context(), { branchId, date: exactDate })).expectedPhysicalCash).toBe("0.00");
    await expect(journeyAt(exactDate).closeCashDay(context(), { branchId, date: exactDate, actualCountedCash: "0.00" })).resolves.toMatchObject({ status: "CLOSED" });

    await service.payment(context(), supplier.id, {
      branchId,
      amount: "400.00",
      method: "CASH",
      paymentDate: partialDate,
      externalReference: evidence("DRAWER-PARTIAL"),
      idempotencyKey: partialKey,
      allocations: [],
    });
    expect((await journeyAt(partialDate).dailySummary(context(), { branchId, date: partialDate })).expectedPhysicalCash).toBe("600.00");
    await expect(journeyAt(partialDate).closeCashDay(context(), { branchId, date: partialDate, actualCountedCash: "600.00" })).resolves.toMatchObject({ status: "CLOSED" });
  });

  it("rejects a supplier cash payout one cent above the available drawer", async () => {
    const date = "2026-10-25";
    await ensureCashDay(date, "1000.00");
    const supplier = await createSupplier("مورد فرق قرش");
    const key = randomUUID();
    commandKeys.push(key);
    await expect(service.payment(context(), supplier.id, {
      branchId,
      amount: "1000.01",
      method: "CASH",
      paymentDate: date,
      externalReference: evidence("ONE-CENT-OVER"),
      idempotencyKey: key,
      allocations: [],
    })).rejects.toMatchObject({ statusCode: 409, code: "CASH_DRAWER_INSUFFICIENT_FUNDS" });
    expect(await db("supplier_payments").where({ idempotency_key: key })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ idempotency_key: key })).toHaveLength(0);
    expect((await journeyAt(date).dailySummary(context(), { branchId, date })).expectedPhysicalCash).toBe("1000.00");
  });

  it("keeps supplier numeric(14,2) amounts independent from the numeric(12,2) drawer", async () => {
    const date = "2026-10-26";
    await ensureCashDay(date, "9999999999.99");
    const supplier = await createSupplier("مورد حدود الدرج");
    const bankKey = randomUUID();
    const cashKey = randomUUID();
    const movementKey = randomUUID();
    commandKeys.push(bankKey, cashKey, movementKey);

    await expect(service.payment(context(), supplier.id, {
      branchId,
      amount: "999999999999.99",
      method: "BANK_TRANSFER",
      paymentDate: date,
      externalReference: evidence("MAX-BANK"),
      idempotencyKey: bankKey,
      allocations: [],
    })).resolves.toMatchObject({ amount: "999999999999.99", method: "BANK_TRANSFER" });
    await expect(service.payment(context(), supplier.id, {
      branchId,
      amount: "999999999999.99",
      method: "CASH",
      paymentDate: date,
      externalReference: evidence("MAX-CASH"),
      idempotencyKey: cashKey,
      allocations: [],
    })).rejects.toMatchObject({ statusCode: 409, code: "CASH_DRAWER_INSUFFICIENT_FUNDS" });
    await expect(journeyAt(date).postCashMovement(context(), {
      branchId,
      amount: "0.01",
      direction: "IN",
      reason: "Upper bound proof",
      idempotencyKey: movementKey,
    })).rejects.toMatchObject({ statusCode: 409, code: "CASH_DRAWER_BALANCE_OUT_OF_RANGE" });
    expect(await db("supplier_payments").where({ idempotency_key: cashKey })).toHaveLength(0);
    expect(await db("cash_movements").where({ idempotency_key: movementKey })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").whereIn("idempotency_key", [cashKey, movementKey])).toHaveLength(0);
    await expect(journeyAt(date).closeCashDay(context(), { branchId, date, actualCountedCash: "9999999999.99" })).resolves.toMatchObject({ status: "CLOSED" });
  });

  it("serializes concurrent supplier cash payouts against one reception drawer", async () => {
    const date = "2026-10-21";
    await ensureCashDay(date, "1000.00");
    const supplier = await createSupplier("مورد تزامن رصيد الدرج");
    const keys = [randomUUID(), randomUUID()];
    commandKeys.push(...keys);
    const results = await Promise.allSettled(keys.map((key, index) => service.payment(
      index === 0 ? context() : secondOwnerContext(),
      supplier.id,
      {
        branchId,
        amount: "700.00",
        method: "CASH",
        paymentDate: date,
        externalReference: evidence(`DRAWER-RACE-${index}`),
        idempotencyKey: key,
        duplicateRiskAcknowledged: true,
        allocations: [],
      },
    )));

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ statusCode: 409, code: "CASH_DRAWER_INSUFFICIENT_FUNDS" }) }),
    ]);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id, method: "CASH", business_date: date })).toHaveLength(1);
    expect(await db("finance_idempotency_commands").whereIn("idempotency_key", keys)).toHaveLength(1);
    expect((await journeyAt(date).dailySummary(context(), { branchId, date })).expectedPhysicalCash).toBe("300.00");
  });

  it("serializes a supplier payout with another reception cash outflow", async () => {
    const date = "2026-10-24";
    await ensureCashDay(date, "1000.00");
    const supplier = await createSupplier("مورد تزامن مصروف");
    const supplierKey = randomUUID();
    const expenseKey = randomUUID();
    commandKeys.push(supplierKey, expenseKey);
    const category = await db("expense_categories").where({ clinic_id: clinicId }).first();
    const journey = journeyAt(date);
    const results = await Promise.allSettled([
      service.payment(context(), supplier.id, {
        branchId,
        amount: "700.00",
        method: "CASH",
        paymentDate: date,
        externalReference: evidence("DRAWER-EXPENSE-RACE"),
        idempotencyKey: supplierKey,
        allocations: [],
      }),
      journey.postExpense(context(), {
        branchId,
        categoryId: category.id,
        amount: "700.00",
        method: "CASH",
        paidTo: "Synthetic fixture",
        description: "Concurrent drawer outflow",
        idempotencyKey: expenseKey,
      }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ statusCode: 409, code: "CASH_DRAWER_INSUFFICIENT_FUNDS" }) }),
    ]);
    const expense = await db("expenses").where({ idempotency_key: expenseKey }).first();
    if (expense) expenseIds.push(expense.id);
    expect(
      (await db("supplier_payments").where({ idempotency_key: supplierKey })).length
      + (await db("expenses").where({ idempotency_key: expenseKey })).length,
    ).toBe(1);
    expect((await journey.dailySummary(context(), { branchId, date })).expectedPhysicalCash).toBe("300.00");
  });

  it("serializes a supplier cash payout against a patient cash refund on the shared drawer", async () => {
    const date = "2026-10-19";
    await ensureCashDay(date, "0.00");
    const supplier = await createSupplier("مورد تزامن مرتجع مريض");
    const patientId = randomUUID();
    const appointmentId = randomUUID();
    const visitId = randomUUID();
    const serviceLineId = randomUUID();
    const supplierKey = randomUUID();
    const sourcePaymentKey = randomUUID();
    const refundKey = randomUUID();
    commandKeys.push(supplierKey, sourcePaymentKey, refundKey);
    const doctor = await db("doctor_profiles").where({ clinic_id: clinicId, status: "ACTIVE" }).first();
    const catalogService = await db("services").where({ clinic_id: clinicId, status: "ACTIVE" }).first();
    const start = new Date(`${date}T10:00:00+02:00`);
    const finance = new FinanceService(new KnexFinanceRepository(db), () => new Date(`${date}T12:00:00+02:00`));
    const financeContext: AuthContext = {
      ...context(),
      permissions: [
        ...context().permissions,
        "patient_accounts.view",
        "payments.view",
        "payments.create",
        "refunds.create",
        "refunds.view",
      ],
    };

    try {
      await db("patients").insert({
        id: patientId,
        clinic_id: clinicId,
        file_number: `SUP-RACE-${randomUUID().slice(0, 8)}`,
        full_name: "Synthetic Supplier Refund Race",
        phone: `010${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, "0")}`,
        normalized_phone: `20${String(Math.floor(Math.random() * 1_000_000_000)).padStart(10, "0")}`,
        status: "ACTIVE",
        created_by: ownerId,
        updated_by: ownerId,
      });
      await db("appointments").insert({
        id: appointmentId,
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        doctor_id: doctor.id,
        planned_start_at: start,
        planned_end_at: new Date(start.getTime() + 30 * 60_000),
        planned_duration_minutes: 30,
        source: "RECEPTION",
        purpose: "TREATMENT_SESSION",
        journey_state: "COMPLETED",
        idempotency_key: `supplier-refund-race-appointment-${patientId}`,
        created_by: ownerId,
      });
      await db("visits").insert({
        id: visitId,
        clinic_id: clinicId,
        branch_id: branchId,
        appointment_id: appointmentId,
        patient_id: patientId,
        doctor_id: doctor.id,
        status: "COMPLETED",
        version: 1,
        started_at: start,
        ended_at: start,
      });
      await db("visit_service_lines").insert({
        id: serviceLineId,
        clinic_id: clinicId,
        visit_id: visitId,
        service_id: catalogService.id,
        service_name_snapshot: "Synthetic Refund Source",
        reference_price: "700.00",
        actual_charge: "700.00",
        tooth_numbers: [],
        surfaces: [],
      });
      const [charge] = await db("charges").insert({
        clinic_id: clinicId,
        patient_id: patientId,
        visit_id: visitId,
        service_line_id: serviceLineId,
        doctor_id: doctor.id,
        service_id: catalogService.id,
        service_name_snapshot: "Synthetic Refund Source",
        amount: "700.00",
        status: "ACTIVE",
        source: "PERFORMED_SERVICE",
        finalized_at: start,
      }).returning("*");
      const sourcePayment = await finance.postPayment(financeContext, {
        patientId,
        branchId,
        amount: "700.00",
        method: "CASH",
        allocations: [{ chargeId: charge.id, amount: "700.00" }],
        idempotencyKey: sourcePaymentKey,
      });
      const allocation = await db("payment_allocations").where({ payment_id: sourcePayment.id }).first();
      const auditBefore = Number((await db("audit_logs")
        .where({ clinic_id: clinicId })
        .whereIn("action", ["SUPPLIER_PAYMENT_POSTED", "REFUND_POSTED"])
        .count({ count: "*" })
        .first())?.count ?? 0);

      const results = await Promise.allSettled([
        service.payment(context(), supplier.id, {
          branchId,
          amount: "700.00",
          method: "CASH",
          paymentDate: date,
          externalReference: evidence("DRAWER-PATIENT-REFUND-RACE"),
          idempotencyKey: supplierKey,
          allocations: [],
        }),
        finance.createRefund(financeContext, {
          paymentId: sourcePayment.id,
          amount: "700.00",
          method: "CASH",
          reason: "Synthetic concurrent patient refund",
          allocations: [{ paymentAllocationId: allocation.id, amount: "700.00" }],
          idempotencyKey: refundKey,
        }),
      ]);

      const outcomes = results.map((result) => result.status === "fulfilled"
        ? "FULFILLED"
        : `${result.reason?.statusCode ?? "UNKNOWN"}:${result.reason?.code ?? "UNKNOWN"}`);
      expect(results.filter((result) => result.status === "fulfilled"), outcomes.join(", ")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toEqual([
        expect.objectContaining({ reason: expect.objectContaining({ statusCode: 409, code: "CASH_DRAWER_INSUFFICIENT_FUNDS" }) }),
      ]);
      const supplierRows = await db("supplier_payments").where({ idempotency_key: supplierKey });
      const refundRows = await db("refunds").where({ idempotency_key: refundKey });
      expect(supplierRows.length + refundRows.length).toBe(1);
      expect(await db("finance_idempotency_commands").whereIn("idempotency_key", [supplierKey, refundKey])).toHaveLength(1);
      expect(await db("refund_allocations").whereIn("refund_id", refundRows.map((row) => row.id))).toHaveLength(refundRows.length);
      const auditAfter = Number((await db("audit_logs")
        .where({ clinic_id: clinicId })
        .whereIn("action", ["SUPPLIER_PAYMENT_POSTED", "REFUND_POSTED"])
        .count({ count: "*" })
        .first())?.count ?? 0);
      expect(auditAfter - auditBefore).toBe(1);
      expect((await journeyAt(date).dailySummary(context(), { branchId, date })).expectedPhysicalCash).toBe("0.00");
      await expect(journeyAt(date).closeCashDay(context(), {
        branchId,
        date,
        actualCountedCash: "0.00",
      })).resolves.toMatchObject({ status: "CLOSED" });
    } finally {
      const refundIds = (await db("refunds").where({ patient_id: patientId }).select("id")).map((row) => row.id);
      const paymentIds = (await db("payments").where({ patient_id: patientId }).select("id")).map((row) => row.id);
      await db.transaction(async (cleanup) => {
        // This suite is guarded to disposable *_test databases. Replica mode is scoped
        // to this cleanup transaction so immutable production-ledger triggers remain tested.
        await cleanup.raw("SET LOCAL session_replication_role = 'replica'");
        if (refundIds.length) await cleanup("refund_allocations").whereIn("refund_id", refundIds).delete();
        await cleanup("refunds").where({ patient_id: patientId }).delete();
        if (paymentIds.length) await cleanup("payment_allocations").whereIn("payment_id", paymentIds).delete();
        await cleanup("payments").where({ patient_id: patientId }).delete();
        await cleanup("charges").where({ patient_id: patientId }).delete();
        await cleanup("visit_service_lines").where({ id: serviceLineId }).delete();
        await cleanup("visits").where({ id: visitId }).delete();
        await cleanup("appointments").where({ id: appointmentId }).delete();
        await cleanup("patient_registration_origins").where({ patient_id: patientId }).delete();
        await cleanup("audit_logs").whereIn("entity_id", [patientId, ...paymentIds, ...refundIds]).delete();
        await cleanup("patients").where({ id: patientId }).delete();
      });
    }
  });

  it("serializes supplier correction and refund without reusing a reversed payment", async () => {
    const date = "2026-10-27";
    await ensureCashDay(date, "1000.00");
    const supplier = await createSupplier("مورد تزامن تصحيح ومرتجع");
    const originalKey = randomUUID();
    const correctionKey = randomUUID();
    const refundKey = randomUUID();
    commandKeys.push(originalKey, correctionKey, refundKey, `replacement:${correctionKey}`);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "400.00",
      method: "CASH",
      paymentDate: date,
      externalReference: evidence("CORRECTION-ORIGINAL"),
      idempotencyKey: originalKey,
      allocations: [],
    }) as { id: string };

    const results = await Promise.allSettled([
      service.correctPayment(context(), supplier.id, original.id, {
        reason: "Synthetic correction race",
        idempotencyKey: correctionKey,
        replacement: {
          branchId,
          amount: "500.00",
          method: "CASH",
          paymentDate: date,
          externalReference: evidence("CORRECTION-REPLACEMENT"),
          allocations: [],
        },
      }),
      service.refundPayment(secondOwnerContext(), supplier.id, original.id, {
        amount: "100.00",
        method: "CASH",
        refundDate: date,
        externalReference: evidence("CORRECTION-REFUND"),
        idempotencyKey: refundKey,
      }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const summary = await journeyAt(date).dailySummary(context(), { branchId, date });
    expect(["500.00", "700.00"]).toContain(summary.expectedPhysicalCash);
    expect(moneyToCents(summary.expectedPhysicalCash)).toBeGreaterThanOrEqual(0n);
  });

  it("rejects a cash refund against a supplier payment after it was corrected", async () => {
    const date = "2026-10-28";
    await ensureCashDay(date, "1000.00");
    const supplier = await createSupplier("مورد منع مرتجع بعد التصحيح");
    const originalKey = randomUUID();
    const correctionKey = randomUUID();
    const refundKey = randomUUID();
    commandKeys.push(originalKey, correctionKey, refundKey, `replacement:${correctionKey}`);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "400.00",
      method: "CASH",
      paymentDate: date,
      externalReference: evidence("CORRECTED-REFUND-ORIGINAL"),
      idempotencyKey: originalKey,
      allocations: [],
    }) as { id: string };
    await service.correctPayment(context(), supplier.id, original.id, {
      reason: "Synthetic correction before refund",
      idempotencyKey: correctionKey,
      replacement: {
        branchId,
        amount: "500.00",
        method: "CASH",
        paymentDate: date,
        externalReference: evidence("CORRECTED-REFUND-REPLACEMENT"),
        allocations: [],
      },
    });

    await expect(service.refundPayment(context(), supplier.id, original.id, {
      amount: "100.00",
      method: "CASH",
      refundDate: date,
      externalReference: evidence("CORRECTED-REFUND-DENIED"),
      idempotencyKey: refundKey,
    })).rejects.toMatchObject({ statusCode: 404, code: "SUPPLIER_PAYMENT_NOT_FOUND" });
    expect(await db("supplier_refunds").where({ idempotency_key: refundKey })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ idempotency_key: refundKey })).toHaveLength(0);
    expect((await journeyAt(date).dailySummary(context(), { branchId, date })).expectedPhysicalCash).toBe("500.00");
  });

  it("records a cash overpayment once and preserves the unallocated remainder", async () => {
    await ensureCashDay("2026-10-29");
    const supplier = await createSupplier("مورد دفع");
    const invoiceKey = randomUUID();
    const paymentKey = randomUUID();
    commandKeys.push(invoiceKey, paymentKey);
    const invoice = await service.invoice(context(), supplier.id, {
      branchId,
      invoiceNumber: `INV-${randomUUID()}`,
      invoiceDate: "2026-10-29",
      amount: "3000.00",
      idempotencyKey: invoiceKey,
    }) as { id: string };

    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "4000.00",
      method: "CASH",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [{ invoiceId: invoice.id, amount: "3000.00" }],
    }) as Record<string, unknown>;

    expect(payment).toMatchObject({
      amount: "4000.00",
      allocatedAmount: "3000.00",
      unallocatedAmount: "1000.00",
      method: "CASH",
      branchId,
      paymentDate: "2026-10-29",
      businessDate: "2026-10-29",
    });
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(1);
    expect(await db("supplier_payment_allocations").where({ supplier_id: supplier.id })).toHaveLength(1);
    expect(await db("expenses").where({ paid_to: supplier.id })).toHaveLength(0);
    expect(await db("cash_movements").where({ branch_id: branchId })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "SUPPLIER_PAYMENT", idempotency_key: paymentKey })).toHaveLength(1);

    const rows = await service.list(context()) as Array<Record<string, unknown>>;
    expect(rows.find((row) => row.id === supplier.id)).toMatchObject({
      invoiced: "3000.00",
      paid: "4000.00",
      allocated: "3000.00",
      unallocated: "1000.00",
      outstanding: "0.00",
    });
  });

  it("requires real-world payment evidence and rejects the same evidence under different idempotency keys", async () => {
    const supplier = await createSupplier("مورد إثبات دفع");
    const missingEvidenceKey = randomUUID();
    const firstKey = randomUUID();
    const secondKey = randomUUID();
    const externalReference = evidence("BANK");
    commandKeys.push(missingEvidenceKey, firstKey, secondKey);

    await expect(service.payment(context(), supplier.id, {
      branchId,
      amount: "250.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      externalReference: null,
      idempotencyKey: missingEvidenceKey,
      allocations: [],
    })).rejects.toMatchObject({ statusCode: 400, code: "SUPPLIER_INVALID_INPUT" });

    const results = await Promise.allSettled([
      service.payment(context(), supplier.id, {
        branchId,
        amount: "250.00",
        method: "BANK_TRANSFER",
        paymentDate: "2026-10-29",
        externalReference,
        idempotencyKey: firstKey,
        allocations: [],
      }),
      service.payment(secondOwnerContext(), supplier.id, {
        branchId,
        amount: "250.00",
        method: "BANK_TRANSFER",
        paymentDate: "2026-10-29",
        externalReference: `  ${externalReference.toLowerCase()}  `,
        idempotencyKey: secondKey,
        allocations: [],
      }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { statusCode: 409, code: "SUPPLIER_PAYMENT_EVIDENCE_REUSED" },
    });
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(1);
  });

  it("allows similar legitimate payments with different evidence and flags duplicate risk", async () => {
    const supplier = await createSupplier("مورد دفعات متشابهة");
    const first = await service.payment(context(), supplier.id, {
      branchId,
      amount: "300.00",
      method: "INSTAPAY",
      paymentDate: "2026-10-29",
      externalReference: evidence("INSTAPAY-A"),
      idempotencyKey: randomUUID(),
      allocations: [],
    }) as Record<string, unknown>;
    const secondRequest = {
      branchId,
      amount: "300.00",
      method: "INSTAPAY",
      paymentDate: "2026-10-29",
      externalReference: evidence("INSTAPAY-B"),
      idempotencyKey: randomUUID(),
      allocations: [],
    };
    await expect(service.payment(secondOwnerContext(), supplier.id, secondRequest)).rejects.toMatchObject({
      statusCode: 409,
      code: "SUPPLIER_PAYMENT_DUPLICATE_REVIEW_REQUIRED",
    });
    const second = await service.payment(secondOwnerContext(), supplier.id, {
      ...secondRequest,
      duplicateRiskAcknowledged: true,
    }) as Record<string, unknown>;

    expect(first.duplicateRisk).toBe(false);
    expect(second.duplicateRisk).toBe(true);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(2);
  });

  it("revalidates live Owner branch authorization before payment and idempotent replay", async () => {
    const supplier = await createSupplier("مورد صلاحية حية");
    const key = randomUUID();
    commandKeys.push(key);
    const requestInput = {
      branchId,
      amount: "50.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      externalReference: evidence("LIVE-AUTH"),
      idempotencyKey: key,
      allocations: [],
    };
    const original = await service.payment(context(), supplier.id, requestInput) as { id: string };

    await db("user_branches").where({ user_id: ownerId, branch_id: branchId }).delete();
    try {
      await expect(service.payment(context(), supplier.id, requestInput)).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      await expect(service.verifyPaymentOutcome(context(), supplier.id, key)).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("supplier_payments").where({ id: original.id })).toHaveLength(1);
    } finally {
      await db("user_branches").insert({ clinic_id: clinicId, user_id: ownerId, branch_id: branchId }).onConflict(["user_id", "branch_id"]).ignore();
    }
  });

  it("fails closed when the live Owner account, role, permission, or branch is revoked", async () => {
    const supplier = await createSupplier("مورد إلغاء صلاحيات");
    const ownerRole = await db("roles").where({ clinic_id: clinicId, code: "OWNER" }).first();
    const permission = await db("permissions").where({ code: "supplier_payments.create" }).first();
    const attempts: Array<{ revoke: () => Promise<unknown>; restore: () => Promise<unknown> }> = [
      {
        revoke: () => db("users").where({ id: secondOwnerId }).update({ status: "DISABLED" }),
        restore: () => db("users").where({ id: secondOwnerId }).update({ status: "ACTIVE" }),
      },
      {
        revoke: () => db("user_roles").where({ user_id: secondOwnerId, role_id: ownerRole.id }).delete(),
        restore: () => db("user_roles").insert({ clinic_id: clinicId, user_id: secondOwnerId, role_id: ownerRole.id }),
      },
      {
        revoke: () => db("permissions").where({ id: permission.id }).update({ is_active: false }),
        restore: () => db("permissions").where({ id: permission.id }).update({ is_active: true }),
      },
      {
        revoke: () => db("branches").where({ id: branchId }).update({ is_active: false }),
        restore: () => db("branches").where({ id: branchId }).update({ is_active: true }),
      },
    ];

    for (const [index, attempt] of attempts.entries()) {
      await attempt.revoke();
      try {
        await expect(service.payment(secondOwnerContext(), supplier.id, {
          branchId,
          amount: "20.00",
          method: "BANK_TRANSFER",
          paymentDate: "2026-10-29",
          externalReference: evidence(`REVOKED-${index}`),
          idempotencyKey: randomUUID(),
          allocations: [],
        })).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      } finally {
        await attempt.restore();
      }
    }
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(0);
  });

  it("serializes a live authorization check against concurrent branch revocation", async () => {
    let releaseAuthorizationLock!: () => void;
    const authorizationLockHeld = new Promise<void>((resolve) => { releaseAuthorizationLock = resolve; });
    let authorizationChecked!: () => void;
    const checked = new Promise<void>((resolve) => { authorizationChecked = resolve; });

    const mutation = db.transaction(async (transaction) => {
      const repository = new KnexSupplierRepository(transaction);
      expect(await repository.hasLiveOwnerAuthorization(clinicId, secondOwnerId, branchId, "supplier_payments.create")).toBe(true);
      authorizationChecked();
      await authorizationLockHeld;
    });
    await checked;
    let revocationCompleted = false;
    const revocation = db("user_branches")
      .where({ user_id: secondOwnerId, branch_id: branchId })
      .delete()
      .then(() => { revocationCompleted = true; });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(revocationCompleted).toBe(false);
    releaseAuthorizationLock();
    await mutation;
    await revocation;
    expect(revocationCompleted).toBe(true);
    await db("user_branches").insert({ clinic_id: clinicId, user_id: secondOwnerId, branch_id: branchId });
  });

  it("allocates an existing unallocated payment later without creating another payment", async () => {
    const supplier = await createSupplier("مورد تخصيص لاحق");
    const invoice = await createInvoice(supplier.id, "3000.00");
    const paymentKey = randomUUID();
    const allocationKey = randomUUID();
    commandKeys.push(paymentKey, allocationKey);
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "4000.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [],
    }) as { id: string };

    const result = await service.allocatePayment(context(), supplier.id, payment.id, {
      allocations: [{ invoiceId: invoice.id, amount: "3000.00" }],
      idempotencyKey: allocationKey,
    });

    expect(result).toMatchObject({ id: payment.id, allocatedAmount: "3000.00", unallocatedAmount: "1000.00" });
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(1);
    expect(await db("supplier_payment_allocations").where({ supplier_payment_id: payment.id })).toHaveLength(1);
  });

  it("serializes concurrent allocations so an invoice and payment cannot be overallocated", async () => {
    const supplier = await createSupplier("مورد تخصيص متزامن");
    const invoice = await createInvoice(supplier.id, "1000.00");
    const paymentKey = randomUUID();
    const firstKey = randomUUID();
    const secondKey = randomUUID();
    commandKeys.push(paymentKey, firstKey, secondKey);
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "1000.00",
      method: "INSTAPAY",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [],
    }) as { id: string };

    const results = await Promise.allSettled([
      service.allocatePayment(context(), supplier.id, payment.id, { allocations: [{ invoiceId: invoice.id, amount: "750.00" }], idempotencyKey: firstKey }),
      service.allocatePayment(context(), supplier.id, payment.id, { allocations: [{ invoiceId: invoice.id, amount: "750.00" }], idempotencyKey: secondKey }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const active = await db("supplier_payment_allocations as allocation")
      .leftJoin("supplier_payment_allocation_reversals as reversal", "reversal.supplier_payment_allocation_id", "allocation.id")
      .where({ "allocation.supplier_payment_id": payment.id })
      .whereNull("reversal.id")
      .sum({ total: "allocation.amount" })
      .first();
    expect(active?.total).toBe("750.00");
  });

  it("reverses a mistaken allocation without creating a new cash event", async () => {
    const supplier = await createSupplier("مورد تصحيح تخصيص");
    const invoice = await createInvoice(supplier.id, "500.00");
    const paymentKey = randomUUID();
    const reversalKey = randomUUID();
    commandKeys.push(paymentKey, reversalKey);
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "500.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [{ invoiceId: invoice.id, amount: "500.00" }],
    }) as { id: string };
    const allocation = await db("supplier_payment_allocations").where({ supplier_payment_id: payment.id }).first();

    const result = await service.reverseAllocation(context(), supplier.id, payment.id, allocation.id, {
      reason: "تم ربط الدفعة بفاتورة غير مقصودة",
      idempotencyKey: reversalKey,
    });

    expect(result).toMatchObject({ id: payment.id, allocatedAmount: "0.00", unallocatedAmount: "500.00" });
    expect(await db("supplier_payment_allocation_reversals").where({ supplier_payment_allocation_id: allocation.id })).toHaveLength(1);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(1);
  });

  it("rejects a canonical no-op correction before creating reversal, replacement, or audit rows", async () => {
    const supplier = await createSupplier("مورد تصحيح بلا تغيير");
    const paymentKey = randomUUID();
    const correctionKey = randomUUID();
    const externalReference = evidence("NO-OP-CORRECTION");
    commandKeys.push(paymentKey, correctionKey);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "100.00",
      method: "INSTAPAY",
      paymentDate: "2026-10-29",
      externalReference,
      idempotencyKey: paymentKey,
      allocations: [],
    }) as { id: string };
    const auditBefore = Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())?.count ?? 0);

    await expect(service.correctPayment(context(), supplier.id, original.id, {
      reason: "محاولة تصحيح بدون تغيير فعلي",
      idempotencyKey: correctionKey,
      replacement: {
        branchId,
        amount: "100",
        method: "INSTAPAY",
        paymentDate: "2026-10-29",
        externalReference: `  ${externalReference.toLowerCase()}  `,
        allocations: [],
      },
    })).rejects.toMatchObject({ statusCode: 409, code: "SUPPLIER_PAYMENT_CORRECTION_NO_CHANGE" });

    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(0);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(1);
    expect(Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())?.count ?? 0)).toBe(auditBefore);
  });

  it("requires explicit duplicate-risk acknowledgement when a correction matches another active payment", async () => {
    const supplier = await createSupplier("مورد تصحيح مشابه");
    const originalKey = randomUUID();
    const existingKey = randomUUID();
    const correctionKey = randomUUID();
    commandKeys.push(originalKey, existingKey, correctionKey);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "100.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-28",
      externalReference: evidence("CORRECTION-ORIGINAL"),
      idempotencyKey: originalKey,
      allocations: [],
    }) as { id: string };
    await service.payment(context(), supplier.id, {
      branchId,
      amount: "120.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      externalReference: evidence("CORRECTION-EXISTING"),
      idempotencyKey: existingKey,
      allocations: [],
    });
    const replacement = {
      branchId,
      amount: "120.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      externalReference: evidence("CORRECTION-REPLACEMENT"),
      allocations: [],
    };

    await expect(service.correctPayment(context(), supplier.id, original.id, {
      reason: "تصحيح مبلغ وتاريخ الدفعة",
      idempotencyKey: correctionKey,
      replacement,
    })).rejects.toMatchObject({ statusCode: 409, code: "SUPPLIER_PAYMENT_DUPLICATE_REVIEW_REQUIRED" });
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(0);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(2);

    const result = await service.correctPayment(context(), supplier.id, original.id, {
      reason: "تصحيح مبلغ وتاريخ الدفعة",
      idempotencyKey: correctionKey,
      replacement: { ...replacement, duplicateRiskAcknowledged: true },
    });
    expect(result).toMatchObject({ amount: "120.00", paymentDate: "2026-10-29" });
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(1);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(3);
  });

  it("corrects a posted payment through immutable reversal and replacement records", async () => {
    await ensureCashDay("2026-10-29");
    const supplier = await createSupplier("مورد تصحيح دفعة");
    const invoice = await createInvoice(supplier.id, "100.00");
    const paymentKey = randomUUID();
    const correctionKey = randomUUID();
    const externalReference = evidence("CASH-CORRECTION");
    commandKeys.push(paymentKey, correctionKey);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "100.00",
      method: "CASH",
      paymentDate: "2026-10-29",
      externalReference,
      idempotencyKey: paymentKey,
      allocations: [{ invoiceId: invoice.id, amount: "100.00" }],
    }) as { id: string };

    const replacement = await service.correctPayment(context(), supplier.id, original.id, {
      reason: "تم تسجيل مبلغ غير صحيح",
      idempotencyKey: correctionKey,
      replacement: {
        branchId,
        amount: "120.00",
        method: "CASH",
        paymentDate: "2026-10-29",
        externalReference,
        allocations: [{ invoiceId: invoice.id, amount: "100.00" }],
      },
    });

    expect(replacement).toMatchObject({ amount: "120.00", allocatedAmount: "100.00", unallocatedAmount: "20.00" });
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(1);
    expect(await db("supplier_payment_allocation_reversals").where({ supplier_payment_id: original.id })).toHaveLength(1);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(2);
    expect(await db("supplier_payment_evidence_claims").where({ supplier_payment_id: replacement.id })).toHaveLength(1);
  });

  it("fails closed when correcting a CASH payment from a closed original Cash Day to an electronic method", async () => {
    const dayId = await ensureCashDay("2026-10-27");
    const supplier = await createSupplier("مورد تصحيح يوم أصلي مغلق");
    const paymentKey = randomUUID();
    const correctionKey = randomUUID();
    commandKeys.push(paymentKey, correctionKey);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "140.00",
      method: "CASH",
      paymentDate: "2026-10-27",
      externalReference: evidence("CLOSED-ORIGINAL-CASH"),
      idempotencyKey: paymentKey,
      allocations: [],
    }) as { id: string };
    await db("cash_days").where({ id: dayId }).update({ status: "CLOSED", closed_by: ownerId, closed_at: new Date("2026-10-27T22:00:00+02:00") });
    const auditBefore = Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())?.count ?? 0);
    const evidenceBefore = Number((await db("supplier_payment_evidence_claims").where({ supplier_id: supplier.id }).count({ count: "*" }).first())?.count ?? 0);

    await expect(service.correctPayment(context(), supplier.id, original.id, {
      reason: "تصحيح وسيلة الدفع",
      idempotencyKey: correctionKey,
      replacement: {
        branchId,
        amount: "140.00",
        method: "INSTAPAY",
        paymentDate: "2026-10-27",
        externalReference: evidence("CLOSED-ORIGINAL-ELECTRONIC"),
        allocations: [],
      },
    })).rejects.toMatchObject({ statusCode: 409, code: "CASH_DAY_CLOSED" });

    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(1);
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ idempotency_key: correctionKey })).toHaveLength(0);
    expect(Number((await db("supplier_payment_evidence_claims").where({ supplier_id: supplier.id }).count({ count: "*" }).first())?.count ?? 0)).toBe(evidenceBefore);
    expect(Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())?.count ?? 0)).toBe(auditBefore);
  });

  it("fails closed when a date-changing correction targets a closed replacement Cash Day", async () => {
    const dayId = await ensureCashDay("2026-10-28");
    const supplier = await createSupplier("مورد تصحيح يوم بديل مغلق");
    const paymentKey = randomUUID();
    const correctionKey = randomUUID();
    commandKeys.push(paymentKey, correctionKey);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "160.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-27",
      externalReference: evidence("CLOSED-REPLACEMENT-ORIGINAL"),
      idempotencyKey: paymentKey,
      allocations: [],
    }) as { id: string };
    await db("cash_days").where({ id: dayId }).update({ status: "CLOSED", closed_by: ownerId, closed_at: new Date("2026-10-28T22:00:00+02:00") });
    const auditBefore = Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())?.count ?? 0);
    const evidenceBefore = Number((await db("supplier_payment_evidence_claims").where({ supplier_id: supplier.id }).count({ count: "*" }).first())?.count ?? 0);

    await expect(service.correctPayment(context(), supplier.id, original.id, {
      reason: "تصحيح التاريخ والوسيلة",
      idempotencyKey: correctionKey,
      replacement: {
        branchId,
        amount: "160.00",
        method: "CASH",
        paymentDate: "2026-10-28",
        externalReference: evidence("CLOSED-REPLACEMENT-CASH"),
        allocations: [],
      },
    })).rejects.toMatchObject({ statusCode: 409, code: "CASH_DAY_CLOSED" });

    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(1);
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ idempotency_key: correctionKey })).toHaveLength(0);
    expect(Number((await db("supplier_payment_evidence_claims").where({ supplier_id: supplier.id }).count({ count: "*" }).first())?.count ?? 0)).toBe(evidenceBefore);
    expect(Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())?.count ?? 0)).toBe(auditBefore);
  });

  it("serializes competing corrections from two Owner identities without duplicate replacements", async () => {
    const supplier = await createSupplier("مورد تصحيح متزامن");
    const paymentKey = randomUUID();
    const firstCorrectionKey = randomUUID();
    const secondCorrectionKey = randomUUID();
    commandKeys.push(paymentKey, firstCorrectionKey, secondCorrectionKey);
    const original = await service.payment(context(), supplier.id, {
      branchId,
      amount: "100.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [],
    }) as { id: string };

    const correction = (actor: AuthContext, key: string, amount: string) => service.correctPayment(actor, supplier.id, original.id, {
      reason: "تصحيح متزامن معتمد",
      idempotencyKey: key,
      replacement: { branchId, amount, method: "BANK_TRANSFER", paymentDate: "2026-10-29", allocations: [] },
    });
    const results = await Promise.allSettled([
      correction(context(), firstCorrectionKey, "110.00"),
      correction(secondOwnerContext(), secondCorrectionKey, "120.00"),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(1);
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(2);
  });

  it("corrects a payment posted to the wrong supplier without a second real-world cash effect", async () => {
    await ensureCashDay("2026-10-29");
    const wrongSupplier = await createSupplier("مورد خاطئ");
    const targetSupplier = await createSupplier("مورد صحيح");
    const originalInvoice = await createInvoice(wrongSupplier.id, "500.00");
    const original = await service.payment(context(), wrongSupplier.id, {
      branchId,
      amount: "500.00",
      method: "CASH",
      paymentDate: "2026-10-29",
      externalReference: evidence("CASH-VOUCHER"),
      idempotencyKey: randomUUID(),
      allocations: [{ invoiceId: originalInvoice.id, amount: "500.00" }],
    }) as { id: string };

    const replacement = await service.correctPayment(context(), wrongSupplier.id, original.id, {
      reason: "تم اختيار المورد الخطأ عند التسجيل",
      idempotencyKey: randomUUID(),
      replacement: {
        supplierId: targetSupplier.id,
        branchId,
        amount: "500.00",
        method: "CASH",
        paymentDate: "2026-10-29",
        externalReference: evidence("CASH-VOUCHER-CORRECTION"),
        allocations: [],
      },
    });

    expect(replacement).toMatchObject({ supplierId: targetSupplier.id, amount: "500.00", allocatedAmount: "0.00" });
    expect(await db("supplier_payment_allocation_reversals").where({ supplier_payment_id: original.id })).toHaveLength(1);
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id, replacement_supplier_id: targetSupplier.id })).toHaveLength(1);
    expect(await db("supplier_payments").where({ supplier_id: wrongSupplier.id })).toHaveLength(1);
    expect(await db("supplier_payments").where({ supplier_id: targetSupplier.id })).toHaveLength(1);

    const cashProjection = await db("supplier_payments as payment")
      .leftJoin("supplier_payment_reversals as reversal", "reversal.supplier_payment_id", "payment.id")
      .where({ "payment.clinic_id": clinicId, "payment.branch_id": branchId, "payment.method": "CASH", "payment.business_date": "2026-10-29" })
      .whereNull("reversal.id")
      .whereIn("payment.supplier_id", [wrongSupplier.id, targetSupplier.id])
      .sum({ total: "payment.amount" })
      .first();
    expect(cashProjection?.total).toBe("500.00");
  });

  it("moves an electronic payment correction to the selected supplier without duplicating the payment", async () => {
    const wrongSupplier = await createSupplier("مورد إلكتروني خاطئ");
    const targetSupplier = await createSupplier("مورد إلكتروني صحيح");
    const original = await service.payment(context(), wrongSupplier.id, {
      branchId,
      amount: "225.00",
      method: "INSTAPAY",
      paymentDate: "2026-10-29",
      externalReference: evidence("INSTAPAY-CORRECTION"),
      idempotencyKey: randomUUID(),
      allocations: [],
    }) as { id: string };
    const replacement = await service.correctPayment(context(), wrongSupplier.id, original.id, {
      reason: "تصحيح المورد للدفعة الإلكترونية",
      idempotencyKey: randomUUID(),
      replacement: {
        supplierId: targetSupplier.id,
        branchId,
        amount: "225.00",
        method: "INSTAPAY",
        paymentDate: "2026-10-29",
        externalReference: evidence("INSTAPAY-CORRECTION-REPLACEMENT"),
        allocations: [],
      },
    });
    expect(replacement).toMatchObject({ supplierId: targetSupplier.id, amount: "225.00" });
    expect(await db("supplier_payment_reversals").where({ supplier_payment_id: original.id })).toHaveLength(1);
    expect(await db("supplier_payments").whereIn("supplier_id", [wrongSupplier.id, targetSupplier.id])).toHaveLength(2);
  });

  it("refunds only the current unallocated amount and requires explicit allocation reversal first", async () => {
    await ensureCashDay("2026-10-29");
    const supplier = await createSupplier("مورد مرتجع نقدي");
    const invoice = await createInvoice(supplier.id, "150.00");
    const paymentKey = randomUUID();
    const refundKey = randomUUID();
    const rejectedRefundKey = randomUUID();
    commandKeys.push(paymentKey, refundKey, rejectedRefundKey);
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "200.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [{ invoiceId: invoice.id, amount: "150.00" }],
    }) as { id: string };

    await expect(service.refundPayment(context(), supplier.id, payment.id, {
      amount: "50.01",
      method: "CASH",
      refundDate: "2026-10-29",
      idempotencyKey: refundKey,
    })).rejects.toMatchObject({ statusCode: 409, code: "SUPPLIER_REFUND_EXCEEDS_UNALLOCATED" });
    const allocation = await db("supplier_payment_allocations").where({ supplier_payment_id: payment.id }).first();
    await service.reverseAllocation(context(), supplier.id, payment.id, allocation.id, {
      reason: "عكس التخصيص قبل رد المبلغ للمورد",
      idempotencyKey: randomUUID(),
    });
    const refund = await service.refundPayment(context(), supplier.id, payment.id, {
      amount: "200.00",
      method: "CASH",
      refundDate: "2026-10-29",
      idempotencyKey: rejectedRefundKey,
    });
    expect(refund).toMatchObject({ amount: "200.00", method: "CASH", businessDate: "2026-10-29" });
    const ledger = await service.ledger(context(), supplier.id);
    expect(ledger.invoices[0]).toMatchObject({ allocatedAmount: "0.00", outstandingAmount: "150.00" });
    expect(ledger.payments[0]).toMatchObject({ allocatedAmount: "0.00", refundedAmount: "200.00", unallocatedAmount: "0.00" });
  });

  it("enforces allocation and refund bounds in PostgreSQL even when the service is bypassed", async () => {
    const supplier = await createSupplier("مورد قيود قاعدة البيانات");
    const invoice = await createInvoice(supplier.id, "150.00");
    const paymentKey = randomUUID();
    commandKeys.push(paymentKey);
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "200.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [{ invoiceId: invoice.id, amount: "150.00" }],
    }) as { id: string };

    await expect(db("supplier_refunds").insert({
      clinic_id: clinicId,
      supplier_id: supplier.id,
      branch_id: branchId,
      supplier_payment_id: payment.id,
      amount: "50.01",
      method: "BANK_TRANSFER",
      refund_date: "2026-10-29",
      business_date: "2026-10-29",
      reference_number: `SRF-${randomUUID()}`,
      idempotency_key: randomUUID(),
      created_by: ownerId,
    })).rejects.toMatchObject({ code: "23514" });
  });

  it("serializes concurrent allocation and refund so the payment cannot be overdrawn", async () => {
    const supplier = await createSupplier("مورد تزامن تخصيص ومرتجع");
    const invoice = await createInvoice(supplier.id, "150.00");
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "200.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      externalReference: evidence("ALLOCATE-REFUND"),
      idempotencyKey: randomUUID(),
      allocations: [],
    }) as { id: string };

    const results = await Promise.allSettled([
      service.allocatePayment(context(), supplier.id, payment.id, {
        allocations: [{ invoiceId: invoice.id, amount: "150.00" }],
        idempotencyKey: randomUUID(),
      }),
      service.refundPayment(secondOwnerContext(), supplier.id, payment.id, {
        amount: "200.00",
        method: "BANK_TRANSFER",
        refundDate: "2026-10-29",
        idempotencyKey: randomUUID(),
      }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const activeAllocations = await db("supplier_payment_allocations as allocation")
      .leftJoin("supplier_payment_allocation_reversals as reversal", "reversal.supplier_payment_allocation_id", "allocation.id")
      .where({ "allocation.supplier_payment_id": payment.id })
      .whereNull("reversal.id")
      .sum({ total: "allocation.amount" })
      .first();
    const refunds = await db("supplier_refunds").where({ supplier_payment_id: payment.id }).sum({ total: "amount" }).first();
    expect(Number(activeAllocations?.total ?? 0) + Number(refunds?.total ?? 0)).toBeLessThanOrEqual(200);
  });

  it("persists the approved electronic wallet method and accepts a maximum-length correction key", async () => {
    const supplier = await createSupplier("مورد محفظة وتصحيح");
    const paymentKey = randomUUID();
    const correctionKey = "c".repeat(120);
    commandKeys.push(paymentKey, correctionKey);
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "75.00",
      method: "ELECTRONIC_WALLET",
      paymentDate: "2026-10-29",
      idempotencyKey: paymentKey,
      allocations: [],
    }) as { id: string; method: string };
    expect(payment.method).toBe("ELECTRONIC_WALLET");
    const replacement = await service.correctPayment(context(), supplier.id, payment.id, {
      reason: "تصحيح مرجع المحفظة",
      idempotencyKey: correctionKey,
      replacement: {
        branchId,
        amount: "80.00",
        method: "ELECTRONIC_WALLET",
        paymentDate: "2026-10-29",
        allocations: [],
      },
    }) as { amount: string };
    expect(replacement.amount).toBe("80.00");
    expect((await db("supplier_payments").where({ supplier_id: supplier.id }).orderBy("occurred_at", "desc").first()).idempotency_key.length).toBeLessThanOrEqual(120);
  });

  it("replays the original payment and rejects changed intent or a different supplier", async () => {
    const supplier = await createSupplier("مورد إعادة إرسال");
    const otherSupplier = await createSupplier("مورد مختلف");
    const key = randomUUID();
    commandKeys.push(key);
    const request = {
      branchId,
      amount: "10.25",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      externalReference: evidence("REPLAY"),
      idempotencyKey: key,
      allocations: [],
    };
    const original = await service.payment(context(), supplier.id, request) as { id: string };
    const replay = await service.payment(context(), supplier.id, request) as { id: string };
    expect(replay.id).toBe(original.id);
    await expect(service.payment(context(), supplier.id, { ...request, amount: "10.26" })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    await expect(service.payment(context(), otherSupplier.id, request)).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    expect(await db("supplier_payments").where({ idempotency_key: key })).toHaveLength(1);
  });

  it("rolls back payment, idempotency command, and allocations when atomic audit fails", async () => {
    const supplier = await createSupplier("مورد فشل التدقيق");
    const key = randomUUID();
    commandKeys.push(key);
    await db.raw(`
      CREATE FUNCTION reject_supplier_payment_audit_for_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'SUPPLIER_PAYMENT_POSTED' THEN
          RAISE EXCEPTION 'synthetic audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER reject_supplier_payment_audit_for_test
        BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_supplier_payment_audit_for_test();
    `);
    try {
      await expect(service.payment(context(), supplier.id, {
        branchId,
        amount: "25.00",
        method: "BANK_TRANSFER",
        paymentDate: "2026-10-29",
        idempotencyKey: key,
        allocations: [],
      })).rejects.toBeTruthy();
    } finally {
      await db.raw("DROP TRIGGER reject_supplier_payment_audit_for_test ON audit_logs; DROP FUNCTION reject_supplier_payment_audit_for_test();");
    }
    expect(await db("supplier_payments").where({ idempotency_key: key })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ idempotency_key: key })).toHaveLength(0);
  });

  it("uses exact decimal arithmetic for sub-pound allocations", async () => {
    const supplier = await createSupplier("مورد دقة مالية");
    const first = await createInvoice(supplier.id, "0.10");
    const second = await createInvoice(supplier.id, "0.20");
    const key = randomUUID();
    commandKeys.push(key);
    const payment = await service.payment(context(), supplier.id, {
      branchId,
      amount: "0.30",
      method: "INSTAPAY",
      paymentDate: "2026-10-29",
      idempotencyKey: key,
      allocations: [
        { invoiceId: first.id, amount: "0.10" },
        { invoiceId: second.id, amount: "0.20" },
      ],
    });
    expect(payment).toMatchObject({ amount: "0.30", allocatedAmount: "0.30", unallocatedAmount: "0.00" });
  });

  it("treats supplier payment dates as Cairo calendar dates across a midnight boundary", async () => {
    const instant = new Date("2026-10-29T22:30:00.000Z");
    const cairoDate = localDateAt(instant, "Africa/Cairo");
    const supplier = await createSupplier("مورد حدود توقيت القاهرة");
    const key = randomUUID();
    commandKeys.push(key);
    const boundaryService = new SupplierService(new KnexSupplierRepository(db), () => instant);
    const payment = await boundaryService.payment(context(), supplier.id, {
      branchId,
      amount: "1.00",
      method: "INSTAPAY",
      paymentDate: cairoDate,
      externalReference: evidence("CAIRO-BOUNDARY"),
      idempotencyKey: key,
      allocations: [],
    });
    expect(payment).toMatchObject({ paymentDate: cairoDate, businessDate: cairoDate });
    const nextDate = new Date(`${cairoDate}T12:00:00Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    await expect(boundaryService.payment(context(), supplier.id, {
      branchId,
      amount: "1.00",
      method: "INSTAPAY",
      paymentDate: nextDate.toISOString().slice(0, 10),
      externalReference: evidence("CAIRO-FUTURE"),
      idempotencyKey: randomUUID(),
      allocations: [],
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("uses one authoritative operationAt for Supplier CASH across Cairo midnight", async () => {
    const beforeDate = "2026-10-13";
    const afterDate = "2026-10-14";
    await ensureCashDay(beforeDate, "1000.00");
    await ensureCashDay(afterDate, "1000.00");
    const supplier = await createSupplier("مورد توقيت عملية موحد");
    const invoiceKey = randomUUID();
    const beforeKey = randomUUID();
    const afterKey = randomUUID();
    commandKeys.push(invoiceKey, beforeKey, afterKey);
    const invoice = await service.invoice(context(), supplier.id, {
      branchId,
      invoiceNumber: `MIDNIGHT-${randomUUID()}`,
      invoiceDate: beforeDate,
      amount: "100.00",
      idempotencyKey: invoiceKey,
    }) as { id: string };
    const beforeInstants = [
      new Date("2026-10-13T20:59:59.900Z"),
      new Date("2026-10-13T21:00:00.100Z"),
      new Date("2026-10-13T21:00:00.100Z"),
    ];
    const beforeService = new SupplierService(
      new KnexSupplierRepository(db),
      () => beforeInstants.shift() ?? new Date("2026-10-13T21:00:00.100Z"),
    );
    const api = express();
    api.use(express.json());
    api.use("/api/suppliers", createSupplierRouter({ authenticateRequest: async () => ({ context: context(), sessionId: randomUUID() }) }, beforeService));
    api.use(notFoundMiddleware);
    api.use(errorMiddleware);

    const beforePayload = {
      branchId,
      amount: "100.00",
      method: "CASH",
      paymentDate: beforeDate,
      externalReference: evidence("CAIRO-BEFORE-MIDNIGHT"),
      idempotencyKey: beforeKey,
      allocations: [{ invoiceId: invoice.id, amount: "100.00" }],
    };
    const beforeResponse = await request(api)
      .post(`/api/suppliers/${supplier.id}/payments`)
      .set("Authorization", "Bearer synthetic-owner")
      .send(beforePayload)
      .expect(201);
    expect(beforeResponse.body.data).toMatchObject({ businessDate: beforeDate });
    const replayResponse = await request(api)
      .post(`/api/suppliers/${supplier.id}/payments`)
      .set("Authorization", "Bearer synthetic-owner")
      .send(beforePayload)
      .expect(201);
    expect(replayResponse.body.data.id).toBe(beforeResponse.body.data.id);
    const beforePayment = await db("supplier_payments").where({ idempotency_key: beforeKey }).first();
    expect(new Date(beforePayment.occurred_at).toISOString()).toBe("2026-10-13T20:59:59.900Z");
    expect(calendarDate(beforePayment.business_date)).toBe(beforeDate);
    expect(await db("supplier_payment_allocations").where({ supplier_payment_id: beforePayment.id })).toHaveLength(1);
    expect(await db("supplier_payments").where({ idempotency_key: beforeKey })).toHaveLength(1);
    const beforeCommands = await db("finance_idempotency_commands").where({ operation_type: "SUPPLIER_PAYMENT", idempotency_key: beforeKey });
    expect(beforeCommands).toHaveLength(1);
    const preparedPayment = await beforeService.prepareRecoveryCommand(context(), {
      resourceType: "SUPPLIER",
      resourceId: supplier.id,
      operationType: "SUPPLIER_PAYMENT",
      command: beforePayload,
    });
    expect(preparedPayment.commandFingerprint).toBe(beforeCommands[0].request_fingerprint);
    const beforeAudit = await db("audit_logs").where({ action: "SUPPLIER_PAYMENT_POSTED", entity_id: beforePayment.id }).first();
    expect(new Date(beforeAudit.created_at).toISOString()).toBe("2026-10-13T20:59:59.900Z");
    expect((await journeyAt(beforeDate).dailySummary(context(), { branchId, date: beforeDate })).expectedPhysicalCash).toBe("900.00");
    expect((await journeyAt(afterDate).dailySummary(context(), { branchId, date: afterDate })).expectedPhysicalCash).toBe("1000.00");
    await expect(journeyAt(beforeDate).closeCashDay(context(), { branchId, date: beforeDate, actualCountedCash: "900.00" })).resolves.toMatchObject({ status: "CLOSED" });

    const afterService = new SupplierService(
      new KnexSupplierRepository(db),
      () => new Date("2026-10-13T21:00:00.100Z"),
    );
    const afterPayment = await afterService.payment(context(), supplier.id, {
      branchId,
      amount: "100.00",
      method: "CASH",
      paymentDate: afterDate,
      externalReference: evidence("CAIRO-AFTER-MIDNIGHT"),
      idempotencyKey: afterKey,
      allocations: [],
    });
    expect(afterPayment).toMatchObject({ businessDate: afterDate });
    expect(new Date(afterPayment.occurredAt).toISOString()).toBe("2026-10-13T21:00:00.100Z");
    expect((await journeyAt(afterDate).dailySummary(context(), { branchId, date: afterDate })).expectedPhysicalCash).toBe("900.00");
    await expect(journeyAt(afterDate).closeCashDay(context(), { branchId, date: afterDate, actualCountedCash: "900.00" })).resolves.toMatchObject({ status: "CLOSED" });
  });

  it("keeps legacy payment, correction, refund, and recovery fingerprints stable across Cairo midnight", async () => {
    const beforeDate = "2026-10-15";
    const wrongSupplier = await createSupplier("مورد بصمة تصحيح قديمة");
    const targetSupplier = await createSupplier("مورد بصمة تصحيح بديل");
    const refundSupplier = await createSupplier("مورد بصمة مرتجع قديمة");
    const beforeService = new SupplierService(
      new KnexSupplierRepository(db),
      () => new Date("2026-10-15T20:59:59.900Z"),
    );
    const afterService = new SupplierService(
      new KnexSupplierRepository(db),
      () => new Date("2026-10-15T21:00:00.100Z"),
    );
    const originalKey = randomUUID();
    const correctionKey = randomUUID();
    const refundSourceKey = randomUUID();
    const refundKey = randomUUID();
    commandKeys.push(originalKey, correctionKey, refundSourceKey, refundKey);
    const original = await beforeService.payment(context(), wrongSupplier.id, {
      branchId,
      amount: "125.00",
      method: "BANK_TRANSFER",
      paymentDate: beforeDate,
      externalReference: evidence("LEGACY-CORRECTION-SOURCE"),
      idempotencyKey: originalKey,
      allocations: [],
    }) as { id: string };
    const correctionInput = {
      reason: "Synthetic legacy fingerprint correction",
      idempotencyKey: correctionKey,
      replacement: {
        supplierId: targetSupplier.id,
        branchId,
        amount: "125.00",
        method: "BANK_TRANSFER",
        paymentDate: beforeDate,
        externalReference: evidence("LEGACY-CORRECTION-REPLACEMENT"),
        allocations: [],
      },
    };
    const corrected = await beforeService.correctPayment(context(), wrongSupplier.id, original.id, correctionInput);
    expect((await afterService.correctPayment(context(), wrongSupplier.id, original.id, correctionInput)).id).toBe(corrected.id);
    const correctionAudits = await db("audit_logs")
      .whereIn("action", ["SUPPLIER_PAYMENT_POSTED", "SUPPLIER_PAYMENT_REVERSED"])
      .whereIn("entity_id", [corrected.id, original.id]);
    expect(correctionAudits).toHaveLength(3);
    expect(correctionAudits.map((row) => new Date(row.created_at).toISOString())).toEqual([
      "2026-10-15T20:59:59.900Z",
      "2026-10-15T20:59:59.900Z",
      "2026-10-15T20:59:59.900Z",
    ]);
    const correctionCommand = await db("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: "SUPPLIER_PAYMENT_CORRECTION", idempotency_key: correctionKey })
      .first();
    const preparedCorrection = await afterService.prepareRecoveryCommand(context(), {
      resourceType: "SUPPLIER",
      resourceId: wrongSupplier.id,
      operationType: "SUPPLIER_PAYMENT_CORRECTION",
      context: { paymentId: original.id },
      command: correctionInput,
    });
    expect(preparedCorrection.commandFingerprint).toBe(correctionCommand.request_fingerprint);

    const refundSource = await beforeService.payment(context(), refundSupplier.id, {
      branchId,
      amount: "80.00",
      method: "BANK_TRANSFER",
      paymentDate: beforeDate,
      externalReference: evidence("LEGACY-REFUND-SOURCE"),
      idempotencyKey: refundSourceKey,
      allocations: [],
    }) as { id: string };
    const refundInput = {
      amount: "80.00",
      method: "BANK_TRANSFER",
      refundDate: beforeDate,
      externalReference: evidence("LEGACY-REFUND"),
      idempotencyKey: refundKey,
    };
    const refund = await beforeService.refundPayment(context(), refundSupplier.id, refundSource.id, refundInput);
    expect((await afterService.refundPayment(context(), refundSupplier.id, refundSource.id, refundInput)).id).toBe(refund.id);
    expect(new Date(refund.occurredAt).toISOString()).toBe("2026-10-15T20:59:59.900Z");
    const refundAudit = await db("audit_logs").where({ action: "SUPPLIER_REFUND_POSTED", entity_id: refund.id }).first();
    expect(new Date(refundAudit.created_at).toISOString()).toBe("2026-10-15T20:59:59.900Z");
    const refundCommand = await db("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: "SUPPLIER_REFUND", idempotency_key: refundKey })
      .first();
    const preparedRefund = await afterService.prepareRecoveryCommand(context(), {
      resourceType: "SUPPLIER",
      resourceId: refundSupplier.id,
      operationType: "SUPPLIER_REFUND",
      context: { paymentId: refundSource.id },
      command: refundInput,
    });
    expect(preparedRefund.commandFingerprint).toBe(refundCommand.request_fingerprint);
  });

  it("enforces Owner-only HTTP mutations, branch scope, and read-only outcome recovery", async () => {
    const supplier = await createSupplier("مورد واجهة HTTP");
    const owner = context();
    const reception: AuthContext = { ...owner, roles: ["RECEPTION"], permissions: ["suppliers.view", "supplier_payments.create"] };
    const doctor: AuthContext = { ...owner, roles: ["DOCTOR"], permissions: ["suppliers.view", "supplier_payments.create"] };
    const wrongBranchOwner: AuthContext = { ...owner, branches: [] };
    class Authenticator implements RequestAuthenticator {
      async authenticateRequest(token: string) {
        const selected = token === "owner" ? owner : token === "reception" ? reception : token === "doctor" ? doctor : token === "wrong-branch" ? wrongBranchOwner : null;
        if (!selected) throw new Error("invalid token");
        return { context: selected, sessionId: token };
      }
    }
    const app = express();
    app.use(express.json());
    app.use("/api/suppliers", createSupplierRouter(new Authenticator(), service));
    app.use(notFoundMiddleware);
    app.use(errorMiddleware);
    const key = randomUUID();
    commandKeys.push(key);
    const payload = {
      branchId,
      amount: "75.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-29",
      externalReference: evidence("HTTP-PAYMENT"),
      idempotencyKey: key,
      allocations: [],
    };
    await request(app).post(`/api/suppliers/${supplier.id}/payments`).set("Authorization", "Bearer reception").send(payload).expect(403);
    await request(app).post(`/api/suppliers/${supplier.id}/payments`).set("Authorization", "Bearer doctor").send(payload).expect(403);
    await request(app).post(`/api/suppliers/${supplier.id}/payments`).set("Authorization", "Bearer wrong-branch").send(payload).expect(403);
    const posted = await request(app).post(`/api/suppliers/${supplier.id}/payments`).set("Authorization", "Bearer owner").send(payload).expect(201);
    const verified = await request(app).get(`/api/suppliers/${supplier.id}/payment-commands/${key}`).set("Authorization", "Bearer owner").expect(200);
    expect(verified.body.data).toMatchObject({ status: "COMMITTED", payment: { id: posted.body.data.id, amount: "75.00" } });
    const unknownKey = randomUUID();
    const unknown = await request(app).get(`/api/suppliers/${supplier.id}/payment-commands/${unknownKey}`).set("Authorization", "Bearer owner").expect(200);
    expect(unknown.body.data).toEqual({ status: "NOT_FOUND", payment: null });
    await request(app).delete(`/api/suppliers/${supplier.id}/payments/${posted.body.data.id}`).set("Authorization", "Bearer owner").expect(404);
  });

  it("rejects a cash supplier payment while the historical Cash Day is closed", async () => {
    const dayId = await ensureCashDay("2026-10-28");
    await db("cash_days").where({ id: dayId }).update({ status: "CLOSED", closed_by: ownerId, closed_at: new Date("2026-10-28T22:00:00+02:00") });
    const supplier = await createSupplier("مورد يوم مغلق");
    const key = randomUUID();
    commandKeys.push(key);
    await expect(service.payment(context(), supplier.id, {
      branchId,
      amount: "10.00",
      method: "CASH",
      paymentDate: "2026-10-28",
      idempotencyKey: key,
      allocations: [],
    })).rejects.toMatchObject({ statusCode: 409, code: "CASH_DAY_CLOSED" });
    expect(await db("supplier_payments").where({ supplier_id: supplier.id })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ idempotency_key: key })).toHaveLength(0);
  });

  it("enforces ERP provenance and same-branch supplier allocation identities while preserving legacy rows", async () => {
    expect(await db.schema.hasColumn("supplier_invoices", "record_origin")).toBe(true);
    expect(await db.schema.hasColumn("supplier_payments", "business_date")).toBe(true);
    expect(await db.schema.hasTable("supplier_payment_allocations")).toBe(true);
    expect(await db.schema.hasTable("supplier_payment_reversals")).toBe(true);
    expect(await db.schema.hasTable("supplier_refunds")).toBe(true);

    const supplier = await service.create(context(), { name: `مورد مالي ${randomUUID()}` }) as { id: string };
    supplierIds.push(supplier.id);
    const legacyInvoiceId = randomUUID();
    const legacyPaymentId = randomUUID();
    await db("supplier_invoices").insert({
      id: legacyInvoiceId,
      clinic_id: clinicId,
      supplier_id: supplier.id,
      invoice_number: `LEG-${randomUUID()}`,
      invoice_date: "2026-10-01",
      amount: "100.00",
      status: "POSTED",
      idempotency_key: randomUUID(),
      created_by: ownerId,
      record_origin: "LEGACY_UNRECONCILED",
    });
    await db("supplier_payments").insert({
      id: legacyPaymentId,
      clinic_id: clinicId,
      supplier_id: supplier.id,
      amount: "50.00",
      method: "CASH",
      idempotency_key: randomUUID(),
      created_by: ownerId,
      record_origin: "LEGACY_UNRECONCILED",
    });
    expect(await db("supplier_invoices").where({ id: legacyInvoiceId }).first()).toMatchObject({ branch_id: null, record_origin: "LEGACY_UNRECONCILED" });
    expect(await db("supplier_payments").where({ id: legacyPaymentId }).first()).toMatchObject({ branch_id: null, record_origin: "LEGACY_UNRECONCILED" });

    await expect(db("supplier_payments").insert({
      clinic_id: clinicId,
      supplier_id: supplier.id,
      amount: "10.00",
      method: "CASH",
      idempotency_key: randomUUID(),
      created_by: ownerId,
      record_origin: "ERP_V1",
    })).rejects.toMatchObject({ code: "23514" });

    const secondBranchId = randomUUID();
    branchIds.push(secondBranchId);
    await db("branches").insert({ id: secondBranchId, clinic_id: clinicId, name: "Synthetic Supplier Branch", code: `SUP-${randomUUID()}`, is_active: true });
    const invoiceId = randomUUID();
    const paymentId = randomUUID();
    const crossBranchInvoiceId = randomUUID();
    await db("supplier_invoices").insert([
      {
        id: invoiceId,
        clinic_id: clinicId,
        supplier_id: supplier.id,
        branch_id: branchId,
        invoice_number: `INV-${randomUUID()}`,
        invoice_date: "2026-10-29",
        amount: "3000.00",
        status: "POSTED",
        idempotency_key: randomUUID(),
        internal_reference: `SIV-${randomUUID()}`,
        created_by: ownerId,
        record_origin: "ERP_V1",
      },
      {
        id: crossBranchInvoiceId,
        clinic_id: clinicId,
        supplier_id: supplier.id,
        branch_id: secondBranchId,
        invoice_number: `INV-${randomUUID()}`,
        invoice_date: "2026-10-29",
        amount: "100.00",
        status: "POSTED",
        idempotency_key: randomUUID(),
        internal_reference: `SIV-${randomUUID()}`,
        created_by: ownerId,
        record_origin: "ERP_V1",
      },
    ]);
    await db("supplier_payments").insert({
      id: paymentId,
      clinic_id: clinicId,
      supplier_id: supplier.id,
      branch_id: branchId,
      amount: "4000.00",
      method: "CASH",
      payment_date: "2026-10-29",
      business_date: "2026-10-29",
      internal_reference: `SPY-${randomUUID()}`,
      external_reference: evidence("DIRECT-ERP"),
      idempotency_key: randomUUID(),
      created_by: ownerId,
      record_origin: "ERP_V1",
    });
    await db("supplier_payment_allocations").insert({
      clinic_id: clinicId,
      supplier_id: supplier.id,
      branch_id: branchId,
      supplier_payment_id: paymentId,
      supplier_invoice_id: invoiceId,
      amount: "3000.00",
      idempotency_key: randomUUID(),
      created_by: ownerId,
    });
    await expect(db("supplier_payment_allocations").insert({
      clinic_id: clinicId,
      supplier_id: supplier.id,
      branch_id: branchId,
      supplier_payment_id: paymentId,
      supplier_invoice_id: crossBranchInvoiceId,
      amount: "1.00",
      idempotency_key: randomUUID(),
      created_by: ownerId,
    })).rejects.toMatchObject({ code: "23503" });
    await expect(db("supplier_payment_allocations").insert({
      clinic_id: clinicId,
      supplier_id: supplier.id,
      branch_id: branchId,
      supplier_payment_id: paymentId,
      supplier_invoice_id: invoiceId,
      amount: "0.00",
      idempotency_key: randomUUID(),
      created_by: ownerId,
    })).rejects.toMatchObject({ code: "23514" });
  });
});
