import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import type { AuthContext } from "../auth/auth.types";
import { FinanceService } from "./application/finance.service";
import { createFinanceRouter } from "./finance.routes";
import { KnexFinanceRepository } from "./infrastructure/knex-finance.repository";
import { KnexJourneyRepository } from "../journey/infrastructure/knex-journey.repository";
import { ReportService } from "../reports/report.service";
import { JourneyService } from "../journey/application/journey.service";
import { ScheduleService } from "../schedules/application/schedule.service";
import { KnexScheduleRepository } from "../schedules/infrastructure/knex-schedule.repository";
import { FinancialRecoveryRepository } from "../financial-recovery/financial-recovery.repository";
import { FinancialRecoveryService } from "../financial-recovery/financial-recovery.service";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Finance V1 PostgreSQL integration", () => {
  const now = new Date("2026-10-13T10:00:00.000Z");
  let clinicId = ""; let branchId = ""; let ownerId = ""; let receptionId = ""; let doctorId = ""; let serviceIds: string[] = []; let patientId = ""; let serviceLineIds: string[] = [];
  const permissions = ["patient_accounts.view", "payments.view", "payments.create", "payments.reverse", "payments.external_reference.correct", "patient_credits.create", "patient_credits.apply", "financial_adjustments.create", "refunds.create", "refunds.view", "finance_requests.view", "finance_requests.create", "finance_requests.review", "finance_requests.execute"];
  const context = (overrides: Partial<AuthContext> = {}): AuthContext => ({ user: { id: ownerId, username: "finance.fixture", email: "finance.fixture@example.invalid", name: "Finance Fixture", initials: "F", status: "ACTIVE" }, clinic: { id: clinicId, name: "Class Dent" }, branches: [{ id: branchId, name: "Fixture Branch" }], roles: ["OWNER"], permissions, ...overrides });
  const service = new FinanceService(new KnexFinanceRepository(db), () => now);
  let fixtureSequence = 0;

  async function createChargedPatient(amounts: string[], targetBranchId = branchId) {
    fixtureSequence += 1;
    const id = randomUUID();
    await db("patients").insert({ id, clinic_id: clinicId, file_number: `FIN-${randomUUID().slice(0, 8)}`, full_name: `Synthetic Finance Safety ${fixtureSequence}`, phone: `0109${String(fixtureSequence).padStart(7, "0")}`, normalized_phone: `20109${String(fixtureSequence).padStart(7, "0")}`, status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    const start = new Date(now.getTime() + fixtureSequence * 86_400_000); const appointmentId = randomUUID();
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicId, branch_id: targetBranchId, patient_id: id, doctor_id: doctorId, planned_start_at: start, planned_end_at: new Date(start.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: "RECEPTION", purpose: "TREATMENT_SESSION", journey_state: "COMPLETED", idempotency_key: `finance-safety-${id}`, created_by: ownerId });
    const visitId = randomUUID(); await db("visits").insert({ id: visitId, clinic_id: clinicId, branch_id: targetBranchId, appointment_id: appointmentId, patient_id: id, doctor_id: doctorId, status: "COMPLETED", version: 1, started_at: start, ended_at: start });
    const charges = [];
    for (const [index, amount] of amounts.entries()) { const lineId = randomUUID(); await db("visit_service_lines").insert({ id: lineId, clinic_id: clinicId, visit_id: visitId, service_id: serviceIds[index % serviceIds.length], service_name_snapshot: `Safety Service ${index + 1}`, reference_price: amount, actual_charge: amount, tooth_numbers: [], surfaces: [] }); const [charge] = await db("charges").insert({ clinic_id: clinicId, patient_id: id, visit_id: visitId, service_line_id: lineId, doctor_id: doctorId, service_id: serviceIds[index % serviceIds.length], service_name_snapshot: `Safety Service ${index + 1}`, amount, finalized_at: new Date(start.getTime() + index), source: "PERFORMED_SERVICE" }).returning("*"); charges.push(charge); }
    return { patientId: id, visitId, charges };
  }

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first(); clinicId = clinic.id;
    branchId = randomUUID(); await db("branches").insert({ id: branchId, clinic_id: clinicId, name: "Synthetic Finance Branch", code: `FIN_${randomUUID().slice(0, 8)}`, is_active: true });
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    receptionId = (await db("users").where({ clinic_id: clinicId, username: "reception" }).first()).id;
    const doctor = await db("doctor_profiles").where({ clinic_id: clinicId, status: "ACTIVE" }).first(); doctorId = doctor.id;
    serviceIds = (await db("services").select("id").where({ clinic_id: clinicId, status: "ACTIVE" }).limit(2)).map((row)=>row.id);
    patientId = randomUUID(); await db("patients").insert({ id: patientId, clinic_id: clinicId, file_number: `FIN-${randomUUID().slice(0, 8)}`, full_name: "Synthetic Finance Patient", phone: "01000000991", normalized_phone: "201000000991", status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    const appointmentId = randomUUID(); await db("appointments").insert({ id: appointmentId, clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: now, planned_end_at: new Date(now.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: "RECEPTION", purpose: "TREATMENT_SESSION", journey_state: "COMPLETED", idempotency_key: `finance-appointment-${patientId}`, created_by: ownerId });
    const visitId = randomUUID(); await db("visits").insert({ id: visitId, clinic_id: clinicId, branch_id: branchId, appointment_id: appointmentId, patient_id: patientId, doctor_id: doctorId, status: "COMPLETED", version: 1, started_at: now, ended_at: now });
    for (const [index, amount] of ["600.00", "1400.00"].entries()) { const lineId = randomUUID(); serviceLineIds.push(lineId); await db("visit_service_lines").insert({ id: lineId, clinic_id: clinicId, visit_id: visitId, service_id: serviceIds[index], service_name_snapshot: `Synthetic Service ${index + 1}`, reference_price: amount, actual_charge: amount, tooth_numbers: [], surfaces: [] }); await db("charges").insert({ clinic_id: clinicId, patient_id: patientId, visit_id: visitId, service_line_id: lineId, doctor_id: doctorId, service_id: serviceIds[index], service_name_snapshot: `Synthetic Service ${index + 1}`, tooth_numbers: [], surfaces: [], source: "PERFORMED_SERVICE", amount, finalized_at: new Date(now.getTime() + index), status: "ACTIVE" }); }
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: branchId, business_date: "2026-10-13", opening_cash: "1000.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: now });
  });

  afterAll(async () => { await db.destroy(); });

  it("rejects patient-finance and recovery overflow before any PostgreSQL write", async () => {
    const fixture = await createChargedPatient(["500.00"]);
    const key = `overflow-payment-${fixture.patientId}`;
    const command = { patientId: fixture.patientId, branchId, amount: "10000000000.00", method: "CARD", idempotencyKey: key };
    const before = {
      payments: Number((await db("payments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ clinic_id: clinicId, idempotency_key: key }).count({ count: "*" }).first())!.count),
      recovery: Number((await db("financial_recovery_envelopes").where({ clinic_id: clinicId, resource_id: fixture.patientId }).count({ count: "*" }).first())!.count),
    };

    await expect(service.postPayment(context(), command)).rejects.toMatchObject({ statusCode: 400, code: "FINANCE_INVALID_INPUT" });
    const recovery = new FinancialRecoveryService(new FinancialRecoveryRepository(db), {
      PATIENT: {
        prepare: (actor, input) => service.prepareRecoveryCommand(actor, input),
        execute: (actor, input) => service.executeRecoveryCommand(actor, input),
        verify: (actor, input) => service.verifyRecoveryCommand(actor, input),
      },
    }, () => now);
    await expect(recovery.create(context(), { recoveryId: randomUUID(), resourceType: "PATIENT", resourceId: fixture.patientId, operationType: "PAYMENT", command })).rejects.toMatchObject({ statusCode: 400, code: "FINANCE_INVALID_INPUT" });
    expect({
      payments: Number((await db("payments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ clinic_id: clinicId, idempotency_key: key }).count({ count: "*" }).first())!.count),
      recovery: Number((await db("financial_recovery_envelopes").where({ clinic_id: clinicId, resource_id: fixture.patientId }).count({ count: "*" }).first())!.count),
    }).toEqual(before);
  });

  it("keeps the Cash Day lock, balance check, and payment timestamp on one Cairo business date", async () => {
    const midnightBranchId = randomUUID();
    await db("branches").insert({
      id: midnightBranchId,
      clinic_id: clinicId,
      name: "Synthetic Midnight Finance Branch",
      code: `MID_${randomUUID().slice(0, 8)}`,
      is_active: true,
    });
    await db("cash_days").insert([
      { clinic_id: clinicId, branch_id: midnightBranchId, business_date: "2026-10-13", opening_cash: "0.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: new Date("2026-10-13T20:59:59.900Z") },
      { clinic_id: clinicId, branch_id: midnightBranchId, business_date: "2026-10-14", opening_cash: "0.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: new Date("2026-10-13T21:00:00.100Z") },
    ]);
    const fixture = await createChargedPatient(["100.00"], midnightBranchId);
    const midnightContext = context({ branches: [{ id: midnightBranchId, name: "Synthetic Midnight Finance Branch" }] });
    const instants = [
      new Date("2026-10-13T20:59:59.900Z"),
      new Date("2026-10-13T21:00:00.100Z"),
      new Date("2026-10-13T21:00:00.100Z"),
    ];
    const midnightService = new FinanceService(
      new KnexFinanceRepository(db),
      () => instants.shift() ?? new Date("2026-10-13T21:00:00.100Z"),
    );

    const payment = await midnightService.postPayment(midnightContext, {
      patientId: fixture.patientId,
      branchId: midnightBranchId,
      amount: "100.00",
      method: "CASH",
      idempotencyKey: `midnight-payment-${fixture.patientId}`,
    });

    expect(new Date(payment.occurred_at).toISOString()).toBe("2026-10-13T20:59:59.900Z");
    const repository = new KnexJourneyRepository(db);
    expect((await repository.dailySummary(clinicId, midnightBranchId, new Date("2026-10-12T21:00:00.000Z"), new Date("2026-10-13T21:00:00.000Z"), "2026-10-13")).expectedPhysicalCash).toBe("100.00");
    expect((await repository.dailySummary(clinicId, midnightBranchId, new Date("2026-10-13T21:00:00.000Z"), new Date("2026-10-14T21:00:00.000Z"), "2026-10-14")).expectedPhysicalCash).toBe("0.00");
  });

  it("allocates partial payments oldest-first, blocks overpayment, and keeps stable receipts", async () => {
    const cash = await service.postPayment(context(), { patientId, branchId, amount: "900.00", method: "CASH", idempotencyKey: "finance-cash-payment-fixture" });
    expect((await service.postPayment(context(), { patientId, branchId, amount: "900.00", method: "CASH", idempotencyKey: "finance-cash-payment-fixture" })).id).toBe(cash.id);
    const allocations = await db("payment_allocations").where({ payment_id: cash.id }).orderBy("created_at"); expect(allocations.map((row) => Number(row.amount))).toEqual([600, 300]);
    const correction = await service.correctPaymentExternalReference(context(), cash.id, { newExternalReference: "SYNTHETIC-REF-001", reason: "Synthetic operator correction", idempotencyKey: "finance-external-reference-correction" });
    expect(correction).toMatchObject({ old_external_reference: null, new_external_reference: "SYNTHETIC-REF-001" });
    expect(await service.correctPaymentExternalReference(context(), cash.id, { newExternalReference: "SYNTHETIC-REF-001", reason: "Synthetic operator correction", idempotencyKey: "finance-external-reference-correction" })).toMatchObject({ id: correction.id });
    await service.postPayment(context(), { patientId, branchId, amount: "100.00", method: "CARD", allocations: [{ chargeId: allocations[1].charge_id, amount: "100.00" }], idempotencyKey: "finance-card-payment-fixture" });
    await expect(service.postPayment(context(), { patientId, branchId, amount: "1000.01", method: "CARD", idempotencyKey: "finance-overpay-fixture" })).rejects.toMatchObject({ code: "PAYMENT_EXCEEDS_AMOUNT_DUE" });
    const account = await service.patientAccount(context(), patientId); expect(account.summary).toMatchObject({ charges: "2000.00", payments: "1000.00", remaining: "1000.00", credit: "0.00" });
    expect(cash.reference_number).toMatch(/^PAY-/);
  });

  it("records immutable discount, refund allocations, and idempotent reversal", async () => {
    const charge = (await service.patientAccount(context(), patientId)).outstandingCharges.find((row) => row.remaining === "1000.00")!;
    const adjustment = await service.createAdjustment(context(), { patientId, chargeId: charge.id, type: "DISCOUNT", amount: "200.00", reason: "Synthetic approved discount", idempotencyKey: "finance-discount-fixture" });
    expect((await service.createAdjustment(context(), { patientId, chargeId: charge.id, type: "DISCOUNT", amount: "200.00", reason: "Synthetic approved discount", idempotencyKey: "finance-discount-fixture" })).id).toBe(adjustment.id);
    await service.createAdjustment(context(), { patientId, chargeId: charge.id, type: "CHARGE_CORRECTION", newEffectiveAmount: "1100.00", reason: "Synthetic approved correction", idempotencyKey: "finance-correction-fixture" });
    await expect(service.createAdjustment(context(), { patientId, chargeId: charge.id, type: "CHARGE_CORRECTION", newEffectiveAmount: "399.99", reason: "Synthetic invalid correction", idempotencyKey: "finance-correction-below-paid" })).rejects.toMatchObject({ code: "ADJUSTMENT_BELOW_ALLOCATED_AMOUNT" });
    const cashPayment = await db("payments").where({ clinic_id: clinicId, idempotency_key: "finance-cash-payment-fixture" }).first(); const allocations = await db("payment_allocations").where({ payment_id: cashPayment.id }).orderBy("created_at");
    const refund = await service.createRefund(context(), { paymentId: cashPayment.id, amount: "300.00", method: "CASH", reason: "Synthetic valid refund", allocations: [{ paymentAllocationId: allocations[1].id, amount: "300.00" }], idempotencyKey: "finance-refund-fixture" });
    expect((await service.createRefund(context(), { paymentId: cashPayment.id, amount: "300.00", method: "CASH", reason: "Synthetic valid refund", allocations: [{ paymentAllocationId: allocations[1].id, amount: "300.00" }], idempotencyKey: "finance-refund-fixture" })).id).toBe(refund.id);
    await expect(service.reversePayment(context(), cashPayment.id, { reason: "Synthetic reversal after refund", idempotencyKey: "finance-refunded-reversal-fixture" })).rejects.toMatchObject({ code: "PAYMENT_WITH_REFUND_CANNOT_REVERSE" });
    const card = await db("payments").where({ clinic_id: clinicId, idempotency_key: "finance-card-payment-fixture" }).first(); const reversal = await service.reversePayment(context(), card.id, { reason: "Synthetic wrong method", idempotencyKey: "finance-reversal-fixture" });
    expect((await service.reversePayment(context(), card.id, { reason: "Synthetic wrong method", idempotencyKey: "finance-reversal-fixture" })).id).toBe(reversal.id);
    const account = await service.patientAccount(context(), patientId); expect(account.summary).toMatchObject({ charges: "1700.00", payments: "600.00", remaining: "1100.00" }); expect(account.ledger.map((row) => row.type)).toEqual(expect.arrayContaining(["DISCOUNT", "CHARGE_CORRECTION", "REFUND", "PAYMENT_REVERSAL"])); expect(account.ledger.at(-1)?.balance).toBe(account.summary.remaining);
    const daily = await new KnexJourneyRepository(db).dailySummary(clinicId, branchId, new Date("2026-10-12T21:00:00.000Z"), new Date("2026-10-13T21:00:00.000Z"), "2026-10-13");
    expect(daily).toMatchObject({ openingCash: "1000.00", paymentMethods: { CASH: "900.00" }, cashRefunds: "300.00", cashPaymentReversals: "0.00", expectedPhysicalCash: "1600.00" });
  });

  it("posts an old-payment refund on the current open financial date without rewriting the closed day", async () => {
    const historicalBranchId = randomUUID();
    await db("branches").insert({ id: historicalBranchId, clinic_id: clinicId, name: "UAT2 Historical Finance", code: `UAT2_HIST_${randomUUID().slice(0, 8)}`, is_active: true });
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: historicalBranchId, business_date: "2026-10-12", opening_cash: "100.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: new Date("2026-10-12T08:00:00.000Z") });
    const fixture = await createChargedPatient(["500.00"], historicalBranchId);
    const historicalContext = context({ branches: [{ id: historicalBranchId, name: "UAT2 Historical Finance" }] });
    const oldService = new FinanceService(new KnexFinanceRepository(db), () => new Date("2026-10-12T10:00:00.000Z"));
    const payment = await oldService.postPayment(historicalContext, { patientId: fixture.patientId, branchId: historicalBranchId, amount: "500.00", method: "CASH", idempotencyKey: `uat2-old-payment-${fixture.patientId}` });
    const allocation = await db("payment_allocations").where({ payment_id: payment.id }).first();
    await db("cash_days").where({ clinic_id: clinicId, branch_id: historicalBranchId, business_date: "2026-10-12" }).update({ status: "CLOSED", closed_by: ownerId, closed_at: new Date("2026-10-12T18:00:00.000Z"), actual_counted_cash: "600.00", expected_closing_cash: "600.00", variance: "0.00" });
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: historicalBranchId, business_date: "2026-10-13", opening_cash: "600.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: now });

    const refund = await service.createRefund(historicalContext, { paymentId: payment.id, amount: "200.00", method: "CASH", reason: "UAT2 current-date correction", allocations: [{ paymentAllocationId: allocation.id, amount: "200.00" }], idempotencyKey: `uat2-current-refund-${fixture.patientId}` });
    expect(new Date(refund.occurred_at).toISOString()).toBe(now.toISOString());
    const repository = new KnexJourneyRepository(db);
    const oldDay = await repository.dailySummary(clinicId, historicalBranchId, new Date("2026-10-11T21:00:00.000Z"), new Date("2026-10-12T21:00:00.000Z"), "2026-10-12");
    const currentDay = await repository.dailySummary(clinicId, historicalBranchId, new Date("2026-10-12T21:00:00.000Z"), new Date("2026-10-13T21:00:00.000Z"), "2026-10-13");
    expect(oldDay).toMatchObject({ payments: "500.00", cashRefunds: "0.00", expectedPhysicalCash: "600.00", cashDay: { status: "CLOSED" } });
    expect(currentDay).toMatchObject({ payments: "0.00", cashRefunds: "200.00", expectedPhysicalCash: "400.00", cashDay: { status: "OPEN" } });
  });

  it("attributes report charges and collections to the exact service", async () => {
    const report = await new ReportService().overview(context({ permissions: ["reports.view"] }), { from: "2026-10-13", to: "2026-10-13", branchId, serviceId: serviceIds[0] });
    expect(report.finance.charges).toBe("600.00");
    expect(report.finance.payments).toBe("600.00");
    expect(report.finance.outstanding).toBeNull();
    expect(report.limitations.patientOutstanding).toContain("غير متاح");
    expect(report.finance.unattributedPayments).toBe("0.00");
    expect(report.clinical.services.every((row: any) => row.serviceId === serviceIds[0])).toBe(true);
  });

  it("keeps combined adjustments and exact decimal money deterministic", async () => {
    const combined = await createChargedPatient(["2000.00"]);
    await service.postPayment(context(), { patientId: combined.patientId, branchId, amount: "500.00", method: "CARD", idempotencyKey: `combined-payment-${combined.patientId}` });
    await service.createAdjustment(context(), { patientId: combined.patientId, chargeId: combined.charges[0].id, type: "DISCOUNT", amount: "200.00", reason: "Approved combined fixture", idempotencyKey: `combined-discount-${combined.patientId}` });
    expect((await service.patientAccount(context(), combined.patientId)).summary).toMatchObject({ charges: "1800.00", payments: "500.00", remaining: "1300.00" });
    await service.createAdjustment(context(), { patientId: combined.patientId, chargeId: combined.charges[0].id, type: "CHARGE_CORRECTION", newEffectiveAmount: "1700.00", reason: "Approved correction fixture", idempotencyKey: `combined-correction-${combined.patientId}` });
    expect((await service.patientAccount(context(), combined.patientId)).summary.remaining).toBe("1200.00");
    await expect(service.createAdjustment(context(), { patientId: combined.patientId, chargeId: combined.charges[0].id, type: "CHARGE_CORRECTION", newEffectiveAmount: "400.00", reason: "Invalid correction fixture", idempotencyKey: `combined-invalid-${combined.patientId}` })).rejects.toMatchObject({ code: "ADJUSTMENT_BELOW_ALLOCATED_AMOUNT" });

    const exact = await createChargedPatient(["1000.30"]);
    await service.postPayment(context(), { patientId: exact.patientId, branchId, amount: "500.10", method: "CARD", idempotencyKey: `exact-a-${exact.patientId}` });
    await service.postPayment(context(), { patientId: exact.patientId, branchId, amount: "500.20", method: "CARD", idempotencyKey: `exact-b-${exact.patientId}` });
    expect((await service.patientAccount(context(), exact.patientId)).summary).toMatchObject({ charges: "1000.30", payments: "1000.30", remaining: "0.00" });
  });

  it("records an immutable write-off without changing the original Charge", async () => {
    const fixture = await createChargedPatient(["2000.00"]);
    await service.postPayment(context(), { patientId: fixture.patientId, branchId, amount: "500.00", method: "CARD", idempotencyKey: `write-off-payment-${fixture.patientId}` });
    await service.createAdjustment(context(), { patientId: fixture.patientId, chargeId: fixture.charges[0].id, type: "WRITE_OFF", amount: "300.00", reason: "Approved write-off fixture", idempotencyKey: `write-off-${fixture.patientId}` });
    const account = await service.patientAccount(context(), fixture.patientId);
    expect(account.summary).toMatchObject({ charges: "1700.00", payments: "500.00", remaining: "1200.00" });
    expect((await db("charges").where({ id: fixture.charges[0].id }).first()).amount).toBe("2000.00");
    await expect(service.createAdjustment(context(), { patientId: fixture.patientId, chargeId: fixture.charges[0].id, type: "WRITE_OFF", amount: "1300.01", reason: "Invalid write-off fixture", idempotencyKey: `write-off-invalid-${fixture.patientId}` })).rejects.toMatchObject({ statusCode: 409 });
  });

  it("requires normal payments to be fully and exactly allocated at commit", async () => {
    const fixture = await createChargedPatient(["600.00", "500.00"]);
    const insert = async (amount: string, allocations: Array<{ charge: any; amount: string }>) => db.transaction(async (trx) => {
      const paymentId = randomUUID();
      await trx("payments").insert({ id: paymentId, clinic_id: clinicId, branch_id: branchId, patient_id: fixture.patientId, amount, method: "CARD", reference_number: `PAY-${paymentId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `allocation-${paymentId}`, status: "POSTED", created_by: ownerId, occurred_at: now });
      await trx("payment_allocations").insert(allocations.map((item) => ({ clinic_id: clinicId, patient_id: fixture.patientId, payment_id: paymentId, charge_id: item.charge.id, amount: item.amount })));
      return paymentId;
    });
    await expect(insert("1000.00", [{ charge: fixture.charges[0], amount: "600.00" }, { charge: fixture.charges[1], amount: "300.00" }])).rejects.toMatchObject({ code: "23514" });
    await expect(insert("1000.00", [{ charge: fixture.charges[0], amount: "600.00" }, { charge: fixture.charges[1], amount: "400.00" }])).resolves.toBeTypeOf("string");
    const over = await createChargedPatient(["600.00", "600.00"]);
    await expect(db.transaction(async (trx) => { const paymentId = randomUUID(); await trx("payments").insert({ id: paymentId, clinic_id: clinicId, branch_id: branchId, patient_id: over.patientId, amount: "1000.00", method: "CARD", reference_number: `PAY-${paymentId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `over-allocation-${paymentId}`, status: "POSTED", created_by: ownerId, occurred_at: now }); await trx("payment_allocations").insert([{ clinic_id: clinicId, patient_id: over.patientId, payment_id: paymentId, charge_id: over.charges[0].id, amount: "600.00" }, { clinic_id: clinicId, patient_id: over.patientId, payment_id: paymentId, charge_id: over.charges[1].id, amount: "500.00" }]); })).rejects.toMatchObject({ code: "23514" });
  });

  it("returns physical cash to opening after reversing a cash payment", async () => {
    const cashBranchId = randomUUID(); await db("branches").insert({ id: cashBranchId, clinic_id: clinicId, name: "Synthetic Cash Reversal Branch", code: `CR_${randomUUID().slice(0, 8)}`, is_active: true });
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: cashBranchId, business_date: "2026-10-13", opening_cash: "1000.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: now });
    const fixture = await createChargedPatient(["900.00"], cashBranchId); const cashContext = context({ branches: [{ id: cashBranchId, name: "Cash Reversal" }] });
    const payment = await service.postPayment(cashContext, { patientId: fixture.patientId, branchId: cashBranchId, amount: "900.00", method: "CASH", idempotencyKey: `cash-reversal-payment-${fixture.patientId}` });
    const repo = new KnexJourneyRepository(db); const from = new Date("2026-10-12T21:00:00.000Z"); const to = new Date("2026-10-13T21:00:00.000Z");
    expect((await repo.dailySummary(clinicId, cashBranchId, from, to, "2026-10-13")).expectedPhysicalCash).toBe("1900.00");
    await service.reversePayment(cashContext, payment.id, { reason: "Synthetic cash reversal", idempotencyKey: `cash-reversal-${fixture.patientId}` });
    expect((await repo.dailySummary(clinicId, cashBranchId, from, to, "2026-10-13")).expectedPhysicalCash).toBe("1000.00");
    expect((await service.patientAccount(cashContext, fixture.patientId)).summary.remaining).toBe("900.00");
  });

  it("serializes two users paying the same final balance", async () => {
    const secondPatient = randomUUID(); await db("patients").insert({ id: secondPatient, clinic_id: clinicId, file_number: `FIN-${randomUUID().slice(0, 8)}`, full_name: "Synthetic Concurrent Patient", phone: "01000000992", normalized_phone: "201000000992", status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    const appointmentId=randomUUID();const later=new Date(now.getTime()+60*60_000);await db("appointments").insert({id:appointmentId,clinic_id:clinicId,branch_id:branchId,patient_id:secondPatient,doctor_id:doctorId,planned_start_at:later,planned_end_at:new Date(later.getTime()+30*60_000),planned_duration_minutes:30,source:"RECEPTION",purpose:"TREATMENT_SESSION",journey_state:"COMPLETED",idempotency_key:`finance-concurrent-appointment-${secondPatient}`,created_by:ownerId});const visitId=randomUUID();await db("visits").insert({id:visitId,clinic_id:clinicId,branch_id:branchId,appointment_id:appointmentId,patient_id:secondPatient,doctor_id:doctorId,status:"COMPLETED",version:1,started_at:later,ended_at:later});const lineId = randomUUID(); await db("visit_service_lines").insert({ id: lineId, clinic_id: clinicId, visit_id: visitId, service_id: serviceIds[0], service_name_snapshot: "Synthetic Concurrent Service", reference_price: "500.00", actual_charge: "500.00", tooth_numbers: [], surfaces: [] }); await db("charges").insert({ clinic_id: clinicId, patient_id: secondPatient, visit_id: visitId, service_line_id: lineId, doctor_id: doctorId, service_id: serviceIds[0], service_name_snapshot: "Synthetic Concurrent Service", amount: "500.00", finalized_at: later, source: "PERFORMED_SERVICE" });
    const results = await Promise.allSettled([service.postPayment(context(), { patientId: secondPatient, branchId, amount: "500.00", method: "CARD", idempotencyKey: "finance-concurrent-a" }), service.postPayment(context(), { patientId: secondPatient, branchId, amount: "500.00", method: "CARD", idempotencyKey: "finance-concurrent-b" })]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1); expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("enforces finance identity and aggregate invariants inside PostgreSQL", async () => {
    const charge = await db("charges").where({ clinic_id: clinicId, patient_id: patientId }).orderBy("finalized_at").first();
    await expect(db.transaction(async (trx) => {
      const paymentId = randomUUID();
      await trx("payments").insert({ id: paymentId, clinic_id: clinicId, branch_id: branchId, patient_id: patientId, amount: "10.00", method: "CARD", reference_number: `PAY-${paymentId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `bad-total-${paymentId}`, status: "POSTED", created_by: ownerId, occurred_at: now });
      await trx("payment_allocations").insert({ clinic_id: clinicId, patient_id: patientId, payment_id: paymentId, charge_id: charge.id, amount: "9.99" });
    })).rejects.toMatchObject({ code: "23514" });

    const otherPatientId = randomUUID();
    await db("patients").insert({ id: otherPatientId, clinic_id: clinicId, file_number: `FIN-${randomUUID().slice(0, 8)}`, full_name: "Synthetic Identity Patient", phone: "01000000993", normalized_phone: "201000000993", status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    await db("patient_registration_origins").insert({ clinic_id: clinicId, patient_id: otherPatientId, branch_id: branchId, registered_by: ownerId, idempotency_key: `finance-identity-origin-${otherPatientId}` });
    await expect(db.transaction(async (trx) => {
      const paymentId = randomUUID();
      await trx("payments").insert({ id: paymentId, clinic_id: clinicId, branch_id: branchId, patient_id: otherPatientId, amount: "1.00", method: "CARD", reference_number: `PAY-${paymentId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `bad-identity-${paymentId}`, status: "POSTED", created_by: ownerId, occurred_at: now });
      await trx("payment_allocations").insert({ clinic_id: clinicId, patient_id: otherPatientId, payment_id: paymentId, charge_id: charge.id, amount: "1.00" });
    })).rejects.toMatchObject({ code: "23503" });
    await expect(service.createAdjustment(context(), { patientId: otherPatientId, chargeId: charge.id, type: "DISCOUNT", amount: "1.00", reason: "Cross patient fixture", idempotencyKey: `cross-patient-adjustment-${otherPatientId}` })).rejects.toMatchObject({ code: "CHARGE_NOT_FOUND" });
    await expect(db("financial_adjustments").insert({ clinic_id: clinicId, patient_id: otherPatientId, charge_id: charge.id, reference_number: `ADJ-RAW-${Date.now()}`, adjustment_type: "DISCOUNT", before_effective_amount: "600.00", delta_amount: "-1.00", after_effective_amount: "599.00", reason: "Cross patient raw fixture", idempotency_key: `cross-patient-raw-${otherPatientId}`, created_by: ownerId })).rejects.toMatchObject({ code: "23503" });
    await expect(db("payment_allocations").insert({ clinic_id: randomUUID(), patient_id: patientId, payment_id: randomUUID(), charge_id: charge.id, amount: "1.00" })).rejects.toMatchObject({ code: "23503" });

    const cashPayment = await db("payments").where({ clinic_id: clinicId, idempotency_key: "finance-cash-payment-fixture" }).first();
    const cardPayment = await db("payments").where({ clinic_id: clinicId, idempotency_key: "finance-card-payment-fixture" }).first();
    const wrongAllocation = await db("payment_allocations").where({ payment_id: cardPayment.id }).first();
    await expect(db.transaction(async (trx) => { const refundId = randomUUID(); await trx("refunds").insert({ id: refundId, clinic_id: clinicId, branch_id: branchId, patient_id: patientId, payment_id: cashPayment.id, amount: "1.00", method: "CARD", reason: "Cross payment allocation fixture", reference_number: `RFD-${refundId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `cross-refund-${refundId}`, status: "POSTED", created_by: ownerId, occurred_at: now }); await trx("refund_allocations").insert({ clinic_id: clinicId, patient_id: patientId, payment_id: cashPayment.id, refund_id: refundId, payment_allocation_id: wrongAllocation.id, amount: "1.00" }); })).rejects.toMatchObject({ code: "23503" });
  });

  it("keeps finalized allocations immutable at the database boundary", async () => {
    const payment = await db("payments").where({ clinic_id: clinicId, idempotency_key: "finance-cash-payment-fixture" }).first();
    const allocation = await db("payment_allocations").where({ payment_id: payment.id }).first();
    await expect(db("payment_allocations").where({ id: allocation.id }).update({ amount: "1.00" })).rejects.toMatchObject({ code: "23514" });
    await expect(db("payment_allocations").where({ id: allocation.id }).delete()).rejects.toMatchObject({ code: "23514" });
    const refund = await db("refunds").where({ clinic_id: clinicId, idempotency_key: "finance-refund-fixture" }).first();
    const refundAllocation = await db("refund_allocations").where({ refund_id: refund.id }).first();
    await expect(db("refund_allocations").where({ id: refundAllocation.id }).update({ amount: "1.00" })).rejects.toMatchObject({ code: "23514" });
    await expect(db("refund_allocations").where({ id: refundAllocation.id }).delete()).rejects.toMatchObject({ code: "23514" });
  });

  it("serializes direct SQL payments for the same patient", async () => {
    const fixture = await createChargedPatient(["500.00"]);
    const insert = () => db.transaction(async (trx) => {
      const paymentId = randomUUID();
      await trx("payments").insert({ id: paymentId, clinic_id: clinicId, branch_id: branchId, patient_id: fixture.patientId, amount: "500.00", method: "CARD", reference_number: `PAY-${paymentId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `direct-payment-${paymentId}`, status: "POSTED", created_by: ownerId, occurred_at: now });
      await trx("payment_allocations").insert({ clinic_id: clinicId, patient_id: fixture.patientId, payment_id: paymentId, charge_id: fixture.charges[0].id, amount: "500.00" });
    });
    const results = await Promise.allSettled([insert(), insert()]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("serializes direct SQL refunds against the same allocation", async () => {
    const fixture = await createChargedPatient(["500.00"]);
    const payment = await service.postPayment(context(), { patientId: fixture.patientId, branchId, amount: "500.00", method: "CARD", idempotencyKey: `direct-refund-payment-${fixture.patientId}` });
    const allocation = await db("payment_allocations").where({ payment_id: payment.id }).first();
    const insert = () => db.transaction(async (trx) => {
      const refundId = randomUUID();
      await trx("refunds").insert({ id: refundId, clinic_id: clinicId, branch_id: branchId, patient_id: fixture.patientId, payment_id: payment.id, amount: "400.00", method: "CARD", reason: "Direct concurrency fixture", reference_number: `RFD-${refundId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `direct-refund-${refundId}`, status: "POSTED", created_by: ownerId, occurred_at: now });
      await trx("refund_allocations").insert({ clinic_id: clinicId, patient_id: fixture.patientId, payment_id: payment.id, refund_id: refundId, payment_allocation_id: allocation.id, amount: "400.00" });
    });
    const results = await Promise.allSettled([insert(), insert()]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("reports legacy unallocated collections only as unattributed", async () => {
    const fixture = await createChargedPatient(["100.00"]);
    const paymentId = randomUUID();
    await db.raw("ALTER TABLE payments DISABLE TRIGGER payments_total_guard");
    try {
      await db("payments").insert({ id: paymentId, clinic_id: clinicId, branch_id: branchId, patient_id: fixture.patientId, amount: "25.00", method: "CARD", reference_number: `PAY-${paymentId.replaceAll("-", "").slice(0, 12)}`, idempotency_key: `legacy-unallocated-${paymentId}`, status: "POSTED", created_by: ownerId, occurred_at: now });
    } finally {
      await db.raw("ALTER TABLE payments ENABLE TRIGGER payments_total_guard");
    }
    const report = await new ReportService().overview(context({ permissions: ["reports.view"] }), { from: "2026-10-13", to: "2026-10-13", branchId });
    expect(report.finance.unattributedPayments).toBe("25.00");
    expect((await service.patientAccount(context(), fixture.patientId)).ledger.find((row) => row.id === paymentId)?.details).toContain("تحصيل قديم غير موزع");
  });

  it("serializes concurrent refunds against the same payment allocation", async () => {
    const payment = await db("payments").where({ clinic_id: clinicId, idempotency_key: "finance-cash-payment-fixture" }).first();
    const allocation = await db("payment_allocations").where({ payment_id: payment.id }).orderBy("created_at").first();
    const attempts = await Promise.allSettled([
      service.createRefund(context(), { paymentId: payment.id, amount: "600.00", method: "CASH", reason: "Synthetic concurrent refund A", allocations: [{ paymentAllocationId: allocation.id, amount: "600.00" }], idempotencyKey: "finance-concurrent-refund-a" }),
      service.createRefund(context(), { paymentId: payment.id, amount: "600.00", method: "CASH", reason: "Synthetic concurrent refund B", allocations: [{ paymentAllocationId: allocation.id, amount: "600.00" }], idempotencyKey: "finance-concurrent-refund-b" }),
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("serializes payment against closing the same Cash Day", async () => {
    const journey = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => now);
    const [paymentResult, closeResult] = await Promise.allSettled([
      service.postPayment(context(), { patientId, branchId, amount: "1.00", method: "CASH", idempotencyKey: "finance-payment-vs-close" }),
      journey.closeCashDay(context({ permissions: [...permissions, "cash_day.close"] }), { branchId, date: "2026-10-13", actualCountedCash: "0.00", note: "Synthetic concurrency close" }),
    ]);
    if (closeResult.status === "fulfilled") {
      expect(paymentResult.status).toBe("rejected");
      if (paymentResult.status === "rejected") expect(paymentResult.reason).toMatchObject({ code: "CASH_DAY_CLOSED" });
    } else {
      expect(closeResult.reason).toMatchObject({ code: "CASH_DAY_VARIANCE" });
      expect(paymentResult.status).toBe("fulfilled");
      if (paymentResult.status === "fulfilled") expect(await db("payments").where({ id: paymentResult.value.id, status: "POSTED" }).first()).toBeTruthy();
      const expected = (await journey.dailySummary(context({ permissions: [...permissions, "cash_day.view"] }), { branchId, date: "2026-10-13" })).expectedPhysicalCash;
      await journey.closeCashDay(context({ permissions: [...permissions, "cash_day.close"] }), { branchId, date: "2026-10-13", actualCountedCash: expected });
    }
  });

  it("receives wallet prepayment without a file or charge and applies it without new cash", async () => {
    const prepaidBranchId = randomUUID();
    await db("branches").insert({ id: prepaidBranchId, clinic_id: clinicId, name: "Synthetic Prepayment Branch", code: `PREPAY_${randomUUID().slice(0, 8)}`, is_active: true });
    const prepaidContext = context({ branches: [{ id: prepaidBranchId, name: "Synthetic Prepayment Branch" }] });
    const noFilePatientId = randomUUID();
    await db("patients").insert({ id: noFilePatientId, clinic_id: clinicId, file_number: null, full_name: "Synthetic Prepayment Patient", phone: "01000000441", normalized_phone: "201000000441", status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    await db("patient_registration_origins").insert({ clinic_id: clinicId, patient_id: noFilePatientId, branch_id: prepaidBranchId, registered_by: ownerId, idempotency_key: `prepayment-origin-${noFilePatientId}` });
    const receipt = await service.receivePrepayment(prepaidContext, { patientId: noFilePatientId, branchId: prepaidBranchId, amount: "500.00", method: "ELECTRONIC_WALLET", externalReference: "SYNTHETIC-WALLET", note: "Synthetic prepayment", idempotencyKey: `prepayment-no-file-${noFilePatientId}` });
    expect(receipt.reference_number).toMatch(/^CRD-/);
    expect((await service.receivePrepayment(prepaidContext, { patientId: noFilePatientId, branchId: prepaidBranchId, amount: "500.00", method: "ELECTRONIC_WALLET", externalReference: "SYNTHETIC-WALLET", note: "Synthetic prepayment", idempotencyKey: `prepayment-no-file-${noFilePatientId}` })).id).toBe(receipt.id);
    expect((await service.patientAccount(prepaidContext, noFilePatientId)).summary).toMatchObject({ charges: "0.00", payments: "0.00", remaining: "0.00", credit: "500.00" });

    const fixture = await createChargedPatient(["500.00"], prepaidBranchId);
    const credit = await service.receivePrepayment(prepaidContext, { patientId: fixture.patientId, branchId: prepaidBranchId, amount: "500.00", method: "ELECTRONIC_WALLET", idempotencyKey: `prepayment-apply-${fixture.patientId}` });
    const beforePayments = Number((await db("payments").where({ patient_id: fixture.patientId }).count({ count: "*" }).first())?.count ?? 0);
    const application = await service.applyPrepayment(prepaidContext, { patientId: fixture.patientId, branchId: prepaidBranchId, amount: "300.00", sources: [{ creditId: credit.id, amount: "300.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "300.00" }], idempotencyKey: `credit-application-${fixture.patientId}` });
    expect((await service.applyPrepayment(prepaidContext, { patientId: fixture.patientId, branchId: prepaidBranchId, amount: "300.00", sources: [{ creditId: credit.id, amount: "300.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "300.00" }], idempotencyKey: `credit-application-${fixture.patientId}` })).id).toBe(application.id);
    expect(Number((await db("payments").where({ patient_id: fixture.patientId }).count({ count: "*" }).first())?.count ?? 0)).toBe(beforePayments);
    expect((await service.patientAccount(prepaidContext, fixture.patientId)).summary).toMatchObject({ charges: "500.00", payments: "300.00", remaining: "200.00", credit: "200.00" });

    const concurrent = await Promise.allSettled([
      service.applyPrepayment(prepaidContext, { patientId: fixture.patientId, branchId: prepaidBranchId, amount: "200.00", sources: [{ creditId: credit.id, amount: "200.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "200.00" }], idempotencyKey: `credit-concurrent-a-${fixture.patientId}` }),
      service.applyPrepayment(prepaidContext, { patientId: fixture.patientId, branchId: prepaidBranchId, amount: "200.00", sources: [{ creditId: credit.id, amount: "200.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "200.00" }], idempotencyKey: `credit-concurrent-b-${fixture.patientId}` }),
    ]);
    expect(concurrent.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(concurrent.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((await service.patientAccount(prepaidContext, fixture.patientId)).summary).toMatchObject({ remaining: "0.00", credit: "0.00" });
  });

  it("reconciles the required prepayment, wallet payment, and approved refund scenario", async () => {
    const scenarioBranchId = randomUUID();
    await db("branches").insert({ id: scenarioBranchId, clinic_id: clinicId, name: "Synthetic Numerical Branch", code: `NUM_${randomUUID().slice(0, 8)}`, is_active: true });
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: scenarioBranchId, business_date: "2026-10-13", opening_cash: "250.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: now });
    const scenarioContext = context({ branches: [{ id: scenarioBranchId, name: "Synthetic Numerical Branch" }] });
    const receptionContext = context({ user: { id: receptionId, username: "reception", email: "reception@example.invalid", name: "Reception Fixture", initials: "R", status: "ACTIVE" }, branches: scenarioContext.branches, roles: ["RECEPTION"], permissions: ["finance_requests.create", "finance_requests.view", "finance_requests.execute"] });
    const scenarioPatientId = randomUUID();
    await db("patients").insert({ id: scenarioPatientId, clinic_id: clinicId, file_number: null, full_name: "Synthetic Numerical Patient", phone: "01000000442", normalized_phone: "201000000442", status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    await db("patient_registration_origins").insert({ clinic_id: clinicId, patient_id: scenarioPatientId, branch_id: scenarioBranchId, registered_by: ownerId, idempotency_key: `numerical-origin-${scenarioPatientId}` });

    const cashCredit = await service.receivePrepayment(scenarioContext, { patientId: scenarioPatientId, branchId: scenarioBranchId, amount: "1000.00", method: "CASH", idempotencyKey: `numerical-cash-${scenarioPatientId}` });
    const walletCredit = await service.receivePrepayment(scenarioContext, { patientId: scenarioPatientId, branchId: scenarioBranchId, amount: "500.00", method: "ELECTRONIC_WALLET", externalReference: "SYNTHETIC-WALLET-500", idempotencyKey: `numerical-wallet-${scenarioPatientId}` });
    expect((await db("patients").select("file_number").where({ id: scenarioPatientId }).first()).file_number).toBeNull();
    expect((await service.patientAccount(scenarioContext, scenarioPatientId)).summary).toMatchObject({ charges: "0.00", remaining: "0.00", credit: "1500.00" });
    expect((await new KnexJourneyRepository(db).dailySummary(clinicId, scenarioBranchId, new Date("2026-10-12T21:00:00.000Z"), new Date("2026-10-13T21:00:00.000Z"), "2026-10-13")).expectedPhysicalCash).toBe("1250.00");

    const start = new Date(now.getTime() + 10_000 * 86_400_000); const appointmentId = randomUUID(); const visitId = randomUUID(); const lineId = randomUUID();
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicId, branch_id: scenarioBranchId, patient_id: scenarioPatientId, doctor_id: doctorId, planned_start_at: start, planned_end_at: new Date(start.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: "RECEPTION", purpose: "TREATMENT_SESSION", journey_state: "COMPLETED", idempotency_key: `numerical-appointment-${scenarioPatientId}`, created_by: ownerId });
    await db("visits").insert({ id: visitId, clinic_id: clinicId, branch_id: scenarioBranchId, appointment_id: appointmentId, patient_id: scenarioPatientId, doctor_id: doctorId, status: "COMPLETED", version: 1, started_at: start, ended_at: start });
    await db("visit_service_lines").insert({ id: lineId, clinic_id: clinicId, visit_id: visitId, service_id: serviceIds[0], service_name_snapshot: "Synthetic Numerical Service", reference_price: "1200.00", actual_charge: "1200.00", price_source: "MANUAL", tooth_numbers: [], surfaces: [] });
    const [charge] = await db("charges").insert({ clinic_id: clinicId, patient_id: scenarioPatientId, visit_id: visitId, service_line_id: lineId, doctor_id: doctorId, service_id: serviceIds[0], service_name_snapshot: "Synthetic Numerical Service", amount: "1200.00", finalized_at: start, source: "PERFORMED_SERVICE" }).returning("*");
    expect((await service.patientAccount(scenarioContext, scenarioPatientId)).summary).toMatchObject({ remaining: "1200.00", credit: "1500.00" });

    await service.applyPrepayment(scenarioContext, { patientId: scenarioPatientId, branchId: scenarioBranchId, amount: "1000.00", sources: [{ creditId: cashCredit.id, amount: "1000.00" }], allocations: [{ chargeId: charge.id, amount: "1000.00" }], idempotencyKey: `numerical-application-${scenarioPatientId}` });
    expect((await service.patientAccount(scenarioContext, scenarioPatientId)).summary).toMatchObject({ remaining: "200.00", credit: "500.00" });
    await service.postPayment(scenarioContext, { patientId: scenarioPatientId, branchId: scenarioBranchId, amount: "200.00", method: "ELECTRONIC_WALLET", allocations: [{ chargeId: charge.id, amount: "200.00" }], idempotencyKey: `numerical-payment-${scenarioPatientId}` });
    expect((await service.patientAccount(scenarioContext, scenarioPatientId)).summary).toMatchObject({ remaining: "0.00", credit: "500.00" });

    const request = await service.createFinanceRequest(receptionContext, { type: "CREDIT_REFUND", patientId: scenarioPatientId, branchId: scenarioBranchId, creditId: walletCredit.id, amount: "200.00", method: "ELECTRONIC_WALLET", reason: "Synthetic unused-credit refund", idempotencyKey: `numerical-request-${scenarioPatientId}` });
    expect((await service.patientAccount(scenarioContext, scenarioPatientId)).summary.credit).toBe("500.00");
    const approved = await service.approveFinanceRequest(scenarioContext, request.id, {});
    expect((await service.patientAccount(scenarioContext, scenarioPatientId)).summary.credit).toBe("500.00");
    const executed = await service.executeFinanceRequest(receptionContext, request.id, { version: approved.request_version, amount: "999999.00", method: "CASH" });
    expect((await service.executeFinanceRequest(receptionContext, request.id, { version: approved.request_version })).resulting_entity_id).toBe(executed.resulting_entity_id);
    const finalAccount = await service.patientAccount(scenarioContext, scenarioPatientId);
    expect(finalAccount.summary).toMatchObject({ charges: "1200.00", payments: "1200.00", remaining: "0.00", credit: "300.00" });
    const finalDay = await new KnexJourneyRepository(db).dailySummary(clinicId, scenarioBranchId, new Date("2026-10-12T21:00:00.000Z"), new Date("2026-10-13T21:00:00.000Z"), "2026-10-13");
    expect(finalDay).toMatchObject({ moneyReceived: "1700.00", prepayments: "1500.00", creditApplied: "1000.00", creditRefunds: "200.00", paymentMethods: { ELECTRONIC_WALLET: "200.00" }, prepaymentMethods: { CASH: "1000.00", ELECTRONIC_WALLET: "500.00" }, cashPrepayments: "1000.00", cashRefunds: "0.00", expectedPhysicalCash: "1250.00" });
    expect(await db("patient_credit_applications").where({ patient_id: scenarioPatientId }).sum({ total: "amount" }).first()).toMatchObject({ total: "1000.00" });
    expect(await db("patient_credit_refunds").where({ patient_id: scenarioPatientId }).sum({ total: "amount" }).first()).toMatchObject({ total: "200.00" });
  });

  it("keeps an exact same-method credit refund pending until one idempotent execution", async () => {
    const refundBranchId = randomUUID();
    await db("branches").insert({ id: refundBranchId, clinic_id: clinicId, name: "Synthetic Exact Refund Branch", code: `REF_${randomUUID().slice(0, 8)}`, is_active: true });
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: refundBranchId, business_date: "2026-10-13", opening_cash: "0.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: now });
    const refundContext = context({ branches: [{ id: refundBranchId, name: "Synthetic Exact Refund Branch" }] });
    const receptionContext = context({
      user: { id: receptionId, username: "reception", email: "reception@example.invalid", name: "Reception Fixture", initials: "R", status: "ACTIVE" },
      branches: refundContext.branches,
      roles: ["RECEPTION"],
      permissions: ["patient_accounts.view", "patient_credits.create", "finance_requests.create", "finance_requests.view", "finance_requests.execute"],
    });
    const fixture = await createChargedPatient([], refundBranchId);
    const credit = await service.receivePrepayment(refundContext, { patientId: fixture.patientId, branchId: refundBranchId, amount: "9700.00", method: "CASH", idempotencyKey: `exact-refund-credit-${fixture.patientId}` });

    await expect(service.createFinanceRequest(receptionContext, { type: "CREDIT_REFUND", patientId: fixture.patientId, branchId: refundBranchId, creditId: credit.id, amount: "9700.00", method: "CARD", reason: "Synthetic cross-method rejection", idempotencyKey: `exact-refund-invalid-${fixture.patientId}` })).rejects.toMatchObject({ code: "REFUND_METHOD_NOT_ALLOWED" });
    const input = { type: "CREDIT_REFUND", patientId: fixture.patientId, branchId: refundBranchId, creditId: credit.id, amount: "9700.00", method: "CASH", reason: "Synthetic exact same-method refund", idempotencyKey: `exact-refund-request-${fixture.patientId}` };
    const request = await service.createFinanceRequest(receptionContext, input);
    expect((await service.createFinanceRequest(receptionContext, input)).id).toBe(request.id);
    expect((await service.patientAccount(refundContext, fixture.patientId)).summary.credit).toBe("9700.00");
    expect(await service.listFinanceRequests(receptionContext, { status: "PENDING", patientId: fixture.patientId })).toEqual([expect.objectContaining({ id: request.id, patient_id: fixture.patientId, amount: "9700.00", payment_method: "CASH" })]);

    const approved = await service.approveFinanceRequest(refundContext, request.id, { reviewerNote: "Synthetic exact refund approval" });
    expect((await service.patientAccount(refundContext, fixture.patientId)).summary.credit).toBe("9700.00");
    const executed = await service.executeFinanceRequest(receptionContext, request.id, { version: approved.request_version });
    expect((await service.executeFinanceRequest(receptionContext, request.id, { version: approved.request_version })).resulting_entity_id).toBe(executed.resulting_entity_id);
    expect((await service.patientAccount(refundContext, fixture.patientId)).summary.credit).toBe("0.00");
    expect(await db("patient_credit_refunds").where({ patient_id: fixture.patientId }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    await expect(service.createFinanceRequest(receptionContext, { ...input, amount: "0.01", idempotencyKey: `exact-refund-overdraw-${fixture.patientId}` })).rejects.toMatchObject({ code: "CREDIT_REFUND_EXCEEDS_AVAILABLE" });
  });

  it("serializes a credit application racing an unused-credit refund", async () => {
    const raceBranchId = randomUUID();
    await db("branches").insert({ id: raceBranchId, clinic_id: clinicId, name: "Synthetic Credit Race Branch", code: `RACE_${randomUUID().slice(0, 8)}`, is_active: true });
    const raceContext = context({ branches: [{ id: raceBranchId, name: "Synthetic Credit Race Branch" }] });
    const fixture = await createChargedPatient(["800.00"], raceBranchId);
    const credit = await service.receivePrepayment(raceContext, { patientId: fixture.patientId, branchId: raceBranchId, amount: "1000.00", method: "CARD", idempotencyKey: `race-credit-${fixture.patientId}` });
    const attempts = await Promise.allSettled([
      service.applyPrepayment(raceContext, { patientId: fixture.patientId, branchId: raceBranchId, amount: "800.00", sources: [{ creditId: credit.id, amount: "800.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "800.00" }], idempotencyKey: `race-application-${fixture.patientId}` }),
      service.refundUnusedPrepayment(raceContext, { patientId: fixture.patientId, branchId: raceBranchId, creditId: credit.id, amount: "500.00", method: "CARD", reason: "Synthetic concurrent unused-credit refund", idempotencyKey: `race-refund-${fixture.patientId}` }),
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((result) => result.status === "rejected")).toHaveLength(1);
    const [balance] = await new KnexFinanceRepository(db).creditBalances(clinicId, fixture.patientId);
    expect(Number(balance.appliedAmount) + Number(balance.refundedAmount)).toBeLessThanOrEqual(1000);
  });

  it("keeps a rejected financial request at zero financial effect", async () => {
    const fixture = await createChargedPatient(["300.00"]);
    const receptionContext = context({ user: { id: receptionId, username: "reception", email: "reception@example.invalid", name: "Reception Fixture", initials: "R", status: "ACTIVE" }, roles: ["RECEPTION"], permissions: ["finance_requests.create", "finance_requests.view", "finance_requests.execute"] });
    const request = await service.createFinanceRequest(receptionContext, { type: "DISCOUNT", patientId: fixture.patientId, branchId, chargeId: fixture.charges[0].id, amount: "50.00", reason: "Synthetic rejected request", idempotencyKey: `rejected-request-${fixture.patientId}` });
    await service.rejectFinanceRequest(context({ permissions: ["finance_requests.review"] }), request.id, { reason: "Synthetic rejection" });
    expect(await db("financial_adjustments").where({ charge_id: fixture.charges[0].id }).first()).toBeUndefined();
    expect((await service.patientAccount(context(), fixture.patientId)).summary.remaining).toBe("300.00");
  });

  it("keeps financial request approval separate from idempotent execution", async () => {
    const fixture = await createChargedPatient(["400.00"]);
    const receptionContext = context({ user: { id: receptionId, username: "reception", email: "reception@example.invalid", name: "Reception Fixture", initials: "R", status: "ACTIVE" }, roles: ["RECEPTION"], permissions: ["finance_requests.create", "finance_requests.view", "finance_requests.execute"] });
    const request = await service.createFinanceRequest(receptionContext, { type: "DISCOUNT", patientId: fixture.patientId, branchId, chargeId: fixture.charges[0].id, amount: "100.00", reason: "Synthetic approval request", idempotencyKey: `approval-request-${fixture.patientId}` });
    expect(request.status).toBe("PENDING");
    expect(await db("financial_adjustments").where({ charge_id: fixture.charges[0].id }).first()).toBeUndefined();
    await expect(service.approveFinanceRequest(context({ user: receptionContext.user, roles: ["OWNER"], permissions: ["finance_requests.review"] }), request.id, {})).rejects.toMatchObject({ code: "FINANCE_REQUEST_SELF_APPROVAL_FORBIDDEN" });
    const approved = await service.approveFinanceRequest(context({ permissions: ["finance_requests.review"] }), request.id, { reviewerNote: "Synthetic owner approval" });
    expect(approved.status).toBe("APPROVED");
    expect(await db("financial_adjustments").where({ charge_id: fixture.charges[0].id }).first()).toBeUndefined();
    const executed = await service.executeFinanceRequest(receptionContext, request.id, { version: approved.request_version });
    expect(executed.status).toBe("EXECUTED");
    expect((await service.executeFinanceRequest(receptionContext, request.id, { version: approved.request_version })).resulting_entity_id).toBe(executed.resulting_entity_id);
    expect(await db("financial_adjustments").where({ charge_id: fixture.charges[0].id }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect((await service.patientAccount(context(), fixture.patientId)).summary.remaining).toBe("300.00");
  });

  it("rejects a Finance Request execution key pre-used by a different financial command", async () => {
    const fixture = await createChargedPatient(["400.00", "400.00"]);
    const receptionContext = context({
      user: { id: receptionId, username: "reception", email: "reception@example.invalid", name: "Reception Fixture", initials: "R", status: "ACTIVE" },
      roles: ["RECEPTION"],
      permissions: ["finance_requests.create", "finance_requests.view", "finance_requests.execute"],
    });
    const request = await service.createFinanceRequest(receptionContext, {
      type: "DISCOUNT",
      patientId: fixture.patientId,
      branchId,
      chargeId: fixture.charges[0].id,
      amount: "25.00",
      reason: "Synthetic approved request target",
      idempotencyKey: `execution-collision-request-${fixture.patientId}`,
    });
    const approved = await service.approveFinanceRequest(
      context({ permissions: ["finance_requests.review"] }),
      request.id,
      {},
    );
    const executionKey = `finance-request:${request.id}:v${approved.request_version}`;
    await service.createAdjustment(context(), {
      patientId: fixture.patientId,
      chargeId: fixture.charges[1].id,
      type: "DISCOUNT",
      amount: "10.00",
      reason: "Synthetic colliding direct command",
      idempotencyKey: executionKey,
    });

    await expect(
      service.executeFinanceRequest(receptionContext, request.id, {
        version: approved.request_version,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    expect(
      await db("finance_approval_requests")
        .where({ clinic_id: clinicId, id: request.id })
        .first(),
    ).toMatchObject({ status: "APPROVED", resulting_entity_id: null });
    expect(
      await db("financial_adjustments")
        .where({ clinic_id: clinicId, charge_id: fixture.charges[0].id })
        .count({ count: "*" })
        .first(),
    ).toMatchObject({ count: "0" });
  });

  it("serializes a Finance Request execution racing a direct changed-target command", async () => {
    const fixture = await createChargedPatient(["400.00", "400.00"]);
    const receptionContext = context({
      user: { id: receptionId, username: "reception", email: "reception@example.invalid", name: "Reception Fixture", initials: "R", status: "ACTIVE" },
      roles: ["RECEPTION"],
      permissions: ["finance_requests.create", "finance_requests.view", "finance_requests.execute"],
    });
    const request = await service.createFinanceRequest(receptionContext, {
      type: "DISCOUNT",
      patientId: fixture.patientId,
      branchId,
      chargeId: fixture.charges[0].id,
      amount: "25.00",
      reason: "Synthetic concurrent approved target",
      idempotencyKey: `execution-race-request-${fixture.patientId}`,
    });
    const approved = await service.approveFinanceRequest(
      context({ permissions: ["finance_requests.review"] }),
      request.id,
      {},
    );
    const executionKey = `finance-request:${request.id}:v${approved.request_version}`;
    const raced = await Promise.allSettled([
      service.executeFinanceRequest(receptionContext, request.id, {
        version: approved.request_version,
      }),
      service.createAdjustment(context(), {
        patientId: fixture.patientId,
        chargeId: fixture.charges[1].id,
        type: "DISCOUNT",
        amount: "10.00",
        reason: "Synthetic concurrent direct target",
        idempotencyKey: executionKey,
      }),
    ]);

    expect(raced.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(raced.filter((result) => result.status === "rejected")).toHaveLength(1);
    const storedRequest = await db("finance_approval_requests")
      .where({ clinic_id: clinicId, id: request.id })
      .first();
    const [storedAdjustment] = await db("financial_adjustments")
      .where({ clinic_id: clinicId, idempotency_key: executionKey });
    expect(storedAdjustment).toBeDefined();
    expect(
      storedRequest.status === "EXECUTED"
        ? storedAdjustment.charge_id
        : storedRequest.status,
    ).toBe(
      storedRequest.status === "EXECUTED"
        ? fixture.charges[0].id
        : "APPROVED",
    );
    expect(
      await db("financial_adjustments")
        .where({ clinic_id: clinicId, idempotency_key: executionKey })
        .count({ count: "*" })
        .first(),
    ).toMatchObject({ count: "1" });
  });

  it("scopes patient-credit and request-execution permissions to Owner and Reception", async () => {
    const rows = await db("role_permissions as mapping")
      .select("role.code as role", "permission.code as permission")
      .join("roles as role", "role.id", "mapping.role_id")
      .join("permissions as permission", "permission.id", "mapping.permission_id")
      .where("role.clinic_id", clinicId)
      .whereIn("permission.code", ["patient_credits.create", "patient_credits.apply", "finance_requests.execute"]);
    expect(rows.filter((row) => row.role === "OWNER").map((row) => row.permission).sort()).toEqual(["finance_requests.execute", "patient_credits.apply", "patient_credits.create"]);
    expect(rows.filter((row) => row.role === "RECEPTION").map((row) => row.permission).sort()).toEqual(["finance_requests.execute", "patient_credits.apply", "patient_credits.create"]);
    expect(rows.filter((row) => ["DOCTOR", "CALL_CENTER"].includes(row.role))).toEqual([]);
  });

  it("searches immutable transaction references with exact-match priority and tenant scope", async () => {
    const payment = await db("payments").where({ clinic_id: clinicId, idempotency_key: "finance-cash-payment-fixture" }).first();
    const exact = await service.searchTransactions(context({ permissions: ["payments.view"] }), { search: payment.reference_number, page: 1, limit: 20 });
    expect(exact.items[0]).toMatchObject({ id: payment.id, type: "PAYMENT", reference: payment.reference_number, patientId });
    expect(exact.pagination.total).toBeGreaterThanOrEqual(1);

    const partial = await service.searchTransactions(context({ permissions: ["payments.view"] }), { search: "PAY-", page: 1, limit: 2 });
    expect(partial.items.length).toBeLessThanOrEqual(2);
    expect(partial.items.every((row: any) => row.reference.includes("PAY-"))).toBe(true);
    await expect(service.searchTransactions(context({ clinic: { id: randomUUID(), name: "Other" }, permissions: ["payments.view"] }), { search: payment.reference_number })).resolves.toMatchObject({ items: [], pagination: { total: 0 } });
  });

  it("enforces permissions and tenant scope", async () => {
    await expect(service.patientAccount(context({ permissions: [] }), patientId)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.patientAccount(context({ clinic: { id: randomUUID(), name: "Other" } }), patientId)).rejects.toMatchObject({ code: "PATIENT_NOT_FOUND" });
  });

  it("denies the Patient Account after effective branch authorization is revoked", async () => {
    const branchBId = randomUUID();
    await db("branches").insert({ id: branchBId, clinic_id: clinicId, name: "Synthetic Finance Branch B", code: `FIN_B_${branchBId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["321.00"], branchBId);
    await db("patient_registration_origins").insert({
      clinic_id: clinicId,
      patient_id: fixture.patientId,
      branch_id: branchBId,
      registered_by: ownerId,
      idempotency_key: `finance-branch-origin-${fixture.patientId}`,
    });
    const patient = await db("patients").where({ clinic_id: clinicId, id: fixture.patientId }).first();

    let activeContext = context({ branches: [{ id: branchBId, name: "Synthetic Finance Branch B" }] });
    const app = express();
    app.use(express.json());
    app.use("/api/finance", createFinanceRouter({ authenticateRequest: async () => ({ context: activeContext, sessionId: randomUUID() }) }, service));
    app.use(errorMiddleware);

    await request(app)
      .get(`/api/finance/patient-accounts/${fixture.patientId}`)
      .set("Authorization", "Bearer synthetic-finance-token")
      .expect(200)
      .expect((response) => expect(response.body.data).toMatchObject({ patient: { id: fixture.patientId, fullName: patient.full_name }, summary: { charges: "321.00" } }));

    activeContext = context({ branches: [{ id: branchId, name: "Synthetic Finance Branch" }] });
    const revokedOwner = await request(app)
      .get(`/api/finance/patient-accounts/${fixture.patientId}`)
      .set("Authorization", "Bearer synthetic-finance-token")
      .expect(404);
    expect(revokedOwner.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });
    expect(JSON.stringify(revokedOwner.body)).not.toContain(patient.full_name);
    expect(JSON.stringify(revokedOwner.body)).not.toContain("321.00");

    await request(app)
      .get(`/api/finance/patient-accounts/${fixture.patientId}/events`)
      .set("Authorization", "Bearer synthetic-finance-token")
      .expect(404)
      .expect((response) => expect(response.body.error.code).toBe("PATIENT_NOT_FOUND"));

    activeContext = context({
      user: { ...activeContext.user, id: receptionId },
      branches: [{ id: branchId, name: "Synthetic Finance Branch" }],
      roles: ["RECEPTION"],
    });
    await request(app)
      .get(`/api/finance/patient-accounts/${fixture.patientId}`)
      .set("Authorization", "Bearer synthetic-finance-token")
      .expect(404)
      .expect((response) => expect(response.body.error.code).toBe("PATIENT_NOT_FOUND"));

    activeContext = context({ branches: [{ id: branchBId, name: "Synthetic Finance Branch B" }] });
    await request(app)
      .get(`/api/finance/patient-accounts/${fixture.patientId}`)
      .set("Authorization", "Bearer synthetic-finance-token")
      .expect(200);
  });

  it("rejects cross-branch patient finance mutations before any financial write", async () => {
    const branchBId = randomUUID();
    await db("branches").insert({ id: branchBId, clinic_id: clinicId, name: "Synthetic Mutation Branch B", code: `FIN_MUT_B_${branchBId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["400.00"], branchBId);
    await db("patient_registration_origins").insert({
      clinic_id: clinicId,
      patient_id: fixture.patientId,
      branch_id: branchBId,
      registered_by: ownerId,
      idempotency_key: `finance-mutation-origin-${fixture.patientId}`,
    });

    const activeContext = context({ branches: [{ id: branchId, name: "Synthetic Finance Branch" }] });
    const app = express();
    app.use(express.json());
    app.use("/api/finance", createFinanceRouter({ authenticateRequest: async () => ({ context: activeContext, sessionId: randomUUID() }) }, service));
    app.use(errorMiddleware);
    const before = {
      payments: Number((await db("payments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      credits: Number((await db("patient_credits").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      adjustments: Number((await db("financial_adjustments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      requests: Number((await db("finance_approval_requests").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
    };

    const responses = [];
    responses.push(await request(app).post("/api/finance/payments").set("Authorization", "Bearer synthetic-finance-token").send({ patientId: fixture.patientId, branchId, amount: "1.00", method: "CARD", idempotencyKey: `cross-branch-payment-${fixture.patientId}` }));
    responses.push(await request(app).post("/api/finance/prepayments").set("Authorization", "Bearer synthetic-finance-token").send({ patientId: fixture.patientId, branchId, amount: "1.00", method: "CARD", idempotencyKey: `cross-branch-credit-${fixture.patientId}` }));
    responses.push(await request(app).post("/api/finance/adjustments").set("Authorization", "Bearer synthetic-finance-token").send({ patientId: fixture.patientId, chargeId: fixture.charges[0].id, type: "DISCOUNT", amount: "1.00", reason: "Synthetic cross-branch rejection", idempotencyKey: `cross-branch-adjustment-${fixture.patientId}` }));
    responses.push(await request(app).post("/api/finance/requests").set("Authorization", "Bearer synthetic-finance-token").send({ type: "DISCOUNT", patientId: fixture.patientId, branchId, chargeId: fixture.charges[0].id, amount: "1.00", reason: "Synthetic cross-branch rejection", idempotencyKey: `cross-branch-request-${fixture.patientId}` }));

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404]);
    expect(responses.every((response) => response.body.error?.code === "PATIENT_NOT_FOUND")).toBe(true);
    expect({
      payments: Number((await db("payments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      credits: Number((await db("patient_credits").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      adjustments: Number((await db("financial_adjustments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      requests: Number((await db("finance_approval_requests").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
    }).toEqual(before);
  });

  it("never replays a patient finance idempotency key for a different authorized target", async () => {
    const branchBId = randomUUID();
    await db("branches").insert({ id: branchBId, clinic_id: clinicId, name: "Synthetic Replay Branch B", code: `FIN_REPLAY_${branchBId.slice(0, 8)}`, is_active: true });
    const patientA = await createChargedPatient(["500.00", "300.00"], branchId);
    const patientB = await createChargedPatient(["500.00"], branchBId);
    const contextA = context({ branches: [{ id: branchId, name: "Synthetic Finance Branch" }] });
    const contextB = context({ branches: [{ id: branchBId, name: "Synthetic Replay Branch B" }] });

    const paymentKey = `replay-payment-${patientB.patientId}`;
    await service.postPayment(contextB, { patientId: patientB.patientId, branchId: branchBId, amount: "10.00", method: "CARD", idempotencyKey: paymentKey });
    await expect(service.postPayment(contextA, { patientId: patientA.patientId, branchId, amount: "10.00", method: "CARD", idempotencyKey: paymentKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const creditKey = `replay-credit-${patientB.patientId}`;
    await service.receivePrepayment(contextB, { patientId: patientB.patientId, branchId: branchBId, amount: "20.00", method: "CARD", idempotencyKey: creditKey });
    await expect(service.receivePrepayment(contextA, { patientId: patientA.patientId, branchId, amount: "20.00", method: "CARD", idempotencyKey: creditKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const adjustmentKey = `replay-adjustment-${patientB.patientId}`;
    await service.createAdjustment(contextB, { patientId: patientB.patientId, chargeId: patientB.charges[0].id, type: "DISCOUNT", amount: "1.00", reason: "Synthetic replay binding", idempotencyKey: adjustmentKey });
    await expect(service.createAdjustment(contextA, { patientId: patientA.patientId, chargeId: patientA.charges[0].id, type: "DISCOUNT", amount: "1.00", reason: "Synthetic replay binding", idempotencyKey: adjustmentKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const requestKey = `replay-request-${patientB.patientId}`;
    await service.createFinanceRequest(contextB, { type: "DISCOUNT", patientId: patientB.patientId, branchId: branchBId, chargeId: patientB.charges[0].id, amount: "1.00", reason: "Synthetic replay binding", idempotencyKey: requestKey });
    await expect(service.createFinanceRequest(contextA, { type: "DISCOUNT", patientId: patientA.patientId, branchId, chargeId: patientA.charges[0].id, amount: "1.00", reason: "Synthetic replay binding", idempotencyKey: requestKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const samePatientRequestKey = `replay-request-target-${patientA.patientId}`;
    await service.createFinanceRequest(contextA, { type: "DISCOUNT", patientId: patientA.patientId, branchId, chargeId: patientA.charges[0].id, amount: "1.00", reason: "Synthetic first target", idempotencyKey: samePatientRequestKey });
    await expect(service.createFinanceRequest(contextA, { type: "DISCOUNT", patientId: patientA.patientId, branchId, chargeId: patientA.charges[1].id, amount: "1.00", reason: "Synthetic changed target", idempotencyKey: samePatientRequestKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
  });

  it("rejects a payment idempotency replay that changes the target charge", async () => {
    const replayBranchId = randomUUID();
    await db("branches").insert({ id: replayBranchId, clinic_id: clinicId, name: "Synthetic Payment Replay Branch", code: `FIN_PAY_REPLAY_${replayBranchId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["500.00", "500.00"], replayBranchId);
    const replayContext = context({ branches: [{ id: replayBranchId, name: "Synthetic Payment Replay Branch" }] });
    const key = `payment-target-replay-${fixture.patientId}`;

    const original = await service.postPayment(replayContext, {
      patientId: fixture.patientId,
      branchId: replayBranchId,
      amount: "100.00",
      method: "CARD",
      allocations: [{ chargeId: fixture.charges[0].id, amount: "100.00" }],
      idempotencyKey: key,
    });

    await expect(service.postPayment(replayContext, {
      patientId: fixture.patientId,
      branchId: replayBranchId,
      amount: "100.00",
      method: "CARD",
      allocations: [{ chargeId: fixture.charges[1].id, amount: "100.00" }],
      idempotencyKey: key,
    })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    expect(await db("payments").where({ clinic_id: clinicId, idempotency_key: key }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("payment_allocations").where({ payment_id: original.id }).select("charge_id", "amount")).toEqual([
      expect.objectContaining({ charge_id: fixture.charges[0].id, amount: "100.00" }),
    ]);

    const app = express();
    app.use(express.json());
    app.use(
      "/api/finance",
      createFinanceRouter(
        {
          authenticateRequest: async () => ({
            context: replayContext,
            sessionId: randomUUID(),
          }),
        },
        service,
      ),
    );
    app.use(errorMiddleware);
    const httpKey = `payment-target-http-${fixture.patientId}`;
    await request(app)
      .post("/api/finance/payments")
      .set("Authorization", "Bearer synthetic-finance-token")
      .send({
        patientId: fixture.patientId,
        branchId: replayBranchId,
        amount: "50.00",
        method: "CARD",
        allocations: [{ chargeId: fixture.charges[0].id, amount: "50.00" }],
        idempotencyKey: httpKey,
      })
      .expect(201);
    const changedTarget = await request(app)
      .post("/api/finance/payments")
      .set("Authorization", "Bearer synthetic-finance-token")
      .send({
        patientId: fixture.patientId,
        branchId: replayBranchId,
        amount: "50.00",
        method: "CARD",
        allocations: [{ chargeId: fixture.charges[1].id, amount: "50.00" }],
        idempotencyKey: httpKey,
      })
      .expect(409);
    expect(changedTarget.body.error).toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSE",
    });
  });

  it("binds payment idempotency to the complete canonical command", async () => {
    const replayBranchId = randomUUID();
    await db("branches").insert({ id: replayBranchId, clinic_id: clinicId, name: "Synthetic Canonical Payment Branch", code: `FIN_CANON_${replayBranchId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["500.00", "500.00"], replayBranchId);
    const replayContext = context({ branches: [{ id: replayBranchId, name: "Synthetic Canonical Payment Branch" }] });
    const key = `canonical-payment-${fixture.patientId}`;
    const original = await service.postPayment(replayContext, { patientId: fixture.patientId, branchId: replayBranchId, amount: "100.00", method: "CARD", externalReference: "SYNTHETIC-CANONICAL", allocations: [{ chargeId: fixture.charges[0].id, amount: "40.00" }, { chargeId: fixture.charges[1].id, amount: "60.00" }], idempotencyKey: key });
    expect((await service.postPayment(replayContext, { patientId: fixture.patientId, branchId: replayBranchId, amount: "100", method: "CARD", externalReference: "SYNTHETIC-CANONICAL", allocations: [{ chargeId: fixture.charges[1].id, amount: "60.0" }, { chargeId: fixture.charges[0].id, amount: "40" }], idempotencyKey: key })).id).toBe(original.id);
    for (const changed of [
      { amount: "101.00" },
      { method: "INSTAPAY" },
      { externalReference: "SYNTHETIC-CHANGED" },
      { allocations: [{ chargeId: fixture.charges[0].id, amount: "50.00" }, { chargeId: fixture.charges[1].id, amount: "50.00" }] },
    ]) {
      await expect(service.postPayment(replayContext, { patientId: fixture.patientId, branchId: replayBranchId, amount: "100.00", method: "CARD", externalReference: "SYNTHETIC-CANONICAL", allocations: [{ chargeId: fixture.charges[0].id, amount: "40.00" }, { chargeId: fixture.charges[1].id, amount: "60.00" }], idempotencyKey: key, ...changed })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    }

    const autoFixture = await createChargedPatient(["500.00"], replayBranchId);
    const autoKey = `canonical-auto-${autoFixture.patientId}`;
    await service.postPayment(replayContext, { patientId: autoFixture.patientId, branchId: replayBranchId, amount: "50.00", method: "CARD", idempotencyKey: autoKey });
    await expect(service.postPayment(replayContext, { patientId: autoFixture.patientId, branchId: replayBranchId, amount: "50.00", method: "CARD", allocations: [{ chargeId: autoFixture.charges[0].id, amount: "50.00" }], idempotencyKey: autoKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const concurrent = await createChargedPatient(["500.00", "500.00"], replayBranchId);
    const concurrentKey = `canonical-concurrent-${concurrent.patientId}`;
    const identical = await Promise.all([
      service.postPayment(replayContext, { patientId: concurrent.patientId, branchId: replayBranchId, amount: "50.00", method: "CARD", allocations: [{ chargeId: concurrent.charges[0].id, amount: "50.00" }], idempotencyKey: concurrentKey }),
      service.postPayment(replayContext, { patientId: concurrent.patientId, branchId: replayBranchId, amount: "50", method: "CARD", allocations: [{ chargeId: concurrent.charges[0].id, amount: "50.0" }], idempotencyKey: concurrentKey }),
    ]);
    expect(new Set(identical.map((payment) => payment.id)).size).toBe(1);
    expect(await db("payments").where({ clinic_id: clinicId, idempotency_key: concurrentKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });

    const changedConcurrent = await createChargedPatient(["500.00", "500.00"], replayBranchId);
    const changedConcurrentKey = `canonical-race-${changedConcurrent.patientId}`;
    const raced = await Promise.allSettled([
      service.postPayment(replayContext, { patientId: changedConcurrent.patientId, branchId: replayBranchId, amount: "50.00", method: "CARD", allocations: [{ chargeId: changedConcurrent.charges[0].id, amount: "50.00" }], idempotencyKey: changedConcurrentKey }),
      service.postPayment(replayContext, { patientId: changedConcurrent.patientId, branchId: replayBranchId, amount: "50.00", method: "CARD", allocations: [{ chargeId: changedConcurrent.charges[1].id, amount: "50.00" }], idempotencyKey: changedConcurrentKey }),
    ]);
    expect(raced.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(raced.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((raced.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    expect(await db("payments").where({ clinic_id: clinicId, idempotency_key: changedConcurrentKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });

    const failingKey = `canonical-rollback-${fixture.patientId}`;
    await expect(service.postPayment(replayContext, { patientId: fixture.patientId, branchId: replayBranchId, amount: "9999.00", method: "CARD", idempotencyKey: failingKey })).rejects.toMatchObject({ code: "PAYMENT_EXCEEDS_AMOUNT_DUE" });
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "PAYMENT", idempotency_key: failingKey }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
  });

  it("verifies an uncertain payment outcome without creating or changing finance records", async () => {
    const verificationBranchId = randomUUID();
    await db("branches").insert({ id: verificationBranchId, clinic_id: clinicId, name: "Synthetic Payment Verification Branch", code: `FIN_VERIFY_${verificationBranchId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["500.00"], verificationBranchId);
    const verificationContext = context({ branches: [{ id: verificationBranchId, name: "Synthetic Payment Verification Branch" }] });
    const command = {
      patientId: fixture.patientId,
      branchId: verificationBranchId,
      amount: "125.00",
      method: "CARD",
      externalReference: "VERIFY-001",
      allocations: [{ chargeId: fixture.charges[0].id, amount: "125.00" }],
      idempotencyKey: `verify-payment-${fixture.patientId}`,
    };
    const before = {
      payments: Number((await db("payments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ clinic_id: clinicId }).count({ count: "*" }).first())!.count),
      audits: Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())!.count),
    };

    await expect(service.verifyCommandOutcome(verificationContext, { operationType: "PAYMENT", command })).resolves.toMatchObject({ status: "UNKNOWN", operationType: "PAYMENT" });
    expect({
      payments: Number((await db("payments").where({ clinic_id: clinicId, patient_id: fixture.patientId }).count({ count: "*" }).first())!.count),
      commands: Number((await db("finance_idempotency_commands").where({ clinic_id: clinicId }).count({ count: "*" }).first())!.count),
      audits: Number((await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first())!.count),
    }).toEqual(before);

    const payment = await service.postPayment(verificationContext, command);
    await expect(service.verifyCommandOutcome(verificationContext, { operationType: "PAYMENT", command: { ...command, amount: "125", allocations: [{ chargeId: fixture.charges[0].id, amount: "125.0" }] } })).resolves.toMatchObject({
      status: "RECORDED",
      operationType: "PAYMENT",
      result: { id: payment.id, referenceNumber: payment.reference_number, amount: "125.00" },
      account: { summary: { remaining: "375.00" } },
    });
    await service.postPayment(verificationContext, { patientId: fixture.patientId, branchId: verificationBranchId, amount: "25.00", method: "CARD", allocations: [{ chargeId: fixture.charges[0].id, amount: "25.00" }], idempotencyKey: `verify-concurrent-payment-${fixture.patientId}` });
    await expect(service.verifyCommandOutcome(verificationContext, { operationType: "PAYMENT", command })).resolves.toMatchObject({ status: "RECORDED", account: { summary: { remaining: "350.00" } } });
    await expect(service.verifyCommandOutcome(verificationContext, { operationType: "PAYMENT", command: { ...command, amount: "126.00", allocations: [{ chargeId: fixture.charges[0].id, amount: "126.00" }] } })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    await expect(service.verifyCommandOutcome(context({ branches: [{ id: branchId, name: "Synthetic Finance Branch" }] }), { operationType: "PAYMENT", command })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.verifyCommandOutcome(context({ branches: [{ id: verificationBranchId, name: "Synthetic Payment Verification Branch" }], permissions: ["patient_accounts.view"] }), { operationType: "PAYMENT", command })).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });

    const app = express();
    app.use(express.json());
    app.use("/api/finance", createFinanceRouter({ authenticateRequest: async () => ({ context: verificationContext, sessionId: randomUUID() }) }, service));
    app.use(errorMiddleware);
    await request(app)
      .post("/api/finance/commands/verify")
      .set("Authorization", "Bearer synthetic-finance-token")
      .send({ operationType: "PAYMENT", command })
      .expect(200)
      .expect((response) => expect(response.body.data).toMatchObject({ status: "RECORDED", result: { id: payment.id }, account: { summary: { remaining: "350.00" } } }));
  });

  it("verifies prepayment and credit-application outcomes using their exact authorized intent", async () => {
    const verificationBranchId = randomUUID();
    await db("branches").insert({ id: verificationBranchId, clinic_id: clinicId, name: "Synthetic Credit Verification Branch", code: `FIN_CR_VERIFY_${verificationBranchId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["500.00"], verificationBranchId);
    const verificationContext = context({ branches: [{ id: verificationBranchId, name: "Synthetic Credit Verification Branch" }] });
    const prepaymentCommand = { patientId: fixture.patientId, branchId: verificationBranchId, amount: "200.00", method: "CARD", externalReference: "PRE-VERIFY", administrativeNote: "Synthetic verification", idempotencyKey: `verify-prepayment-${fixture.patientId}` };
    const credit = await service.receivePrepayment(verificationContext, prepaymentCommand);
    await expect(service.verifyCommandOutcome(verificationContext, { operationType: "PREPAYMENT", command: { ...prepaymentCommand, amount: "200" } })).resolves.toMatchObject({ status: "RECORDED", result: { id: credit.id, amount: "200.00" }, account: { summary: { credit: "200.00" } } });
    await expect(service.verifyCommandOutcome(verificationContext, { operationType: "PREPAYMENT", command: { ...prepaymentCommand, administrativeNote: "Changed note" } })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const applicationCommand = { patientId: fixture.patientId, branchId: verificationBranchId, amount: "125.00", sources: [{ creditId: credit.id, amount: "125.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "125.00" }], idempotencyKey: `verify-credit-application-${fixture.patientId}` };
    const application = await service.applyPrepayment(verificationContext, applicationCommand);
    await expect(service.verifyCommandOutcome(verificationContext, { operationType: "CREDIT_APPLICATION", command: { ...applicationCommand, amount: "125", sources: [{ creditId: credit.id, amount: "125.0" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "125.0" }] } })).resolves.toMatchObject({ status: "RECORDED", result: { id: application.id, amount: "125.00" }, account: { summary: { remaining: "375.00", credit: "75.00" } } });
    await expect(service.verifyCommandOutcome(context({ branches: [{ id: verificationBranchId, name: "Synthetic Credit Verification Branch" }], permissions: ["patient_accounts.view", "patient_credits.create"] }), { operationType: "CREDIT_APPLICATION", command: applicationCommand })).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
  });

  it("fails closed for a legacy financial result without canonical request identity", async () => {
    const legacyBranchId = randomUUID();
    await db("branches").insert({ id: legacyBranchId, clinic_id: clinicId, name: "Synthetic Legacy Identity Branch", code: `FIN_LEGACY_ID_${legacyBranchId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["500.00"], legacyBranchId);
    const legacyContext = context({ branches: [{ id: legacyBranchId, name: "Synthetic Legacy Identity Branch" }] });
    const paymentId = randomUUID();
    const key = `legacy-no-command-${fixture.patientId}`;
    await db.transaction(async (trx) => {
      await trx("payments").insert({ id: paymentId, clinic_id: clinicId, branch_id: legacyBranchId, patient_id: fixture.patientId, amount: "100.00", method: "CARD", reference_number: `PAY-LEGACY-${paymentId.slice(0, 8)}`, idempotency_key: key, status: "POSTED", created_by: ownerId, occurred_at: now });
      await trx("payment_allocations").insert({ clinic_id: clinicId, patient_id: fixture.patientId, payment_id: paymentId, charge_id: fixture.charges[0].id, amount: "100.00" });
    });

    await expect(service.postPayment(legacyContext, { patientId: fixture.patientId, branchId: legacyBranchId, amount: "100.00", method: "CARD", allocations: [{ chargeId: fixture.charges[0].id, amount: "100.00" }], idempotencyKey: key })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "PAYMENT", idempotency_key: key }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
    expect(await db("payments").where({ clinic_id: clinicId, idempotency_key: key }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
  });

  it("binds prepayment and credit-application retries to normalized financial intent", async () => {
    const creditBranchId = randomUUID();
    await db("branches").insert({ id: creditBranchId, clinic_id: clinicId, name: "Synthetic Credit Intent Branch", code: `FIN_CREDIT_${creditBranchId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["500.00", "500.00"], creditBranchId);
    const creditContext = context({ branches: [{ id: creditBranchId, name: "Synthetic Credit Intent Branch" }] });
    const prepaymentKey = `canonical-prepayment-${fixture.patientId}`;
    const firstCredit = await service.receivePrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "500.00", method: "CARD", externalReference: "SYNTHETIC-CREDIT", note: "Synthetic intent", idempotencyKey: prepaymentKey });
    expect((await service.receivePrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "500", method: "CARD", externalReference: "SYNTHETIC-CREDIT", administrativeNote: "Synthetic intent", idempotencyKey: prepaymentKey })).id).toBe(firstCredit.id);
    for (const changed of [{ amount: "499.00" }, { method: "INSTAPAY" }, { externalReference: "CHANGED" }, { note: "Changed intent" }]) {
      await expect(service.receivePrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "500.00", method: "CARD", externalReference: "SYNTHETIC-CREDIT", note: "Synthetic intent", idempotencyKey: prepaymentKey, ...changed })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    }
    const secondCredit = await service.receivePrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "300.00", method: "CARD", idempotencyKey: `canonical-prepayment-second-${fixture.patientId}` });
    const applicationKey = `canonical-credit-application-${fixture.patientId}`;
    const application = await service.applyPrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "200.00", sources: [{ creditId: firstCredit.id, amount: "120.00" }, { creditId: secondCredit.id, amount: "80.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "110.00" }, { chargeId: fixture.charges[1].id, amount: "90.00" }], idempotencyKey: applicationKey });
    expect((await service.applyPrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "200", sources: [{ creditId: secondCredit.id, amount: "80" }, { creditId: firstCredit.id, amount: "120.0" }], allocations: [{ chargeId: fixture.charges[1].id, amount: "90" }, { chargeId: fixture.charges[0].id, amount: "110.0" }], idempotencyKey: applicationKey })).id).toBe(application.id);
    await expect(service.applyPrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "200.00", sources: [{ creditId: firstCredit.id, amount: "200.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "110.00" }, { chargeId: fixture.charges[1].id, amount: "90.00" }], idempotencyKey: applicationKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    await expect(service.applyPrepayment(creditContext, { patientId: fixture.patientId, branchId: creditBranchId, amount: "200.00", sources: [{ creditId: firstCredit.id, amount: "120.00" }, { creditId: secondCredit.id, amount: "80.00" }], allocations: [{ chargeId: fixture.charges[0].id, amount: "200.00" }], idempotencyKey: applicationKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    expect(await db("patient_credit_applications").where({ clinic_id: clinicId, idempotency_key: applicationKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
  });

  it("binds adjustments, refunds, corrections, reversals, and approval requests to full intent", async () => {
    const intentBranchId = randomUUID();
    await db("branches").insert({ id: intentBranchId, clinic_id: clinicId, name: "Synthetic Financial Intent Branch", code: `FIN_INTENT_${intentBranchId.slice(0, 8)}`, is_active: true });
    const fixture = await createChargedPatient(["500.00", "500.00"], intentBranchId);
    const intentContext = context({ branches: [{ id: intentBranchId, name: "Synthetic Financial Intent Branch" }] });

    const adjustmentKey = `canonical-adjustment-${fixture.patientId}`;
    const adjustment = await service.createAdjustment(intentContext, { patientId: fixture.patientId, chargeId: fixture.charges[0].id, type: "DISCOUNT", amount: "50.00", reason: "Synthetic approved reason", idempotencyKey: adjustmentKey });
    expect((await service.createAdjustment(intentContext, { patientId: fixture.patientId, chargeId: fixture.charges[0].id, type: "DISCOUNT", amount: "50", reason: "Synthetic approved reason", idempotencyKey: adjustmentKey })).id).toBe(adjustment.id);
    for (const changed of [{ amount: "40.00" }, { type: "WRITE_OFF" }, { reason: "Changed approved reason" }, { chargeId: fixture.charges[1].id }]) {
      await expect(service.createAdjustment(intentContext, { patientId: fixture.patientId, chargeId: fixture.charges[0].id, type: "DISCOUNT", amount: "50.00", reason: "Synthetic approved reason", idempotencyKey: adjustmentKey, ...changed })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    }

    const payment = await service.postPayment(intentContext, { patientId: fixture.patientId, branchId: intentBranchId, amount: "200.00", method: "CARD", externalReference: "SYNTHETIC-REFUND-SOURCE", allocations: [{ chargeId: fixture.charges[0].id, amount: "100.00" }, { chargeId: fixture.charges[1].id, amount: "100.00" }], idempotencyKey: `canonical-refund-source-${fixture.patientId}` });
    const paymentAllocations = await db("payment_allocations").where({ payment_id: payment.id }).orderBy("charge_id");
    const refundKey = `canonical-refund-${fixture.patientId}`;
    const refund = await service.createRefund(intentContext, { paymentId: payment.id, amount: "50.00", method: "CARD", reason: "Synthetic refund reason", allocations: [{ paymentAllocationId: paymentAllocations[0].id, amount: "20.00" }, { paymentAllocationId: paymentAllocations[1].id, amount: "30.00" }], idempotencyKey: refundKey });
    expect((await service.createRefund(intentContext, { paymentId: payment.id, amount: "50", method: "CARD", reason: "Synthetic refund reason", allocations: [{ paymentAllocationId: paymentAllocations[1].id, amount: "30" }, { paymentAllocationId: paymentAllocations[0].id, amount: "20.0" }], idempotencyKey: refundKey })).id).toBe(refund.id);
    for (const changed of [{ amount: "40.00" }, { method: "INSTAPAY" }, { reason: "Changed refund reason" }, { allocations: [{ paymentAllocationId: paymentAllocations[0].id, amount: "50.00" }] }]) {
      await expect(service.createRefund(intentContext, { paymentId: payment.id, amount: "50.00", method: "CARD", reason: "Synthetic refund reason", allocations: [{ paymentAllocationId: paymentAllocations[0].id, amount: "20.00" }, { paymentAllocationId: paymentAllocations[1].id, amount: "30.00" }], idempotencyKey: refundKey, ...changed })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    }

    const credit = await service.receivePrepayment(intentContext, { patientId: fixture.patientId, branchId: intentBranchId, amount: "100.00", method: "CARD", idempotencyKey: `canonical-credit-refund-source-${fixture.patientId}` });
    const creditRefundKey = `canonical-credit-refund-${fixture.patientId}`;
    const creditRefund = await service.refundUnusedPrepayment(intentContext, { patientId: fixture.patientId, branchId: intentBranchId, creditId: credit.id, amount: "20.00", method: "CARD", reason: "Synthetic credit refund", externalReference: "SYNTHETIC-CRF", idempotencyKey: creditRefundKey });
    expect((await service.refundUnusedPrepayment(intentContext, { patientId: fixture.patientId, branchId: intentBranchId, creditId: credit.id, amount: "20", method: "CARD", reason: "Synthetic credit refund", externalReference: "SYNTHETIC-CRF", idempotencyKey: creditRefundKey })).id).toBe(creditRefund.id);
    await expect(service.refundUnusedPrepayment(intentContext, { patientId: fixture.patientId, branchId: intentBranchId, creditId: credit.id, amount: "20.00", method: "CARD", reason: "Changed credit refund", externalReference: "SYNTHETIC-CRF", idempotencyKey: creditRefundKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const directPayment = await service.postPayment(intentContext, { patientId: fixture.patientId, branchId: intentBranchId, amount: "10.00", method: "CARD", externalReference: "OLD-REFERENCE", allocations: [{ chargeId: fixture.charges[1].id, amount: "10.00" }], idempotencyKey: `canonical-direct-source-${fixture.patientId}` });
    const correctionKey = `canonical-reference-correction-${fixture.patientId}`;
    const correction = await service.correctPaymentExternalReference(intentContext, directPayment.id, { newExternalReference: "NEW-REFERENCE", reason: "Synthetic correction reason", idempotencyKey: correctionKey });
    expect((await service.correctPaymentExternalReference(intentContext, directPayment.id, { newExternalReference: "NEW-REFERENCE", reason: "Synthetic correction reason", idempotencyKey: correctionKey })).id).toBe(correction.id);
    await expect(service.correctPaymentExternalReference(intentContext, directPayment.id, { newExternalReference: "OTHER-REFERENCE", reason: "Synthetic correction reason", idempotencyKey: correctionKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const reversalKey = `canonical-reversal-${fixture.patientId}`;
    const reversal = await service.reversePayment(intentContext, directPayment.id, { reason: "Synthetic reversal reason", idempotencyKey: reversalKey });
    expect((await service.reversePayment(intentContext, directPayment.id, { reason: "Synthetic reversal reason", idempotencyKey: reversalKey })).id).toBe(reversal.id);
    await expect(service.reversePayment(intentContext, directPayment.id, { reason: "Changed reversal reason", idempotencyKey: reversalKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const requestKey = `canonical-request-${fixture.patientId}`;
    const requestRow = await service.createFinanceRequest(intentContext, { type: "DISCOUNT", patientId: fixture.patientId, branchId: intentBranchId, chargeId: fixture.charges[1].id, amount: "10.00", reason: "Synthetic request reason", idempotencyKey: requestKey });
    expect((await service.createFinanceRequest(intentContext, { type: "DISCOUNT", patientId: fixture.patientId, branchId: intentBranchId, chargeId: fixture.charges[1].id, amount: "10", reason: "Synthetic request reason", idempotencyKey: requestKey })).id).toBe(requestRow.id);
    await expect(service.createFinanceRequest(intentContext, { type: "DISCOUNT", patientId: fixture.patientId, branchId: intentBranchId, chargeId: fixture.charges[1].id, amount: "11.00", reason: "Synthetic request reason", idempotencyKey: requestKey })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
  });

  it("authorizes direct-ID replays and legacy Finance Requests before returning or writing", async () => {
    const branchBId = randomUUID();
    await db("branches").insert({ id: branchBId, clinic_id: clinicId, name: "Synthetic Legacy Branch B", code: `FIN_LEGACY_${branchBId.slice(0, 8)}`, is_active: true });
    const patientB = await createChargedPatient(["500.00"], branchBId);
    const contextA = context({ branches: [{ id: branchId, name: "Synthetic Finance Branch" }] });
    const contextB = context({ branches: [{ id: branchBId, name: "Synthetic Legacy Branch B" }] });

    const payment = await service.postPayment(contextB, { patientId: patientB.patientId, branchId: branchBId, amount: "20.00", method: "CARD", idempotencyKey: `legacy-payment-${patientB.patientId}` });
    const reversalKey = `legacy-reversal-${patientB.patientId}`;
    await service.reversePayment(contextB, payment.id, { reason: "Synthetic authorized reversal", idempotencyKey: reversalKey });
    await expect(service.reversePayment(contextA, payment.id, { reason: "Synthetic unauthorized replay", idempotencyKey: reversalKey })).rejects.toMatchObject({ statusCode: 403 });

    const pendingId = randomUUID();
    const approvedId = randomUUID();
    await db("finance_approval_requests").insert([
      { id: pendingId, clinic_id: clinicId, branch_id: branchId, requested_by: receptionId, request_type: "DISCOUNT", patient_id: patientB.patientId, charge_id: patientB.charges[0].id, adjustment_type: "DISCOUNT", amount: "1.00", note: "Synthetic legacy pending request", requested_business_date: "2026-10-13", status: "PENDING", idempotency_key: `legacy-pending-${patientB.patientId}`, request_version: 1, request_payload: {} },
      { id: approvedId, clinic_id: clinicId, branch_id: branchId, requested_by: receptionId, request_type: "DISCOUNT", patient_id: patientB.patientId, charge_id: patientB.charges[0].id, adjustment_type: "DISCOUNT", amount: "1.00", note: "Synthetic legacy approved request", requested_business_date: "2026-10-13", status: "APPROVED", idempotency_key: `legacy-approved-${patientB.patientId}`, request_version: 1, approved_version: 1, approved_by: ownerId, approved_at: now, request_payload: {} },
    ]);
    expect(await service.listFinanceRequests(contextA, { patientId: patientB.patientId })).toEqual([]);
    await expect(service.approveFinanceRequest(contextA, pendingId, {})).rejects.toMatchObject({ statusCode: 404, code: "PATIENT_NOT_FOUND" });
    await expect(service.rejectFinanceRequest(contextA, pendingId, { reason: "Synthetic unauthorized review" })).rejects.toMatchObject({ statusCode: 404, code: "PATIENT_NOT_FOUND" });
    await expect(service.executeFinanceRequest(contextA, approvedId, { version: 1 })).rejects.toMatchObject({ statusCode: 404, code: "PATIENT_NOT_FOUND" });
    expect(await db("financial_adjustments").where({ clinic_id: clinicId, idempotency_key: `finance-request:${approvedId}:v1` }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
  });
});
