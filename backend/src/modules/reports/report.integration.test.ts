import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { AuthContext } from "../auth/auth.types";
import { createReportRouter } from "./report.routes";
import { ReportService } from "./report.service";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Reports PostgreSQL integration", () => {
  let context: AuthContext;
  const service = new ReportService();

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    const user = await db("users").where({ clinic_id: clinic.id, username: "owner" }).first();
    const branches = await db("branches").select("id", "name").where({ clinic_id: clinic.id, is_active: true });
    context = { user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: user.id, username: user.username, email: user.email, name: user.display_name, initials: "O", status: "ACTIVE" }, clinic: { id: clinic.id, name: clinic.name }, branches, roles: ["OWNER"], permissions: ["reports.view"] };
  });

  afterAll(async () => { await db.destroy(); });

  it("returns real report sections for the authorized clinic and date range", async () => {
    const report = await service.overview(context, { from: "2026-10-01", to: "2026-10-31" });
    expect(report).toMatchObject({ filters: { from: "2026-10-01", to: "2026-10-31" } });
    expect(report).toHaveProperty("operations.appointments");
    expect(report).toHaveProperty("clinical.visits");
    expect(report).toHaveProperty("clinical.normalVisits");
    expect(report).toHaveProperty("clinical.interruptedVisits");
    expect(report).toHaveProperty("finance.payments");
    expect(report.finance.outstanding).toBeNull();
    expect(report.limitations.patientOutstanding).toEqual(expect.any(String));
    expect(report).toHaveProperty("finance.cashVariance");
    expect(report).toHaveProperty("finance.expectedCash");
    expect(report).toHaveProperty("callCenter.employees");
    expect(report).toHaveProperty("callCenter.communication");
    expect(report).toHaveProperty("callCenter.followUpsDue");
    expect(report).toHaveProperty("callCenter.overdueFollowUps");
    expect(report).toHaveProperty("patients.lapsedThresholdDays", 90);
    expect(report).toHaveProperty("clinical.doctors");
    expect(report).toHaveProperty("inventory.alerts");
    expect(report).toHaveProperty("suppliers.deliveryReceived");
    expect(report).toHaveProperty("definitions");
    expect(report).toHaveProperty("patientEvents.registered");
    expect(report).toHaveProperty("patientEvents.filesIssued");
    expect(report).toHaveProperty("orthodontics.followUpsPerformed");
    expect(report).toHaveProperty("financeEvents.moneyReceived");
    expect(report).toHaveProperty("financeEvents.creditApplied");
    expect(report).toHaveProperty("agreements.dueNow");
    expect(report).toHaveProperty("billingPolicy.initialExamination.billed");
    expect(report).toHaveProperty("billingPolicy.initialExamination.paid");
    expect(report).toHaveProperty("billingPolicy.initialExamination.performed");
    expect(report).toHaveProperty("billingPolicy.downPaymentSettled");
    expect(report).toHaveProperty("billingPolicy.installmentSettled");
    expect(report).toHaveProperty("callCenterQueue.unassigned");
    expect(report.payroll).toEqual({
      supported: false,
      status: "DEFERRED",
      reason: "نظام الرواتب والتعويضات مؤجل خارج نطاق إصدار V1 الحالي.",
    });
    expect(Number(report.financeEvents.moneyReceived)).toBeCloseTo(Number(report.financeEvents.ordinaryReceipts) + Number(report.financeEvents.prepaymentReceipts), 2);
    expect(Number(report.agreements.remaining)).toBeCloseTo(Number(report.agreements.dueNow) + Number(report.agreements.futureRemaining), 2);
    expect(report.clinical.visits).toBe(report.clinical.normalVisits + report.clinical.interruptedVisits);
    expect(report.clinical.doctors.every((row: any) => typeof row.workingDays === "number" && typeof row.averageWaitMinutes === "number" && typeof row.bookedMinutes === "number" && typeof row.performedServices === "number")).toBe(true);
  });

  it("accepts the service filter without attributing unrelated finance rows", async () => {
    const serviceRow = await db("services").where({ clinic_id: context.clinic.id, status: "ACTIVE" }).first();
    const report = await service.overview(context, { from: "2026-10-01", to: "2026-10-31", serviceId: serviceRow.id });
    expect(report.filters.serviceId).toBe(serviceRow.id);
    expect(report.clinical.services.every((row: any) => row.serviceId === serviceRow.id)).toBe(true);
    expect(report.finance).toHaveProperty("payments");
  });

  it("reconciles branch-scoped supplier invoices, allocations, unallocated money, and refunds", async () => {
    const branchId = context.branches[0].id;
    const supplierId = randomUUID();
    const invoiceId = randomUUID();
    const paymentId = randomUUID();
    await db("suppliers").insert({ id: supplierId, clinic_id: context.clinic.id, name: "Synthetic report supplier", status: "ACTIVE" });
    try {
      await db("supplier_invoices").insert({
        id: invoiceId,
        clinic_id: context.clinic.id,
        supplier_id: supplierId,
        branch_id: branchId,
        invoice_number: `REPORT-${randomUUID()}`,
        internal_reference: `SIV-${randomUUID()}`,
        invoice_date: "2026-10-15",
        amount: "300.00",
        status: "POSTED",
        idempotency_key: randomUUID(),
        created_by: context.user.id,
        record_origin: "ERP_V1",
      });
      await db("supplier_payments").insert({
        id: paymentId,
        clinic_id: context.clinic.id,
        supplier_id: supplierId,
        branch_id: branchId,
        amount: "400.00",
        method: "BANK_TRANSFER",
        payment_date: "2026-10-15",
        business_date: "2026-10-15",
        internal_reference: `SPY-${randomUUID()}`,
        external_reference: `REPORT-PAYMENT-${randomUUID()}`,
        idempotency_key: randomUUID(),
        created_by: context.user.id,
        record_origin: "ERP_V1",
      });
      await db("supplier_payment_allocations").insert({
        clinic_id: context.clinic.id,
        supplier_id: supplierId,
        branch_id: branchId,
        supplier_payment_id: paymentId,
        supplier_invoice_id: invoiceId,
        amount: "300.00",
        idempotency_key: randomUUID(),
        created_by: context.user.id,
      });
      await db("supplier_refunds").insert({
        clinic_id: context.clinic.id,
        supplier_id: supplierId,
        branch_id: branchId,
        supplier_payment_id: paymentId,
        amount: "20.00",
        method: "BANK_TRANSFER",
        refund_date: "2026-10-15",
        business_date: "2026-10-15",
        reference_number: `SRF-${randomUUID()}`,
        idempotency_key: randomUUID(),
        created_by: context.user.id,
      });
      const report = await service.overview(context, { from: "2026-10-15", to: "2026-10-15", branchId });
      expect(report.suppliers).toMatchObject({
        invoices: "300.00",
        payments: "400.00",
        allocated: "300.00",
        refunds: "20.00",
        unallocated: "80.00",
        outstanding: "0.00",
      });
    } finally {
      await db("supplier_refunds").where({ supplier_id: supplierId }).delete();
      await db("supplier_payment_allocations").where({ supplier_id: supplierId }).delete();
      await db("supplier_payment_evidence_claims").where({ supplier_id: supplierId }).delete();
      await db("supplier_payments").where({ supplier_id: supplierId }).delete();
      await db("supplier_invoices").where({ supplier_id: supplierId }).delete();
      await db("suppliers").where({ id: supplierId }).delete();
    }
  });

  it("scopes supplier payment and invoice allocation cohorts independently", async () => {
    const branchId = context.branches[0].id;
    const supplierId = randomUUID();
    const oldInvoiceId = randomUUID();
    const currentInvoiceId = randomUUID();
    const currentPaymentId = randomUUID();
    const oldPaymentId = randomUUID();
    await db("suppliers").insert({ id: supplierId, clinic_id: context.clinic.id, name: "Synthetic cross-period supplier", status: "ACTIVE" });
    try {
      await db("supplier_invoices").insert([
        { id: oldInvoiceId, clinic_id: context.clinic.id, supplier_id: supplierId, branch_id: branchId, invoice_number: `OLD-${randomUUID()}`, internal_reference: `SIV-${randomUUID()}`, invoice_date: "2026-09-30", amount: "100.00", status: "POSTED", idempotency_key: randomUUID(), created_by: context.user.id, record_origin: "ERP_V1" },
        { id: currentInvoiceId, clinic_id: context.clinic.id, supplier_id: supplierId, branch_id: branchId, invoice_number: `NOW-${randomUUID()}`, internal_reference: `SIV-${randomUUID()}`, invoice_date: "2026-10-15", amount: "300.00", status: "POSTED", idempotency_key: randomUUID(), created_by: context.user.id, record_origin: "ERP_V1" },
      ]);
      await db("supplier_payments").insert([
        { id: currentPaymentId, clinic_id: context.clinic.id, supplier_id: supplierId, branch_id: branchId, amount: "100.00", method: "BANK_TRANSFER", payment_date: "2026-10-15", business_date: "2026-10-15", internal_reference: `SPY-${randomUUID()}`, external_reference: `REPORT-CURRENT-${randomUUID()}`, idempotency_key: randomUUID(), created_by: context.user.id, record_origin: "ERP_V1" },
        { id: oldPaymentId, clinic_id: context.clinic.id, supplier_id: supplierId, branch_id: branchId, amount: "300.00", method: "BANK_TRANSFER", payment_date: "2026-09-30", business_date: "2026-09-30", internal_reference: `SPY-${randomUUID()}`, external_reference: `REPORT-OLD-${randomUUID()}`, idempotency_key: randomUUID(), created_by: context.user.id, record_origin: "ERP_V1" },
      ]);
      await db("supplier_payment_allocations").insert([
        { clinic_id: context.clinic.id, supplier_id: supplierId, branch_id: branchId, supplier_payment_id: currentPaymentId, supplier_invoice_id: oldInvoiceId, amount: "100.00", idempotency_key: randomUUID(), created_by: context.user.id },
        { clinic_id: context.clinic.id, supplier_id: supplierId, branch_id: branchId, supplier_payment_id: oldPaymentId, supplier_invoice_id: currentInvoiceId, amount: "300.00", idempotency_key: randomUUID(), created_by: context.user.id },
      ]);
      const report = await service.overview(context, { from: "2026-10-01", to: "2026-10-31", branchId });
      expect(report.suppliers).toMatchObject({ invoices: "300.00", payments: "100.00", allocated: "300.00", unallocated: "0.00", outstanding: "0.00" });
    } finally {
      await db("supplier_payment_allocations").where({ supplier_id: supplierId }).delete();
      await db("supplier_payment_evidence_claims").where({ supplier_id: supplierId }).delete();
      await db("supplier_payments").where({ supplier_id: supplierId }).delete();
      await db("supplier_invoices").where({ supplier_id: supplierId }).delete();
      await db("suppliers").where({ id: supplierId }).delete();
    }
  });

  it("rejects missing permission and inaccessible branch filters", async () => {
    await expect(service.overview({ ...context, permissions: [] }, { from: "2026-10-01", to: "2026-10-31" })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.overview(context, { from: "2026-10-01", to: "2026-10-31", branchId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" })).rejects.toMatchObject({ statusCode: 403 });
  });

  it("returns tenant-scoped operational drill-down records", async () => {
    const overview = await service.overview(context, { from: "2026-10-01", to: "2026-10-31" });
    const appointments = await service.details(context, { kind: "APPOINTMENT", from: "2026-10-01", to: "2026-10-31" });
    const completedVisits = await service.details(context, { kind: "COMPLETED_VISIT", from: "2026-10-01", to: "2026-10-31" });
    const interruptedVisits = await service.details(context, { kind: "COMPLETED_VISIT", status: "INTERRUPTED", from: "2026-10-01", to: "2026-10-31" });
    const cancelled = await service.details(context, { kind: "CANCELLED", from: "2026-10-01", to: "2026-10-31" });
    const noShows = await service.details(context, { kind: "NO_SHOW", from: "2026-10-01", to: "2026-10-31" });
    const newPatients = await service.details(context, { kind: "NEW_PATIENT", from: "2026-10-01", to: "2026-10-31" });
    const contacted = await service.details(context, { kind: "CONTACT_ATTEMPT", result: "CONTACTED", from: "2026-10-01", to: "2026-10-31" });
    const followUps = await service.details(context, { kind: "FOLLOW_UP", bucket: "DUE", from: "2026-10-01", to: "2026-10-31" });
    const cashDays = await service.details(context, { kind: "CASH_DAY", from: "2026-10-01", to: "2026-10-31" });
    const payments = await service.details(context, { kind: "PAYMENT", from: "2026-10-01", to: "2026-10-31" });
    const refunds = await service.details(context, { kind: "REFUND", from: "2026-10-01", to: "2026-10-31" });
    expect(Array.isArray(cancelled)).toBe(true);
    expect(Array.isArray(noShows)).toBe(true);
    expect(Array.isArray(newPatients)).toBe(true);
    expect(Array.isArray(contacted)).toBe(true);
    expect(Array.isArray(followUps)).toBe(true);
    expect(Array.isArray(cashDays)).toBe(true);
    expect(Array.isArray(refunds)).toBe(true);
    expect(appointments).toHaveLength(overview.operations.appointments);
    expect(completedVisits).toHaveLength(overview.clinical.visits);
    expect(interruptedVisits).toHaveLength(overview.clinical.interruptedVisits);
    expect((interruptedVisits as any[]).every((row) => row.completionType === "INTERRUPTED")).toBe(true);
    const reconciliationOverview = await service.overview(context, { from: "2026-10-01", to: "2026-10-31" });
    expect((payments as any[]).reduce((sum, row) => sum + Number(row.amount), 0)).toBeCloseTo(Number(reconciliationOverview.finance.payments), 2);
    expect((contacted as any[]).every((row) => row.result === "CONTACTED")).toBe(true);
    for (const row of [...cancelled, ...noShows] as any[]) {
      expect(row).toHaveProperty("patientName");
      expect(row).toHaveProperty("fileNumber");
      expect(row).toHaveProperty("appointmentAt");
      expect(row).toHaveProperty("doctorName");
      expect(row).toHaveProperty("markedBy");
    }
  });

  it("fails closed for the unaudited patient outstanding aggregate without bypassing branch authorization or writing finance", async () => {
    class Authenticator implements RequestAuthenticator {
      async authenticateRequest() { return { context, sessionId: "reports-test-session" }; }
    }
    const app = express();
    app.use("/api/reports", createReportRouter(new Authenticator()));
    app.use(errorMiddleware);
    const inaccessibleBranch = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const before = {
      charges: Number((await db("charges").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      payments: Number((await db("payments").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      refunds: Number((await db("refunds").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      audit: Number((await db("audit_logs").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
    };

    await expect(service.details(context, { kind: "OUTSTANDING_BALANCE", from: "2026-10-01", to: "2026-10-31" }))
      .rejects.toMatchObject({ statusCode: 409, code: "REPORT_METRIC_UNAVAILABLE" });
    const direct = await request(app)
      .get("/api/reports/details?kind=OUTSTANDING_BALANCE&from=2026-10-01&to=2026-10-31")
      .set("Authorization", "Bearer reports-test");
    expect(direct.status).toBe(409);
    expect(direct.body.error?.code).toBe("REPORT_METRIC_UNAVAILABLE");
    const forbidden = await request(app)
      .get(`/api/reports/details?kind=OUTSTANDING_BALANCE&from=2026-10-01&to=2026-10-31&branchId=${inaccessibleBranch}`)
      .set("Authorization", "Bearer reports-test");
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error?.code).toBe("AUTH_FORBIDDEN");

    const after = {
      charges: Number((await db("charges").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      payments: Number((await db("payments").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      refunds: Number((await db("refunds").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      audit: Number((await db("audit_logs").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
    };
    expect(after).toEqual(before);
  });

  it("requires reports permission for drill-down and rejects unknown kinds", async () => {
    await expect(service.details({ ...context, permissions: [] }, { kind: "CANCELLED", from: "2026-10-01", to: "2026-10-31" })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.details(context, { kind: "UNKNOWN", from: "2026-10-01", to: "2026-10-31" })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("returns stable paginated detail envelopes without mutating business data", async () => {
    const before = {
      appointments: Number((await db("appointments").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      payments: Number((await db("payments").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      tasks: Number((await db("follow_up_tasks").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
    };
    const page = await service.detailsPage(context, { kind: "APPOINTMENT", from: "2026-10-01", to: "2026-10-31", page: "1", limit: "2" });
    expect(page.items.length).toBeLessThanOrEqual(2);
    expect(page.pagination).toMatchObject({ page: 1, limit: 2 });
    await service.overview(context, { from: "2026-10-01", to: "2026-10-31" });
    const after = {
      appointments: Number((await db("appointments").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      payments: Number((await db("payments").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
      tasks: Number((await db("follow_up_tasks").where({ clinic_id: context.clinic.id }).count<{ count: string }>("* as count").first())?.count ?? 0),
    };
    expect(after).toEqual(before);
  });

  it("paginates 67 same-time rows in SQL without duplicates or a false empty total", async () => {
    const patientId = randomUUID();
    await db("patients").insert({
      id: patientId,
      clinic_id: context.clinic.id,
      file_number: `RPT-${patientId.slice(0, 8)}`,
      full_name: "Synthetic Report Pagination Patient",
      phone: "01000000670",
      normalized_phone: "201000000670",
      status: "ACTIVE",
      created_by: context.user.id,
      updated_by: context.user.id,
    });
    const doctor = await db("doctor_profiles").where({ clinic_id: context.clinic.id, status: "ACTIVE" }).first();
    const branchId = context.branches[0].id;
    const plannedStartAt = new Date("2038-05-10T10:00:00.000Z");
    const rows = Array.from({ length: 67 }, () => ({
      id: randomUUID(),
      clinic_id: context.clinic.id,
      branch_id: branchId,
      patient_id: patientId,
      doctor_id: doctor.id,
      planned_start_at: plannedStartAt,
      planned_end_at: new Date(plannedStartAt.getTime() + 30 * 60_000),
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "CONSULTATION",
      journey_state: "NOT_STARTED",
      outcome: "CANCELLED",
      cancelled_at: plannedStartAt,
      cancelled_by: context.user.id,
      cancellation_reason: "Synthetic pagination fixture",
      idempotency_key: `report-page-${randomUUID()}`,
      created_by: context.user.id,
    }));
    await db("appointments").insert(rows);

    const first = await service.detailsPage(context, { kind: "APPOINTMENT", status: "CANCELLED", from: "2038-05-10", to: "2038-05-10", page: "1", limit: "25" });
    const second = await service.detailsPage(context, { kind: "APPOINTMENT", status: "CANCELLED", from: "2038-05-10", to: "2038-05-10", page: "2", limit: "25" });
    const third = await service.detailsPage(context, { kind: "APPOINTMENT", status: "CANCELLED", from: "2038-05-10", to: "2038-05-10", page: "3", limit: "25" });
    const beyond = await service.detailsPage(context, { kind: "APPOINTMENT", status: "CANCELLED", from: "2038-05-10", to: "2038-05-10", page: "4", limit: "25" });

    expect([first.items.length, second.items.length, third.items.length]).toEqual([25, 25, 17]);
    expect(first.pagination).toMatchObject({ total: 67, totalPages: 3 });
    expect(beyond).toMatchObject({ items: [], pagination: { page: 4, total: 67, totalPages: 3 } });
    const ids = [...first.items, ...second.items, ...third.items].map((row: any) => row.id);
    expect(new Set(ids).size).toBe(67);
  });

  it("keeps registration, file issuance, receipts, and credit applications as different cohorts", async () => {
    const report = await service.overview(context, { from: "2026-10-01", to: "2026-10-31" });
    const registered = await service.details(context, { kind: "REGISTERED_PATIENT", from: "2026-10-01", to: "2026-10-31" });
    const files = await service.details(context, { kind: "FILE_ISSUED_PATIENT", from: "2026-10-01", to: "2026-10-31" });
    const receipts = await service.details(context, { kind: "RECEIPT", from: "2026-10-01", to: "2026-10-31" });
    const applications = await service.details(context, { kind: "CREDIT_APPLICATION", from: "2026-10-01", to: "2026-10-31" });
    expect(registered).toHaveLength(report.patientEvents.registered);
    expect(files).toHaveLength(report.patientEvents.filesIssued);
    expect((receipts as any[]).reduce((sum, row) => sum + Number(row.amount), 0)).toBeCloseTo(Number(report.financeEvents.moneyReceived), 2);
    expect((applications as any[]).reduce((sum, row) => sum + Number(row.amount), 0)).toBeCloseTo(Number(report.financeEvents.creditApplied), 2);
  });
});
