import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../shared/database/knex";
import { AppError } from "../shared/errors/appError";
import { errorMiddleware } from "../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../shared/middleware/auth.middleware";
import { KnexAuthRepository } from "./auth/infrastructure/knex-auth.repository";
import { JourneyService } from "./journey/application/journey.service";
import { KnexJourneyRepository } from "./journey/infrastructure/knex-journey.repository";
import { createJourneyRouter } from "./journey/journey.routes";
import { ReportService } from "./reports/report.service";
import { createReportRouter } from "./reports/report.routes";
import { ScheduleService } from "./schedules/application/schedule.service";
import { KnexScheduleRepository } from "./schedules/infrastructure/knex-schedule.repository";
import { createSupplierModule } from "./suppliers/supplier.factory";
import { createSupplierRouter } from "./suppliers/supplier.routes";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../scripts/test-database-guard") as {
  assertSafeTestDatabase: () => string;
};
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("P1 Batch 03 cross-branch read isolation", () => {
  const clinicId = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const categoryId = randomUUID();
  const serviceId = randomUUID();
  const supplierId = randomUUID();
  const itemId = randomUUID();
  const now = new Date("2026-11-13T10:00:00.000Z");
  const users = {
    ownerWide: randomUUID(),
    ownerA: randomUUID(),
    ownerB: randomUUID(),
    receptionA: randomUUID(),
    viewerA: randomUUID(),
    doctorA: randomUUID(),
    doctorB: randomUUID(),
    doctorBoth: randomUUID(),
  };
  const doctorProfiles: Record<"doctorA" | "doctorB" | "doctorBoth", string> = {
    doctorA: randomUUID(),
    doctorB: randomUUID(),
    doctorBoth: randomUUID(),
  };
  const roles: Record<"OWNER" | "RECEPTION" | "FINANCE_VIEWER" | "DOCTOR", string> = {
    OWNER: randomUUID(),
    RECEPTION: randomUUID(),
    FINANCE_VIEWER: randomUUID(),
    DOCTOR: randomUUID(),
  };
  const authRepository = new KnexAuthRepository();
  const tokenUsers = new Map(Object.entries(users).map(([token, id]) => [token, id]));
  const authenticator: RequestAuthenticator = {
    async authenticateRequest(token) {
      const userId = tokenUsers.get(token);
      if (!userId) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      const context = await authRepository.getAuthContext(userId);
      if (!context?.isActive) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      return { context, sessionId: `batch03-${token}` };
    },
  };
  const journey = new JourneyService(
    new KnexJourneyRepository(db),
    new ScheduleService(new KnexScheduleRepository(db)),
    () => now,
  );
  const reports = new ReportService(undefined, () => now);
  const app = express();
  app.use(express.json());
  app.use("/api/journey", createJourneyRouter(authenticator, journey));
  app.use("/api/reports", createReportRouter(authenticator));
  app.use("/api/suppliers", createSupplierRouter(authenticator, createSupplierModule()));
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  const patientIds: Record<"A" | "B", string> = { A: randomUUID(), B: randomUUID() };
  const appointmentIds: Record<string, string> = {};
  const visitIds: Record<"A" | "B", string> = { A: randomUUID(), B: randomUUID() };
  const chargeIds: Record<"A" | "B", string> = { A: randomUUID(), B: randomUUID() };
  const adjustmentIds: Record<"A" | "B", string> = { A: randomUUID(), B: randomUUID() };
  const receiptIds: Record<"A" | "B", string> = { A: randomUUID(), B: randomUUID() };
  const attributionAdjustmentIds: Record<"visitOnlyA" | "examOnlyA" | "termOnlyA" | "agreeA" | "conflictAB" | "noSource" | "missingVisitWithExamA", string> = {
    visitOnlyA: randomUUID(),
    examOnlyA: randomUUID(),
    termOnlyA: randomUUID(),
    agreeA: randomUUID(),
    conflictAB: randomUUID(),
    noSource: randomUUID(),
    missingVisitWithExamA: randomUUID(),
  };
  const rolePermissionIds: Record<string, string> = {};

  const bearer = (token: keyof typeof users) => ({ Authorization: `Bearer ${token}` });
  const userContext = async (key: keyof typeof users) => {
    const context = await authRepository.getAuthContext(users[key]);
    if (!context?.isActive) throw new Error(`Missing synthetic auth context for ${key}`);
    return context;
  };
  const createAppointment = async (key: string, patientId: string, branchId: string, doctorId: string, start: string) => {
    const id = randomUUID();
    appointmentIds[key] = id;
    await db("appointments").insert({
      id,
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patientId,
      doctor_id: doctorId,
      planned_start_at: start,
      planned_end_at: new Date(new Date(start).getTime() + 30 * 60_000),
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "ORTHODONTIC_FOLLOW_UP",
      journey_state: "COMPLETED",
      idempotency_key: `batch03-appointment-${key}`,
      created_by: users.ownerWide,
    });
    return id;
  };

  beforeAll(async () => {
    await db("clinics").insert({ id: clinicId, name: "Synthetic Branch Isolation Clinic", code: `B03_${clinicId.slice(0, 8)}`, timezone: "Africa/Cairo", is_active: true });
    await db("branches").insert([
      { id: branchA, clinic_id: clinicId, name: "Synthetic Branch A", code: "B03_A", is_active: true },
      { id: branchB, clinic_id: clinicId, name: "Synthetic Branch B", code: "B03_B", is_active: true },
    ]);
    await db("users").insert(Object.entries(users).map(([key, id]) => ({
      id,
      clinic_id: clinicId,
      username: `batch03.${key}.${id.slice(0, 8)}`,
      email: `batch03.${key}.${id.slice(0, 8)}@example.invalid`,
      display_name: `Synthetic ${key}`,
      status: "ACTIVE",
    })));
    await db("roles").insert(Object.entries(roles).map(([code, id]) => ({
      id,
      clinic_id: clinicId,
      code,
      name: `Synthetic ${code}`,
      is_active: true,
    })));
    const permissionCodes = [
      "payments.view",
      "expenses.view",
      "cash_movements.view",
      "reports.view",
      "goods_receipts.view",
      "finance.viewer.read",
      "visits.view",
      "clinical.visit.view",
    ];
    const permissionRows = await db("permissions").select("id", "code").whereIn("code", permissionCodes);
    for (const row of permissionRows) rolePermissionIds[row.code] = row.id;
    const mappings = [
      ...["payments.view", "expenses.view", "cash_movements.view", "reports.view", "goods_receipts.view"].map((code) => ({ clinic_id: clinicId, role_id: roles.OWNER, permission_id: rolePermissionIds[code] })),
      ...["payments.view", "expenses.view", "cash_movements.view"].map((code) => ({ clinic_id: clinicId, role_id: roles.RECEPTION, permission_id: rolePermissionIds[code] })),
      { clinic_id: clinicId, role_id: roles.FINANCE_VIEWER, permission_id: rolePermissionIds["finance.viewer.read"] },
      ...["visits.view", "clinical.visit.view"].map((code) => ({ clinic_id: clinicId, role_id: roles.DOCTOR, permission_id: rolePermissionIds[code] })),
    ];
    expect(mappings.every((row) => Boolean(row.permission_id))).toBe(true);
    await db("role_permissions").insert(mappings);
    await db("user_roles").insert([
      { clinic_id: clinicId, user_id: users.ownerWide, role_id: roles.OWNER },
      { clinic_id: clinicId, user_id: users.ownerA, role_id: roles.OWNER },
      { clinic_id: clinicId, user_id: users.ownerB, role_id: roles.OWNER },
      { clinic_id: clinicId, user_id: users.receptionA, role_id: roles.RECEPTION },
      { clinic_id: clinicId, user_id: users.viewerA, role_id: roles.FINANCE_VIEWER },
      { clinic_id: clinicId, user_id: users.doctorA, role_id: roles.DOCTOR },
      { clinic_id: clinicId, user_id: users.doctorB, role_id: roles.DOCTOR },
      { clinic_id: clinicId, user_id: users.doctorBoth, role_id: roles.DOCTOR },
    ]);
    await db("user_branches").insert([
      { clinic_id: clinicId, user_id: users.ownerWide, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.ownerWide, branch_id: branchB },
      { clinic_id: clinicId, user_id: users.ownerA, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.ownerB, branch_id: branchB },
      { clinic_id: clinicId, user_id: users.receptionA, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.viewerA, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.doctorA, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.doctorB, branch_id: branchB },
      { clinic_id: clinicId, user_id: users.doctorBoth, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.doctorBoth, branch_id: branchB },
    ]);
    const doctorEmployees = await db("employees").insert([
      { clinic_id: clinicId, user_id: users.doctorA, full_name: "Synthetic Doctor A", employment_status: "ACTIVE", created_by: users.ownerWide, updated_by: users.ownerWide },
      { clinic_id: clinicId, user_id: users.doctorB, full_name: "Synthetic Doctor B", employment_status: "ACTIVE", created_by: users.ownerWide, updated_by: users.ownerWide },
      { clinic_id: clinicId, user_id: users.doctorBoth, full_name: "Synthetic Doctor Both", employment_status: "ACTIVE", created_by: users.ownerWide, updated_by: users.ownerWide },
    ]).returning(["id", "user_id"]);
    await db("doctor_profiles").insert(doctorEmployees.map((employee) => ({
      id: employee.user_id === users.doctorA ? doctorProfiles.doctorA : employee.user_id === users.doctorB ? doctorProfiles.doctorB : doctorProfiles.doctorBoth,
      clinic_id: clinicId,
      employee_id: employee.id,
      specialty: "ORTHODONTICS",
      status: "ACTIVE",
    })));
    await db("patients").insert([
      { id: patientIds.A, clinic_id: clinicId, file_number: `B03-A-${patientIds.A.slice(0, 8)}`, full_name: "Synthetic Patient A", phone: "01000000301", normalized_phone: "201000000301", status: "ACTIVE", created_by: users.ownerWide, updated_by: users.ownerWide },
      { id: patientIds.B, clinic_id: clinicId, file_number: `B03-B-${patientIds.B.slice(0, 8)}`, full_name: "Synthetic Patient B", phone: "01000000302", normalized_phone: "201000000302", status: "ACTIVE", created_by: users.ownerWide, updated_by: users.ownerWide },
    ]);
    await db("services").insert({ id: serviceId, clinic_id: clinicId, name: "Synthetic Branch Service", reference_price: "100.00", status: "ACTIVE" });
    await db("expense_categories").insert({ id: categoryId, clinic_id: clinicId, name: "Synthetic Branch Category", status: "ACTIVE" });

    await createAppointment("A-doctorA", patientIds.A, branchA, doctorProfiles.doctorA, "2026-11-13T08:00:00.000Z");
    await createAppointment("B-doctorA", patientIds.B, branchB, doctorProfiles.doctorA, "2026-11-13T09:00:00.000Z");
    await createAppointment("A-doctorBoth", patientIds.A, branchA, doctorProfiles.doctorBoth, "2026-11-14T08:00:00.000Z");
    await createAppointment("B-doctorBoth", patientIds.B, branchB, doctorProfiles.doctorBoth, "2026-11-14T09:00:00.000Z");
    await createAppointment("A-doctorB", patientIds.A, branchA, doctorProfiles.doctorB, "2026-11-15T08:00:00.000Z");
    await createAppointment("B-doctorB", patientIds.B, branchB, doctorProfiles.doctorB, "2026-11-15T09:00:00.000Z");
    await createAppointment("A-source-recovery", patientIds.A, branchA, doctorProfiles.doctorA, "2026-11-16T08:00:00.000Z");
    await createAppointment("B-source-recovery", patientIds.B, branchB, doctorProfiles.doctorA, "2026-11-16T09:00:00.000Z");

    await db("orthodontic_cases").insert([
      { clinic_id: clinicId, patient_id: patientIds.A, origin_branch_id: branchA, responsible_doctor_id: doctorProfiles.doctorA, diagnosis_summary: "Synthetic Doctor A case A", clinical_stage: "ASSESSMENT", clinical_progress_status: "PREPARATION", status: "ACTIVE", created_by: users.doctorA },
      { clinic_id: clinicId, patient_id: patientIds.B, origin_branch_id: branchB, responsible_doctor_id: doctorProfiles.doctorA, diagnosis_summary: "Synthetic Doctor A case B", clinical_stage: "ASSESSMENT", clinical_progress_status: "PREPARATION", status: "ACTIVE", created_by: users.doctorA },
      { clinic_id: clinicId, patient_id: patientIds.A, origin_branch_id: branchA, responsible_doctor_id: doctorProfiles.doctorBoth, diagnosis_summary: "Synthetic Multi-branch case A", clinical_stage: "ASSESSMENT", clinical_progress_status: "COMPLETED", status: "COMPLETED", created_by: users.doctorBoth },
      { clinic_id: clinicId, patient_id: patientIds.B, origin_branch_id: branchB, responsible_doctor_id: doctorProfiles.doctorBoth, diagnosis_summary: "Synthetic Multi-branch case B", clinical_stage: "ASSESSMENT", clinical_progress_status: "COMPLETED", status: "COMPLETED", created_by: users.doctorBoth },
      { clinic_id: clinicId, patient_id: patientIds.A, origin_branch_id: branchA, responsible_doctor_id: doctorProfiles.doctorB, diagnosis_summary: "Synthetic Doctor B case A", clinical_stage: "ASSESSMENT", clinical_progress_status: "DISCONTINUED", status: "CANCELLED", created_by: users.doctorB },
      { clinic_id: clinicId, patient_id: patientIds.B, origin_branch_id: branchB, responsible_doctor_id: doctorProfiles.doctorB, diagnosis_summary: "Synthetic Doctor B case B", clinical_stage: "ASSESSMENT", clinical_progress_status: "DISCONTINUED", status: "CANCELLED", created_by: users.doctorB },
    ]);

    for (const [key, branchId, patientId, doctorId, visitId, chargeId] of [
      ["A", branchA, patientIds.A, doctorProfiles.doctorA, visitIds.A, chargeIds.A],
      ["B", branchB, patientIds.B, doctorProfiles.doctorA, visitIds.B, chargeIds.B],
    ] as const) {
      const appointmentId = appointmentIds[`${key}-doctorA`];
      await db("visits").insert({ id: visitId, clinic_id: clinicId, branch_id: branchId, appointment_id: appointmentId, patient_id: patientId, doctor_id: doctorId, status: "COMPLETED", version: 1, started_at: now, ended_at: now });
      const lineId = randomUUID();
      await db("visit_service_lines").insert({ id: lineId, clinic_id: clinicId, visit_id: visitId, service_id: serviceId, service_name_snapshot: `Synthetic Service ${key}`, reference_price: "100.00", actual_charge: "100.00", tooth_numbers: [], surfaces: [] });
      await db("charges").insert({ id: chargeId, clinic_id: clinicId, patient_id: patientId, visit_id: visitId, service_line_id: lineId, doctor_id: doctorId, service_id: serviceId, service_name_snapshot: `Synthetic Service ${key}`, amount: "100.00", finalized_at: now, source: "PERFORMED_SERVICE", status: "ACTIVE" });
      await db("financial_adjustments").insert({ id: adjustmentIds[key], clinic_id: clinicId, patient_id: patientId, charge_id: chargeId, reference_number: `ADJ-B03-${key}`, adjustment_type: "DISCOUNT", before_effective_amount: "100.00", delta_amount: "-10.00", after_effective_amount: "90.00", reason: `Synthetic adjustment ${key}`, idempotency_key: `batch03-adjustment-${key}`, created_by: users.ownerWide, created_at: now });
    }

    let attributionSequence = 0;
    const createAttributionPatient = async (label: string) => {
      const id = randomUUID();
      await db("patients").insert({
        id,
        clinic_id: clinicId,
        file_number: `B03-${label}-${id.slice(0, 8)}`,
        full_name: `Synthetic Attribution ${label}`,
        phone: `0109${String(attributionSequence).padStart(7, "0")}`,
        normalized_phone: `20109${String(attributionSequence).padStart(7, "0")}`,
        status: "ACTIVE",
        created_by: users.ownerWide,
        updated_by: users.ownerWide,
      });
      return id;
    };
    const createAttributionAppointment = async (patientId: string, branchId: string, label: string, purpose: "DENTAL_EXAM" | "TREATMENT_SESSION") => {
      attributionSequence += 1;
      const start = new Date(Date.UTC(2038, 0, 1, 8 + attributionSequence, 0, 0));
      const [appointment] = await db("appointments").insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        doctor_id: doctorProfiles.doctorA,
        planned_start_at: start,
        planned_end_at: new Date(start.getTime() + 30 * 60_000),
        planned_duration_minutes: 30,
        source: "RECEPTION",
        purpose,
        journey_state: "COMPLETED",
        idempotency_key: `batch03-attribution-${label}`,
        created_by: users.ownerWide,
      }).returning("*");
      return appointment;
    };
    const createAttributionVisit = async (patientId: string, branchId: string, label: string) => {
      const appointment = await createAttributionAppointment(patientId, branchId, `${label}-visit`, "TREATMENT_SESSION");
      const [visit] = await db("visits").insert({
        clinic_id: clinicId,
        branch_id: branchId,
        appointment_id: appointment.id,
        patient_id: patientId,
        doctor_id: doctorProfiles.doctorA,
        status: "COMPLETED",
        version: 1,
        started_at: appointment.planned_start_at,
        ended_at: appointment.planned_end_at,
      }).returning("*");
      return visit;
    };
    const createAttributionExam = async (patientId: string, branchId: string, label: string) => {
      const appointment = await createAttributionAppointment(patientId, branchId, `${label}-exam`, "DENTAL_EXAM");
      const [exam] = await db("patient_initial_examinations").insert({
        clinic_id: clinicId,
        patient_id: patientId,
        appointment_id: appointment.id,
        exam_kind: "DENTAL_EXAM",
        source: "ATTENDANCE",
        fee_amount: "150.00",
        outcome_status: "PENDING",
        verified_by: users.ownerWide,
      }).returning("*");
      return exam;
    };
    const createAdjustment = async (label: keyof typeof attributionAdjustmentIds, patientId: string, chargeFields: Record<string, unknown>, bypassForeignKeys = false) => {
      const chargeId = randomUUID();
      const write = async (connection: typeof db) => {
        await connection("charges").insert({
          id: chargeId,
          clinic_id: clinicId,
          patient_id: patientId,
          service_name_snapshot: `Synthetic ${label}`,
          amount: "100.00",
          finalized_at: now,
          status: "ACTIVE",
          ...chargeFields,
        });
        await connection("financial_adjustments").insert({
          id: attributionAdjustmentIds[label],
          clinic_id: clinicId,
          patient_id: patientId,
          charge_id: chargeId,
          reference_number: `ADJ-B03-${label}`,
          adjustment_type: "DISCOUNT",
          before_effective_amount: "100.00",
          delta_amount: "-10.00",
          after_effective_amount: "90.00",
          reason: `BH06 attribution ${label}`,
          idempotency_key: `batch03-attribution-adjustment-${label}`,
          created_by: users.ownerWide,
          created_at: now,
        });
      };
      if (!bypassForeignKeys) return write(db);
      await db.transaction(async (trx) => {
        await trx.raw("set local session_replication_role = replica");
        await write(trx as typeof db);
      });
    };

    const visitOnlyPatient = await createAttributionPatient("visit-only-a");
    const visitOnlyA = await createAttributionVisit(visitOnlyPatient, branchA, "visit-only-a");
    await createAdjustment("visitOnlyA", visitOnlyPatient, { source: "APPROVED_ADJUSTMENT", visit_id: visitOnlyA.id });

    const examOnlyPatient = await createAttributionPatient("exam-only-a");
    const examOnlyA = await createAttributionExam(examOnlyPatient, branchA, "exam-only-a");
    await createAdjustment("examOnlyA", examOnlyPatient, { source: "APPROVED_ADJUSTMENT", initial_examination_id: examOnlyA.id });

    const termOnlyPatient = await createAttributionPatient("term-only-a");
    const termSourceVisit = await createAttributionVisit(termOnlyPatient, branchA, "term-only-a-plan");
    const [termPlan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: termOnlyPatient, doctor_id: doctorProfiles.doctorA, source_visit_id: termSourceVisit.id, status: "PROPOSED", version: 1, created_by: users.doctorA }).returning("*");
    const [termItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: termPlan.id, service_id: serviceId, description: "Synthetic term-only treatment", sequence: 1, status: "PROPOSED", tooth_number: 11, surfaces: [], priority: "NORMAL", estimated_cost: "100.00", approval_status: "APPROVED", execution_status: "PLANNED" }).returning("*");
    const [termUnit] = await db("treatment_billing_units").insert({ clinic_id: clinicId, branch_id: branchA, patient_id: termOnlyPatient, treatment_plan_item_id: termItem.id, service_id: serviceId, agreed_total: "100.00", acceptance_method: "SYNTHETIC_TEST", accepted_by: users.ownerWide, accepted_at: now, activation_idempotency_key: "batch03-term-unit-a", created_by: users.ownerWide }).returning("*");
    const [term] = await db("treatment_payment_terms").insert({ clinic_id: clinicId, billing_unit_id: termUnit.id, sequence: 1, label: "Synthetic upfront", amount: "100.00", trigger_type: "UPFRONT", status: "DUE", recognized_at: now }).returning("*");
    await createAdjustment("termOnlyA", termOnlyPatient, { source: "TREATMENT_PAYMENT_TERM", treatment_payment_term_id: term.id, doctor_id: doctorProfiles.doctorA, service_id: serviceId });

    const agreePatient = await createAttributionPatient("agree-a");
    const agreeVisit = await createAttributionVisit(agreePatient, branchA, "agree-a");
    const agreeExam = await createAttributionExam(agreePatient, branchA, "agree-a");
    await createAdjustment("agreeA", agreePatient, { source: "APPROVED_ADJUSTMENT", visit_id: agreeVisit.id, initial_examination_id: agreeExam.id });

    const conflictPatient = await createAttributionPatient("conflict-ab");
    const conflictVisit = await createAttributionVisit(conflictPatient, branchA, "conflict-ab");
    const conflictExam = await createAttributionExam(conflictPatient, branchB, "conflict-ab");
    await createAdjustment("conflictAB", conflictPatient, { source: "APPROVED_ADJUSTMENT", visit_id: conflictVisit.id, initial_examination_id: conflictExam.id });

    const noSourcePatient = await createAttributionPatient("no-source");
    await createAdjustment("noSource", noSourcePatient, { source: "APPROVED_ADJUSTMENT" });

    const missingPatient = await createAttributionPatient("missing-visit-exam-a");
    const missingExam = await createAttributionExam(missingPatient, branchA, "missing-visit-exam-a");
    await createAdjustment("missingVisitWithExamA", missingPatient, { source: "APPROVED_ADJUSTMENT", visit_id: randomUUID(), initial_examination_id: missingExam.id }, true);
    await db("payments").insert([
      { clinic_id: clinicId, branch_id: branchA, patient_id: patientIds.A, amount: "10.00", method: "CARD", status: "REVERSED", reference_number: "PAY-B03-A", idempotency_key: "batch03-payment-A", created_by: users.ownerWide, occurred_at: now },
      { clinic_id: clinicId, branch_id: branchB, patient_id: patientIds.B, amount: "20.00", method: "CARD", status: "REVERSED", reference_number: "PAY-B03-B", idempotency_key: "batch03-payment-B", created_by: users.ownerWide, occurred_at: now },
    ]);
    await db("expenses").insert([
      { clinic_id: clinicId, branch_id: branchA, category_id: categoryId, amount: "11.00", method: "CARD", description: "Synthetic expense A", status: "POSTED", reference_number: "EXP-B03-A", idempotency_key: "batch03-expense-A", created_by: users.ownerWide, occurred_at: now },
      { clinic_id: clinicId, branch_id: branchB, category_id: categoryId, amount: "22.00", method: "CARD", description: "Synthetic expense B", status: "POSTED", reference_number: "EXP-B03-B", idempotency_key: "batch03-expense-B", created_by: users.ownerWide, occurred_at: now },
    ]);
    await db("cash_movements").insert([
      { clinic_id: clinicId, branch_id: branchA, direction: "IN", amount: "12.00", reason: "Synthetic movement A", status: "POSTED", reference_number: "CSH-B03-A", idempotency_key: "batch03-cash-A", created_by: users.ownerWide, occurred_at: now },
      { clinic_id: clinicId, branch_id: branchB, direction: "IN", amount: "23.00", reason: "Synthetic movement B", status: "POSTED", reference_number: "CSH-B03-B", idempotency_key: "batch03-cash-B", created_by: users.ownerWide, occurred_at: now },
    ]);

    await db("follow_up_tasks").insert([
      { clinic_id: clinicId, branch_id: branchA, patient_id: patientIds.A, source_appointment_id: appointmentIds["A-doctorA"], preferred_doctor_id: doctorProfiles.doctorA, specialization: "ORTHODONTICS", booking_purpose: "ORTHODONTIC_FOLLOW_UP", request_source: "DOCTOR_RECOMMENDATION", due_date: "2026-11-13", reason: "Synthetic due A", reason_type: "CLINICAL_RECOMMENDATION", status: "OPEN", created_by: users.doctorA },
      { clinic_id: clinicId, branch_id: branchB, patient_id: patientIds.B, source_appointment_id: appointmentIds["B-doctorA"], preferred_doctor_id: doctorProfiles.doctorA, specialization: "ORTHODONTICS", booking_purpose: "ORTHODONTIC_FOLLOW_UP", request_source: "DOCTOR_RECOMMENDATION", due_date: "2026-11-13", reason: "Synthetic due B", reason_type: "CLINICAL_RECOMMENDATION", status: "OPEN", created_by: users.doctorA },
      { clinic_id: clinicId, branch_id: branchA, patient_id: patientIds.A, source_appointment_id: appointmentIds["A-source-recovery"], linked_appointment_id: appointmentIds["B-doctorBoth"], preferred_doctor_id: doctorProfiles.doctorA, specialization: "ORTHODONTICS", booking_purpose: "ORTHODONTIC_FOLLOW_UP", request_source: "NO_SHOW", due_date: "2026-11-13", reason: "Synthetic recovery A", reason_type: "NO_SHOW", status: "COMPLETED", created_by: users.doctorA, completed_by: users.ownerWide, completed_at: now },
      { clinic_id: clinicId, branch_id: branchB, patient_id: patientIds.B, source_appointment_id: appointmentIds["B-source-recovery"], linked_appointment_id: appointmentIds["B-doctorBoth"], preferred_doctor_id: doctorProfiles.doctorA, specialization: "ORTHODONTICS", booking_purpose: "ORTHODONTIC_FOLLOW_UP", request_source: "NO_SHOW", due_date: "2026-11-13", reason: "Synthetic recovery B", reason_type: "NO_SHOW", status: "COMPLETED", created_by: users.doctorA, completed_by: users.ownerWide, completed_at: now },
    ]);

    await db("suppliers").insert({ id: supplierId, clinic_id: clinicId, name: "Synthetic Branch Supplier", status: "ACTIVE" });
    await db("inventory_items").insert({ id: itemId, clinic_id: clinicId, name: "Synthetic Receipt Item", unit: "box", minimum_level: "0.000", status: "ACTIVE" });
    for (const [key, branchId] of [["A", branchA], ["B", branchB]] as const) {
      const movementId = randomUUID();
      await db("stock_movements").insert({ id: movementId, clinic_id: clinicId, branch_id: branchId, item_id: itemId, movement_type: "PURCHASE_RECEIPT", quantity: "1.000", quantity_delta: "1.000", reason: `Synthetic receipt ${key}`, idempotency_key: `batch03-stock-${key}`, actor_user_id: users.ownerWide });
      await db("goods_receipts").insert({ id: receiptIds[key], clinic_id: clinicId, branch_id: branchId, supplier_id: supplierId, reference: `GR-B03-${key}`, idempotency_key: `batch03-receipt-${key}`, received_by: users.ownerWide, received_at: now });
      await db("goods_receipt_items").insert({ clinic_id: clinicId, goods_receipt_id: receiptIds[key], item_id: itemId, expected_quantity: "1.000", received_quantity: "1.000", stock_movement_id: movementId });
    }
  });

  afterAll(async () => {
    await db.destroy();
  });

  const readSnapshot = async () => ({
    payments: await db("payments").where({ clinic_id: clinicId }).count({ count: "*" }).first(),
    adjustments: await db("financial_adjustments").where({ clinic_id: clinicId }).count({ count: "*" }).first(),
    cases: await db("orthodontic_cases").where({ clinic_id: clinicId }).count({ count: "*" }).first(),
    receipts: await db("goods_receipts").where({ clinic_id: clinicId }).count({ count: "*" }).first(),
    audits: await db("audit_logs").where({ clinic_id: clinicId }).count({ count: "*" }).first(),
  });

  it("BH-05 scopes every financial list to current authorized branches when branchId is omitted", async () => {
    const before = await readSnapshot();
    for (const [path, expectedReference] of [
      ["payments", "PAY-B03-A"],
      ["expenses", "EXP-B03-A"],
      ["cash-movements", "CSH-B03-A"],
    ] as const) {
      const restricted = await request(app).get(`/api/journey/finance/${path}?date=2026-11-13`).set(bearer("ownerA")).expect(200);
      expect(restricted.body.data).toHaveLength(1);
      expect(restricted.body.data[0].reference_number).toBe(expectedReference);
      await request(app).get(`/api/journey/finance/${path}?date=2026-11-13&branchId=${branchB}`).set(bearer("ownerA")).expect(403);
    }
    const reception = await request(app).get("/api/journey/finance/payments?date=2026-11-13").set(bearer("receptionA")).expect(200);
    expect(reception.body.data.map((row: { branch_id: string }) => row.branch_id)).toEqual([branchA]);
    const wider = await request(app).get("/api/journey/finance/payments?date=2026-11-13").set(bearer("ownerWide")).expect(200);
    expect(new Set(wider.body.data.map((row: { branch_id: string }) => row.branch_id))).toEqual(new Set([branchA, branchB]));
    await db("user_branches").where({ user_id: users.ownerWide, branch_id: branchB }).delete();
    const afterRevocation = await request(app).get("/api/journey/finance/payments?date=2026-11-13").set(bearer("ownerWide")).expect(200);
    expect(afterRevocation.body.data.map((row: { branch_id: string }) => row.branch_id)).toEqual([branchA]);
    await db("user_branches").insert({ clinic_id: clinicId, user_id: users.ownerWide, branch_id: branchB });
    await request(app).get("/api/journey/finance/payments?date=2026-11-13").set(bearer("viewerA")).expect(403);
    expect(await readSnapshot()).toEqual(before);
  });

  it("BH-06 keeps FOLLOW_UP, REBOOKED_NO_SHOW and FINANCIAL_ADJUSTMENT summaries, details, counts and pagination in branch scope", async () => {
    const before = await readSnapshot();
    const context = await userContext("ownerA");
    const overview = await reports.overview(context, { from: "2026-11-13", to: "2026-11-13" });
    expect(overview.callCenter.followUpsDue).toBe(1);
    expect(overview.patients.rebookedAfterNoShow).toBe(1);
    expect(overview.financeEvents.obligationAdjustments).toEqual({ DISCOUNT: "-50.00" });
    const followUps = await reports.detailsPage(context, { kind: "FOLLOW_UP", bucket: "DUE", from: "2026-11-13", to: "2026-11-13", page: "1", limit: "1" });
    expect(followUps).toMatchObject({ pagination: { total: 1, totalPages: 1 } });
    expect(followUps.items[0].patientId).toBe(patientIds.A);
    const recovered = await reports.detailsPage(context, { kind: "REBOOKED_NO_SHOW", from: "2026-11-13", to: "2026-11-13", page: "1", limit: "10" });
    expect(recovered).toMatchObject({ pagination: { total: 1 } });
    expect(recovered.items[0]).toMatchObject({ patientId: patientIds.A, newAppointmentAt: null });
    const adjustments = await reports.detailsPage(context, { kind: "FINANCIAL_ADJUSTMENT", from: "2026-11-13", to: "2026-11-13", page: "1", limit: "5" });
    expect(adjustments).toMatchObject({ pagination: { total: 5, totalPages: 1 } });
    expect(new Set(adjustments.items.map((row: { id: string }) => row.id))).toEqual(new Set([
      adjustmentIds.A,
      attributionAdjustmentIds.visitOnlyA,
      attributionAdjustmentIds.examOnlyA,
      attributionAdjustmentIds.termOnlyA,
      attributionAdjustmentIds.agreeA,
    ]));
    await request(app).get(`/api/reports/details?kind=FOLLOW_UP&bucket=DUE&from=2026-11-13&to=2026-11-13&branchId=${branchB}`).set(bearer("ownerA")).expect(403);
    const ownerB = await reports.detailsPage(await userContext("ownerB"), { kind: "FINANCIAL_ADJUSTMENT", from: "2026-11-13", to: "2026-11-13", page: "1", limit: "10" });
    expect(ownerB).toMatchObject({ pagination: { total: 1, totalPages: 1 } });
    expect(ownerB.items[0].id).toBe(adjustmentIds.B);
    const ownerBOverview = await reports.overview(await userContext("ownerB"), { from: "2026-11-13", to: "2026-11-13" });
    expect(ownerBOverview.financeEvents.obligationAdjustments).toEqual({ DISCOUNT: "-10.00" });
    const widerContext = await userContext("ownerWide");
    const wider = await reports.detailsPage(widerContext, { kind: "FINANCIAL_ADJUSTMENT", from: "2026-11-13", to: "2026-11-13", page: "1", limit: "3" });
    expect(wider.pagination).toMatchObject({ total: 6, totalPages: 2 });
    const widerSecondPage = await reports.detailsPage(widerContext, { kind: "FINANCIAL_ADJUSTMENT", from: "2026-11-13", to: "2026-11-13", page: "2", limit: "3" });
    expect(widerSecondPage.pagination).toMatchObject({ total: 6, totalPages: 2 });
    expect(new Set([...wider.items, ...widerSecondPage.items].map((row: { id: string }) => row.id))).toEqual(new Set([
      adjustmentIds.A,
      adjustmentIds.B,
      attributionAdjustmentIds.visitOnlyA,
      attributionAdjustmentIds.examOnlyA,
      attributionAdjustmentIds.termOnlyA,
      attributionAdjustmentIds.agreeA,
    ]));
    const widerOverview = await reports.overview(widerContext, { from: "2026-11-13", to: "2026-11-13" });
    expect(widerOverview.financeEvents.obligationAdjustments).toEqual({ DISCOUNT: "-60.00" });
    await db("user_branches").where({ user_id: users.ownerWide, branch_id: branchB }).delete();
    const afterRevocation = await request(app).get("/api/reports/details?kind=FINANCIAL_ADJUSTMENT&from=2026-11-13&to=2026-11-13&page=1&limit=10").set(bearer("ownerWide")).expect(200);
    expect(afterRevocation.body.data.pagination).toMatchObject({ total: 5, totalPages: 1 });
    await db("user_branches").insert({ clinic_id: clinicId, user_id: users.ownerWide, branch_id: branchB });
    expect(await readSnapshot()).toEqual(before);
  });

  it("BH-14 intersects Doctor ownership with current branch scope and enforces live revocation", async () => {
    const before = await readSnapshot();
    const doctorA = await request(app).get("/api/journey/operations/orthodontic-files?scope=all").set(bearer("doctorA")).expect(200);
    expect(doctorA.body.data.items.map((row: { patientId: string }) => row.patientId)).toEqual([patientIds.A]);
    const doctorAToday = await request(app).get("/api/journey/operations/orthodontic-files?date=2026-11-13").set(bearer("doctorA")).expect(200);
    expect(doctorAToday.body.data.items.map((row: { patientId: string }) => row.patientId)).toEqual([patientIds.A]);
    await request(app).get(`/api/journey/operations/orthodontic-files?scope=all&branchId=${branchB}`).set(bearer("doctorA")).expect(403);
    const doctorB = await request(app).get("/api/journey/operations/orthodontic-files?scope=all").set(bearer("doctorB")).expect(200);
    expect(doctorB.body.data.items.map((row: { patientId: string }) => row.patientId)).toEqual([patientIds.B]);
    const both = await request(app).get("/api/journey/operations/orthodontic-files?scope=all").set(bearer("doctorBoth")).expect(200);
    expect(new Set(both.body.data.items.map((row: { patientId: string }) => row.patientId))).toEqual(new Set([patientIds.A, patientIds.B]));
    await db("user_branches").where({ user_id: users.doctorBoth, branch_id: branchB }).delete();
    const afterBranchRevocation = await request(app).get("/api/journey/operations/orthodontic-files?scope=all").set(bearer("doctorBoth")).expect(200);
    expect(afterBranchRevocation.body.data.items.map((row: { patientId: string }) => row.patientId)).toEqual([patientIds.A]);
    await db("role_permissions").where({ role_id: roles.DOCTOR, permission_id: rolePermissionIds["visits.view"] }).delete();
    await db("role_permissions").where({ role_id: roles.DOCTOR, permission_id: rolePermissionIds["clinical.visit.view"] }).delete();
    await request(app).get("/api/journey/operations/orthodontic-files?scope=all").set(bearer("doctorA")).expect(403);
    await db("role_permissions").insert([
      { clinic_id: clinicId, role_id: roles.DOCTOR, permission_id: rolePermissionIds["visits.view"] },
      { clinic_id: clinicId, role_id: roles.DOCTOR, permission_id: rolePermissionIds["clinical.visit.view"] },
    ]);
    expect(await readSnapshot()).toEqual(before);
  });

  it("BO-002 limits Supplier Goods Receipt lists and nested items to current branch access", async () => {
    const before = await readSnapshot();
    const restricted = await request(app).get(`/api/suppliers/${supplierId}/goods-receipts`).set(bearer("ownerA")).expect(200);
    expect(restricted.body.data).toHaveLength(1);
    expect(restricted.body.data[0]).toMatchObject({ id: receiptIds.A, branch_id: branchA });
    expect(restricted.body.data[0].items).toEqual([expect.objectContaining({ item_id: itemId })]);
    const wider = await request(app).get(`/api/suppliers/${supplierId}/goods-receipts`).set(bearer("ownerWide")).expect(200);
    expect(new Set(wider.body.data.map((row: { id: string }) => row.id))).toEqual(new Set([receiptIds.A, receiptIds.B]));
    await request(app).get(`/api/suppliers/${supplierId}/goods-receipts`).set(bearer("receptionA")).expect(403);
    await request(app).get(`/api/suppliers/${supplierId}/goods-receipts`).set(bearer("viewerA")).expect(403);
    await db("user_branches").where({ user_id: users.ownerWide, branch_id: branchB }).delete();
    const afterRevocation = await request(app).get(`/api/suppliers/${supplierId}/goods-receipts`).set(bearer("ownerWide")).expect(200);
    expect(afterRevocation.body.data.map((row: { id: string }) => row.id)).toEqual([receiptIds.A]);
    expect(await readSnapshot()).toEqual(before);
  });
});
