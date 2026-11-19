import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../../shared/database/knex";
import { errorMiddleware } from "../../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../../../shared/middleware/auth.middleware";
import type { AuthContext } from "../../auth/auth.types";
import { createFinanceModule } from "../finance.factory";
import { createFinanceRouter } from "../finance.routes";
import { createPatientModule } from "../../patients/patient.factory";
import { createPatientRouter } from "../../patients/patient.routes";
import { createReportRouter } from "../../reports/report.routes";
import { FinanceViewerService } from "./finance-viewer.service";
import { KnexFinanceViewerRepository } from "./knex-finance-viewer.repository";
import { createFinanceViewerRouter } from "./finance-viewer.routes";

const runDatabaseTests = process.env.RUN_DB_INTEGRATION === "true";

describe.skipIf(!runDatabaseTests)("Finance Viewer PostgreSQL and HTTP authorization", () => {
  const clinicId = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const actorId = randomUUID();
  const patientId = randomUUID();
  const paymentA = randomUUID();
  const paymentB = randomUUID();
  const categoryId = randomUUID();
  const occurredAt = new Date("2026-11-03T10:00:00.000Z");
  const service = new FinanceViewerService(new KnexFinanceViewerRepository(db));

  const viewerContext = (overrides: Partial<AuthContext> = {}): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: actorId, username: "finance.viewer.fixture", email: "", name: "Synthetic Finance Viewer", initials: "S", status: "ACTIVE" },
    clinic: { id: clinicId, name: "Synthetic Finance Viewer Clinic" },
    branches: [{ id: branchA, name: "Viewer Branch A" }],
    roles: ["FINANCE_VIEWER"],
    permissions: ["finance.viewer.read"],
    ...overrides,
  });

  beforeAll(async () => {
    await db("clinics").insert({ id: clinicId, name: "Synthetic Finance Viewer Clinic", code: `FV_${clinicId.slice(0, 8)}`, timezone: "Africa/Cairo" });
    await db("branches").insert([
      { id: branchA, clinic_id: clinicId, name: "Viewer Branch A", code: "FV_A" },
      { id: branchB, clinic_id: clinicId, name: "Viewer Branch B", code: "FV_B" },
    ]);
    await db("users").insert({ id: actorId, clinic_id: clinicId, username: `fv.${actorId}`, email: `fv.${actorId}@example.invalid`, display_name: "Synthetic Finance Actor", status: "ACTIVE" });
    await db("patients").insert({ id: patientId, clinic_id: clinicId, file_number: `FV-${patientId.slice(0, 8)}`, full_name: "Synthetic Finance Patient", phone: "01000000001", normalized_phone: "201000000001", email: "private.patient@example.invalid", address: "Private synthetic address", status: "ACTIVE", created_by: actorId });
    await db("payments").insert([
      { id: paymentA, clinic_id: clinicId, branch_id: branchA, patient_id: patientId, amount: "100.00", method: "CARD", status: "REVERSED", idempotency_key: `fv-pay-a-${paymentA}`, reference_number: `PAY-${paymentA.slice(0, 8)}`, external_reference: "PRIVATE-EXTERNAL-REFERENCE", created_by: actorId, occurred_at: occurredAt },
      { id: paymentB, clinic_id: clinicId, branch_id: branchB, patient_id: patientId, amount: "999.00", method: "CASH", status: "REVERSED", idempotency_key: `fv-pay-b-${paymentB}`, reference_number: `PAY-${paymentB.slice(0, 8)}`, created_by: actorId, occurred_at: occurredAt },
    ]);
    await db("payment_reversals").insert({ id: randomUUID(), clinic_id: clinicId, payment_id: paymentA, reason: "Private reversal reason", reference_number: `REV-${paymentA.slice(0, 8)}`, idempotency_key: `fv-reversal-${paymentA}`, reversed_by: actorId, reversed_at: new Date("2026-11-03T11:00:00.000Z") });
    await db("patient_credits").insert({ id: randomUUID(), clinic_id: clinicId, branch_id: branchA, patient_id: patientId, amount: "50.00", method: "CARD", reference_number: `PCR-${patientId.slice(0, 8)}`, idempotency_key: `fv-credit-${patientId}`, status: "POSTED", business_date: "2026-11-03", administrative_note: "Private credit note", created_by: actorId, occurred_at: occurredAt });
    await db("expense_categories").insert({ id: categoryId, clinic_id: clinicId, name: "Synthetic Viewer Category", status: "ACTIVE" });
    await db("expenses").insert({ id: randomUUID(), clinic_id: clinicId, branch_id: branchA, category_id: categoryId, amount: "25.00", method: "CARD", description: "Private expense description", note: "Private expense note", status: "POSTED", reference_number: `EXP-${clinicId.slice(0, 8)}`, idempotency_key: `fv-expense-${clinicId}`, created_by: actorId, occurred_at: occurredAt });
    await db("cash_movements").insert({ id: randomUUID(), clinic_id: clinicId, branch_id: branchA, direction: "IN", amount: "10.00", reason: "Private cash reason", status: "POSTED", reference_number: `CSH-${clinicId.slice(0, 8)}`, idempotency_key: `fv-cash-${clinicId}`, created_by: actorId, occurred_at: occurredAt });
    await db("cash_days").insert({ id: randomUUID(), clinic_id: clinicId, branch_id: branchA, business_date: "2026-11-03", opening_cash: "10.00", status: "OPEN", version: 1, opened_by: actorId, opened_at: occurredAt });
    await db("finance_approval_requests").insert({ id: randomUUID(), clinic_id: clinicId, branch_id: branchA, requested_by: actorId, amount: "25.00", category_id: categoryId, payment_method: "CARD", description: "Private approval description", requested_business_date: "2026-11-03", status: "PENDING", idempotency_key: `fv-request-${clinicId}`, request_type: "CLOSED_DAY_EXPENSE" });
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("keeps the original receipt, separates its reversal, and isolates Branch data", async () => {
    const before = await counts();
    const overview = await service.overview(viewerContext(), { from: "2026-11-03", to: "2026-11-03", branchId: branchA });
    expect(overview).toMatchObject({
      moneyReceived: "150.00",
      eventTotals: {
        PAYMENT_RECEIPT: "100.00",
        PREPAYMENT_RECEIPT: "50.00",
        PAYMENT_REVERSAL: "100.00",
        EXPENSE: "25.00",
        CASH_MOVEMENT_IN: "10.00",
      },
      pendingApprovals: [],
    });
    expect(overview.cashDays).toEqual([expect.objectContaining({ branchName: "Viewer Branch A", businessDate: "2026-11-03", status: "OPEN" })]);
    expect(JSON.stringify(overview)).not.toContain("999.00");
    expect(await counts()).toEqual(before);
  });

  it("serializes only the explicit transaction allowlist and minimal patient identity", async () => {
    const result = await service.transactions(viewerContext(), { from: "2026-11-03", to: "2026-11-03", branchId: branchA, page: 1, limit: 50 });
    expect(result.total).toBe(5);
    const receipt = result.items.find((item) => item.eventKind === "PAYMENT_RECEIPT");
    expect(receipt).toMatchObject({ amount: "100.00", patientName: "Synthetic Finance Patient", fileNumber: `FV-${patientId.slice(0, 8)}` });
    const expense = result.items.find((item) => item.eventKind === "EXPENSE");
    expect(expense).toMatchObject({ patientName: null, fileNumber: null });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/patientId|phone|private\.patient|Private synthetic|PRIVATE-EXTERNAL|reason|note|description|externalReference/i);
    expect(Object.keys(receipt ?? {}).sort()).toEqual(["actorName", "amount", "branchName", "direction", "eventKind", "fileNumber", "id", "method", "occurredAt", "patientName", "reference", "status"].sort());
  });

  it("enforces the direct Express HTTP allow/deny matrix", async () => {
    class Authenticator implements RequestAuthenticator {
      async authenticateRequest(token: string) {
        if (token === "viewer") return { context: viewerContext(), sessionId: token };
        if (token === "mixed") return { context: viewerContext({ roles: ["FINANCE_VIEWER", "OWNER"] }), sessionId: token };
        if (token === "owner-with-viewer-permission") return { context: viewerContext({ roles: ["OWNER"] }), sessionId: token };
        return { context: viewerContext({ permissions: [] }), sessionId: token };
      }
    }
    const auth = new Authenticator();
    const app = express();
    app.use(express.json());
    app.use("/api/finance-viewer", createFinanceViewerRouter(auth, service));
    app.use("/api/finance", createFinanceRouter(auth, createFinanceModule()));
    app.use("/api/reports", createReportRouter(auth));
    app.use("/api/patients", createPatientRouter(auth, createPatientModule()));
    app.use(notFoundMiddleware);
    app.use(errorMiddleware);

    const query = `from=2026-11-03&to=2026-11-03&branchId=${branchA}`;
    await request(app).get(`/api/finance-viewer/overview?${query}`).set("Authorization", "Bearer viewer").expect(200);
    await request(app).get(`/api/finance-viewer/overview?${query}`).set("Authorization", "Bearer denied").expect(403);
    await request(app).get(`/api/finance-viewer/overview?${query}`).set("Authorization", "Bearer mixed").expect(403);
    await request(app).get(`/api/finance-viewer/overview?${query}`).set("Authorization", "Bearer owner-with-viewer-permission").expect(403);
    await request(app).get(`/api/finance-viewer/overview?from=2026-11-03&to=2026-11-03&branchId=${branchB}`).set("Authorization", "Bearer viewer").expect(403);
    await request(app).post("/api/finance/payments").set("Authorization", "Bearer viewer").send({}).expect(403);
    await request(app).get("/api/reports/overview?from=2026-11-03&to=2026-11-03").set("Authorization", "Bearer viewer").expect(403);
    await request(app).get("/api/reports/export").set("Authorization", "Bearer viewer").expect(403);
    await request(app).get("/api/patients").set("Authorization", "Bearer viewer").expect(403);
    await request(app).get(`/api/patients/${patientId}/medical-safety`).set("Authorization", "Bearer viewer").expect(403);
  });

  it("rejects pagination that cannot produce a safe database offset", async () => {
    await expect(service.transactions(viewerContext(), {
      from: "2026-11-03",
      to: "2026-11-03",
      page: Number.MAX_SAFE_INTEGER,
      limit: 100,
    })).rejects.toMatchObject({ code: "FINANCE_VIEWER_INVALID_INPUT" });
  });

  async function counts() {
    const tableNames = ["payments", "payment_reversals", "patient_credits", "expenses", "cash_movements", "cash_days", "finance_approval_requests", "audit_logs"];
    return Object.fromEntries(await Promise.all(tableNames.map(async (table) => {
      const row = await db(table).where({ clinic_id: clinicId }).count<{ count: string }[]>({ count: "*" }).first();
      return [table, Number(row?.count ?? 0)] as const;
    })));
  }
});
