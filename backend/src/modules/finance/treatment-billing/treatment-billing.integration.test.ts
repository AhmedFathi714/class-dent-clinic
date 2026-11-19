import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../../shared/database/knex";
import { errorMiddleware } from "../../../shared/middleware/error.middleware";
import type { AuthContext } from "../../auth/auth.types";
import { FinanceService } from "../application/finance.service";
import { KnexFinanceRepository } from "../infrastructure/knex-finance.repository";
import { KnexJourneyRepository } from "../../journey/infrastructure/knex-journey.repository";
import type { VisitDraftInput } from "../../journey/journey.types";
import { TreatmentBillingRepository } from "./treatment-billing.repository";
import { TreatmentBillingService } from "./treatment-billing.service";
import { createTreatmentBillingRouter } from "./treatment-billing.routes";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Treatment billing and clinical execution PostgreSQL integration", () => {
  const now = new Date("2026-10-20T09:00:00.000Z");
  let clinicId = "";
  let branchId = "";
  let ownerId = "";
  let receptionUserId = "";
  let doctorUserId = "";
  let doctorId = "";
  let serviceId = "";
  let clinicalServiceId = "";
  let sourceVisitSequence = 0;

  const doctorContext = (): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: doctorUserId, username: "synthetic.doctor", email: "synthetic.doctor@example.invalid", name: "Synthetic Doctor", initials: "SD", status: "ACTIVE" },
    clinic: { id: clinicId, name: "Class Dent" },
    branches: [{ id: branchId, name: "Synthetic Treatment Branch" }],
    roles: ["DOCTOR"],
    permissions: ["treatment_plans.manage", "treatment_plans.view"],
  });
  const receptionContext = (): AuthContext => ({ ...doctorContext(), user: { ...doctorContext().user, id: receptionUserId, username: "synthetic.reception" }, roles: ["RECEPTION"], permissions: ["treatment_billing.activate", "patient_accounts.view", "payments.create", "payments.view"] });
  const financeContext = (): AuthContext => ({ ...doctorContext(), user: { ...doctorContext().user, id: ownerId, username: "synthetic.owner" }, roles: ["OWNER"], permissions: ["treatment_billing.activate", "treatment_terms.recognize", "patient_accounts.view", "payments.create", "payments.view", "patient_credits.create", "refunds.create"] });

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    clinicId = clinic.id;
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    receptionUserId = (await db("users").where({ clinic_id: clinicId, username: "reception" }).first()).id;
    const doctor = await db("doctor_profiles as profile").select("profile.id", "employee.user_id").join("employees as employee", "employee.id", "profile.employee_id").where({ "profile.clinic_id": clinicId, "profile.status": "ACTIVE" }).first();
    doctorId = doctor.id;
    doctorUserId = doctor.user_id;
    const [service] = await db("services").insert({
      clinic_id: clinicId,
      name: `Synthetic approved plan service ${randomUUID().slice(0, 8)}`,
      category: "GENERAL",
      reference_price: "2500.00",
      pricing_mode: "APPROVED_DEFAULT",
      pricing_unit: "PER_CASE",
      status: "ACTIVE",
    }).returning("id");
    serviceId = service.id;
    const [clinicalService] = await db("services").insert({
      clinic_id: clinicId,
      name: `Synthetic approved clinical service ${randomUUID().slice(0, 8)}`,
      category: "RESTORATIVE",
      reference_price: "900.00",
      pricing_mode: "APPROVED_DEFAULT",
      pricing_unit: "PER_TOOTH",
      status: "ACTIVE",
    }).returning("id");
    clinicalServiceId = clinicalService.id;
    branchId = randomUUID();
    await db("branches").insert({ id: branchId, clinic_id: clinicId, name: "Synthetic Treatment Branch", code: `TB_${randomUUID().slice(0, 8)}`, is_active: true });
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: branchId, business_date: "2026-10-20", opening_cash: "0.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: now });
  });

  afterAll(async () => { await db.destroy(); });

  async function createApprovedTreatment(toothNumber: number, sourceBranchId = branchId) {
    const patientId = randomUUID();
    await db("patients").insert({ id: patientId, clinic_id: clinicId, file_number: `TRT-${randomUUID().slice(0, 8)}`, full_name: "Synthetic Treatment Patient", phone: "01000000661", normalized_phone: `201${randomUUID().replaceAll("-", "").slice(0, 9)}`, status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    const startsAt = new Date(new Date("2035-01-01T08:00:00.000Z").getTime() + sourceVisitSequence++ * 60 * 60_000);
    const [appointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: sourceBranchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: startsAt, planned_end_at: new Date(startsAt.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: "RECEPTION", purpose: "TREATMENT_SESSION", journey_state: "COMPLETED", idempotency_key: `treatment-source-${randomUUID()}`, created_by: ownerId }).returning("*");
    const [sourceVisit] = await db("visits").insert({ clinic_id: clinicId, branch_id: sourceBranchId, patient_id: patientId, appointment_id: appointment.id, doctor_id: doctorId, status: "COMPLETED", version: 1, started_at: startsAt, ended_at: new Date(startsAt.getTime() + 30 * 60_000) }).returning("*");
    const [plan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: patientId, doctor_id: doctorId, source_visit_id: sourceVisit.id, status: "PROPOSED", version: 1, created_by: doctorUserId }).returning("*");
    const [item] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: plan.id, service_id: serviceId, description: `Synthetic treatment tooth ${toothNumber}`, sequence: 1, status: "PROPOSED", tooth_number: toothNumber, surfaces: [], priority: "NORMAL", estimated_cost: "2500.00", approval_status: "APPROVED", execution_status: "PLANNED" }).returning("*");
    return { patientId, plan, item, sourceVisit };
  }

  async function createDraftVisit(patientId: string, offsetHours: number) {
    const startsAt = new Date(new Date("2036-02-01T08:00:00.000Z").getTime() + offsetHours * 60 * 60_000);
    const [appointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: startsAt, planned_end_at: new Date(startsAt.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: "RECEPTION", purpose: "TREATMENT_SESSION", journey_state: "WITH_DOCTOR", idempotency_key: `treatment-${randomUUID()}`, created_by: ownerId }).returning("*");
    const [visit] = await db("visits").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, appointment_id: appointment.id, doctor_id: doctorId, status: "DRAFT", version: 1, started_at: startsAt }).returning("*");
    return { appointment, visit };
  }

  const draftFor = (item: Record<string, any>, outcome: "PARTIAL" | "COMPLETE", clientLineId: string): VisitDraftInput => ({
    reason: "Synthetic treatment", diagnosis: "Synthetic diagnosis", doctorNotes: null, administrativeHandoffNote: null, administrativeDiagnosisSummary: null, paymentNotes: null,
    needsFollowUp: false, followUpReason: null, recommendedDate: null, suggestedDurationMinutes: null, preferredDoctorId: null, followUpSpecialization: null, followUpBookingPurpose: null, followUpPreferredTimeMinutes: null,
    outcome: "PERFORMED_SERVICES",
    serviceLines: [{ clientLineId, treatmentPlanItemId: item.id, executionOutcome: outcome, clinicalStatus: outcome === "PARTIAL" ? "IN_PROGRESS" : "COMPLETED", quantity: 1, serviceId, toothNumbers: [Number(item.tooth_number)], surfaces: [], note: null }],
    treatmentPlan: null,
  });

  async function createCompletedClinicalLines(statuses: Array<"PLANNED" | "IN_PROGRESS" | "COMPLETED">) {
    const patientId = randomUUID();
    await db("patients").insert({ id: patientId, clinic_id: clinicId, file_number: `CLS-${randomUUID().slice(0, 8)}`, full_name: "Synthetic Clinical Patient", phone: "01000000771", normalized_phone: `202${randomUUID().replaceAll("-", "").slice(0, 9)}`, status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    const startsAt = new Date(`2037-02-${String(10 + sourceVisitSequence++).padStart(2, "0")}T08:00:00.000Z`);
    const [appointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: startsAt, planned_end_at: new Date(startsAt.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: "RECEPTION", purpose: "TREATMENT_SESSION", journey_state: "READY_FOR_CHECKOUT", idempotency_key: `clinical-source-${randomUUID()}`, created_by: ownerId }).returning("*");
    const [visit] = await db("visits").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, appointment_id: appointment.id, doctor_id: doctorId, status: "COMPLETED", version: 2, started_at: startsAt, ended_at: new Date(startsAt.getTime() + 30 * 60_000) }).returning("*");
    const lines = await db("visit_service_lines").insert(statuses.map((clinicalStatus, index) => ({
      clinic_id: clinicId,
      visit_id: visit.id,
      client_line_id: randomUUID(),
      service_id: clinicalServiceId,
      service_name_snapshot: "Synthetic approved clinical service",
      reference_price: "900.00",
      actual_charge: null,
      price_source: "MANUAL",
      clinical_status: clinicalStatus,
      quantity: 1,
      tooth_numbers: [16 + index],
      surfaces: ["OCCLUSAL"],
      note: `Synthetic line ${index + 1}`,
    }))).returning("*");
    return { patientId, appointment, visit, lines };
  }

  it("keeps several distinct completed clinical services non-financial until Reception activates each identity", async () => {
    const fixture = await createCompletedClinicalLines(["COMPLETED", "COMPLETED"]);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);

    expect(await db("charges").whereIn("service_line_id", fixture.lines.map((line) => line.id))).toHaveLength(0);
    const queue: any[] = await billing.clinicalServices(receptionContext(), fixture.patientId, branchId);
    expect(queue).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: fixture.lines[0].id, toothNumbers: [16], financialStatus: "PENDING", authorizedAmount: "900.00" }),
      expect.objectContaining({ id: fixture.lines[1].id, toothNumbers: [17], financialStatus: "PENDING", authorizedAmount: "900.00" }),
    ]));

    const firstKey = `clinical-activation-${fixture.lines[0].id}`;
    const first = await billing.activateClinicalService(receptionContext(), fixture.lines[0].id, { branchId, idempotencyKey: firstKey });
    const replay = await billing.activateClinicalService(receptionContext(), fixture.lines[0].id, { branchId, idempotencyKey: firstKey });
    expect(replay).toEqual(first);
    expect(await db("charges").where({ service_line_id: fixture.lines[0].id })).toHaveLength(1);
    expect(await db("charges").where({ service_line_id: fixture.lines[1].id })).toHaveLength(0);
  });

  it("uses an approved per-unit catalog amount without merging clinical identities", async () => {
    const fixture = await createCompletedClinicalLines(["COMPLETED"]);
    const [perUnitService] = await db("services").insert({ clinic_id: clinicId, name: `Synthetic per-unit service ${randomUUID().slice(0, 8)}`, category: "GENERAL", reference_price: "125.00", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_UNIT", status: "ACTIVE" }).returning("*");
    await db("visit_service_lines").where({ id: fixture.lines[0].id }).update({ service_id: perUnitService.id, service_name_snapshot: perUnitService.name, quantity: 3, tooth_numbers: [] });
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);

    const queue: any[] = await billing.clinicalServices(receptionContext(), fixture.patientId, branchId);
    expect(queue).toEqual([expect.objectContaining({ id: fixture.lines[0].id, quantity: 3, toothNumbers: [], authorizedAmount: "375.00" })]);
    const charge: any = await billing.activateClinicalService(receptionContext(), fixture.lines[0].id, { branchId, idempotencyKey: randomUUID() });
    expect(charge.amount).toBe("375.00");
  });

  it("rejects a calculated catalog total beyond numeric(12,2) before Charge or idempotency writes", async () => {
    const fixture = await createCompletedClinicalLines(["COMPLETED"]);
    const [service] = await db("services").insert({ clinic_id: clinicId, name: `Synthetic overflow service ${randomUUID().slice(0, 8)}`, category: "GENERAL", reference_price: "9999999999.99", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_UNIT", status: "ACTIVE" }).returning("*");
    await db("visit_service_lines").where({ id: fixture.lines[0].id }).update({ service_id: service.id, service_name_snapshot: service.name, reference_price: service.reference_price, quantity: 2, tooth_numbers: [] });
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const key = `calculated-overflow-${fixture.lines[0].id}`;

    await expect(billing.activateClinicalService(receptionContext(), fixture.lines[0].id, { branchId, idempotencyKey: key }))
      .rejects.toMatchObject({ statusCode: 400, code: "TREATMENT_BILLING_INVALID_INPUT", details: { field: "catalogAmount" } });
    expect(await db("charges").where({ service_line_id: fixture.lines[0].id })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").where({ operation_type: "CLINICAL_SERVICE_FINANCE_ACTIVATION", idempotency_key: key })).toHaveLength(0);
  });

  it("does not activate planned work and resists concurrent duplicate clinical Charge creation", async () => {
    const fixture = await createCompletedClinicalLines(["PLANNED", "COMPLETED"]);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const queue: any[] = await billing.clinicalServices(receptionContext(), fixture.patientId, branchId);
    expect(queue.map((item) => item.id)).not.toContain(fixture.lines[0].id);
    expect(queue.map((item) => item.id)).toContain(fixture.lines[1].id);
    await expect(billing.activateClinicalService(receptionContext(), fixture.lines[0].id, { branchId, idempotencyKey: randomUUID() }))
      .rejects.toMatchObject({ code: "CLINICAL_SERVICE_NOT_FINANCE_ELIGIBLE" });
    const key = `clinical-race-${fixture.lines[1].id}`;
    const results = await Promise.allSettled([
      billing.activateClinicalService(receptionContext(), fixture.lines[1].id, { branchId, idempotencyKey: key }),
      billing.activateClinicalService(receptionContext(), fixture.lines[1].id, { branchId, idempotencyKey: key }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    expect(await db("charges").where({ service_line_id: fixture.lines[1].id })).toHaveLength(1);
    expect(await db("finance_idempotency_commands").where({ operation_type: "CLINICAL_SERVICE_FINANCE_ACTIVATION", idempotency_key: key })).toHaveLength(1);
  });

  it("keeps Doctor and Call Center outside clinical financial activation", async () => {
    const fixture = await createCompletedClinicalLines(["COMPLETED"]);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    await expect(billing.activateClinicalService(doctorContext(), fixture.lines[0].id, { branchId, idempotencyKey: randomUUID() }))
      .rejects.toMatchObject({ code: "AUTH_FORBIDDEN" });
    const callCenter = { ...receptionContext(), roles: ["CALL_CENTER"] as AuthContext["roles"] };
    await expect(billing.activateClinicalService(callCenter, fixture.lines[0].id, { branchId, idempotencyKey: randomUUID() }))
      .rejects.toMatchObject({ code: "AUTH_FORBIDDEN" });
    expect(await db("charges").where({ service_line_id: fixture.lines[0].id })).toHaveLength(0);
  });

  it("binds treatment activation retries to the complete canonical financial intent", async () => {
    const fixture = await createApprovedTreatment(10);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const key = `canonical-treatment-${fixture.item.id}`;
    const input = {
      branchId,
      expectedPlanVersion: fixture.plan.version,
      agreedTotal: "2500.00",
      acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
      acceptanceReference: "Synthetic signed acceptance A",
      idempotencyKey: key,
      terms: [
        { label: "Down payment", amount: "1000.00", triggerType: "UPFRONT" },
        { label: "Completion", amount: "1500.00", triggerType: "PLAN_ITEM_COMPLETION" },
      ],
    };

    const activated: any = await billing.activate(receptionContext(), fixture.item.id, input);
    const replay: any = await billing.activate(receptionContext(), fixture.item.id, {
      ...input,
      branchId: branchId.toUpperCase(),
      agreedTotal: "2500",
      terms: [
        { ...input.terms[0], amount: "1000" },
        { ...input.terms[1], amount: "1500" },
      ],
    });
    expect(replay.id).toBe(activated.id);

    const uuidCaseReplay: any = await billing.activate(receptionContext(), fixture.item.id.toUpperCase(), {
      ...input,
      branchId: branchId.toUpperCase(),
    });
    expect(uuidCaseReplay.id).toBe(activated.id);

    await expect(billing.activate(receptionContext(), fixture.item.id, {
      ...input,
      acceptanceReference: "Synthetic signed acceptance B",
    })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });
    await expect(billing.activate(receptionContext(), fixture.item.id, {
      ...input,
      terms: [input.terms[1], input.terms[0]],
    })).rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "TREATMENT_BILLING_ACTIVATION", idempotency_key: key }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("treatment_payment_terms").where({ billing_unit_id: activated.id }).count({ count: "*" }).first()).toMatchObject({ count: "2" });
    expect(await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
  });

  it("denies Doctor direct API access to treatment financial terms and rechecks live permission scope", async () => {
    const fixture = await createApprovedTreatment(29);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const activated: any = await billing.activate(receptionContext(), fixture.item.id, {
      branchId,
      expectedPlanVersion: fixture.plan.version,
      agreedTotal: "2500.00",
      acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
      acceptanceReference: "Synthetic accepted terms",
      idempotencyKey: randomUUID(),
      terms: [
        { label: "Down payment", amount: "1000.00", triggerType: "UPFRONT" },
        { label: "Completion", amount: "1500.00", triggerType: "PLAN_ITEM_COMPLETION" },
      ],
    });
    expect(activated).toMatchObject({ agreedTotal: "2500.00" });

    let liveContext = doctorContext();
    const app = express();
    app.use(express.json());
    app.use("/api/treatment-billing", createTreatmentBillingRouter({
      async authenticateRequest() {
        return { context: liveContext, sessionId: randomUUID() };
      },
    }));
    app.use(errorMiddleware);

    const doctorDenied = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(doctorDenied.status).toBe(403);
    expect(doctorDenied.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
    expect(JSON.stringify(doctorDenied.body)).not.toContain("2500.00");
    expect(JSON.stringify(doctorDenied.body)).not.toContain("1000.00");

    liveContext = { ...doctorContext(), permissions: ["treatment_plans.manage", "treatment_plans.view", "patient_accounts.view"] };
    const doctorWithUnexpectedFinancialRead = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(doctorWithUnexpectedFinancialRead.status).toBe(403);
    expect(doctorWithUnexpectedFinancialRead.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
    expect(doctorWithUnexpectedFinancialRead.body).not.toHaveProperty("data");

    liveContext = {
      ...doctorContext(),
      permissions: [
        "treatment_plans.manage",
        "treatment_plans.view",
        "patient_accounts.view",
        "payments.view",
        "treatment_billing.activate",
      ],
    };
    const doctorWithUnexpectedFinancialBundle = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(doctorWithUnexpectedFinancialBundle.status).toBe(403);

    liveContext = receptionContext();
    const authorized = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(authorized.status).toBe(200);
    expect(authorized.body.data).toMatchObject({ agreedTotal: "2500.00" });

    liveContext = financeContext();
    const ownerAuthorized = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(ownerAuthorized.status).toBe(200);
    expect(ownerAuthorized.body.data).toMatchObject({ agreedTotal: "2500.00" });

    liveContext = {
      ...doctorContext(),
      roles: ["FINANCE_VIEWER"],
      permissions: ["finance.viewer.read", "patient_accounts.view"],
    };
    const financeViewerOutsideContract = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(financeViewerOutsideContract.status).toBe(403);

    liveContext = { ...receptionContext(), permissions: ["treatment_billing.activate"] };
    const revoked = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(revoked.status).toBe(403);

    liveContext = { ...receptionContext(), branches: [{ id: randomUUID(), name: "Other branch" }] };
    const wrongBranch = await request(app)
      .get(`/api/treatment-billing/items/${fixture.item.id}`)
      .set({ Authorization: "Bearer synthetic" });
    expect(wrongBranch.status).toBe(403);
    expect(wrongBranch.body.error).toMatchObject({ code: "BRANCH_FORBIDDEN" });
  });

  it("activates a new price-free clinical plan item from the approved catalog, not Doctor input", async () => {
    const fixture = await createApprovedTreatment(11);
    const [catalogService] = await db("services").insert({ clinic_id: clinicId, name: `Synthetic catalog plan service ${randomUUID().slice(0,8)}`, category: "GENERAL", reference_price: "777.00", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_CASE", status: "ACTIVE" }).returning("*");
    await db("treatment_plan_items").where({ id: fixture.item.id }).update({ service_id: catalogService.id, estimated_cost: null, approval_status: "PENDING" });
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);

    const activated:any = await billing.activate(receptionContext(), fixture.item.id, {
      branchId,
      expectedPlanVersion: fixture.plan.version,
      agreedTotal:"777.00",
      acceptanceMethod:"IN_PERSON_ADMINISTRATIVE_RECORD",
      idempotencyKey:randomUUID(),
      terms:[{label:"Catalog treatment upfront",amount:"777.00",triggerType:"UPFRONT"}],
    });

    expect(activated.agreedTotal).toBe("777.00");
    expect(await db("treatment_plan_items").where({id:fixture.item.id}).first("approval_status")).toMatchObject({approval_status:"APPROVED"});
  });

  it("uses the current approved Catalog amount instead of a stale legacy estimate", async () => {
    const fixture = await createApprovedTreatment(11);
    const [catalogService] = await db("services").insert({ clinic_id: clinicId, name: `Synthetic current catalog service ${randomUUID().slice(0, 8)}`, category: "GENERAL", reference_price: "777.00", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_CASE", status: "ACTIVE" }).returning("*");
    await db("treatment_plan_items").where({ id: fixture.item.id }).update({ service_id: catalogService.id, estimated_cost: "200.00", approval_status: "PENDING" });
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const base = {
      branchId,
      expectedPlanVersion: fixture.plan.version,
      acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
    };

    await expect(billing.activate(receptionContext(), fixture.item.id, {
      ...base,
      agreedTotal: "200.00",
      idempotencyKey: `stale-estimate-${fixture.item.id}`,
      terms: [{ label: "Stale legacy estimate", amount: "200.00", triggerType: "UPFRONT" }],
    })).rejects.toMatchObject({ statusCode: 403, code: "TREATMENT_PRICE_OVERRIDE_REQUIRED" });
    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id })).toHaveLength(0);

    const activated: any = await billing.activate(receptionContext(), fixture.item.id, {
      ...base,
      agreedTotal: "777.00",
      idempotencyKey: `current-catalog-${fixture.item.id}`,
      terms: [{ label: "Current approved Catalog", amount: "777.00", triggerType: "UPFRONT" }],
    });
    expect(activated.agreedTotal).toBe("777.00");
  });

  it("blocks Reception from activating a MANUAL_REQUIRED legacy estimate as an approved price", async () => {
    const fixture = await createApprovedTreatment(12);
    const [manualService] = await db("services").insert({
      clinic_id: clinicId,
      name: `Synthetic legacy filling ${randomUUID().slice(0, 8)}`,
      category: "RESTORATIVE",
      reference_price: "200.00",
      pricing_mode: "MANUAL_REQUIRED",
      pricing_unit: "PER_TOOTH",
      status: "ACTIVE",
    }).returning("*");
    await db("treatment_plan_items").where({ id: fixture.item.id }).update({
      service_id: manualService.id,
      estimated_cost: "200.00",
      approval_status: "PENDING",
    });
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const input = {
      branchId,
      expectedPlanVersion: fixture.plan.version,
      agreedTotal: "200.00",
      acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
      idempotencyKey: `legacy-estimate-${fixture.item.id}`,
      terms: [{ label: "Synthetic legacy estimate", amount: "200.00", triggerType: "UPFRONT" }],
    };

    await expect(billing.activate(receptionContext(), fixture.item.id, input))
      .rejects.toMatchObject({ statusCode: 403, code: "TREATMENT_PRICE_OVERRIDE_REQUIRED" });
    await expect(billing.activate(receptionContext(), fixture.item.id, {
      ...input,
      idempotencyKey: `forged-legacy-estimate-${fixture.item.id}`,
      priceOverrideReason: "Forged Reception approval",
    })).rejects.toMatchObject({ statusCode: 403, code: "TREATMENT_PRICE_OVERRIDE_REQUIRED" });

    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id })).toHaveLength(0);
    expect(await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" })).toHaveLength(0);
    expect(await db("finance_idempotency_commands").whereIn("idempotency_key", [
      input.idempotencyKey,
      `forged-legacy-estimate-${fixture.item.id}`,
    ])).toHaveLength(0);
  });

  it("allows an Owner to authorize a MANUAL_REQUIRED amount with a reason and one transactional audit", async () => {
    const fixture = await createApprovedTreatment(13);
    const [manualService] = await db("services").insert({
      clinic_id: clinicId,
      name: `Synthetic Owner-priced filling ${randomUUID().slice(0, 8)}`,
      category: "RESTORATIVE",
      reference_price: "200.00",
      pricing_mode: "MANUAL_REQUIRED",
      pricing_unit: "PER_TOOTH",
      status: "ACTIVE",
    }).returning("*");
    await db("treatment_plan_items").where({ id: fixture.item.id }).update({
      service_id: manualService.id,
      estimated_cost: "200.00",
      approval_status: "PENDING",
    });
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const key = `owner-legacy-estimate-${fixture.item.id}`;
    const input = {
      branchId,
      expectedPlanVersion: fixture.plan.version,
      agreedTotal: "200.00",
      acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
      acceptanceReference: "Synthetic patient acceptance",
      idempotencyKey: key,
      priceOverrideReason: "Synthetic Owner approval after case review",
      terms: [{ label: "Owner-approved treatment", amount: "200.00", triggerType: "UPFRONT" }],
    };

    const [first, replay] = await Promise.all([
      billing.activate(financeContext(), fixture.item.id, input),
      billing.activate(financeContext(), fixture.item.id, input),
    ]) as any[];

    expect(replay.id).toBe(first.id);
    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id })).toHaveLength(1);
    expect(await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" })).toHaveLength(1);
    const audits = await db("audit_logs").where({
      action: "TREATMENT_BILLING_UNIT_ACTIVATED",
      entity_id: first.id,
      actor_user_id: ownerId,
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].metadata).toMatchObject({
      canonicalApprovedPrice: null,
      canonicalPriceSource: "OWNER_EXCEPTION",
      legacyEstimatedPrice: "200.00",
      priceOverride: true,
      priceOverrideReason: "Synthetic Owner approval after case review",
    });
    await expect(billing.activate(receptionContext(), fixture.item.id, input))
      .rejects.toMatchObject({ statusCode: 403, code: "TREATMENT_PRICE_OVERRIDE_REQUIRED" });
    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id })).toHaveLength(1);
    expect(await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" })).toHaveLength(1);
  });

  it("allows only one of two concurrent changed-intent treatment activations", async () => {
    const fixture = await createApprovedTreatment(9);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const key = `canonical-race-${fixture.item.id}`;
    const base = {
      branchId,
      expectedPlanVersion: fixture.plan.version,
      agreedTotal: "2500.00",
      acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
      idempotencyKey: key,
      terms: [{ label: "Full treatment", amount: "2500.00", triggerType: "UPFRONT" }],
    };
    const results = await Promise.allSettled([
      billing.activate(receptionContext(), fixture.item.id, { ...base, acceptanceReference: "Concurrent intent A" }),
      billing.activate(receptionContext(), fixture.item.id, { ...base, acceptanceReference: "Concurrent intent B" }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" }) }),
    ]);
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "TREATMENT_BILLING_ACTIVATION", idempotency_key: key }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
  });

  it("fails closed for partial legacy command state and rolls the command back with activation failure", async () => {
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const legacyUnit = await createApprovedTreatment(8);
    const legacyKey = `legacy-unit-${legacyUnit.item.id}`;
    await db("treatment_billing_units").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: legacyUnit.patientId,
      treatment_plan_item_id: legacyUnit.item.id,
      service_id: serviceId,
      agreed_total: "2500.00",
      acceptance_method: "IN_PERSON_ADMINISTRATIVE_RECORD",
      accepted_by: receptionUserId,
      accepted_at: now,
      activation_idempotency_key: legacyKey,
      created_by: receptionUserId,
    });
    const inputFor = (fixture: Awaited<ReturnType<typeof createApprovedTreatment>>, key: string) => ({
      branchId,
      expectedPlanVersion: fixture.plan.version,
      agreedTotal: "2500.00",
      acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
      idempotencyKey: key,
      terms: [{ label: "Full treatment", amount: "2500.00", triggerType: "UPFRONT" }],
    });
    await expect(billing.activate(receptionContext(), legacyUnit.item.id, inputFor(legacyUnit, legacyKey)))
      .rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const orphanCommand = await createApprovedTreatment(7);
    const orphanKey = `orphan-command-${orphanCommand.item.id}`;
    await db("finance_idempotency_commands").insert({
      clinic_id: clinicId,
      operation_type: "TREATMENT_BILLING_ACTIVATION",
      idempotency_key: orphanKey,
      canonical_version: 1,
      request_fingerprint: "a".repeat(64),
    });
    await expect(billing.activate(receptionContext(), orphanCommand.item.id, inputFor(orphanCommand, orphanKey)))
      .rejects.toMatchObject({ statusCode: 409, code: "IDEMPOTENCY_KEY_REUSE" });

    const rollback = await createApprovedTreatment(6);
    const rollbackKey = `rollback-command-${rollback.item.id}`;
    const [manualRollbackService] = await db("services").insert({
      clinic_id: clinicId,
      name: `Synthetic rollback manual service ${randomUUID().slice(0, 8)}`,
      category: "GENERAL",
      reference_price: "200.00",
      pricing_mode: "MANUAL_REQUIRED",
      pricing_unit: "PER_CASE",
      status: "ACTIVE",
    }).returning("*");
    await db("treatment_plan_items").where({ id: rollback.item.id }).update({
      approval_status: "PENDING",
      service_id: manualRollbackService.id,
      estimated_cost: "200.00",
    });
    await db.raw(`
      CREATE FUNCTION prompt07_reject_billing_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'TREATMENT_BILLING_UNIT_ACTIVATED' THEN
          RAISE EXCEPTION 'synthetic Prompt 07 audit failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER prompt07_reject_billing_audit
      BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION prompt07_reject_billing_audit();
    `);
    try {
      await expect(billing.activate(financeContext(), rollback.item.id, {
        branchId,
        expectedPlanVersion: rollback.plan.version,
        agreedTotal: "200.00",
        acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD",
        idempotencyKey: rollbackKey,
        priceOverrideReason: "Synthetic Owner approval to verify rollback",
        terms: [{ label: "Owner-approved treatment", amount: "200.00", triggerType: "UPFRONT" }],
      })).rejects.toThrow("synthetic Prompt 07 audit failure");
    } finally {
      await db.raw("DROP TRIGGER prompt07_reject_billing_audit ON audit_logs; DROP FUNCTION prompt07_reject_billing_audit();");
    }
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "TREATMENT_BILLING_ACTIVATION", idempotency_key: rollbackKey })).toHaveLength(0);
    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: rollback.item.id })).toHaveLength(0);
    expect(await db("charges").where({ patient_id: rollback.patientId, source: "TREATMENT_PAYMENT_TERM" })).toHaveLength(0);
    expect(await db("treatment_plan_items").where({ id: rollback.item.id }).first()).toMatchObject({ approval_status: "PENDING" });
  });

  it("recognizes approved terms once and keeps PARTIAL → PARTIAL → COMPLETE separate from billing", async () => {
    const fixture = await createApprovedTreatment(16);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const activationInput = { branchId, expectedPlanVersion: fixture.plan.version, agreedTotal: "2500.00", acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD", acceptanceReference: "Synthetic acceptance", idempotencyKey: `billing-${fixture.item.id}`, terms: [{ label: "Down payment", amount: "1000.00", triggerType: "UPFRONT" }, { label: "Completion milestone", amount: "1500.00", triggerType: "PLAN_ITEM_COMPLETION" }] };
    const [unit, concurrentReplay] = await Promise.all([
      billing.activate(receptionContext(), fixture.item.id, activationInput),
      billing.activate(receptionContext(), fixture.item.id, activationInput),
    ]) as any[];
    expect(concurrentReplay.id).toBe(unit.id);
    expect(await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" }).count({ count: "*" }).first()).toMatchObject({ count: "1" });

    const first = await createDraftVisit(fixture.patientId, 1);
    const firstDraft = draftFor(fixture.item, "PARTIAL", randomUUID());
    await expect(db.transaction((trx) => new KnexJourneyRepository(trx).saveVisitDraft(clinicId, first.visit.id, 1, firstDraft, doctorUserId))).rejects.toMatchObject({ code: "TREATMENT_UPFRONT_PAYMENT_REQUIRED" });

    const upfrontCharge = await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" }).first();
    await new FinanceService(new KnexFinanceRepository(db), () => now).postPayment(financeContext(), { patientId: fixture.patientId, branchId, amount: "1000.00", method: "CARD", allocations: [{ chargeId: upfrontCharge.id, amount: "1000.00" }], idempotencyKey: `payment-${fixture.item.id}` });

    let planVersion = 1;
    for (const [index, outcome] of (["PARTIAL", "PARTIAL", "COMPLETE"] as const).entries()) {
      const current = index === 0 ? first : await createDraftVisit(fixture.patientId, index + 1);
      const item = await db("treatment_plan_items").where({ id: fixture.item.id }).first();
      const draft = draftFor(item, outcome, randomUUID());
      await db.transaction(async (trx) => {
        const repository = new KnexJourneyRepository(trx);
        await repository.saveVisitDraft(clinicId, current.visit.id, 1, draft, doctorUserId);
        await repository.completeVisit(clinicId, current.visit.id, 2, doctorUserId, new Date(now.getTime() + (index + 1) * 60 * 60_000));
      });
      planVersion += 1;
      expect((await db("treatment_plans").where({ id: fixture.plan.id }).first()).version).toBe(planVersion);
    }

    const executions = await db("clinical_executions").where({ treatment_plan_item_id: fixture.item.id }).orderBy("performed_at");
    expect(executions.map((row) => row.outcome)).toEqual(["PARTIAL", "PARTIAL", "COMPLETE"]);
    expect((await db("treatment_plan_items").where({ id: fixture.item.id }).first()).execution_status).toBe("COMPLETED");
    const charges = await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" }).orderBy("finalized_at");
    expect(charges.map((row) => row.amount)).toEqual(["1000.00", "1500.00"]);
    expect(await db("charges").where({ patient_id: fixture.patientId, source: "PERFORMED_SERVICE" }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
    expect((await new FinanceService(new KnexFinanceRepository(db), () => now).patientAccount(financeContext(), fixture.patientId)).summary).toMatchObject({ charges: "2500.00", payments: "1000.00", remaining: "1500.00" });
  });

  it("supports the same service on two teeth and an independently authorized repeat on the same tooth", async () => {
    const first = await createApprovedTreatment(16);
    const secondPlan = await db("treatment_plans").where({ id: first.plan.id }).first();
    const [secondItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: secondPlan.id, service_id: serviceId, description: "Independent treatment tooth 26", sequence: 2, status: "PROPOSED", tooth_number: 26, surfaces: [], priority: "NORMAL", estimated_cost: "500.00", approval_status: "APPROVED", execution_status: "PLANNED" }).returning("*");
    const [repeatItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: secondPlan.id, service_id: serviceId, description: "Authorized repeat treatment tooth 16", sequence: 3, status: "PROPOSED", tooth_number: 16, surfaces: [], priority: "NORMAL", estimated_cost: "500.00", approval_status: "APPROVED", execution_status: "PLANNED" }).returning("*");
    const visit = await createDraftVisit(first.patientId, 10);
    const reusedId = randomUUID();
    await db("visit_service_lines").insert([
      { clinic_id: clinicId, visit_id: visit.visit.id, client_line_id: reusedId, treatment_plan_item_id: first.item.id, execution_outcome: "PARTIAL", service_id: serviceId, service_name_snapshot: "Synthetic service", reference_price: "0.00", actual_charge: "0.00", tooth_numbers: [16], surfaces: [] },
      { clinic_id: clinicId, visit_id: visit.visit.id, client_line_id: randomUUID(), treatment_plan_item_id: secondItem.id, execution_outcome: "PARTIAL", service_id: serviceId, service_name_snapshot: "Synthetic service", reference_price: "0.00", actual_charge: "0.00", tooth_numbers: [26], surfaces: [] },
      { clinic_id: clinicId, visit_id: visit.visit.id, client_line_id: randomUUID(), treatment_plan_item_id: repeatItem.id, execution_outcome: "PARTIAL", service_id: serviceId, service_name_snapshot: "Synthetic service", reference_price: "0.00", actual_charge: "0.00", tooth_numbers: [16], surfaces: [] },
    ]);
    expect(await db("visit_service_lines").where({ visit_id: visit.visit.id, service_id: serviceId }).count({ count: "*" }).first()).toMatchObject({ count: "3" });
    const otherVisit = await createDraftVisit(first.patientId, 11);
    await expect(db("visit_service_lines").insert({ clinic_id: clinicId, visit_id: otherVisit.visit.id, client_line_id: reusedId, treatment_plan_item_id: first.item.id, execution_outcome: "PARTIAL", service_id: serviceId, service_name_snapshot: "Synthetic service", reference_price: "0.00", actual_charge: "0.00", tooth_numbers: [16], surfaces: [] })).rejects.toMatchObject({ code: "23505" });
  });

  it("projects each approved ordinary agreement without treating future terms or unapplied credit as settled", async () => {
    const fixture = await createApprovedTreatment(27);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const finance = new FinanceService(new KnexFinanceRepository(db), () => now);
    expect((await finance.patientAccount(receptionContext(), fixture.patientId) as any).ordinaryTreatmentAgreements).toEqual([]);
    const first: any = await billing.activate(receptionContext(), fixture.item.id, { branchId, expectedPlanVersion: fixture.plan.version, agreedTotal: "2500.00", acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD", idempotencyKey: `summary-${fixture.item.id}`, terms: [{ label: "Upfront 1000", amount: "1000.00", triggerType: "UPFRONT" }, { label: "Future fixed date", amount: "1500.00", triggerType: "FIXED_DATE", dueDate: "2036-10-21" }] });
    const countsBeforeRead = await Promise.all([
      db("charges").where({ patient_id: fixture.patientId }).count({ count: "*" }).first(), db("payments").where({ patient_id: fixture.patientId }).count({ count: "*" }).first(),
      db("treatment_payment_terms").where({ billing_unit_id: first.id }).count({ count: "*" }).first(), db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first(),
    ]);
    let account: any = await finance.patientAccount(receptionContext(), fixture.patientId);
    expect(account.ordinaryTreatmentAgreements).toEqual([expect.objectContaining({ id: first.id, agreedTotal: "2500.00", netSettled: "0.00", agreementRemaining: "2500.00", currentlyCollectible: "1000.00", futureTerms: "1500.00" })]);
    expect(account.ordinaryTreatmentAgreements[0].terms).toEqual([
      expect.objectContaining({ amount: "1000.00", status: "DUE", charge: expect.objectContaining({ netSettled: "0.00", remaining: "1000.00" }) }),
      expect.objectContaining({ amount: "1500.00", status: "PLANNED", charge: null }),
    ]);
    await finance.patientAccount(receptionContext(), fixture.patientId);
    const countsAfterRead = await Promise.all([
      db("charges").where({ patient_id: fixture.patientId }).count({ count: "*" }).first(), db("payments").where({ patient_id: fixture.patientId }).count({ count: "*" }).first(),
      db("treatment_payment_terms").where({ billing_unit_id: first.id }).count({ count: "*" }).first(), db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first(),
    ]);
    expect(countsAfterRead).toEqual(countsBeforeRead);

    const upfrontCharge = await db("charges").where({ patient_id: fixture.patientId, treatment_payment_term_id: first.terms[0].id }).first();
    const payment: any = await finance.postPayment(financeContext(), { patientId: fixture.patientId, branchId, amount: "1000.00", method: "CASH", allocations: [{ chargeId: upfrontCharge.id, amount: "1000.00" }], idempotencyKey: `summary-payment-${fixture.item.id}` });
    account = await finance.patientAccount(receptionContext(), fixture.patientId);
    expect(account.ordinaryTreatmentAgreements[0]).toMatchObject({ netSettled: "1000.00", agreementRemaining: "1500.00", currentlyCollectible: "0.00", futureTerms: "1500.00" });

    await finance.receivePrepayment(financeContext(), { patientId: fixture.patientId, branchId, amount: "500.00", method: "CARD", idempotencyKey: `summary-credit-${fixture.item.id}` });
    account = await finance.patientAccount(receptionContext(), fixture.patientId);
    expect(account.summary.credit).toBe("500.00");
    expect(account.ordinaryTreatmentAgreements[0]).toMatchObject({ netSettled: "1000.00", agreementRemaining: "1500.00" });

    const allocation = await db("payment_allocations").where({ payment_id: payment.id, charge_id: upfrontCharge.id }).first();
    await finance.createRefund(financeContext(), { paymentId: payment.id, amount: "200.00", method: "CASH", reason: "Synthetic agreement projection refund", allocations: [{ paymentAllocationId: allocation.id, amount: "200.00" }], idempotencyKey: `summary-refund-${fixture.item.id}` });
    account = await finance.patientAccount(receptionContext(), fixture.patientId);
    expect(account.ordinaryTreatmentAgreements[0]).toMatchObject({ netSettled: "800.00", agreementRemaining: "1700.00", currentlyCollectible: "200.00", futureTerms: "1500.00" });
    expect(account.summary.credit).toBe("500.00");

    const [secondService] = await db("services").insert({ clinic_id: clinicId, name: `Synthetic approved second treatment ${randomUUID().slice(0, 8)}`, category: "GENERAL", reference_price: "500.00", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_TOOTH", status: "ACTIVE" }).returning("*");
    const [secondItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: fixture.plan.id, service_id: secondService.id, description: "Second independent approved treatment", sequence: 2, status: "PROPOSED", tooth_number: 28, surfaces: [], priority: "NORMAL", estimated_cost: "500.00", approval_status: "APPROVED", execution_status: "PLANNED" }).returning("*");
    const second: any = await billing.activate(receptionContext(), secondItem.id, { branchId, expectedPlanVersion: fixture.plan.version, agreedTotal: "500.00", acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD", idempotencyKey: `summary-${secondItem.id}`, terms: [{ label: "Second treatment upfront", amount: "500.00", triggerType: "UPFRONT" }] });
    await createDraftVisit(fixture.patientId, 20);
    account = await finance.patientAccount(receptionContext(), fixture.patientId);
    expect(account.ordinaryTreatmentAgreements).toHaveLength(2);
    expect(account.ordinaryTreatmentAgreements.find((unit: any) => unit.id === first.id)).toMatchObject({ agreementRemaining: "1700.00" });
    expect(account.ordinaryTreatmentAgreements.find((unit: any) => unit.id === second.id)).toMatchObject({ agreementRemaining: "500.00", currentlyCollectible: "500.00" });
    await expect(finance.patientAccount({ ...receptionContext(), branches: [] }, fixture.patientId)).rejects.toMatchObject({ statusCode: 404, code: "PATIENT_NOT_FOUND" });
    await expect(finance.patientAccount(doctorContext(), fixture.patientId)).rejects.toMatchObject({ statusCode: 403 });
    await expect(finance.patientAccount({ ...doctorContext(), roles: ["CALL_CENTER"], permissions: ["patients.view"] }, fixture.patientId)).rejects.toMatchObject({ statusCode: 403 });
  });

  it("keeps GET reads immutable and explicitly recognizes a Cairo calendar date once with actor and branch scope", async () => {
    const fixture = await createApprovedTreatment(24);
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    await billing.activate(receptionContext(), fixture.item.id, { branchId, expectedPlanVersion: fixture.plan.version, agreedTotal: "2500.00", acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD", idempotencyKey: `date-${fixture.item.id}`, terms: [{ label: "Down payment", amount: "1000.00", triggerType: "UPFRONT" }, { label: "Agreed date", amount: "1500.00", triggerType: "FIXED_DATE", dueDate: "2026-10-21" }] });
    expect(await db("charges").where({ patient_id: fixture.patientId }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    const beforeDue = new FinanceService(new KnexFinanceRepository(db), () => new Date("2026-10-20T20:59:59.000Z"));
    expect((await beforeDue.patientAccount(financeContext(), fixture.patientId)).summary.charges).toBe("1000.00");
    const atCairoDate = new FinanceService(new KnexFinanceRepository(db), () => new Date("2026-10-20T21:00:00.000Z"));
    expect((await atCairoDate.patientAccount(financeContext(), fixture.patientId)).summary.charges).toBe("1000.00");
    expect((await atCairoDate.collectionOverview(financeContext())).dueToday.some((row: any) => row.patientId === fixture.patientId)).toBe(false);
    const [first, replay] = await Promise.all([atCairoDate.recognizeFixedDateTerms(financeContext(), { branchId }), atCairoDate.recognizeFixedDateTerms(financeContext(), { branchId })]);
    expect(first.recognized + replay.recognized).toBe(1);
    expect((await atCairoDate.patientAccount(financeContext(), fixture.patientId)).summary.charges).toBe("2500.00");
    expect(await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" }).count({ count: "*" }).first()).toMatchObject({ count: "2" });
    const term = await db("treatment_payment_terms").where({ billing_unit_id: (await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id }).first()).id, trigger_type: "FIXED_DATE" }).first();
    expect(await db("audit_logs").where({ action: "TREATMENT_PAYMENT_TERM_MATURED", entity_id: term.id, actor_user_id: ownerId }).first()).toBeTruthy();

    const otherBranchId = randomUUID();
    await db("branches").insert({ id: otherBranchId, clinic_id: clinicId, name: "Synthetic Other Branch", code: `TB_${randomUUID().slice(0, 8)}`, is_active: true });
    const other = await createApprovedTreatment(25, otherBranchId);
    const multiBranchReception = { ...receptionContext(), branches: [...receptionContext().branches, { id: otherBranchId, name: "Synthetic Other Branch" }] };
    await billing.activate(multiBranchReception, other.item.id, { branchId: otherBranchId, expectedPlanVersion: other.plan.version, agreedTotal: "2500.00", acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD", idempotencyKey: `date-${other.item.id}`, terms: [{ label: "Down payment", amount: "1000.00", triggerType: "UPFRONT" }, { label: "Agreed date", amount: "1500.00", triggerType: "FIXED_DATE", dueDate: "2026-10-21" }] });
    await atCairoDate.recognizeFixedDateTerms(financeContext(), { branchId });
    const otherTerm = await db("treatment_payment_terms as term").join("treatment_billing_units as unit", "unit.id", "term.billing_unit_id").where({ "unit.treatment_plan_item_id": other.item.id, "term.trigger_type": "FIXED_DATE" }).first("term.status");
    expect(otherTerm.status).toBe("PLANNED");
  });

  it("fails closed for direct Plan Item IDs outside the attributable source branch", async () => {
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const otherBranchId = randomUUID();
    await db("branches").insert({ id: otherBranchId, clinic_id: clinicId, name: "Synthetic Billing Scope Branch", code: `TB_${randomUUID().slice(0, 8)}`, is_active: true });
    const fixture = await createApprovedTreatment(29, otherBranchId);
    const activation = { branchId, expectedPlanVersion: fixture.plan.version, agreedTotal: "2500.00", acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD", idempotencyKey: `scoped-${fixture.item.id}`, terms: [{ label: "Scoped upfront", amount: "2500.00", triggerType: "UPFRONT" }] };
    const bothBranches = { ...receptionContext(), branches: [...receptionContext().branches, { id: otherBranchId, name: "Synthetic Billing Scope Branch" }] };
    const otherBranchOnly = { ...receptionContext(), branches: [{ id: otherBranchId, name: "Synthetic Billing Scope Branch" }] };
    const financialSnapshot = async () => ({
      units: Number((await db("treatment_billing_units").where({ treatment_plan_item_id: fixture.item.id }).count({ count: "*" }).first())?.count ?? 0),
      terms: Number((await db("treatment_payment_terms as term").join("treatment_billing_units as unit", "unit.id", "term.billing_unit_id").where({ "unit.treatment_plan_item_id": fixture.item.id }).count({ count: "*" }).first())?.count ?? 0),
      charges: Number((await db("charges").where({ patient_id: fixture.patientId, source: "TREATMENT_PAYMENT_TERM" }).count({ count: "*" }).first())?.count ?? 0),
      audits: Number((await db("audit_logs").where({ entity_type: "TREATMENT_BILLING_UNIT" }).whereRaw("metadata->>'treatmentPlanItemId' = ?", [fixture.item.id]).count({ count: "*" }).first())?.count ?? 0),
    });

    const beforeDenied = await financialSnapshot();
    await expect(billing.get(receptionContext(), fixture.item.id)).rejects.toMatchObject({ statusCode: 403, code: "BRANCH_FORBIDDEN" });
    await expect(billing.activate(receptionContext(), fixture.item.id, activation)).rejects.toMatchObject({ statusCode: 403, code: "BRANCH_FORBIDDEN" });
    await expect(billing.activate(bothBranches, fixture.item.id, activation)).rejects.toMatchObject({ statusCode: 403, code: "BRANCH_FORBIDDEN" });
    expect(await financialSnapshot()).toEqual(beforeDenied);

    const authorizedInput = { ...activation, branchId: otherBranchId };
    const [unit, retry] = await Promise.all([
      billing.activate(bothBranches, fixture.item.id, authorizedInput),
      billing.activate(bothBranches, fixture.item.id, authorizedInput),
    ]) as any[];
    expect(retry.id).toBe(unit.id);
    await expect(billing.activate(receptionContext(), fixture.item.id, activation)).rejects.toMatchObject({ statusCode: 403, code: "BRANCH_FORBIDDEN" });
    await expect(billing.get(receptionContext(), fixture.item.id)).rejects.toMatchObject({ statusCode: 403, code: "BRANCH_FORBIDDEN" });
    expect((await billing.get(otherBranchOnly, fixture.item.id) as any).id).toBe(unit.id);
    expect(await financialSnapshot()).toEqual({ units: 1, terms: 1, charges: 1, audits: 1 });
    await expect(billing.get({ ...otherBranchOnly, clinic: { id: randomUUID(), name: "Other clinic" } }, fixture.item.id)).rejects.toMatchObject({ statusCode: 404, code: "TREATMENT_PLAN_ITEM_NOT_FOUND" });

    const visitPriority = await createApprovedTreatment(30, otherBranchId);
    await db("orthodontic_cases").insert({ clinic_id: clinicId, patient_id: visitPriority.patientId, origin_branch_id: branchId, responsible_doctor_id: doctorId, treatment_plan_id: visitPriority.plan.id, diagnosis_summary: "Synthetic conflicting branch attribution", status: "ACTIVE", created_by: doctorUserId });
    expect(await billing.get(otherBranchOnly, visitPriority.item.id)).toBeNull();
    await expect(billing.get(receptionContext(), visitPriority.item.id)).rejects.toMatchObject({ statusCode: 403, code: "BRANCH_FORBIDDEN" });

    const fallback = await createApprovedTreatment(31, otherBranchId);
    await db("treatment_plans").where({ id: fallback.plan.id }).update({ source_visit_id: null });
    await db("orthodontic_cases").insert({ clinic_id: clinicId, patient_id: fallback.patientId, origin_branch_id: otherBranchId, responsible_doctor_id: doctorId, treatment_plan_id: fallback.plan.id, diagnosis_summary: "Synthetic attributable orthodontic plan", status: "ACTIVE", created_by: doctorUserId });
    expect(await billing.get(otherBranchOnly, fallback.item.id)).toBeNull();

    const legacy = await createApprovedTreatment(32, branchId);
    await db("treatment_plans").where({ id: legacy.plan.id }).update({ source_visit_id: null });
    await expect(billing.get(receptionContext(), legacy.item.id)).rejects.toMatchObject({ statusCode: 409, code: "TREATMENT_BRANCH_UNATTRIBUTABLE" });
  });

  it("denies unauthorized activation while allowing only independently accepted orthodontic add-ons", async () => {
    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const inputFor = (fixture: any, overrides: Record<string, unknown> = {}) => ({ branchId, expectedPlanVersion: fixture.plan.version, agreedTotal: "2500.00", acceptanceMethod: "IN_PERSON_ADMINISTRATIVE_RECORD", idempotencyKey: randomUUID(), terms: [{ label: "Full", amount: "2500.00", triggerType: "UPFRONT" }], ...overrides });
    const doctorFixture = await createApprovedTreatment(11);
    await expect(billing.activate(doctorContext(), doctorFixture.item.id, inputFor(doctorFixture))).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    const callCenter = { ...receptionContext(), roles: ["CALL_CENTER"] as AuthContext["roles"], permissions: ["treatment_billing.activate"] };
    await expect(billing.activate(callCenter, doctorFixture.item.id, inputFor(doctorFixture))).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    const wrongBranch = await createApprovedTreatment(12);
    await expect(billing.activate(receptionContext(), wrongBranch.item.id, inputFor(wrongBranch, { branchId: randomUUID() }))).rejects.toMatchObject({ statusCode: 403, code: "BRANCH_FORBIDDEN" });
    const tampered = await createApprovedTreatment(13);
    await expect(billing.activate(receptionContext(), tampered.item.id, inputFor(tampered, { agreedTotal: "2400.00", terms: [{ label: "Full", amount: "2400.00", triggerType: "UPFRONT" }] }))).rejects.toMatchObject({ statusCode: 403, code: "TREATMENT_PRICE_OVERRIDE_REQUIRED" });
    const ownerOverride = await createApprovedTreatment(23);
    const overridden: any = await billing.activate(financeContext(), ownerOverride.item.id, inputFor(ownerOverride, { agreedTotal: "2400.00", priceOverrideReason: "Synthetic approved exception", terms: [{ label: "Full", amount: "2400.00", triggerType: "UPFRONT" }] }));
    const overrideAudit = await db("audit_logs").where({ action: "TREATMENT_BILLING_UNIT_ACTIVATED", entity_id: overridden.id, actor_user_id: ownerId }).first();
    expect(overrideAudit.metadata).toMatchObject({ priceOverride: true, priceOverrideReason: "Synthetic approved exception", canonicalApprovedPrice: "2500.00", canonicalPriceSource: "APPROVED_CATALOG" });
    const stale = await createApprovedTreatment(14);
    await expect(billing.activate(receptionContext(), stale.item.id, inputFor(stale, { expectedPlanVersion: Number(stale.plan.version) + 1 }))).rejects.toMatchObject({ statusCode: 409, code: "TREATMENT_PLAN_VERSION_CONFLICT" });
    const ortho = await createApprovedTreatment(15);
    const [orthodonticCase] = await db("orthodontic_cases").insert({ clinic_id: clinicId, patient_id: ortho.patientId, origin_branch_id: branchId, responsible_doctor_id: doctorId, treatment_plan_id: ortho.plan.id, diagnosis_summary: "Synthetic orthodontic case", status: "ACTIVE", created_by: doctorUserId }).returning("*");
    await expect(billing.activate(receptionContext(), ortho.item.id, inputFor(ortho))).rejects.toMatchObject({ statusCode: 409, code: "ORTHODONTIC_AGREEMENT_REQUIRED" });

    await db.transaction(async (trx) => {
      const [createdAgreement] = await trx("orthodontic_financial_agreements").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: ortho.patientId, orthodontic_case_id: orthodonticCase.id, responsible_doctor_id: doctorId, agreement_number: `ORT-SYN-${randomUUID().slice(0, 8)}`, status: "ACTIVE", current_version: 1, activation_idempotency_key: randomUUID(), created_by: ownerId }).returning("*");
      const [createdVersion] = await trx("orthodontic_agreement_versions").insert({ clinic_id: clinicId, agreement_id: createdAgreement.id, version: 1, status: "ACTIVE", pricing_method: "FIXED_MONTHLY", agreed_total: "11700.00", down_payment_amount: "900.00", monthly_installment_count: 12, monthly_installment_amount: "900.00", final_payment_amount: "0.00", final_due_type: "NONE", payment_mode: "DOWN_PAYMENT_INSTALLMENTS", due_basis: "QUALIFYING_ATTENDANCE", created_by: ownerId }).returning("*");
      await trx("orthodontic_agreement_obligations").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: ortho.patientId, agreement_id: createdAgreement.id, agreement_version_id: createdVersion.id, obligation_type: "MONTHLY_INSTALLMENT", sequence: 1, label: "Synthetic attendance obligations", amount: "11700.00", due_type: "ATTENDANCE" });
      await trx("orthodontic_agreement_scope_items").insert({ clinic_id: clinicId, agreement_version_id: createdVersion.id, service_id: serviceId, description: "Included orthodontic treatment", billing_relationship: "INCLUDED_IN_AGREEMENT" });
    });
    await expect(billing.activate(receptionContext(), ortho.item.id, inputFor(ortho))).rejects.toMatchObject({ statusCode: 409, code: "TREATMENT_INCLUDED_IN_ACTIVE_AGREEMENT" });

    const [additionalService] = await db("services").insert({ clinic_id: clinicId, name: `Synthetic temporary restoration ${randomUUID().slice(0, 8)}`, reference_price: "1221.00", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_TOOTH", status: "ACTIVE" }).returning("*");
    const [additionalItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: ortho.plan.id, service_id: additionalService.id, description: "Independent temporary restoration", sequence: 2, status: "PROPOSED", tooth_number: 26, surfaces: [], priority: "NORMAL", estimated_cost: "1221.00", approval_status: "PENDING", execution_status: "PLANNED" }).returning("*");
    const additional = await billing.activate(receptionContext(), additionalItem.id, inputFor({ ...ortho, item: additionalItem }, { agreedTotal: "1221.00", terms: [{ label: "Temporary restoration", amount: "1221.00", triggerType: "UPFRONT" }] }));
    expect(additional).toMatchObject({ treatmentPlanItemId: additionalItem.id, agreedTotal: "1221.00" });
    expect(await db("charges").where({ patient_id: ortho.patientId, source: "TREATMENT_PAYMENT_TERM" }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
  });
});
