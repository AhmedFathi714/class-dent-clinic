import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { ScheduleService } from "../schedules/application/schedule.service";
import { KnexScheduleRepository } from "../schedules/infrastructure/knex-schedule.repository";
import { PatientService } from "../patients/application/patient.service";
import { KnexPatientRepository } from "../patients/infrastructure/knex-patient.repository";
import { KnexPatientUnitOfWork } from "../patients/infrastructure/knex-patient-unit-of-work";
import { PostgresPatientHistoryReader } from "../patients/infrastructure/postgres-patient-history-reader";
import { ReportService } from "../reports/report.service";
import { JourneyService } from "./application/journey.service";
import { KnexJourneyRepository } from "./infrastructure/knex-journey.repository";
import { FinanceService } from "../finance/application/finance.service";
import { KnexFinanceRepository } from "../finance/infrastructure/knex-finance.repository";
import { TreatmentBillingService } from "../finance/treatment-billing/treatment-billing.service";
import { TreatmentBillingRepository } from "../finance/treatment-billing/treatment-billing.repository";
import { createFinanceRouter } from "../finance/finance.routes";
import { createJourneyRouter } from "./journey.routes";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { centsToMoney, moneyToCents } from "../../shared/money";
import { SupplierService } from "../suppliers/application/supplier.service";
import { KnexSupplierRepository } from "../suppliers/infrastructure/knex-supplier.repository";
import app from "../../app";
import { FinancialRecoveryRepository } from "../financial-recovery/financial-recovery.repository";
import { FinancialRecoveryService } from "../financial-recovery/financial-recovery.service";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Patient Journey V1 PostgreSQL integration", () => {
  let patientId = "";
  let clinicId = ""; let branchId = ""; let ownerId = ""; let receptionUserId = ""; let callCenterUserId = ""; let callCenterEmployeeId = ""; let doctorUserId = ""; let doctorId = ""; let serviceId = ""; let expenseCategoryId = "";
  let appointment: any; let visit: any;
  const journeySupplierIds: string[] = [];
  const journeySupplierCommandKeys: string[] = [];
  const now = new Date("2026-10-12T10:00:00.000Z");
  let journey: JourneyService;
  let finance: FinanceService;
  let patientService: PatientService;
  const ctx = (userId: string, permissions: string[], roles?: AuthContext["roles"]): AuthContext => ({ user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: userId, username: "journey.fixture", email: "journey.fixture@example.invalid", name: "Journey Fixture", initials: "J", status: "ACTIVE" }, clinic: { id: clinicId, name: "Class Dent" }, branches: [{ id: branchId, name: "الشيخ زايد" }], roles: roles ?? (userId === doctorUserId ? ["DOCTOR"] : []), permissions });
  const ownerPermissions = ["appointments.view", "appointments.create", "appointments.reschedule", "appointments.cancel", "appointments.outcome.correct", "appointments.check_in", "appointments.mark_waiting", "appointments.mark_no_show", "appointments.mark_left_before_seen", "appointments.communication.manage", "visits.view", "checkout.complete", "payments.view", "payments.create", "payments.reverse", "expenses.view", "expenses.create", "expenses.reverse", "cash_movements.view", "cash_movements.create", "cash_movements.reverse", "cash_day.view", "cash_day.open", "cash_day.close", "cash_day.reopen", "patients.view", "patients.update"];
  const doctorPermissions = ["visits.view", "visits.start", "visits.edit", "visits.complete", "patients.view_clinical", "treatment_plans.view", "treatment_plans.manage"];

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first(); clinicId = clinic.id;
    branchId = (await db("branches").where({ clinic_id: clinicId, code: "MAIN" }).first()).id;
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    receptionUserId = (await db("users").where({ clinic_id: clinicId, username: "reception" }).first()).id;
    callCenterUserId = (await db("users").where({ clinic_id: clinicId, username: "callcenter" }).first()).id;
    callCenterEmployeeId = (await db("employees").where({ clinic_id: clinicId, user_id: callCenterUserId }).first()).id;
    await db("call_center_specialization_assignments").insert([
      { clinic_id: clinicId, branch_id: branchId, specialization: "ORTHODONTICS", employee_id: callCenterEmployeeId, created_by: ownerId },
      { clinic_id: clinicId, branch_id: branchId, specialization: "PROSTHODONTICS_OTHER", employee_id: callCenterEmployeeId, created_by: ownerId },
    ]).onConflict(["clinic_id", "branch_id", "specialization"]).merge({ employee_id: callCenterEmployeeId });
    // This suite needs a stable Monday/Thursday Doctor fixture. It must not
    // reuse a departed clinic identity merely because an old seed once did.
    doctorUserId = randomUUID();
    const fixtureEmployeeId = randomUUID();
    doctorId = randomUUID();
    const fixtureScheduleId = randomUUID();
    await db("users").insert({ id: doctorUserId, clinic_id: clinicId, username: `journey.doctor.${doctorUserId.slice(0, 8)}`, email: `journey.doctor.${doctorUserId.slice(0, 8)}@example.invalid`, display_name: "Synthetic Journey Doctor", password_hash: "test-only", status: "ACTIVE" });
    await db("employees").insert({ id: fixtureEmployeeId, clinic_id: clinicId, user_id: doctorUserId, full_name: "Synthetic Journey Doctor", employment_status: "ACTIVE" });
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: fixtureEmployeeId, branch_id: branchId });
    await db("user_branches").insert({ clinic_id: clinicId, user_id: doctorUserId, branch_id: branchId });
    const fixtureDoctorRole = await db("roles").where({ clinic_id: clinicId, code: "DOCTOR" }).first();
    await db("user_roles").insert({ clinic_id: clinicId, user_id: doctorUserId, role_id: fixtureDoctorRole.id });
    await db("doctor_profiles").insert({ id: doctorId, clinic_id: clinicId, employee_id: fixtureEmployeeId, specialty: "SYNTHETIC_TEST_ONLY", status: "ACTIVE" });
    await db("doctor_schedule_versions").insert({ id: fixtureScheduleId, clinic_id: clinicId, doctor_id: doctorId, effective_from: "2026-10-11", revision: 1, created_by: ownerId });
    await db("doctor_weekly_intervals").insert([1, 4].map(weekday => ({ clinic_id: clinicId, schedule_version_id: fixtureScheduleId, branch_id: branchId, weekday_iso: weekday, start_minute: 960, end_minute: 1320 })));
    serviceId = (await db("services").insert({ clinic_id: clinicId, name: `Synthetic journey service ${randomUUID().slice(0,8)}`, category: "GENERAL", reference_price: "600.00", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_CASE", status: "ACTIVE" }).returning("id"))[0].id;
    expenseCategoryId = (await db("expense_categories").where({ clinic_id: clinicId, name: "مستلزمات طبية" }).first()).id;
    patientService = new PatientService(new KnexPatientRepository(db), new KnexPatientUnitOfWork(db), new PostgresPatientHistoryReader(db));
    const created = await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Journey Test Patient", phone: "01000000001" });
    patientId = created.patient.id;
    journey = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => new Date(now));
    finance = new FinanceService(new KnexFinanceRepository(db), () => new Date(now));
    await journey.openCashDay(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-12", openingCash: "100.00" });
  });

  it("refuses source migration rollback when an in-flight transaction inserts a source-linked case", async () => {
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Synthetic migration rollback race", phone: "01077000887" })).patient;
    const [appointment] = await db("appointments").insert({
      clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId,
      planned_start_at: "2027-09-19T14:00Z", planned_end_at: "2027-09-19T14:15Z", planned_duration_minutes: 15,
      purpose: "DENTAL_EXAM", source: "RECEPTION", journey_state: "WAITING", idempotency_key: randomUUID(), created_by: ownerId,
    }).returning("*");
    const [source] = await db("visits").insert({
      clinic_id: clinicId, appointment_id: appointment.id, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId,
      status: "DRAFT", started_at: appointment.planned_start_at,
    }).returning("id");
    const migration = require("../../../database/migrations/202611170001_orthodontic_case_source_visit") as { down: (transaction: unknown) => Promise<void> };
    const writer = await db.transaction();
    let rollback: Promise<unknown> | undefined;
    try {
      const [created] = await writer("orthodontic_cases").insert({
        clinic_id: clinicId, origin_branch_id: branchId, patient_id: patient.id, responsible_doctor_id: doctorId,
        diagnosis_summary: "Synthetic provenance recorded concurrently", created_by: doctorUserId, source_visit_id: source.id,
      }).returning("id");
      rollback = db.transaction(async (trx) => {
        await trx.raw("SET LOCAL application_name = 'a2_rollback_race'");
        await migration.down(trx);
        // Always roll back the rehearsal transaction, including the unsafe RED branch.
        throw new Error("Rollback would remove recorded provenance");
      }).catch((error: unknown) => error);
      await vi.waitFor(async () => {
        const waiting = await db("pg_stat_activity").where({
          datname: db.client.config.connection.database, application_name: "a2_rollback_race", wait_event_type: "Lock",
        }).first("pid");
        expect(waiting).toBeDefined();
      }, { timeout: 4000 });
      await writer.commit();
      expect(await rollback).toMatchObject({ message: "Cannot remove recorded orthodontic case source visits" });
      expect(await db("orthodontic_cases").where({ id: created.id }).first()).toMatchObject({ source_visit_id: source.id });
    } finally {
      if (!writer.isCompleted()) await writer.rollback();
      await rollback;
    }
  });

  it("books doctor-requested treatment intervals and records direct/verbal exceptions without charges", async () => {
    const cc = ctx(callCenterUserId, ["appointments.create", "appointments.view"], ["CALL_CENTER"]);
    const doctor = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const reception = ctx(receptionUserId, ownerPermissions, ["RECEPTION"]);
    const created = await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Continuation Synthetic", phone: "01077000991" });
    const p = created.patient.id;
    const [plan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: p, doctor_id: doctorId, created_by: doctorUserId }).returning("*");
    const [item] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: plan.id, sequence: 1, service_id: serviceId, description: "Synthetic staged treatment", execution_status: "IN_PROGRESS" }).returning("*");
    const [source] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: p, doctor_id: doctorId, planned_start_at: "2026-10-22T13:00Z", planned_end_at: "2026-10-22T13:30Z", planned_duration_minutes: 30, purpose: "DENTAL_EXAM", source: "RECEPTION", created_by: receptionUserId, idempotency_key: randomUUID() }).returning("*");
    const [task] = await db("follow_up_tasks").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: p, source_appointment_id: source.id, preferred_doctor_id: doctorId, treatment_plan_item_id: item.id, treatment_plan_version: plan.version, assigned_employee_id: callCenterEmployeeId, specialization: "PROSTHODONTICS_OTHER", booking_purpose: "TREATMENT_SESSION", request_source: "DOCTOR_RECOMMENDATION", suggested_duration_minutes: 40, due_date: "2026-10-26", reason: "Continue treatment", created_by: doctorUserId }).returning("*");
    const base = { branchId, patientId: p, doctorId, source: "CALL_CENTER", purpose: "TREATMENT_SESSION", followUpTaskId: task.id, patientAgreed: true, startsLocal: "2026-10-26T21:30", idempotencyKey: randomUUID() };
    const available = await journey.availability(cc, { branchId, doctorId, purpose: "TREATMENT_SESSION", followUpTaskId: task.id, date: "2026-10-26", durationMinutes: 30 });
    expect(available.durationMinutes).toBe(40);
    await expect(journey.createAppointment(cc, { ...base, durationMinutes: 30 })).rejects.toMatchObject({ code: "APPOINTMENT_TIME_UNAVAILABLE" });
    const requestInput = { followUpTaskId: task.id, startsLocal: base.startsLocal, proposedDurationMinutes: 30, idempotencyKey: randomUUID() };
    const request = await journey.requestSlotException(cc, requestInput);
    expect((await journey.requestSlotException(cc, requestInput)).id).toBe(request.id);
    await expect(journey.requestSlotException(cc, { ...requestInput, idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "SLOT_EXCEPTION_ALREADY_REQUESTED" });
    await expect(journey.decideSlotException(cc, request.id, { expectedVersion: 1, decision: "APPROVED", method: "DOCTOR_ACCOUNT", approvedDurationMinutes: 30, note: "Partial session" })).rejects.toMatchObject({ statusCode: 403 });
    await expect(journey.decideSlotException({ ...doctor, branches: [] }, request.id, { expectedVersion: 1, decision: "APPROVED", method: "DOCTOR_ACCOUNT", approvedDurationMinutes: 30, note: "Partial session" })).rejects.toMatchObject({ statusCode: 403 });
    await journey.decideSlotException(doctor, request.id, { expectedVersion: 1, decision: "APPROVED", method: "DOCTOR_ACCOUNT", approvedDurationMinutes: 30, note: "Partial session approved" });
    await expect(journey.decideSlotException(doctor, request.id, { expectedVersion: 1, decision: "REJECTED", method: "DOCTOR_ACCOUNT", note: "Stale decision" })).rejects.toMatchObject({ code: "SLOT_EXCEPTION_STALE" });
    const booked = await journey.createAppointment(cc, { ...base, slotExceptionId: request.id });
    expect(booked.durationMinutes).toBe(30);
    expect((await journey.createAppointment(cc, { ...base, slotExceptionId: request.id })).id).toBe(booked.id);
    await expect(journey.createAppointment(cc, { ...base, startsLocal: "2026-10-26T20:00", slotExceptionId: request.id })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    expect((await db("treatment_slot_exceptions").where({ id: request.id }).first()).status).toBe("BOOKED");
    expect(await db("charges").where({ patient_id: p })).toHaveLength(0);
    await expect(journey.reschedule(reception, booked.id, { expectedVersion: booked.version, branchId, doctorId, startsLocal: "2026-10-29T17:00" })).rejects.toMatchObject({ code: "SHORT_SESSION_RESCHEDULE_REQUIRES_NEW_APPROVAL" });
    // The cancelled booking reopens the existing clinical request; no financial/clinical history is deleted.
    await journey.cancel(reception, booked.id, { expectedVersion: booked.version, reason: "Synthetic alternate date" });
    const verbal = await journey.requestSlotException(cc, { ...requestInput, startsLocal: "2026-10-29T21:30", idempotencyKey: randomUUID() });
    await journey.decideSlotException(reception, verbal.id, { expectedVersion: 1, decision: "APPROVED", method: "PHONE", doctorId, doctorConfirmed: true, approvedDurationMinutes: 30, note: "Doctor confirmed by phone" });
    const second = await journey.createAppointment(cc, { ...base, startsLocal: "2026-10-29T21:30", slotExceptionId: verbal.id, idempotencyKey: randomUUID() });
    expect(second.durationMinutes).toBe(30);
    const audit = await db("audit_logs").where({ entity_id: verbal.id, action: "TREATMENT_SLOT_EXCEPTION_UPDATED" }).first();
    expect(audit).toBeTruthy();
    expect(await db("charges").where({ patient_id: p })).toHaveLength(0);
  });

  it("rejects a stale treatment plan snapshot from another visit without rewriting history", async () => {
    const patient = (await patientService.create(
      ctx(ownerId, ownerPermissions, ["OWNER"]),
      { fullName: "Concurrent Plan Synthetic", phone: "01077000993" },
    )).patient;
    const [plan] = await db("treatment_plans")
      .insert({
        clinic_id: clinicId,
        patient_id: patient.id,
        doctor_id: doctorId,
        created_by: doctorUserId,
      })
      .returning("*");
    const [item] = await db("treatment_plan_items")
      .insert({
        clinic_id: clinicId,
        treatment_plan_id: plan.id,
        sequence: 1,
        service_id: serviceId,
        description: "Original treatment decision",
        approval_status: "PENDING",
        execution_status: "PLANNED",
      })
      .returning("*");
    const appointments = await db("appointments")
      .insert([
        {
          clinic_id: clinicId,
          branch_id: branchId,
          patient_id: patient.id,
          doctor_id: doctorId,
          planned_start_at: "2026-11-03T13:00:00.000Z",
          planned_end_at: "2026-11-03T13:30:00.000Z",
          planned_duration_minutes: 30,
          purpose: "GENERAL_FOLLOW_UP",
          source: "RECEPTION",
          created_by: receptionUserId,
          idempotency_key: randomUUID(),
        },
        {
          clinic_id: clinicId,
          branch_id: branchId,
          patient_id: patient.id,
          doctor_id: doctorId,
          planned_start_at: "2026-11-04T13:00:00.000Z",
          planned_end_at: "2026-11-04T13:30:00.000Z",
          planned_duration_minutes: 30,
          purpose: "GENERAL_FOLLOW_UP",
          source: "RECEPTION",
          created_by: receptionUserId,
          idempotency_key: randomUUID(),
        },
      ])
      .returning("*");
    const visits = await db("visits")
      .insert(appointments.map((row) => ({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patient.id,
        doctor_id: doctorId,
        appointment_id: row.id,
        status: "DRAFT",
        started_at: now,
      })))
      .returning("*");
    const doctor = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const planItem = {
      id: item.id,
      serviceId,
      notes: null,
      toothNumber: null,
      surfaces: [],
      priority: "NORMAL",
      approvalStatus: "PENDING",
      executionStatus: "PLANNED",
    };

    await expect(journey.saveVisit(doctor, visits[0].id, {
      expectedVersion: visits[0].version,
      outcome: "CONSULTATION_NO_PROCEDURE",
      serviceLines: [],
      treatmentPlan: {
        expectedVersion: plan.version,
        notes: "Tampered execution state",
        items: [{ ...planItem, description: "Original treatment decision", executionStatus: "COMPLETED" }],
      },
    })).rejects.toMatchObject({ code: "TREATMENT_PLAN_EXECUTION_STATUS_MANAGED" });
    expect(await db("treatment_plans").where({ id: plan.id }).first()).toMatchObject({ version: plan.version, notes: plan.notes });
    expect(await db("treatment_plan_items").where({ id: item.id }).first()).toMatchObject({ execution_status: "PLANNED" });
    expect(await db("treatment_plan_revisions").where({ treatment_plan_id: plan.id })).toHaveLength(0);
    expect(await db("clinical_executions").where({ treatment_plan_item_id: item.id })).toHaveLength(0);
    expect(await db("visits").where({ id: visits[0].id }).first()).toMatchObject({ version: visits[0].version });

    await journey.saveVisit(doctor, visits[0].id, {
      expectedVersion: visits[0].version,
      outcome: "CONSULTATION_NO_PROCEDURE",
      serviceLines: [],
      treatmentPlan: {
        expectedVersion: plan.version,
        notes: "First accepted edit",
        items: [{ ...planItem, description: "First accepted treatment decision" }],
      },
    });
    const revisionCount = await db("treatment_plan_revisions")
      .where({ treatment_plan_id: plan.id })
      .count<{ count: string }>("* as count")
      .first();
    const auditCount = await db("audit_logs")
      .where({ entity_id: plan.id, action: "TREATMENT_PLAN_UPDATED" })
      .count<{ count: string }>("* as count")
      .first();

    await expect(journey.saveVisit(doctor, visits[1].id, {
      expectedVersion: visits[1].version,
      outcome: "CONSULTATION_NO_PROCEDURE",
      serviceLines: [],
      treatmentPlan: {
        expectedVersion: plan.version,
        notes: "Stale edit",
        items: [{ ...planItem, description: "Stale treatment decision" }],
      },
    })).rejects.toMatchObject({ code: "TREATMENT_PLAN_VERSION_CONFLICT" });

    expect(await db("treatment_plans").where({ id: plan.id }).first()).toMatchObject({
      version: Number(plan.version) + 1,
      notes: "First accepted edit",
    });
    expect(await db("treatment_plan_items").where({ id: item.id }).first()).toMatchObject({
      description: "First accepted treatment decision",
    });
    expect(await db("treatment_plan_revisions").where({ treatment_plan_id: plan.id }).count<{ count: string }>("* as count").first()).toEqual(revisionCount);
    expect(await db("audit_logs").where({ entity_id: plan.id, action: "TREATMENT_PLAN_UPDATED" }).count<{ count: string }>("* as count").first()).toEqual(auditCount);
    expect(await db("visits").where({ id: visits[1].id }).first()).toMatchObject({ version: visits[1].version });

    const otherDoctor = await db("doctor_profiles as profile")
      .select("profile.id", "employee.user_id")
      .join("employees as employee", function () {
        this.on("employee.id", "=", "profile.employee_id")
          .andOn("employee.clinic_id", "=", "profile.clinic_id");
      })
      .where({ "profile.clinic_id": clinicId, "profile.status": "ACTIVE" })
      .whereNot("profile.id", doctorId)
      .whereNotNull("employee.user_id")
      .first();
    expect(otherDoctor).toBeTruthy();
    const [otherAppointment] = await db("appointments")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patient.id,
        doctor_id: otherDoctor.id,
        planned_start_at: "2026-11-05T13:00:00.000Z",
        planned_end_at: "2026-11-05T13:30:00.000Z",
        planned_duration_minutes: 30,
        purpose: "GENERAL_FOLLOW_UP",
        source: "RECEPTION",
        created_by: receptionUserId,
        idempotency_key: randomUUID(),
      })
      .returning("*");
    const [otherVisit] = await db("visits")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patient.id,
        doctor_id: otherDoctor.id,
        appointment_id: otherAppointment.id,
        status: "DRAFT",
        started_at: now,
      })
      .returning("*");
    await expect(journey.saveVisit(
      ctx(otherDoctor.user_id, doctorPermissions, ["DOCTOR"]),
      otherVisit.id,
      {
        expectedVersion: otherVisit.version,
        outcome: "CONSULTATION_NO_PROCEDURE",
        serviceLines: [],
        treatmentPlan: {
          expectedVersion: Number(plan.version) + 1,
          notes: "Unauthorized cross-doctor edit",
          items: [{ ...planItem, description: "Cross-doctor treatment decision" }],
        },
      },
    )).rejects.toMatchObject({ code: "TREATMENT_PLAN_DOCTOR_MISMATCH" });
    expect(await db("treatment_plans").where({ id: plan.id }).first()).toMatchObject({
      version: Number(plan.version) + 1,
      notes: "First accepted edit",
    });
    expect(await db("treatment_plan_revisions").where({ treatment_plan_id: plan.id }).count<{ count: string }>("* as count").first()).toEqual(revisionCount);

    const creationPatient = (await patientService.create(
      ctx(ownerId, ownerPermissions, ["OWNER"]),
      { fullName: "Concurrent Plan Creation Synthetic", phone: "01077000994" },
    )).patient;
    const creationAppointments = await db("appointments")
      .insert(["2026-11-06", "2026-11-07"].map((date) => ({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: creationPatient.id,
        doctor_id: doctorId,
        planned_start_at: `${date}T13:00:00.000Z`,
        planned_end_at: `${date}T13:30:00.000Z`,
        planned_duration_minutes: 30,
        purpose: "GENERAL_FOLLOW_UP",
        source: "RECEPTION",
        created_by: receptionUserId,
        idempotency_key: randomUUID(),
      })))
      .returning("*");
    const creationVisits = await db("visits")
      .insert(creationAppointments.map((row) => ({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: creationPatient.id,
        doctor_id: doctorId,
        appointment_id: row.id,
        status: "DRAFT",
        started_at: now,
      })))
      .returning("*");
    const creationResults = await Promise.allSettled(creationVisits.map((row, index) => journey.saveVisit(doctor, row.id, {
      expectedVersion: row.version,
      outcome: "CONSULTATION_NO_PROCEDURE",
      serviceLines: [],
      treatmentPlan: {
        expectedVersion: null,
        notes: `Concurrent creation ${index + 1}`,
        items: [{ description: `Concurrent proposed item ${index + 1}` }],
      },
    })));
    expect(creationResults.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(creationResults.filter((result) => result.status === "rejected")).toEqual([
      expect.objectContaining({ reason: expect.objectContaining({ statusCode: 409, code: "TREATMENT_PLAN_VERSION_CONFLICT" }) }),
    ]);
    expect(await db("treatment_plans").where({ clinic_id: clinicId, patient_id: creationPatient.id }).whereIn("status", ["PROPOSED", "IN_PROGRESS"])).toHaveLength(1);
  });

  afterAll(async () => {
    for (const supplierId of journeySupplierIds) {
      const invoiceIds = (await db("supplier_invoices").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      const paymentIds = (await db("supplier_payments").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      const allocationIds = (await db("supplier_payment_allocations").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      const refundIds = (await db("supplier_refunds").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      const paymentReversalIds = (await db("supplier_payment_reversals").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      const allocationReversalIds = (await db("supplier_payment_allocation_reversals").where({ supplier_id: supplierId }).select("id")).map((row) => row.id);
      await db("supplier_payment_evidence_claims").where({ supplier_id: supplierId }).delete();
      await db("supplier_refunds").where({ supplier_id: supplierId }).delete();
      await db("supplier_payment_allocation_reversals").where({ supplier_id: supplierId }).delete();
      await db("supplier_payment_allocations").where({ supplier_id: supplierId }).delete();
      await db("supplier_payment_reversals").where({ supplier_id: supplierId }).delete();
      await db("supplier_payments").where({ supplier_id: supplierId }).delete();
      await db("supplier_invoices").where({ supplier_id: supplierId }).delete();
      await db("audit_logs").whereIn("entity_id", [
        supplierId,
        ...invoiceIds,
        ...paymentIds,
        ...allocationIds,
        ...refundIds,
        ...paymentReversalIds,
        ...allocationReversalIds,
      ]).delete();
      await db("suppliers").where({ id: supplierId }).delete();
    }
    if (journeySupplierCommandKeys.length)
      await db("finance_idempotency_commands").whereIn("idempotency_key", journeySupplierCommandKeys).delete();
    await db.destroy();
  });

  it("blocks completion of an ambiguous historical per-tooth draft without changing history", async () => {
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions), { fullName: "Synthetic legacy scope", phone: "01077000992" })).patient;
    const [service] = await db("services").insert({ clinic_id: clinicId, name: "Synthetic legacy fiber", category: "RESTORATIVE", reference_price: "1000.00", pricing_unit: "PER_TOOTH" }).returning("*");
    const [plan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: patient.id, doctor_id: doctorId, created_by: doctorUserId }).returning("*");
    const [item] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: plan.id, sequence: 1, service_id: service.id, description: "Historical unresolved tooth", approval_status: "APPROVED" }).returning("*");
    const [appointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, planned_start_at: "2026-11-01T13:00Z", planned_end_at: "2026-11-01T13:30Z", planned_duration_minutes: 30, purpose: "GENERAL_FOLLOW_UP", source: "RECEPTION", created_by: receptionUserId, idempotency_key: randomUUID() }).returning("*");
    const [visit] = await db("visits").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, appointment_id: appointment.id, status: "DRAFT", started_at: now, diagnosis: "Synthetic finding", outcome: "PERFORMED_SERVICES" }).returning("*");
    await db("visit_service_lines").insert({ clinic_id: clinicId, visit_id: visit.id, service_id: service.id, service_name_snapshot: service.name, treatment_plan_item_id: item.id, client_line_id: randomUUID(), execution_outcome: "PARTIAL", actual_charge: "1000.00", tooth_numbers: [16, 17] });
    const auditBefore = await db("audit_logs").where({ clinic_id: clinicId }).count("* as count").first();
    await expect(db.transaction(trx => new KnexJourneyRepository(trx).completeVisit(clinicId, visit.id, visit.version, doctorUserId, now))).rejects.toMatchObject({ code: "HISTORICAL_TREATMENT_SCOPE_REVIEW_REQUIRED" });
    expect(await db("visits").where({ id: visit.id }).first()).toEqual(visit);
    expect(await db("treatment_plan_items").where({ id: item.id }).first()).toEqual(item);
    expect(await db("charges").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("clinical_executions").where({ visit_id: visit.id })).toHaveLength(0);
    expect(await db("audit_logs").where({ clinic_id: clinicId }).count("* as count").first()).toEqual(auditBefore);
  });

  it("bills the clinic-wide first examination once at attendance and requires payment before the doctor", async () => {
    const created = await patientService.create(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { fullName: "Initial Exam Fixture", phone: "01000000150" });
    const examPatientId = created.patient.id;
    const [booked] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: examPatientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-20T10:00:00.000Z"), planned_end_at: new Date("2026-10-20T10:20:00.000Z"), planned_duration_minutes: 20, source: "RECEPTION", purpose: "DENTAL_EXAM", journey_state: "NOT_STARTED", idempotency_key: `initial-exam-${examPatientId}`, created_by: receptionUserId }).returning("*");
    const [authorizationAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: examPatientId, doctor_id: doctorId, planned_start_at: "2098-01-01T10:00:00.000Z", planned_end_at: "2098-01-01T10:10:00.000Z", planned_duration_minutes: 10, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "NOT_STARTED", idempotency_key: randomUUID(), created_by: receptionUserId }).returning("id");
    await patientService.saveMedicalSafety(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), examPatientId, { expectedVersion: 0, allergies: "No known allergies", questionnaire: {} });
    await db("appointments").where({ id: authorizationAppointment.id }).delete();
    expect(await db("charges").where({ clinic_id: clinicId, patient_id: examPatientId }).count<{count:string}>("* as count").first()).toMatchObject({ count: "0" });
    await expect(journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: 1 })).rejects.toMatchObject({ code: "INITIAL_EXAM_HISTORY_DECISION_REQUIRED" });
    const arrivals = await Promise.all([
      journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: 1, initialExamHistoryDecision: "NO_PRIOR_COMPLETED_EXAM" }),
      journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: 1, initialExamHistoryDecision: "NO_PRIOR_COMPLETED_EXAM" }),
    ]);
    expect(arrivals[0].initialExamination).toMatchObject({ feeAmount: "150.00", remaining: "150.00", outcomeStatus: "PENDING" });
    expect(await db("charges").where({ clinic_id: clinicId, patient_id: examPatientId, source: "INITIAL_EXAMINATION" }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    await expect(journey.markWaiting(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: arrivals[0].version })).rejects.toMatchObject({ code: "INITIAL_EXAM_PAYMENT_REQUIRED" });
    const account = await finance.patientAccount(ctx(receptionUserId, ["payments.view"], ["RECEPTION"]), examPatientId);
    const charge = account.outstandingCharges.find((row:any) => row.source === "INITIAL_EXAMINATION")!;
    await finance.postPayment(ctx(receptionUserId, ["payments.create"], ["RECEPTION"]), { branchId, patientId: examPatientId, amount: "150.00", method: "CARD", allocations: [{ chargeId: charge.id, amount: "150.00" }], idempotencyKey: `initial-exam-payment-${examPatientId}` });
    const waiting: any = await journey.markWaiting(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: arrivals[0].version });
    let examVisit: any = await journey.startVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), booked.id, { expectedVersion: waiting.version, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    examVisit = await journey.saveVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), examVisit.id, { expectedVersion: examVisit.version, reason: "Initial dental examination", diagnosis: "Synthetic examination finding", outcome: "CONSULTATION_NO_PROCEDURE", needsFollowUp: false, serviceLines: [] });
    const [fiber] = await db("services").insert({ clinic_id: clinicId, name: "Synthetic per-tooth service", category: "RESTORATIVE", reference_price: "1000.00", pricing_mode: "APPROVED_DEFAULT", pricing_unit: "PER_TOOTH" }).returning("*");
    const clinicalContext = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const proposedItem = { serviceId: fiber.id, description: "Explicit tooth proposal" };
    await expect(journey.saveVisit(clinicalContext, examVisit.id, { expectedVersion: examVisit.version, serviceLines: [], treatmentPlan: { expectedVersion: null, items: [{ ...proposedItem, estimatedCost: "1000.00" }] } })).rejects.toMatchObject({ statusCode: 400 });
    examVisit = await journey.saveVisit(clinicalContext, examVisit.id, { expectedVersion: examVisit.version, outcome: "CONSULTATION_NO_PROCEDURE", serviceLines: [], treatmentPlan: { expectedVersion: null, items: [{ description: "Unassigned proposal" }] } });
    const originalItemId = examVisit.treatmentPlan.items[0].id;
    await expect(journey.saveVisit(clinicalContext, examVisit.id, { expectedVersion: examVisit.version, serviceLines: [], treatmentPlan: { expectedVersion: examVisit.treatmentPlan.version, items: [{ ...proposedItem, id: originalItemId }] } })).rejects.toMatchObject({ statusCode: 400 });
    examVisit = await journey.saveVisit(clinicalContext, examVisit.id, { expectedVersion: examVisit.version, reason: "Initial dental examination", diagnosis: "Synthetic examination finding", outcome: "CONSULTATION_NO_PROCEDURE", serviceLines: [], treatmentPlan: { expectedVersion: examVisit.treatmentPlan.version, items: [{ ...proposedItem, id: originalItemId, toothNumber: 16 }, { ...proposedItem, toothNumber: 17 }] } });
    const toothItems = await db("treatment_plan_items").where({ treatment_plan_id: examVisit.treatmentPlan.id }).orderBy("sequence");
    expect(toothItems.map(row => [row.tooth_number, row.pricing_unit_snapshot, row.estimated_cost, row.approval_status])).toEqual([[16, "PER_TOOTH", null, "PENDING"], [17, "PER_TOOTH", null, "PENDING"]]);
    expect(await db("charges").where({ patient_id: examPatientId }).whereNot("source", "INITIAL_EXAMINATION")).toHaveLength(0);
    const active = (await journey.listAppointments(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), { date: "2026-10-20" })).items.find((row:any) => row.id === booked.id)!;
    await journey.completeVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), examVisit.id, { expectedVisitVersion: examVisit.version, expectedAppointmentVersion: active.version });
    expect(await db("patient_initial_examinations").where({ clinic_id: clinicId, patient_id: examPatientId, outcome_status: "COMPLETED" }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    const [returnExam] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: examPatientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-21T10:00:00.000Z"), planned_end_at: new Date("2026-10-21T10:20:00.000Z"), planned_duration_minutes: 20, source: "RECEPTION", purpose: "DENTAL_EXAM", journey_state: "NOT_STARTED", idempotency_key: `return-exam-${examPatientId}`, created_by: receptionUserId }).returning("*");
    await expect(journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), returnExam.id, { expectedVersion: 1 })).resolves.toMatchObject({ journeyState: "ARRIVED" });
    expect(await db("charges").where({ clinic_id: clinicId, patient_id: examPatientId, source: "INITIAL_EXAMINATION" }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
  });

  it("refunds and corrects a paid cancelled examination without deleting its history", async () => {
    const cancelledFinance = new FinanceService(
      new KnexFinanceRepository(db),
      () => new Date("2026-10-20T10:00:00.000Z"),
    );
    const created = await patientService.create(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { fullName: "Cancelled Exam Fixture", phone: "01000000151" });
    const examPatientId = created.patient.id;
    await db("cash_days").insert({ clinic_id: clinicId, branch_id: branchId, business_date: "2026-10-20", opening_cash: "150.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: new Date("2026-10-20T08:00:00.000Z") });
    const [booked] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: examPatientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-20T11:00:00.000Z"), planned_end_at: new Date("2026-10-20T11:20:00.000Z"), planned_duration_minutes: 20, source: "RECEPTION", purpose: "DENTAL_EXAM", journey_state: "NOT_STARTED", idempotency_key: `cancelled-initial-exam-${examPatientId}`, created_by: receptionUserId }).returning("*");
    const arrived: any = await journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: 1, initialExamHistoryDecision: "NO_PRIOR_COMPLETED_EXAM" });
    const charge = await db("charges").where({ clinic_id: clinicId, patient_id: examPatientId, source: "INITIAL_EXAMINATION" }).first();
    const payment: any = await cancelledFinance.postPayment(ctx(receptionUserId, ["payments.create"], ["RECEPTION"]), { branchId, patientId: examPatientId, amount: "150.00", method: "CASH", allocations: [{ chargeId: charge.id, amount: "150.00" }], idempotencyKey: `cancelled-initial-exam-payment-${examPatientId}` });
    const waiting: any = await journey.markWaiting(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: arrived.version });
    await journey.markLeftBeforeSeen(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: waiting.version, reason: "PATIENT_REQUEST" });
    const allocation = await db("payment_allocations").where({ clinic_id: clinicId, payment_id: payment.id, charge_id: charge.id }).first();
    const requested: any = await cancelledFinance.createFinanceRequest(ctx(receptionUserId, ["finance_requests.create"], ["RECEPTION"]), { type: "PAYMENT_REFUND", branchId, patientId: examPatientId, paymentId: payment.id, amount: "150.00", method: "CASH", allocations: [{ paymentAllocationId: allocation.id, amount: "150.00" }], correctObligation: true, reason: "Synthetic cancelled examination", idempotencyKey: `cancelled-initial-exam-refund-${examPatientId}` });
    const approved: any = await cancelledFinance.approveFinanceRequest(ctx(ownerId, ["finance_requests.review"], ["OWNER"]), requested.id, { reviewerNote: "Synthetic owner approval" });
    const executed: any = await cancelledFinance.executeFinanceRequest(ctx(ownerId, ["finance_requests.execute"], ["OWNER"]), requested.id, { version: approved.request_version });
    expect((await cancelledFinance.executeFinanceRequest(ctx(ownerId, ["finance_requests.execute"], ["OWNER"]), requested.id, { version: approved.request_version })).resulting_entity_id).toBe(executed.resulting_entity_id);

    expect(await db("payments").where({ clinic_id: clinicId, id: payment.id, status: "POSTED" }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("refunds").where({ clinic_id: clinicId, payment_id: payment.id, status: "POSTED" }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("financial_adjustments").where({ clinic_id: clinicId, charge_id: charge.id, adjustment_type: "CHARGE_CORRECTION", after_effective_amount: "0.00" }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("patient_initial_examinations").where({ clinic_id: clinicId, patient_id: examPatientId, outcome_status: "CANCELLED" }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    expect((await db("charges").where({ clinic_id: clinicId, id: charge.id }).first()).amount).toBe("150.00");
    expect((await cancelledFinance.patientAccount(ctx(receptionUserId, ["payments.view"], ["RECEPTION"]), examPatientId)).summary).toMatchObject({ charges: "0.00", payments: "0.00", remaining: "0.00" });
  });

  it("creates idempotently and prevents concurrent Doctor overlap", async () => {
    const input = { branchId, patientId, doctorId, startsLocal: "2026-10-12T16:00", durationMinutes: 30, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `appointment-${patientId}` };
    appointment = await journey.createAppointment(ctx(ownerId, ownerPermissions), input);
    const storedRequestIdentity = await db("appointments")
      .select("request_canonical_version", "request_fingerprint")
      .where({ clinic_id: clinicId, id: appointment.id })
      .first();
    expect(storedRequestIdentity).toMatchObject({ request_canonical_version: 1 });
    expect(storedRequestIdentity.request_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    await expect(db("appointments").where({ id: appointment.id }).update({ request_fingerprint: null }))
      .rejects.toMatchObject({ constraint: "appointments_request_identity_pair_check" });
    const historyAfterCreate = await db("appointment_history").where({ clinic_id: clinicId, appointment_id: appointment.id }).count<{ count: string }>("* as count").first();
    const auditAfterCreate = await db("audit_logs").where({ clinic_id: clinicId, entity_id: appointment.id, action: "APPOINTMENT_CREATED" }).count<{ count: string }>("* as count").first();
    const [authorizationAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: "2098-01-01T10:00:00.000Z", planned_end_at: "2098-01-01T10:10:00.000Z", planned_duration_minutes: 10, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "NOT_STARTED", idempotency_key: randomUUID(), created_by: receptionUserId }).returning("id");
    await patientService.saveMedicalSafety(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), patientId, { expectedVersion: 0, allergies: "No known allergies", questionnaire: {} });
    await db("appointments").where({ id: authorizationAppointment.id }).delete();
    expect(appointment.durationMinutes).toBe(10);
    expect((await journey.patientJourney(ctx(ownerId, ["patients.view"]), patientId)).bookingContext).toMatchObject({ classification: "NEW", lastCompletedVisit: null });
    expect((await journey.createAppointment(ctx(ownerId, ownerPermissions), input))?.id).toBe(appointment.id);
    expect(await db("appointment_history").where({ clinic_id: clinicId, appointment_id: appointment.id }).count<{ count: string }>("* as count").first()).toEqual(historyAfterCreate);
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_id: appointment.id, action: "APPOINTMENT_CREATED" }).count<{ count: string }>("* as count").first()).toEqual(auditAfterCreate);
    expect(await db("appointment_communications").where({ clinic_id: clinicId, appointment_id: appointment.id })).toHaveLength(0);
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, patientAgreed: true })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, followUpTaskId: randomUUID() })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, waitlistRequestId: randomUUID() })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, slotExceptionId: randomUUID() })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment({ ...ctx(ownerId, ownerPermissions), branches: [] }, input)).rejects.toMatchObject({ code: "AUTH_FORBIDDEN", statusCode: 403 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, patientId: randomUUID() })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, doctorId: randomUUID() })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, startsLocal: "2026-10-12T16:20" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, purpose: "DENTAL_EXAM" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, serviceId })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, source: "CALL_CENTER" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await db("appointments").where({ id: appointment.id }).update({ planned_duration_minutes: 15, planned_end_at: new Date(appointment.plannedStartAt.getTime() + 15 * 60_000) });
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), input)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await db("appointments").where({ id: appointment.id }).update({ planned_duration_minutes: 10, planned_end_at: new Date(appointment.plannedStartAt.getTime() + 10 * 60_000) });
    expect(await db("appointment_history").where({ clinic_id: clinicId, appointment_id: appointment.id }).count<{ count: string }>("* as count").first()).toEqual(historyAfterCreate);
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_id: appointment.id, action: "APPOINTMENT_CREATED" }).count<{ count: string }>("* as count").first()).toEqual(auditAfterCreate);
    expect(await db("appointment_communications").where({ clinic_id: clinicId, appointment_id: appointment.id })).toHaveLength(0);
    const concurrentRetryInput = { ...input, startsLocal: "2026-10-12T16:10", idempotencyKey: `appointment-concurrent-${patientId}` };
    const concurrentRetries = await Promise.all([
      journey.createAppointment(ctx(ownerId, ownerPermissions), concurrentRetryInput),
      journey.createAppointment(ctx(ownerId, ownerPermissions), concurrentRetryInput),
    ]);
    expect(concurrentRetries[0].id).toBe(concurrentRetries[1].id);
    expect(await db("appointments").where({ clinic_id: clinicId, idempotency_key: concurrentRetryInput.idempotencyKey }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    const changedIntentKey = `appointment-concurrent-changed-${patientId}`;
    const changedIntentRace = await Promise.allSettled([
      journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, startsLocal: "2026-10-12T16:40", idempotencyKey: changedIntentKey }),
      journey.createAppointment(ctx(ownerId, ownerPermissions), { ...input, startsLocal: "2026-10-12T16:50", idempotencyKey: changedIntentKey }),
    ]);
    expect(changedIntentRace.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(changedIntentRace.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(changedIntentRace.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 } });
    expect(await db("appointments").where({ clinic_id: clinicId, idempotency_key: changedIntentKey }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    const changedIntentWinner = await db("appointments").where({ clinic_id: clinicId, idempotency_key: changedIntentKey }).first();
    await db("appointment_history").where({ appointment_id: changedIntentWinner.id }).delete();
    await db("audit_logs").where({ entity_id: changedIntentWinner.id }).delete();
    await db("appointments").where({ id: changedIntentWinner.id }).delete();
    const secondPatient = randomUUID(); await db("patients").insert({ id: secondPatient, clinic_id: clinicId, file_number: `J-${randomUUID().slice(0, 8)}`, full_name: "Overlap Fixture", phone: "01000000002", normalized_phone: "201000000002", status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    const concurrent = { ...input, startsLocal: "2026-10-12T16:20", patientId: secondPatient };
    const outcomes = await Promise.allSettled([
      journey.createAppointment(ctx(ownerId, ownerPermissions), { ...concurrent, idempotencyKey: `overlap-a-${patientId}` }),
      journey.createAppointment(ctx(ownerId, ownerPermissions), { ...concurrent, idempotencyKey: `overlap-b-${patientId}` }),
    ]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);
    const created = outcomes.find((result): result is PromiseFulfilledResult<any> => result.status === "fulfilled")?.value;
    if (created) { await db("appointment_history").where({ appointment_id: created.id }).delete(); await db("appointments").where({ id: created.id }).delete(); }
    await db("patients").where({ id: secondPatient }).delete();
  });

  it("fails closed for every legacy appointment key while preserving authorized reads and history", async () => {
    const owner = ctx(ownerId, ownerPermissions, ["OWNER"]);
    const legacyPatientId = (await patientService.create(owner, { fullName: "Legacy Idempotency Fixture", phone: "01000000311" })).patient.id;
    const insertLegacy = async (suffix: string, minute: number, purpose = "GENERAL_FOLLOW_UP") => {
      const startsAt = new Date(Date.UTC(2027, 0, 1, 10, minute));
      const [row] = await db("appointments").insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: legacyPatientId,
        doctor_id: doctorId,
        planned_start_at: startsAt,
        planned_end_at: new Date(startsAt.getTime() + 10 * 60_000),
        planned_duration_minutes: 10,
        source: "RECEPTION",
        purpose,
        idempotency_key: `legacy-appointment-${suffix}-${legacyPatientId}`,
        created_by: ownerId,
      }).returning("*");
      return {
        row,
        input: {
          branchId,
          patientId: legacyPatientId,
          doctorId,
          startsLocal: `2027-01-01T12:${String(minute).padStart(2, "0")}`,
          source: "RECEPTION",
          purpose,
          idempotencyKey: row.idempotency_key,
        },
      };
    };

    const confirmed = await insertLegacy("confirmed", 0);
    await db("appointment_communications").insert({
      clinic_id: clinicId,
      appointment_id: confirmed.row.id,
      status: "CONFIRMED_BY_PATIENT",
      note: "Synthetic historical confirmation",
      updated_by: ownerId,
    });
    const plain = await insertLegacy("plain", 10);
    const linkedFollowUp = await insertLegacy("follow-up", 20);
    await db("follow_up_tasks").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: legacyPatientId,
      source_appointment_id: linkedFollowUp.row.id,
      linked_appointment_id: linkedFollowUp.row.id,
      preferred_doctor_id: doctorId,
      assigned_employee_id: callCenterEmployeeId,
      specialization: "PROSTHODONTICS_OTHER",
      booking_purpose: "GENERAL_FOLLOW_UP",
      request_source: "RECEPTION_REQUEST",
      reason_type: "RECEPTION_REQUEST",
      due_date: "2027-01-01",
      reason: "Synthetic historical follow-up",
      suggested_duration_minutes: 10,
      status: "COMPLETED",
      created_by: ownerId,
      completed_by: ownerId,
      completed_at: new Date("2026-12-31T10:00:00.000Z"),
    });
    const waitlisted = await insertLegacy("waitlist", 30);
    await db("appointment_waitlist_requests").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: legacyPatientId,
      purpose: "GENERAL_FOLLOW_UP",
      duration_minutes: 10,
      required_doctor_id: doctorId,
      desired_from: "2027-01-01",
      desired_to: "2027-01-01",
      status: "BOOKED",
      booked_appointment_id: waitlisted.row.id,
      idempotency_key: randomUUID(),
      created_by: ownerId,
      closed_by: ownerId,
      closed_at: new Date("2026-12-31T10:00:00.000Z"),
    });
    const exception = await insertLegacy("slot-exception", 40, "TREATMENT_SESSION");
    const [plan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: legacyPatientId, doctor_id: doctorId, created_by: doctorUserId }).returning("*");
    const [planItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: plan.id, sequence: 1, service_id: serviceId, description: "Synthetic legacy treatment request", execution_status: "IN_PROGRESS" }).returning("*");
    const [treatmentRequest] = await db("follow_up_tasks").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: legacyPatientId,
      source_appointment_id: exception.row.id,
      linked_appointment_id: exception.row.id,
      preferred_doctor_id: doctorId,
      treatment_plan_item_id: planItem.id,
      treatment_plan_version: plan.version,
      assigned_employee_id: callCenterEmployeeId,
      specialization: "PROSTHODONTICS_OTHER",
      booking_purpose: "TREATMENT_SESSION",
      request_source: "DOCTOR_RECOMMENDATION",
      due_date: "2027-01-01",
      reason: "Synthetic historical treatment request",
      suggested_duration_minutes: 40,
      status: "COMPLETED",
      created_by: doctorUserId,
      completed_by: ownerId,
      completed_at: new Date("2026-12-31T10:00:00.000Z"),
    }).returning("*");
    await db("appointments").where({ id: exception.row.id }).update({ treatment_request_id: treatmentRequest.id });
    await db("treatment_slot_exceptions").insert({
      clinic_id: clinicId,
      follow_up_task_id: treatmentRequest.id,
      branch_id: branchId,
      patient_id: legacyPatientId,
      doctor_id: doctorId,
      plan_item_id: planItem.id,
      plan_version: plan.version,
      original_duration: 40,
      proposed_duration: 10,
      approved_duration: 10,
      starts_at: exception.row.planned_start_at,
      status: "BOOKED",
      decision_method: "DOCTOR_ACCOUNT",
      requested_by: ownerId,
      decided_by: doctorUserId,
      decided_at: new Date("2026-12-31T10:00:00.000Z"),
      appointment_id: exception.row.id,
      idempotency_key: randomUUID(),
    });

    const before = {
      appointments: await db("appointments").whereIn("id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first(),
      communications: await db("appointment_communications").whereIn("appointment_id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first(),
      history: await db("appointment_history").whereIn("appointment_id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first(),
      audit: await db("audit_logs").whereIn("entity_id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first(),
    };
    const legacyApi = express();
    legacyApi.use(express.json());
    legacyApi.use("/api", createJourneyRouter({ authenticateRequest: async () => ({ context: owner, sessionId: randomUUID() }) }, journey));
    legacyApi.use(errorMiddleware);

    await request(legacyApi)
      .post("/api/appointments")
      .set("Authorization", "Bearer synthetic-owner-token")
      .send(confirmed.input)
      .expect(409)
      .expect((response) => expect(response.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED"));
    for (const legacy of [plain, linkedFollowUp, waitlisted, exception]) {
      await expect(journey.createAppointment(owner, legacy.input)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    }
    await expect(journey.createAppointment(owner, { ...plain.input, doctorId: randomUUID() })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment(owner, { ...plain.input, startsLocal: "2027-01-01T13:00" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
    await expect(journey.createAppointment({ ...owner, permissions: [] }, plain.input)).rejects.toMatchObject({ code: "AUTH_FORBIDDEN", statusCode: 403 });
    await expect(journey.createAppointment({ ...owner, branches: [] }, plain.input)).rejects.toMatchObject({ code: "AUTH_FORBIDDEN", statusCode: 403 });

    const authorizedList = await request(legacyApi)
      .get("/api/appointments?date=2027-01-01")
      .set("Authorization", "Bearer synthetic-owner-token")
      .expect(200);
    expect(authorizedList.body.data.items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining([confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]));
    expect(await db("appointments").whereIn("id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first()).toEqual(before.appointments);
    expect(await db("appointment_communications").whereIn("appointment_id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first()).toEqual(before.communications);
    expect(await db("appointment_history").whereIn("appointment_id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first()).toEqual(before.history);
    expect(await db("audit_logs").whereIn("entity_id", [confirmed.row.id, plain.row.id, linkedFollowUp.row.id, waitlisted.row.id, exception.row.id]).count<{ count: string }>("* as count").first()).toEqual(before.audit);
    for (const legacy of [confirmed, plain, linkedFollowUp, waitlisted, exception]) {
      expect(await db("appointments").where({ id: legacy.row.id }).first()).toMatchObject({ request_canonical_version: null, request_fingerprint: null });
    }
  });

  it("keeps the original slot after a failed reschedule and atomically moves a successful one", async () => {
    const movingPatient = (await patientService.create(ctx(ownerId, ownerPermissions), { fullName: "Atomic Reschedule Patient", phone: "01000000301" })).patient;
    const blockerPatient = (await patientService.create(ctx(ownerId, ownerPermissions), { fullName: "Atomic Reschedule Blocker", phone: "01000000302" })).patient;
    const original = await journey.createAppointment(ctx(ownerId, ownerPermissions), {
      branchId, patientId: movingPatient.id, doctorId, startsLocal: "2026-10-12T17:00",
      source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `reschedule-origin-${movingPatient.id}`,
    });
    const blocker = await journey.createAppointment(ctx(ownerId, ownerPermissions), {
      branchId, patientId: blockerPatient.id, doctorId, startsLocal: "2026-10-12T17:10",
      source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `reschedule-blocker-${blockerPatient.id}`,
    });
    const historyBeforeFailure = await db("appointment_history").where({ appointment_id: original.id }).count<{ count: string }>("* as count").first();

    await expect(journey.reschedule(ctx(ownerId, ownerPermissions), original.id, {
      expectedVersion: original.version, branchId, doctorId, startsLocal: "2026-10-12T17:10", reason: "Synthetic conflict",
    })).rejects.toMatchObject({ code: "APPOINTMENT_TIME_CONFLICT", statusCode: 409 });
    expect(await db("appointments").where({ id: original.id }).first()).toMatchObject({
      planned_start_at: new Date("2026-10-12T14:00:00.000Z"),
      planned_end_at: new Date("2026-10-12T14:10:00.000Z"),
      version: original.version,
    });
    expect(await db("appointment_history").where({ appointment_id: original.id }).count<{ count: string }>("* as count").first()).toEqual(historyBeforeFailure);

    await journey.cancel(ctx(ownerId, ownerPermissions), blocker.id, { expectedVersion: blocker.version, reason: "Release synthetic target slot" });
    const moved = await journey.reschedule(ctx(ownerId, ownerPermissions), original.id, {
      expectedVersion: original.version, branchId, doctorId, startsLocal: "2026-10-12T17:10", reason: "Patient requested another time",
    });
    expect(moved).toMatchObject({ version: original.version + 1, plannedStartAt: new Date("2026-10-12T14:10:00.000Z") });
    const replacement = await journey.createAppointment(ctx(ownerId, ownerPermissions), {
      branchId, patientId: blockerPatient.id, doctorId, startsLocal: "2026-10-12T17:00",
      source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `reschedule-released-${blockerPatient.id}`,
    });
    expect(replacement.plannedStartAt).toEqual(new Date("2026-10-12T14:00:00.000Z"));
    await expect(journey.createAppointment(ctx(ownerId, ownerPermissions), {
      branchId, patientId: blockerPatient.id, doctorId, startsLocal: "2026-10-12T17:10",
      source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `reschedule-reserved-${blockerPatient.id}`,
    })).rejects.toMatchObject({ code: "APPOINTMENT_TIME_CONFLICT", statusCode: 409 });

    const racing = await journey.createAppointment(ctx(ownerId, ownerPermissions), {
      branchId, patientId: movingPatient.id, doctorId, startsLocal: "2026-10-12T17:20",
      source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `cancel-reschedule-race-${movingPatient.id}`,
    });
    const historyBeforeRace = Number((await db("appointment_history").where({ appointment_id: racing.id }).count<{ count: string }>("* as count").first())?.count ?? 0);
    const race = await Promise.allSettled([
      journey.cancel(ctx(ownerId, ownerPermissions), racing.id, { expectedVersion: racing.version, reason: "Synthetic concurrent cancellation" }),
      journey.reschedule(ctx(ownerId, ownerPermissions), racing.id, { expectedVersion: racing.version, branchId, doctorId, startsLocal: "2026-10-12T17:30", reason: "Synthetic concurrent reschedule" }),
    ]);
    expect(race.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(race.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(race.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "APPOINTMENT_VERSION_CONFLICT", statusCode: 409 } });
    expect(Number((await db("appointment_history").where({ appointment_id: racing.id }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(historyBeforeRace + 1);
  });

  it("authorizes the source appointment branch before version and reschedule checks", async () => {
    const hiddenBranchId = randomUUID();
    await db("branches").insert({
      id: hiddenBranchId,
      clinic_id: clinicId,
      name: "Hidden Reschedule Branch",
      code: `RS-${hiddenBranchId.slice(0, 6)}`,
    });
    const hiddenAppointments = await db("appointments").insert([
      {
        clinic_id: clinicId,
        branch_id: hiddenBranchId,
        patient_id: patientId,
        doctor_id: doctorId,
        planned_start_at: new Date("2198-02-01T10:00:00.000Z"),
        planned_end_at: new Date("2198-02-01T10:10:00.000Z"),
        planned_duration_minutes: 10,
        source: "RECEPTION",
        purpose: "GENERAL_FOLLOW_UP",
        idempotency_key: randomUUID(),
        created_by: ownerId,
      },
      {
        clinic_id: clinicId,
        branch_id: hiddenBranchId,
        patient_id: patientId,
        doctor_id: doctorId,
        planned_start_at: new Date("2198-02-01T10:20:00.000Z"),
        planned_end_at: new Date("2198-02-01T10:30:00.000Z"),
        planned_duration_minutes: 10,
        source: "RECEPTION",
        purpose: "GENERAL_FOLLOW_UP",
        idempotency_key: randomUUID(),
        created_by: ownerId,
      },
    ]).returning("*");
    const actor = ctx(receptionUserId, ownerPermissions, ["RECEPTION"]);
    const availability = await journey.nearestAvailability(actor, {
      branchId,
      doctorId,
      fromDate: "2026-10-12",
      purpose: "GENERAL_FOLLOW_UP",
      lookahead: 14,
    });
    expect(availability.slots.length).toBeGreaterThan(0);
    const startsLocal = new Date(availability.slots[0].start)
      .toLocaleString("sv-SE", { timeZone: "Africa/Cairo" })
      .replace(" ", "T")
      .slice(0, 16);
    const snapshot = async (appointmentId: string) => ({
      appointment: await db("appointments").where({ id: appointmentId }).first(),
      history: Number((await db("appointment_history").where({ appointment_id: appointmentId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      audit: Number((await db("audit_logs").where({ entity_id: appointmentId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      communication: Number((await db("appointment_communications").where({ appointment_id: appointmentId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      contactAttempts: Number((await db("contact_attempts").where({ appointment_id: appointmentId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      idempotencyCommands: Number((await db("finance_idempotency_commands").count<{ count: string }>("* as count").first())?.count ?? 0),
    });

    for (const [index, hidden] of hiddenAppointments.entries()) {
      const before = await snapshot(hidden.id);
      await expect(journey.reschedule(actor, hidden.id, {
        expectedVersion: index === 0 ? hidden.version + 1 : hidden.version,
        branchId,
        doctorId,
        startsLocal,
        reason: "Synthetic unauthorized source branch attempt",
      })).rejects.toMatchObject({ code: "APPOINTMENT_NOT_FOUND", statusCode: 404 });
      expect(await snapshot(hidden.id)).toEqual(before);
    }

    const authorizedBothBranches = {
      ...actor,
      branches: [
        ...actor.branches,
        { id: hiddenBranchId, name: "Hidden Reschedule Branch" },
      ],
    };
    await journey.cancel(authorizedBothBranches, hiddenAppointments[0].id, {
      expectedVersion: hiddenAppointments[0].version,
      reason: "Synthetic hidden-branch cancellation",
    });
    await expect(journey.reschedule(authorizedBothBranches, hiddenAppointments[1].id, {
      expectedVersion: hiddenAppointments[1].version,
      branchId,
      doctorId,
      startsLocal,
      reason: "Synthetic authorized cross-branch reschedule",
    })).resolves.toMatchObject({ branchId, version: hiddenAppointments[1].version + 1 });

    const hiddenQueue = await journey.listAppointments({ ...actor, roles: ["OWNER"] }, { date: "2198-02-01" });
    expect(hiddenQueue.items.map((item: any) => item.id)).not.toContain(hiddenAppointments[0].id);

    const authorizedSource = await journey.createAppointment(actor, {
      branchId,
      patientId,
      doctorId,
      startsLocal: "2026-10-26T17:00",
      source: "RECEPTION",
      purpose: "GENERAL_FOLLOW_UP",
      idempotencyKey: randomUUID(),
    });
    const beforeTargetDenial = await snapshot(authorizedSource.id);
    await expect(journey.reschedule(actor, authorizedSource.id, {
      expectedVersion: authorizedSource.version,
      branchId: hiddenBranchId,
      doctorId,
      startsLocal: "2026-10-26T17:10",
      reason: "Synthetic unauthorized destination branch attempt",
    })).rejects.toMatchObject({ code: "AUTH_FORBIDDEN", statusCode: 403 });
    expect(await snapshot(authorizedSource.id)).toEqual(beforeTargetDenial);
  });

  it("does not disclose source appointment existence through the real reschedule route", async () => {
    const hiddenBranchId = randomUUID();
    const hiddenAppointmentId = randomUUID();
    const accessibleAppointmentId = randomUUID();
    await db("branches").insert({
      id: hiddenBranchId,
      clinic_id: clinicId,
      name: "Revoked Reschedule Branch",
      code: `RV-${hiddenBranchId.slice(0, 6)}`,
    });
    await db("appointments").insert([
      {
        id: hiddenAppointmentId,
        clinic_id: clinicId,
        branch_id: hiddenBranchId,
        patient_id: patientId,
        doctor_id: doctorId,
        planned_start_at: new Date("2198-03-01T10:00:00.000Z"),
        planned_end_at: new Date("2198-03-01T10:10:00.000Z"),
        planned_duration_minutes: 10,
        source: "RECEPTION",
        purpose: "GENERAL_FOLLOW_UP",
        idempotency_key: randomUUID(),
        created_by: ownerId,
      },
      {
        id: accessibleAppointmentId,
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        doctor_id: doctorId,
        planned_start_at: new Date("2198-03-01T11:00:00.000Z"),
        planned_end_at: new Date("2198-03-01T11:10:00.000Z"),
        planned_duration_minutes: 10,
        source: "RECEPTION",
        purpose: "GENERAL_FOLLOW_UP",
        idempotency_key: randomUUID(),
        created_by: ownerId,
      },
    ]);

    const receptionEmployee = await db("employees").where({
      clinic_id: clinicId,
      user_id: receptionUserId,
    }).first();
    await db("user_branches").insert({
      clinic_id: clinicId,
      user_id: receptionUserId,
      branch_id: hiddenBranchId,
    });
    await db("employee_branches").insert({
      clinic_id: clinicId,
      employee_id: receptionEmployee.id,
      branch_id: hiddenBranchId,
    });
    const receptionLogin = await request(app).post("/api/auth/login").send({
      identifier: "reception",
      password: process.env.DEV_RECEPTION_PASSWORD,
    });
    expect(receptionLogin.status).toBe(200);
    const receptionAuthorization = `Bearer ${receptionLogin.body.data.accessToken}`;
    await db("employee_branches").where({ employee_id: receptionEmployee.id, branch_id: hiddenBranchId }).delete();
    await db("user_branches").where({ user_id: receptionUserId, branch_id: hiddenBranchId }).delete();

    const clinicTemplate = await db("clinics").where({ id: clinicId }).first();
    const branchTemplate = await db("branches").where({ id: branchId }).first();
    const userTemplate = await db("users").where({ id: ownerId }).first();
    const employeeTemplate = await db("employees").where({ user_id: ownerId }).first();
    const doctorTemplate = await db("doctor_profiles").where({ id: doctorId }).first();
    const patientTemplate = await db("patients").where({ id: patientId }).first();
    const crossClinicId = randomUUID();
    const crossBranchId = randomUUID();
    const crossUserId = randomUUID();
    const crossEmployeeId = randomUUID();
    const crossDoctorId = randomUUID();
    const crossPatientId = randomUUID();
    const crossAppointmentId = randomUUID();
    await db("clinics").insert({
      ...clinicTemplate,
      id: crossClinicId,
      name: "Synthetic Cross Clinic",
      code: `XC-${crossClinicId.slice(0, 8)}`,
    });
    await db("branches").insert({
      ...branchTemplate,
      id: crossBranchId,
      clinic_id: crossClinicId,
      name: "Synthetic Cross Clinic Branch",
      code: "MAIN",
    });
    await db("users").insert({
      ...userTemplate,
      id: crossUserId,
      clinic_id: crossClinicId,
      username: `cross-${crossUserId.slice(0, 8)}`,
      display_name: "Synthetic Cross Clinic User",
      email: `cross-${crossUserId.slice(0, 8)}@example.invalid`,
      phone: null,
      failed_login_attempts: 0,
      locked_at: null,
      last_login_at: null,
    });
    await db("employees").insert({
      ...employeeTemplate,
      id: crossEmployeeId,
      clinic_id: crossClinicId,
      user_id: crossUserId,
      full_name: "Synthetic Cross Clinic Doctor",
      created_by: crossUserId,
      updated_by: crossUserId,
    });
    await db("doctor_profiles").insert({
      ...doctorTemplate,
      id: crossDoctorId,
      clinic_id: crossClinicId,
      employee_id: crossEmployeeId,
    });
    await db("patients").insert({
      ...patientTemplate,
      id: crossPatientId,
      clinic_id: crossClinicId,
      file_number: "XC-000001",
      full_name: "Synthetic Cross Clinic Patient",
      phone: "01000000981",
      normalized_phone: "201000000981",
      email: null,
      created_by: crossUserId,
      updated_by: crossUserId,
    });
    await db("appointments").insert({
      id: crossAppointmentId,
      clinic_id: crossClinicId,
      branch_id: crossBranchId,
      patient_id: crossPatientId,
      doctor_id: crossDoctorId,
      planned_start_at: new Date("2198-03-01T12:00:00.000Z"),
      planned_end_at: new Date("2198-03-01T12:10:00.000Z"),
      planned_duration_minutes: 10,
      source: "RECEPTION",
      purpose: "GENERAL_FOLLOW_UP",
      idempotency_key: randomUUID(),
      created_by: crossUserId,
    });

    const missingAppointmentId = randomUUID();
    const payload = {
      expectedVersion: 1,
      branchId,
      doctorId,
      startsLocal: "2198-03-02T17:00",
      reason: "Synthetic non-disclosing source authorization check",
    };
    const patchAppointment = (token: string, id: string, expectedVersion = 1) => request(app)
      .patch(`/api/appointments/${id}/reschedule`)
      .set("Authorization", token)
      .send({ ...payload, expectedVersion });
    const stableDenial = (response: Awaited<ReturnType<typeof patchAppointment>>) => {
      const { requestId: _requestId, ...error } = response.body.error;
      return {
        status: response.status,
        error,
        headers: {
          cacheControl: response.headers["cache-control"] ?? null,
          contentType: response.headers["content-type"] ?? null,
          wwwAuthenticate: response.headers["www-authenticate"] ?? null,
        },
      };
    };
    const businessSnapshot = async () => ({
      appointments: await db("appointments")
        .select("id", "branch_id", "planned_start_at", "planned_end_at", "version", "journey_state", "outcome")
        .whereIn("id", [hiddenAppointmentId, accessibleAppointmentId, crossAppointmentId])
        .orderBy("id"),
      history: Number((await db("appointment_history").whereIn("appointment_id", [hiddenAppointmentId, accessibleAppointmentId, crossAppointmentId]).count<{ count: string }>("* as count").first())?.count ?? 0),
      audit: Number((await db("audit_logs").whereIn("entity_id", [hiddenAppointmentId, accessibleAppointmentId, crossAppointmentId, missingAppointmentId]).count<{ count: string }>("* as count").first())?.count ?? 0),
      communications: Number((await db("appointment_communications").whereIn("appointment_id", [hiddenAppointmentId, accessibleAppointmentId, crossAppointmentId]).count<{ count: string }>("* as count").first())?.count ?? 0),
      contactAttempts: Number((await db("contact_attempts").whereIn("appointment_id", [hiddenAppointmentId, accessibleAppointmentId, crossAppointmentId]).count<{ count: string }>("* as count").first())?.count ?? 0),
      visits: Number((await db("visits").whereIn("appointment_id", [hiddenAppointmentId, accessibleAppointmentId, crossAppointmentId]).count<{ count: string }>("* as count").first())?.count ?? 0),
      charges: Number((await db("charges").count<{ count: string }>("* as count").first())?.count ?? 0),
      payments: Number((await db("payments").count<{ count: string }>("* as count").first())?.count ?? 0),
      commands: Number((await db("finance_idempotency_commands").count<{ count: string }>("* as count").first())?.count ?? 0),
    });
    const before = await businessSnapshot();
    const missing = await patchAppointment(receptionAuthorization, missingAppointmentId);
    const hiddenCurrent = await patchAppointment(receptionAuthorization, hiddenAppointmentId);
    const hiddenStale = await patchAppointment(receptionAuthorization, hiddenAppointmentId, 999);
    const crossClinic = await patchAppointment(receptionAuthorization, crossAppointmentId);

    const expectedSafeDenial = stableDenial(missing);
    expect(expectedSafeDenial).toMatchObject({
      status: 404,
      error: { code: "APPOINTMENT_NOT_FOUND", message: "Record was not found" },
    });
    expect(stableDenial(hiddenCurrent)).toEqual(expectedSafeDenial);
    expect(stableDenial(hiddenStale)).toEqual(expectedSafeDenial);
    expect(stableDenial(crossClinic)).toEqual(expectedSafeDenial);

    const doctorLogin = await request(app).post("/api/auth/login").send({
      identifier: "dr.belal",
      password: process.env.DEV_TEAM_PASSWORD,
    });
    expect(doctorLogin.status).toBe(200);
    const doctorAuthorization = `Bearer ${doctorLogin.body.data.accessToken}`;
    const genericDenials = await Promise.all([
      patchAppointment(doctorAuthorization, accessibleAppointmentId),
      patchAppointment(doctorAuthorization, hiddenAppointmentId),
      patchAppointment(doctorAuthorization, missingAppointmentId),
      patchAppointment(doctorAuthorization, crossAppointmentId),
    ]);
    const expectedGenericDenial = stableDenial(genericDenials[0]);
    expect(expectedGenericDenial).toMatchObject({
      status: 403,
      error: { code: "AUTH_FORBIDDEN", message: "Permission is required" },
    });
    expect(genericDenials.map(stableDenial)).toEqual([
      expectedGenericDenial,
      expectedGenericDenial,
      expectedGenericDenial,
      expectedGenericDenial,
    ]);
    expect(await businessSnapshot()).toEqual(before);
  });

  it("allows multiple waiting patients but transactionally permits only one active consultation per Doctor", async () => {
    const first = await patientService.create(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { fullName: "Concurrent Consultation One", phone: "01000000201" });
    const second = await patientService.create(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { fullName: "Concurrent Consultation Two", phone: "01000000202" });
    const waiting = await db("appointments").insert([
      { clinic_id: clinicId, branch_id: branchId, patient_id: first.patient.id, doctor_id: doctorId, planned_start_at: new Date("2026-10-22T10:00:00.000Z"), planned_end_at: new Date("2026-10-22T10:10:00.000Z"), planned_duration_minutes: 10, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "WAITING", idempotency_key: `active-doctor-one-${first.patient.id}`, created_by: ownerId },
      { clinic_id: clinicId, branch_id: branchId, patient_id: second.patient.id, doctor_id: doctorId, planned_start_at: new Date("2026-10-22T10:10:00.000Z"), planned_end_at: new Date("2026-10-22T10:20:00.000Z"), planned_duration_minutes: 10, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "WAITING", idempotency_key: `active-doctor-two-${second.patient.id}`, created_by: ownerId },
    ]).returning("*");
    await patientService.saveMedicalSafety(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), first.patient.id, { expectedVersion: 0, allergies: "No known allergies", questionnaire: {} });
    await patientService.saveMedicalSafety(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), second.patient.id, { expectedVersion: 0, allergies: "No known allergies", questionnaire: {} });

    const results = await Promise.allSettled(waiting.map((row) => journey.startVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), row.id, { expectedVersion: 1, healthHistoryChanged: false, medicalHistoryVersion: 1 })));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected?.reason).toMatchObject({ statusCode: 409, code: "DOCTOR_ALREADY_IN_CONSULTATION" });
    expect(await db("appointments").where({ clinic_id: clinicId, doctor_id: doctorId, journey_state: "WITH_DOCTOR" }).whereIn("id", waiting.map((row) => row.id)).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("appointments").where({ clinic_id: clinicId, doctor_id: doctorId, journey_state: "WAITING" }).whereIn("id", waiting.map((row) => row.id)).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });

    const activeAppointment = await db("appointments").where({ clinic_id: clinicId, doctor_id: doctorId, journey_state: "WITH_DOCTOR" }).whereIn("id", waiting.map((row) => row.id)).first();
    const activeVisit: any = await journey.getVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), activeAppointment.id);
    await journey.interruptVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), activeVisit.id, { expectedVisitVersion: activeVisit.version, expectedAppointmentVersion: activeAppointment.version, reason: "Synthetic concurrency test cleanup" });
  });

  it("returns nearest server-side availability without per-day client requests", async () => {
    const result = await journey.nearestAvailability(ctx(ownerId, ownerPermissions), { branchId, doctorId, fromDate: "2026-10-12", purpose: "DENTAL_EXAM", lookahead: "14" });
    expect(result.slots.length).toBeGreaterThan(0); expect(result.slots.length).toBeLessThanOrEqual(10);
    expect(result.slots.every((slot) => slot.doctorId === doctorId)).toBe(true);
    expect(result.slots.map((slot) => slot.start.getTime())).toEqual([...result.slots].map((slot) => slot.start.getTime()).sort((a, b) => a - b));
  });

  it("enforces 16:00-22:00, purpose durations, half-open boundaries, and nonworking days", async () => {
    const patientIds = Array.from({ length: 8 }, () => randomUUID());
    await db("patients").insert(patientIds.map((id, index) => ({ id, clinic_id: clinicId, file_number: `GRID-${id.slice(0, 8)}`, full_name: `Grid Fixture ${index + 1}`, phone: `010000001${index}0`, normalized_phone: `2010000001${index}0`, status: "ACTIVE", created_by: ownerId, updated_by: ownerId })));
    const create = (patientId: string, startsLocal: string, purpose: "DENTAL_EXAM" | "GENERAL_FOLLOW_UP" | "ORTHODONTIC_FOLLOW_UP", key: string) => journey.createAppointment(ctx(ownerId, ownerPermissions), { branchId, patientId, doctorId, startsLocal, source: "RECEPTION", purpose, idempotencyKey: key });
    const orthodonticAvailability = await journey.nearestAvailability(ctx(ownerId, ownerPermissions), { branchId, doctorId, fromDate: "2026-11-02", purpose: "ORTHODONTIC_FOLLOW_UP", lookahead: "14" });
    const firstOrthodonticStarts = orthodonticAvailability.slots.slice(0, 2).map((slot) => slot.start.toISOString());
    expect(firstOrthodonticStarts).toEqual(["2026-11-02T14:00:00.000Z", "2026-11-02T14:15:00.000Z"]);
    const first = await create(patientIds[0], "2026-11-02T16:00", "GENERAL_FOLLOW_UP", `grid-a-${patientIds[0]}`);
    const exam = await create(patientIds[1], "2026-11-02T16:10", "DENTAL_EXAM", `grid-b-${patientIds[1]}`);
    const third = await create(patientIds[2], "2026-11-02T16:40", "GENERAL_FOLLOW_UP", `grid-c-${patientIds[2]}`);
    expect([first.durationMinutes, exam.durationMinutes, third.durationMinutes]).toEqual([10, 30, 10]);
    await expect(create(patientIds[3], "2026-11-02T15:50", "GENERAL_FOLLOW_UP", `grid-early-${patientIds[3]}`)).rejects.toMatchObject({ code: "APPOINTMENT_TIME_UNAVAILABLE" });
    await expect(create(patientIds[3], "2026-11-02T21:40", "DENTAL_EXAM", `grid-late-exam-${patientIds[3]}`)).rejects.toMatchObject({ code: "APPOINTMENT_TIME_UNAVAILABLE" });
    await expect(create(patientIds[4], "2026-11-02T21:50", "GENERAL_FOLLOW_UP", `grid-last-${patientIds[4]}`)).resolves.toMatchObject({ durationMinutes: 10 });
    await expect(create(patientIds[5], "2026-11-09T16:00", "ORTHODONTIC_FOLLOW_UP", `ortho-grid-a-${patientIds[5]}`)).resolves.toMatchObject({ durationMinutes: 15 });
    await expect(create(patientIds[6], "2026-11-09T16:15", "ORTHODONTIC_FOLLOW_UP", `ortho-grid-b-${patientIds[6]}`)).resolves.toMatchObject({ durationMinutes: 15 });
    await expect(create(patientIds[7], "2026-11-09T16:10", "ORTHODONTIC_FOLLOW_UP", `ortho-grid-overlap-${patientIds[7]}`)).rejects.toMatchObject({ code: "APPOINTMENT_TIME_CONFLICT" });
    await expect(journey.availability(ctx(ownerId, ownerPermissions), { branchId, doctorId, date: "2026-11-03", purpose: "GENERAL_FOLLOW_UP" })).resolves.toMatchObject({ intervals: [] });
  });

  it("keeps unissued registrations unissued after cancellation and no-show", async () => {
    const registered = await patientService.create(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { fullName: "UAT2 Unissued Registration", phone: "01000000008" });
    const cancelled: any = await journey.createAppointment(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { branchId, patientId: registered.patient.id, doctorId, startsLocal: "2026-10-12T18:00", source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `uat2-cancelled-${registered.patient.id}` });
    await journey.cancel(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), cancelled.id, { expectedVersion: cancelled.version, reason: "Synthetic pre-attendance cancellation" });

    const noShowId = randomUUID();
    await db("appointments").insert({ id: noShowId, clinic_id: clinicId, branch_id: branchId, patient_id: registered.patient.id, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T08:00:00.000Z"), planned_end_at: new Date("2026-10-12T08:10:00.000Z"), planned_duration_minutes: 10, source: "CALL_CENTER", purpose: "GENERAL_FOLLOW_UP", journey_state: "NOT_STARTED", version: 1, idempotency_key: `uat2-no-show-${registered.patient.id}`, created_by: receptionUserId });
    await journey.noShow(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), noShowId, { expectedVersion: 1 });

    expect((await db("patients").where({ clinic_id: clinicId, id: registered.patient.id }).first()).file_number).toBeNull();
    const history = await journey.patientJourney(ctx(receptionUserId, ["patients.view"], ["RECEPTION"]), registered.patient.id);
    expect(history.appointments.map((item: any) => item.id)).toEqual(expect.arrayContaining([cancelled.id, noShowId]));
  });

  it("preserves an existing official file number during Check-in", async () => {
    const existingPatientId = randomUUID();
    const existingFileNumber = `EX-${randomUUID().slice(0, 8)}`;
    await db("patients").insert({ id: existingPatientId, clinic_id: clinicId, file_number: existingFileNumber, full_name: "UAT2 Existing File", phone: "01000000007", normalized_phone: "201000000007", status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    const booked: any = await journey.createAppointment(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { branchId, patientId: existingPatientId, doctorId, startsLocal: "2026-10-12T20:00", source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `uat2-existing-${existingPatientId}` });
    const arrived: any = await journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), booked.id, { expectedVersion: booked.version });
    expect(arrived.fileNumber).toBe(existingFileNumber);
    expect((await db("patients").where({ clinic_id: clinicId, id: existingPatientId }).first()).file_number).toBe(existingFileNumber);
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_id: existingPatientId, action: "PATIENT_FILE_ISSUED" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
  });

  it("keeps first Check-in file issuance atomic across concurrency and downstream failures", async () => {
    const reception = ctx(receptionUserId, ownerPermissions, ["RECEPTION"]);
    const createUnissuedAppointment = async (name: string, phone: string, purpose: "GENERAL_FOLLOW_UP" | "DENTAL_EXAM", start: string) => {
      const patient = (await patientService.create(reception, { fullName: name, phone })).patient;
      const startAt = new Date(start);
      const [appointmentRow] = await db("appointments").insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patient.id,
        doctor_id: doctorId,
        planned_start_at: startAt,
        planned_end_at: new Date(startAt.getTime() + 30 * 60_000),
        planned_duration_minutes: 30,
        source: "RECEPTION",
        purpose,
        journey_state: "NOT_STARTED",
        version: 1,
        idempotency_key: randomUUID(),
        created_by: receptionUserId,
      }).returning("*");
      return { patient, appointment: appointmentRow };
    };

    const concurrentA = await createUnissuedAppointment("Synthetic Concurrent File A", "01077001001", "GENERAL_FOLLOW_UP", "2098-02-01T08:00:00.000Z");
    const concurrentB = await createUnissuedAppointment("Synthetic Concurrent File B", "01077001002", "GENERAL_FOLLOW_UP", "2098-02-01T09:00:00.000Z");
    const [arrivalA, arrivalB] = await Promise.all([
      journey.checkIn(reception, concurrentA.appointment.id, { expectedVersion: 1 }),
      journey.checkIn(reception, concurrentB.appointment.id, { expectedVersion: 1 }),
    ]);
    expect(arrivalA.fileNumber).toMatch(/^[A-Z0-9]{2,5}-\d{6,}$/);
    expect(arrivalB.fileNumber).toMatch(/^[A-Z0-9]{2,5}-\d{6,}$/);
    expect(arrivalA.fileNumber).not.toBe(arrivalB.fileNumber);
    expect(await db("audit_logs").whereIn("entity_id", [concurrentA.patient.id, concurrentB.patient.id]).where({ action: "PATIENT_FILE_ISSUED" })).toHaveLength(2);

    const auditFailure = await createUnissuedAppointment("Synthetic Audit Rollback", "01077001003", "GENERAL_FOLLOW_UP", "2098-02-01T10:00:00.000Z");
    const functionName = `fail_patient_file_audit_${randomUUID().replaceAll("-", "")}`;
    const triggerName = `fail_patient_file_audit_${randomUUID().replaceAll("-", "")}`;
    const counterBeforeAuditFailure = await db("patient_file_counters").where({ clinic_id: clinicId }).first();
    try {
      await db.raw(`
        CREATE FUNCTION "${functionName}"() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'synthetic patient file audit failure';
        END;
        $$;
        CREATE TRIGGER "${triggerName}"
        BEFORE INSERT ON audit_logs
        FOR EACH ROW
        WHEN (NEW.action = 'PATIENT_FILE_ISSUED' AND NEW.entity_id = '${auditFailure.patient.id}'::uuid)
        EXECUTE FUNCTION "${functionName}"();
      `);
      await expect(journey.checkIn(reception, auditFailure.appointment.id, { expectedVersion: 1 })).rejects.toThrow("synthetic patient file audit failure");
    } finally {
      await db.raw(`DROP TRIGGER IF EXISTS "${triggerName}" ON audit_logs; DROP FUNCTION IF EXISTS "${functionName}"();`);
    }
    expect(await db("patients").where({ id: auditFailure.patient.id }).first()).toMatchObject({ file_number: null });
    expect(await db("appointments").where({ id: auditFailure.appointment.id }).first()).toMatchObject({ journey_state: "NOT_STARTED", version: 1 });
    expect(await db("audit_logs").where({ entity_id: auditFailure.patient.id, action: "PATIENT_FILE_ISSUED" })).toHaveLength(0);
    expect(await db("patient_file_counters").where({ clinic_id: clinicId }).first()).toMatchObject({ last_value: counterBeforeAuditFailure.last_value });

    const laterFailure = await createUnissuedAppointment("Synthetic Later Check-in Rollback", "01077001004", "DENTAL_EXAM", "2098-02-01T11:00:00.000Z");
    const counterBeforeLaterFailure = await db("patient_file_counters").where({ clinic_id: clinicId }).first();
    await expect(journey.checkIn(reception, laterFailure.appointment.id, { expectedVersion: 1 })).rejects.toMatchObject({ code: "INITIAL_EXAM_HISTORY_DECISION_REQUIRED" });
    expect(await db("patients").where({ id: laterFailure.patient.id }).first()).toMatchObject({ file_number: null });
    expect(await db("appointments").where({ id: laterFailure.appointment.id }).first()).toMatchObject({ journey_state: "NOT_STARTED", version: 1 });
    expect(await db("patient_initial_examinations").where({ patient_id: laterFailure.patient.id })).toHaveLength(0);
    expect(await db("audit_logs").where({ entity_id: laterFailure.patient.id, action: "PATIENT_FILE_ISSUED" })).toHaveLength(0);
    expect(await db("charges").whereIn("patient_id", [auditFailure.patient.id, laterFailure.patient.id])).toHaveLength(0);
    expect(await db("visits").whereIn("patient_id", [auditFailure.patient.id, laterFailure.patient.id])).toHaveLength(0);
    expect(await db("patient_file_counters").where({ clinic_id: clinicId }).first()).toMatchObject({ last_value: counterBeforeLaterFailure.last_value });
  });

  it("keeps a booking quote separate, preserves patient-reported intake, and records left-before-seen once", async () => {
    const created = await patientService.create(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { fullName: "UAT2- First Visit", phone: "01000000009" });
    expect(created.patient.fileNumber).toBeNull();
    const quoted: any = await journey.createAppointment(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { branchId, patientId: created.patient.id, doctorId, serviceId, startsLocal: "2026-10-12T18:30", source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `uat2-quoted-${created.patient.id}` });
    expect(quoted).toMatchObject({ quotedServiceId: serviceId, quotedServiceName: expect.any(String), quotedAmount: expect.any(String), quoteSource: "SERVICE_CATALOG_REFERENCE", patientClassification: "NEW" });
    const secondBooking: any = await journey.createAppointment(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { branchId, patientId: created.patient.id, doctorId, startsLocal: "2026-10-12T17:30", source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `uat2-second-booking-${created.patient.id}` });
    expect(secondBooking.patientId).toBe(created.patient.id);
    expect((await db("patients").where({ clinic_id: clinicId, id: created.patient.id }).first()).file_number).toBeNull();
    const callCenterView: any = await journey.listAppointments(ctx(receptionUserId, ["appointments.view"], ["CALL_CENTER"]), { date: "2026-10-12" });
    const privateQuote = callCenterView.items.find((item: any) => item.id === quoted.id);
    expect(privateQuote).not.toHaveProperty("quotedAmount");
    expect(privateQuote).not.toHaveProperty("quotedAt");
    expect(privateQuote).not.toHaveProperty("quoteSource");
    expect(await db("charges").where({ clinic_id: clinicId, patient_id: created.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });

    const intake: any = await patientService.createHealthIntake(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), created.patient.id, { appointmentId: quoted.id, complaint: "UAT2- synthetic complaint", changeStatus: "FIRST_VISIT", questionnaire: { HAS_ALLERGIES: { answer: "UNKNOWN", details: null }, TAKES_MEDICATIONS: { answer: "NO", details: null } } });
    expect(intake).toMatchObject({ source: "PATIENT_REPORTED", reviewState: "PENDING_DOCTOR_REVIEW", appointmentId: quoted.id, capturedBy: receptionUserId });
    const [authorizationAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: created.patient.id, doctor_id: doctorId, planned_start_at: "2098-01-01T10:00:00.000Z", planned_end_at: "2098-01-01T10:10:00.000Z", planned_duration_minutes: 10, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "NOT_STARTED", idempotency_key: randomUUID(), created_by: receptionUserId }).returning("id");
    const reviewed: any = await patientService.confirmHealthIntake(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), created.patient.id, intake.id, { expectedMedicalVersion: 0, allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null });
    expect(reviewed).toMatchObject({ intake: { reviewState: "DOCTOR_CONFIRMED", officialMedicalHistoryVersion: 1 }, medicalSafety: { version: 1 } });
    expect((await patientService.healthIntakes(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), created.patient.id))[0]).toMatchObject({ source: "PATIENT_REPORTED", reviewState: "DOCTOR_CONFIRMED", complaint: "UAT2- synthetic complaint" });
    const arrivals = await Promise.all([
      journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), quoted.id, { expectedVersion: quoted.version }),
      journey.checkIn(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), quoted.id, { expectedVersion: quoted.version }),
    ]);
    expect(arrivals[0].fileNumber).toMatch(/^[A-Z0-9]{2,5}-\d{6,}$/);
    expect(arrivals[1].fileNumber).toBe(arrivals[0].fileNumber);
    expect((await db("patients").where({ clinic_id: clinicId, id: created.patient.id }).first()).file_number).toBe(arrivals[0].fileNumber);
    expect(await db("appointment_history").where({ clinic_id: clinicId, appointment_id: quoted.id, event_type: "CHECKED_IN" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    let current: any = arrivals[0];
    current = await journey.markWaiting(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), quoted.id, { expectedVersion: current.version });
    const left: any = await journey.markLeftBeforeSeen(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), quoted.id, { expectedVersion: current.version, reason: "DOCTOR_DELAY" });
    expect(left).toMatchObject({ outcome: "LEFT_BEFORE_SEEN", leftReason: "DOCTOR_DELAY", waitingDurationMinutes: expect.any(Number), patientClassification: "NEW" });
    expect((await journey.markLeftBeforeSeen(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), quoted.id, { expectedVersion: current.version, reason: "DOCTOR_DELAY" }))?.id).toBe(quoted.id);
    expect(await db("follow_up_tasks").where({ clinic_id: clinicId, source_appointment_id: quoted.id, reason_type: "LEFT_BEFORE_SEEN" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("cash_movements").where({ clinic_id: clinicId }).whereRaw("reason LIKE ?", ["%UAT2- First Visit%"]).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    const reports = new ReportService();
    const reportContext = ctx(ownerId, ["reports.view"], ["OWNER"]);
    const report: any = await reports.overview(reportContext, { from: "2026-10-12", to: "2026-10-12", branchId });
    const leftRows: any[] = await reports.details(reportContext, { kind: "LEFT_BEFORE_SEEN", from: "2026-10-12", to: "2026-10-12", branchId });
    expect(report.operations.states.LEFT_BEFORE_SEEN).toBeGreaterThanOrEqual(1);
    expect(leftRows.find((row) => row.id === quoted.id)).toMatchObject({ reason: "DOCTOR_DELAY", waitingDurationMinutes: expect.any(Number), recoveryStatus: "OPEN" });

    const followUp: any = await journey.createAppointment(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { branchId, patientId: created.patient.id, doctorId, startsLocal: "2026-10-15T16:00", source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `uat2-no-change-${created.patient.id}` });
    const unchanged: any = await patientService.createHealthIntake(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), created.patient.id, { appointmentId: followUp.id, complaint: null, changeStatus: "NO_CHANGE", questionnaire: { HAS_ALLERGIES: { answer: "NO", details: null } } });
    const unchangedReview: any = await patientService.confirmHealthIntake(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), created.patient.id, unchanged.id, { expectedMedicalVersion: 1 });
    expect(unchangedReview.medicalSafety.version).toBe(1);
    expect(await db("patient_medical_safety_history").where({ clinic_id: clinicId, patient_id: created.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    await db("appointments").where({ id: authorizationAppointment.id }).delete();
  });

  it("keeps communication separate and creates one no-show follow-up after grace", async()=>{
    const noShowJourney = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => new Date("2026-10-12T17:00:00.000Z"));
    const noShow:any=await noShowJourney.createAppointment(ctx(ownerId,ownerPermissions),{branchId,patientId,doctorId,startsLocal:"2026-10-12T19:30",source:"CALL_CENTER",purpose:"GENERAL_FOLLOW_UP",idempotencyKey:`no-show-${patientId}`});
    await noShowJourney.setCommunication(ctx(ownerId,ownerPermissions),noShow.id,{status:"NO_ANSWER",note:"No answer fixture"});
    await noShowJourney.noShow(ctx(ownerId,ownerPermissions),noShow.id,{expectedVersion:noShow.version});
    expect((await journey.listAppointments(ctx(ownerId,ownerPermissions),{date:"2026-10-12"})).items.find((item:any)=>item.id===noShow.id)?.noShowByName).toBeTruthy();
    const tasks:any[]=await journey.listFollowUps(ctx(ownerId,["followups.view"],["OWNER"]),{status:"OPEN"});const task=tasks.find(x=>x.sourceAppointmentId===noShow.id);expect(task).toMatchObject({reasonType:"NO_SHOW",patientId});
    await expect(noShowJourney.noShow(ctx(ownerId,ownerPermissions),noShow.id,{expectedVersion:noShow.version})).rejects.toMatchObject({code:"APPOINTMENT_VERSION_CONFLICT"});expect((await db("follow_up_tasks").where({source_appointment_id:noShow.id}).count<{count:string}>("* as count").first())?.count).toBe("1");
  });

  it("enforces the narrow Confirmation Agent role and patient-requested cancellation", async () => {
    const permissionCodes = [
      "appointments.view",
      "appointments.cancel",
      "appointments.communication.view",
      "appointments.communication.manage",
      "contact_attempts.create",
      "notifications.view",
    ];
    const role = await db("roles").where({ clinic_id: clinicId, code: "CONFIRMATION_AGENT" }).first();
    const grants = await db("role_permissions as rp")
      .join("permissions as permission", "permission.id", "rp.permission_id")
      .where({ "rp.role_id": role.id })
      .orderBy("permission.code")
      .pluck("permission.code");
    expect(grants).toEqual([...permissionCodes].sort());

    const userId = randomUUID();
    const employeeId = randomUUID();
    await db("users").insert({ id: userId, clinic_id: clinicId, username: `confirmation.${userId}`, email: `confirmation.${userId}@example.invalid`, display_name: "Confirmation Fixture", password_hash: "synthetic-test-hash", status: "ACTIVE" });
    await db("user_roles").insert({ clinic_id: clinicId, user_id: userId, role_id: role.id });
    await db("user_branches").insert({ clinic_id: clinicId, user_id: userId, branch_id: branchId });
    await db("employees").insert({ id: employeeId, clinic_id: clinicId, user_id: userId, full_name: "Confirmation Fixture", employment_status: "ACTIVE", created_by: ownerId, updated_by: ownerId });
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: employeeId, branch_id: branchId });
    const agent = ctx(userId, permissionCodes, ["CONFIRMATION_AGENT"]);

    const appointmentId = randomUUID();
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: "2026-10-13T13:00:00.000Z", planned_end_at: "2026-10-13T13:30:00.000Z", planned_duration_minutes: 30, source: "CALL_CENTER", purpose: "DENTAL_EXAM", idempotency_key: `confirmation-${appointmentId}`, created_by: ownerId });
    const otherBranchId = randomUUID();
    const hiddenAppointmentId = randomUUID();
    await db("branches").insert({ id: otherBranchId, clinic_id: clinicId, name: "Confirmation Hidden Branch", code: `CONF-${otherBranchId.slice(0, 6)}` });
    await db("appointments").insert({ id: hiddenAppointmentId, clinic_id: clinicId, branch_id: otherBranchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: "2026-10-13T14:00:00.000Z", planned_end_at: "2026-10-13T14:30:00.000Z", planned_duration_minutes: 30, source: "CALL_CENTER", purpose: "DENTAL_EXAM", idempotency_key: `confirmation-hidden-${hiddenAppointmentId}`, created_by: ownerId });

    const otherPatientId = randomUUID();
    await db("patients").insert({ id: otherPatientId, clinic_id: clinicId, file_number: `CONF-${otherPatientId.slice(0, 6)}`, full_name: "Confirmation Other Patient", phone: "01000000999", normalized_phone: "201000000999", status: "ACTIVE", created_by: ownerId });
    const invalidAttemptCountBefore = Number((await db("contact_attempts").where({ clinic_id: clinicId, employee_id: employeeId }).count<{ count: string }[]>({ count: "id" }).first())?.count ?? 0);
    const invalidAuditCountBefore = Number((await db("audit_logs").where({ clinic_id: clinicId, actor_user_id: userId }).count<{ count: string }[]>({ count: "id" }).first())?.count ?? 0);
    const invalidInput = { attemptId: randomUUID(), channel: "CALL", result: "CONTACTED" };

    await expect(journey.recordPatientContactAttempt(agent, patientId, invalidInput)).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT", details: { field: "appointmentId" } });
    await expect(journey.recordPatientContactAttempt(agent, otherPatientId, { ...invalidInput, attemptId: randomUUID() })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT", details: { field: "appointmentId" } });
    await expect(journey.recordPatientContactAttempt(agent, patientId, { ...invalidInput, attemptId: randomUUID(), appointmentId: hiddenAppointmentId })).rejects.toMatchObject({ statusCode: 403 });
    await expect(journey.recordPatientContactAttempt(agent, otherPatientId, { ...invalidInput, attemptId: randomUUID(), appointmentId })).rejects.toMatchObject({ code: "APPOINTMENT_NOT_FOUND" });
    await expect(journey.recordPatientContactAttempt(agent, patientId, { ...invalidInput, attemptId: randomUUID(), appointmentId: randomUUID() })).rejects.toMatchObject({ code: "APPOINTMENT_NOT_FOUND" });
    const repeatedInvalidAttemptId = randomUUID();
    const repeatedInvalid = await Promise.allSettled([
      journey.recordPatientContactAttempt(agent, patientId, { ...invalidInput, attemptId: repeatedInvalidAttemptId }),
      journey.recordPatientContactAttempt(agent, patientId, { ...invalidInput, attemptId: repeatedInvalidAttemptId }),
    ]);
    expect(repeatedInvalid.every((result) => result.status === "rejected")).toBe(true);

    const directApi = express();
    directApi.use(express.json());
    const confirmationAuthenticator = { authenticateRequest: async () => ({ context: agent, sessionId: randomUUID() }) };
    directApi.use("/api", createJourneyRouter(confirmationAuthenticator, journey));
    directApi.use("/api/finance", createFinanceRouter(confirmationAuthenticator, finance));
    directApi.use(errorMiddleware);
    await request(directApi)
      .get(`/api/patients/${patientId}/journey`)
      .set("Authorization", "Bearer synthetic-confirmation-token")
      .expect(403)
      .expect((response) => expect(response.body.error.code).toBe("AUTH_FORBIDDEN"));
    await request(directApi)
      .get(`/api/finance/patient-accounts/${patientId}`)
      .set("Authorization", "Bearer synthetic-confirmation-token")
      .expect(403)
      .expect((response) => expect(response.body.error.code).toBe("AUTH_FORBIDDEN"));
    await request(directApi)
      .post(`/api/patients/${patientId}/contact-attempts`)
      .set("Authorization", "Bearer synthetic-confirmation-token")
      .send({ attemptId: randomUUID(), channel: "CALL", result: "CONTACTED" })
      .expect(400)
      .expect((response) => expect(response.body.error.code).toBe("JOURNEY_INVALID_INPUT"));

    expect(Number((await db("contact_attempts").where({ clinic_id: clinicId, employee_id: employeeId }).count<{ count: string }[]>({ count: "id" }).first())?.count ?? 0)).toBe(invalidAttemptCountBefore);
    expect(Number((await db("audit_logs").where({ clinic_id: clinicId, actor_user_id: userId }).count<{ count: string }[]>({ count: "id" }).first())?.count ?? 0)).toBe(invalidAuditCountBefore);

    const queue = await journey.listAppointments(agent, { date: "2026-10-13" });
    expect(queue.items.map((item: any) => item.id)).toContain(appointmentId);
    expect(queue.items.map((item: any) => item.id)).not.toContain(hiddenAppointmentId);
    expect(queue.items.find((item: any) => item.id === appointmentId)).not.toHaveProperty("initialExamination");
    expect(queue.items.find((item: any) => item.id === appointmentId)).not.toHaveProperty("quotedAmount");

    const confirmAttemptId = randomUUID();
    await journey.recordPatientContactAttempt(agent, patientId, { attemptId: confirmAttemptId, appointmentId, channel: "CALL", result: "CONTACTED", appointmentDisposition: "CONFIRMED", note: "Synthetic confirmation" });
    expect((await db("appointment_communications").where({ appointment_id: appointmentId }).first()).status).toBe("CONFIRMED_BY_PATIENT");
    expect(await db("audit_logs").where({ actor_user_id: userId, entity_id: appointmentId, action: "APPOINTMENT_COMMUNICATION_UPDATED" }).first()).toBeTruthy();
    await expect(journey.cancel(agent, appointmentId, { expectedVersion: 1, reason: "Patient request fixture" })).rejects.toMatchObject({ code: "APPOINTMENT_PATIENT_CANCELLATION_NOT_RECORDED" });

    await journey.recordPatientContactAttempt(agent, patientId, { attemptId: randomUUID(), appointmentId, channel: "CALL", result: "CONTACTED", appointmentDisposition: "CANCEL_REQUESTED", note: "Patient explicitly requested cancellation" });
    await expect(journey.cancel(agent, appointmentId, { expectedVersion: 1 })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT" });
    const cancelled = await journey.cancel(agent, appointmentId, { expectedVersion: 1, reason: "Patient explicitly requested cancellation" });
    expect(cancelled).toMatchObject({
      outcome: "CANCELLED",
      cancelledByName: "Confirmation Fixture",
      cancellationReason: "Patient explicitly requested cancellation",
    });
    const historyBeforeRefresh = await db("appointment_history").where({ appointment_id: appointmentId }).count<{ count: string }>("* as count").first();
    const auditBeforeRefresh = await db("audit_logs").where({ entity_id: appointmentId }).count<{ count: string }>("* as count").first();
    const refreshedCancellation = (await journey.listAppointments(
      ctx(receptionUserId, ["appointments.view"], ["OWNER"]),
      { date: "2026-10-13" },
    )).items.find((item: any) => item.id === appointmentId);
    expect(refreshedCancellation).toMatchObject({
      cancelledByName: "Confirmation Fixture",
      cancellationReason: "Patient explicitly requested cancellation",
    });
    expect(refreshedCancellation.cancelledAt).toBeTruthy();
    expect(await db("appointment_history").where({ appointment_id: appointmentId }).count<{ count: string }>("* as count").first()).toEqual(historyBeforeRefresh);
    expect(await db("audit_logs").where({ entity_id: appointmentId }).count<{ count: string }>("* as count").first()).toEqual(auditBeforeRefresh);
    expect(await db("audit_logs").where({ actor_user_id: userId, entity_id: appointmentId, action: "APPOINTMENT_CANCELLED" }).first()).toBeTruthy();
    await expect(journey.correctOutcome(agent, appointmentId, { expectedVersion: cancelled.version, reason: "Agent must not restore" })).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    await request(directApi)
      .post(`/api/appointments/${appointmentId}/correct-outcome`)
      .set("Authorization", "Bearer synthetic-confirmation-token")
      .send({ expectedVersion: cancelled.version, reason: "Direct correction bypass" })
      .expect(403);
    expect(await db("appointment_outcome_corrections").where({ clinic_id: clinicId, appointment_id: appointmentId })).toHaveLength(0);
    expect(await db("audit_logs").where({ actor_user_id: userId, entity_id: appointmentId, action: "APPOINTMENT_CANCELLED" })).toHaveLength(1);

    await expect(journey.createAppointment(agent, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(journey.reschedule(agent, appointmentId, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(journey.checkIn(agent, appointmentId, {})).rejects.toMatchObject({ statusCode: 403 });
  });

  it("supports stale-safe check-in and waiting transitions", async () => {
    const communication:any=await journey.setCommunication(ctx(ownerId,ownerPermissions),appointment.id,{status:"CONFIRMED_BY_PATIENT",note:"Confirmed fixture"});expect(communication.status).toBe("CONFIRMED_BY_PATIENT");
    await expect(journey.markWaiting(ctx(ownerId, ownerPermissions), appointment.id, { expectedVersion: appointment.version })).rejects.toMatchObject({ code: "APPOINTMENT_INVALID_TRANSITION" });
    appointment = await journey.checkIn(ctx(ownerId, ownerPermissions), appointment.id, { expectedVersion: appointment.version });
    await expect(journey.checkIn(ctx(ownerId, ownerPermissions), appointment.id, { expectedVersion: 1 })).resolves.toMatchObject({ id: appointment.id, journeyState: "ARRIVED", fileNumber: appointment.fileNumber });
    appointment = await journey.markWaiting(ctx(ownerId, ownerPermissions), appointment.id, { expectedVersion: appointment.version });
    expect(appointment.journeyState).toBe("WAITING");
    const inside = await journey.listAppointments(ctx(ownerId, ownerPermissions), { date: "2026-10-12", scope: "inside-clinic" });
    expect(inside.items.map((item:any)=>item.id)).toContain(appointment.id);
    expect(inside.items.every((item:any)=>!item.outcome&&["ARRIVED","WAITING","WITH_DOCTOR","READY_FOR_CHECKOUT"].includes(item.journeyState))).toBe(true);
  });

  it("allows only the assigned Doctor to start, edit, and complete one Visit", async () => {
    await expect(journey.startVisit(ctx(ownerId, doctorPermissions), appointment.id, { expectedVersion: appointment.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })).rejects.toMatchObject({ statusCode: 404, code: "APPOINTMENT_NOT_FOUND" });
    await expect(journey.startVisit(ctx(doctorUserId, doctorPermissions), appointment.id, { expectedVersion: appointment.version, healthHistoryChanged: false, medicalHistoryVersion: 2 })).rejects.toMatchObject({ code: "MEDICAL_HISTORY_STALE" });
    visit = await journey.startVisit(ctx(doctorUserId, doctorPermissions), appointment.id, { expectedVersion: appointment.version, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    expect(visit.healthHistoryChanged).toBe(false);
    expect((await journey.startVisit(ctx(doctorUserId, doctorPermissions), appointment.id, { expectedVersion: appointment.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })).id).toBe(visit.id);
    const patientService = new PatientService(new KnexPatientRepository(db), new KnexPatientUnitOfWork(db), new PostgresPatientHistoryReader(db));
    const firstClinicalLineId = randomUUID();
    const secondClinicalLineId = randomUUID();
    await expect(patientService.addDentalChartEvent(ctx(ownerId, doctorPermissions, ["OWNER"]), patientId, { toothNumber: 32, eventType: "FINDING", condition: "HEALTHY", surfaces: [], visitId: visit.id })).rejects.toMatchObject({ code: "PATIENT_INVALID_INPUT" });
    await patientService.addDentalChartEvent(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), patientId, { toothNumber: 32, eventType: "FINDING", condition: "CARIES", surfaces: ["OCCLUSAL"], visitId: visit.id, notes: "Synthetic chart fixture" });
    expect(await patientService.dentalChart(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), patientId)).toEqual(expect.arrayContaining([expect.objectContaining({ toothNumber: 32, eventType: "FINDING", condition: "CARIES", visitId: visit.id })]));
    visit = await journey.saveVisit(ctx(doctorUserId, doctorPermissions), visit.id, { expectedVersion: visit.version, reason: "Routine fixture", diagnosis: "Fixture diagnosis", doctorNotes: "Private fixture note", administrativeHandoffNote: "Follow-up at reception", administrativeDiagnosisSummary: "Administrative-safe fixture", outcome: "PERFORMED_SERVICES", needsFollowUp: true, followUpReason: "Review treatment progress", recommendedDate: "2026-10-15", suggestedDurationMinutes: 30, preferredDoctorId: doctorId, followUpSpecialization: "PROSTHODONTICS_OTHER", followUpBookingPurpose: "GENERAL_FOLLOW_UP", followUpPreferredTimeMinutes: 1140, serviceLines: [{ clientLineId: firstClinicalLineId, serviceId, clinicalStatus: "COMPLETED", quantity: 1, toothNumbers: [32], surfaces: ["OCCLUSAL"], note: null }, { clientLineId: secondClinicalLineId, serviceId, clinicalStatus: "COMPLETED", quantity: 1, toothNumbers: [31], surfaces: ["BUCCAL"], note: "Distinct treatment on another tooth" }], treatmentPlan: { expectedVersion: null, notes: "Proposed only", items: [{ serviceId, description: "Future treatment", notes: null, toothNumber: 32, surfaces: ["OCCLUSAL"], priority: "HIGH", approvalStatus: "PENDING", executionStatus: "PLANNED" }] } });
    const reloadedDraft: any = await journey.getVisit(ctx(doctorUserId, doctorPermissions), appointment.id);
    expect(reloadedDraft).toMatchObject({ reason: "Routine fixture", diagnosis: "Fixture diagnosis", doctorNotes: "Private fixture note", status: "DRAFT" });
    expect(reloadedDraft.serviceLines).toEqual(expect.arrayContaining([
      expect.objectContaining({ clientLineId: firstClinicalLineId, serviceId, clinicalStatus: "COMPLETED", quantity: 1, toothNumbers: [32], surfaces: ["OCCLUSAL"] }),
      expect.objectContaining({ clientLineId: secondClinicalLineId, serviceId, clinicalStatus: "COMPLETED", quantity: 1, toothNumbers: [31], surfaces: ["BUCCAL"] }),
    ]));
    expect(reloadedDraft.serviceLines.every((line: any) => line.actualCharge === undefined)).toBe(true);
    visit = await journey.saveVisit(ctx(doctorUserId, doctorPermissions), visit.id, { expectedVersion: reloadedDraft.version, reason: "Routine fixture", diagnosis: "Fixture diagnosis", doctorNotes: "Private fixture note", administrativeHandoffNote: "Follow-up at reception", administrativeDiagnosisSummary: "Administrative-safe fixture", outcome: "PERFORMED_SERVICES", needsFollowUp: true, followUpReason: "Review treatment progress", recommendedDate: "2026-10-15", suggestedDurationMinutes: 30, preferredDoctorId: doctorId, followUpSpecialization: "PROSTHODONTICS_OTHER", followUpBookingPurpose: "GENERAL_FOLLOW_UP", followUpPreferredTimeMinutes: 1140, serviceLines: [{ clientLineId: firstClinicalLineId, serviceId, clinicalStatus: "COMPLETED", quantity: 1, toothNumbers: [32], surfaces: ["OCCLUSAL"], note: null }, { clientLineId: secondClinicalLineId, serviceId, clinicalStatus: "COMPLETED", quantity: 1, toothNumbers: [31], surfaces: ["BUCCAL"], note: "Distinct treatment on another tooth" }], treatmentPlan: { expectedVersion: reloadedDraft.treatmentPlan.version, notes: "Persistent patient plan", items: [{ id: reloadedDraft.treatmentPlan.items[0].id, serviceId, description: "Updated future treatment", notes: null, toothNumber: 32, surfaces: ["OCCLUSAL"], priority: "HIGH", approvalStatus: "PENDING", executionStatus: "PLANNED" }] } });
    expect(await db("treatment_plans").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("status", ["PROPOSED", "IN_PROGRESS"]).count<{count:string}>("* as count").first()).toMatchObject({count:"1"});
    expect(await db("treatment_plan_revisions").where({ clinic_id: clinicId, treatment_plan_id: visit.treatmentPlan.id }).count<{count:string}>("* as count").first()).toMatchObject({count:"2"});
    expect(visit.treatmentPlan.items).toEqual([expect.objectContaining({ description: "Updated future treatment", executionStatus: "PLANNED", approvalStatus: "PENDING" })]);
    const appointmentAfterStart = (await journey.listAppointments(ctx(ownerId, ownerPermissions), { date: "2026-10-12" })).items.find((item: any) => item.id === appointment.id);
    expect(appointmentAfterStart).toBeDefined();
    visit = await journey.completeVisit(ctx(doctorUserId, doctorPermissions), visit.id, { expectedVisitVersion: visit.version, expectedAppointmentVersion: appointmentAfterStart!.version });
    expect(visit.status).toBe("COMPLETED");
    await expect(patientService.addDentalChartEvent(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), patientId, { toothNumber: 32, eventType: "FINDING", condition: "HEALTHY", surfaces: [], visitId: visit.id })).rejects.toMatchObject({ code: "PATIENT_INVALID_INPUT" });
    await expect(journey.saveVisit(ctx(doctorUserId, doctorPermissions), visit.id, { expectedVersion: visit.version, diagnosis: "Must not overwrite" })).rejects.toMatchObject({ code: "VISIT_READ_ONLY" });
    await journey.addVisitAddendum(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), visit.id, { clarification: "Synthetic post-completion clarification", reason: "Correct a documented detail without rewriting history" });
    const visitWithAddendum: any = await journey.getVisit(ctx(doctorUserId, doctorPermissions), appointment.id);
    expect(visitWithAddendum.addenda).toEqual([expect.objectContaining({ clarification: "Synthetic post-completion clarification", reason: "Correct a documented detail without rewriting history" })]);
    expect((await journey.completeVisit(ctx(doctorUserId, doctorPermissions), visit.id, { expectedVisitVersion: visit.version, expectedAppointmentVersion: appointmentAfterStart!.version })).id).toBe(visit.id);
    expect(await db("charges").where({ clinic_id: clinicId, visit_id: visit.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    const clinicalBilling = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const completedLines = await db("visit_service_lines").where({ clinic_id: clinicId, visit_id: visit.id }).orderBy("created_at");
    for (const line of completedLines) await clinicalBilling.activateClinicalService(ctx(receptionUserId, ["treatment_billing.activate", "patient_accounts.view"], ["RECEPTION"]), line.id, { branchId, idempotencyKey: `journey-clinical-${line.id}` });
    expect(await db("charges").where({ clinic_id: clinicId, visit_id: visit.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "2" });
    expect(await db("follow_up_tasks").where({ clinic_id: clinicId, source_visit_id: visit.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    const handoffs: any[] = await journey.receptionHandoffs(ctx(ownerId, ownerPermissions, ["OWNER"]), { status: "PENDING" });
    const handoff = handoffs.find((item) => item.visit_id === visit.id);
    expect(handoff).toMatchObject({ patient_id: patientId, follow_up_needed: true, status: "PENDING" });
    expect(handoff).not.toHaveProperty("amount_due");
    expect(handoff).not.toHaveProperty("payment_notes");
    expect(await journey.acknowledgeReceptionHandoff(ctx(ownerId, ownerPermissions, ["OWNER"]), handoff.id)).toMatchObject({ status: "ACKNOWLEDGED" });
    const receptionProjection: any = await journey.getVisit(ctx(ownerId, ["visits.view"]), appointment.id);
    expect(receptionProjection.diagnosis).toBeUndefined(); expect(receptionProjection.doctorNotes).toBeUndefined(); expect(receptionProjection.serviceLines).toHaveLength(2); expect(receptionProjection.serviceLines.every((line:any)=>line.actualCharge==="600.00")).toBe(true);
    const doctorProjection: any = await journey.getVisit(ctx(doctorUserId, doctorPermissions), appointment.id); expect(doctorProjection.diagnosis).toBe("Fixture diagnosis");
    const doctorJourney: any = await journey.patientJourney(ctx(doctorUserId, [...doctorPermissions, "patients.view"]), patientId); expect(doctorJourney.treatmentPlans[0].items).toEqual([expect.objectContaining({ toothNumber: 32, surfaces: ["OCCLUSAL"], priority: "HIGH", approvalStatus: "PENDING", executionStatus: "PLANNED" })]); expect(doctorJourney.treatmentPlans[0].items[0]).not.toHaveProperty("estimatedCost");
    const callCenterJourney: any = await journey.patientJourney(ctx(ownerId, ["patients.view"]), patientId); expect(callCenterJourney.treatmentPlans).toEqual([]);
    expect(callCenterJourney.bookingContext).toMatchObject({ classification: "RETURNING", lastCompletedVisit: { doctorId, doctorName: expect.any(String), purpose: "GENERAL_FOLLOW_UP" } });
    expect(JSON.stringify(callCenterJourney.bookingContext)).not.toContain("Fixture diagnosis");
    expect(JSON.stringify(callCenterJourney.bookingContext)).not.toContain("Private fixture note");
  });

  it("finalizes an interrupted Visit once, preserves zero performed charges, and creates Reception handoff", async () => {
    const [interruptedAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T17:20:00.000Z"), planned_end_at: new Date("2026-10-12T17:30:00.000Z"), planned_duration_minutes: 10, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "WAITING", idempotency_key: `interrupted-${patientId}`, created_by: ownerId }).returning("*");
    let interruptedVisit: any = await journey.startVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), interruptedAppointment.id, { expectedVersion: 1, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    const activeAppointment = await db("appointments").where({ clinic_id: clinicId, id: interruptedAppointment.id }).first();
    interruptedVisit = await journey.interruptVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), interruptedVisit.id, { expectedVisitVersion: interruptedVisit.version, expectedAppointmentVersion: activeAppointment.version, reason: "Synthetic patient discomfort" });
    expect(interruptedVisit).toMatchObject({ status: "COMPLETED", completionType: "INTERRUPTED", interruptionReason: "Synthetic patient discomfort" });
    expect(await db("charges").where({ clinic_id: clinicId, visit_id: interruptedVisit.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("reception_handoffs").where({ clinic_id: clinicId, visit_id: interruptedVisit.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    await expect(journey.interruptVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), interruptedVisit.id, { expectedVisitVersion: interruptedVisit.version, expectedAppointmentVersion: activeAppointment.version, reason: "Synthetic patient discomfort" })).resolves.toMatchObject({ id: interruptedVisit.id, completionType: "INTERRUPTED" });
  });

  it("restores a cancelled future appointment only through an audited correction", async () => {
    let correctable: any = await journey.createAppointment(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { branchId, patientId, doctorId, startsLocal: "2026-10-12T20:40", source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotencyKey: `correctable-${patientId}` });
    correctable = await journey.cancel(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), correctable.id, { expectedVersion: correctable.version, reason: "Synthetic mistaken cancellation" });
    const restored: any = await journey.correctOutcome(ctx(ownerId, ownerPermissions, ["OWNER"]), correctable.id, { expectedVersion: correctable.version, reason: "Synthetic verified correction" });
    expect(restored.outcome).toBeNull();
    expect(await db("appointment_outcome_corrections").where({ clinic_id: clinicId, appointment_id: correctable.id, original_outcome: "CANCELLED" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("appointment_history").where({ clinic_id: clinicId, appointment_id: correctable.id, event_type: "OUTCOME_CORRECTED" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
  });

  it("keeps one longitudinal orthodontic file and creates only an explicitly confirmed routed follow-up", async () => {
    const originalFileNumber = (await db("patients").select("file_number").where({ clinic_id: clinicId, id: patientId }).first()).file_number;
    const [orthodonticAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T16:00:00.000Z"), planned_end_at: new Date("2026-10-12T16:10:00.000Z"), planned_duration_minutes: 10, source: "RECEPTION", purpose: "ORTHODONTIC_FOLLOW_UP", journey_state: "WAITING", idempotency_key: `orthodontic-${patientId}`, created_by: ownerId }).returning("*");
    const orthodonticContext = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const orthodonticCase: any = await journey.createOrthodonticCase(orthodonticContext, orthodonticAppointment.id, { diagnosisSummary: "Synthetic orthodontic fixture", actualStartDate: "2026-10-12", clinicalStage: "Alignment", estimatedDurationMonths: 18 });
    expect(orthodonticCase).toMatchObject({ patient_id: patientId, responsible_doctor_id: doctorId, status: "ACTIVE" });
    expect(orthodonticCase.treatment_plan_id).toBeTruthy();
    await expect(journey.createOrthodonticCase(orthodonticContext, orthodonticAppointment.id, { diagnosisSummary: "Must stay idempotent" })).resolves.toMatchObject({ id: orthodonticCase.id });
    let orthodonticVisit: any = await journey.startVisit(orthodonticContext, orthodonticAppointment.id, { expectedVersion: 1, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    const nextDayJourney = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => new Date("2026-10-13T10:00:00Z"));
    const unresolved = await nextDayJourney.listAppointments(orthodonticContext, { scope: "doctor-open-visits" });
    expect(unresolved.items.map((item: any) => item.id)).toContain(orthodonticAppointment.id);
    const unrelatedDoctor = await db("doctor_profiles as profile").join("employees as employee", "employee.id", "profile.employee_id")
      .where("profile.clinic_id", clinicId).whereNot("profile.id", doctorId).whereNotNull("employee.user_id").select("employee.user_id").first();
    expect(unrelatedDoctor).toBeTruthy();
    await expect(journey.getVisit(ctx(unrelatedDoctor.user_id, doctorPermissions, ["DOCTOR"]), orthodonticAppointment.id)).rejects.toMatchObject({ statusCode: 403 });
    const otherOpen = await nextDayJourney.listAppointments(ctx(unrelatedDoctor.user_id, doctorPermissions, ["DOCTOR"]), { scope: "doctor-open-visits", doctorId });
    expect(otherOpen.items.map((item: any) => item.id)).not.toContain(orthodonticAppointment.id);
    const noBranches = { ...orthodonticContext, branches: [] };
    expect((await nextDayJourney.listAppointments(noBranches, { scope: "doctor-open-visits" })).items).toHaveLength(0);
    await expect(journey.getVisit(noBranches, orthodonticAppointment.id)).rejects.toMatchObject({ statusCode: 403 });
    const assignment = await db("user_branches").where({ user_id: doctorUserId, branch_id: branchId }).first();
    await db("user_branches").where({ user_id: doctorUserId, branch_id: branchId }).delete();
    try {
      await expect(journey.transitionOrthodonticCase(orthodonticContext, orthodonticAppointment.id, { expectedCaseVersion: orthodonticCase.version, clinicalProgressStatus: "DISCONTINUED", reason: "Must deny stale branch authorization" })).rejects.toMatchObject({ statusCode: 404 });
      await expect(journey.completeVisit(orthodonticContext, orthodonticVisit.id, { expectedVisitVersion: orthodonticVisit.version, expectedAppointmentVersion: 2 })).rejects.toMatchObject({ statusCode: 404 });
    } finally { await db("user_branches").insert(assignment); }
    for (const clinicalProgressStatus of ["DISCONTINUED", "COMPLETED"]) {
      await expect(journey.transitionOrthodonticCase(orthodonticContext, orthodonticAppointment.id, {
        expectedCaseVersion: orthodonticCase.version,
        clinicalProgressStatus,
        reason: "Synthetic attempted case closure during an open visit",
      })).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_OPEN_VISIT" });
      expect(await db("orthodontic_cases").where({ id: orthodonticCase.id }).first()).toMatchObject({ status: "ACTIVE", version: orthodonticCase.version });
    }
    const linkedPlan = await db("treatment_plans").where({ clinic_id: clinicId, id: orthodonticCase.treatment_plan_id }).first();
    await expect(journey.reviewCaseContext(orthodonticContext, orthodonticVisit.id, { expectedVisitVersion: orthodonticVisit.version, expectedCaseVersion: orthodonticCase.version + 1, expectedPlanVersion: linkedPlan.version })).rejects.toMatchObject({ code: "CASE_CONTEXT_VERSION_CONFLICT" });
    orthodonticVisit = await journey.reviewCaseContext(orthodonticContext, orthodonticVisit.id, { expectedVisitVersion: orthodonticVisit.version, expectedCaseVersion: orthodonticCase.version, expectedPlanVersion: linkedPlan.version });
    expect(orthodonticVisit).toMatchObject({ reviewedCaseId: orthodonticCase.id, reviewedCaseVersion: orthodonticCase.version, reviewedPlanId: linkedPlan.id, reviewedPlanVersion: linkedPlan.version, caseContextVisitVersion: orthodonticVisit.version });
    expect(await db("audit_logs").where({ clinic_id: clinicId, action: "ORTHODONTIC_CASE_CONTEXT_REVIEWED", entity_id: orthodonticVisit.id }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    orthodonticVisit = await journey.saveVisit(orthodonticContext, orthodonticVisit.id, { expectedVersion: orthodonticVisit.version, needsFollowUp: false, serviceLines: [], orthodonticNote: { mainNote: "Changed arch wire and reviewed alignment.", upperArchNote: "Upper arch stable", lowerArchNote: null, patientInstructions: "Maintain oral hygiene", nextStepNote: "Review progress next visit" } });
    await expect(journey.saveVisit(orthodonticContext, orthodonticVisit.id, { expectedVersion: orthodonticVisit.version - 1, diagnosis: "Stale overwrite", outcome: "CONSULTATION_NO_PROCEDURE", needsFollowUp: false, serviceLines: [], orthodonticNote: { mainNote: "Stale note" } })).rejects.toMatchObject({ code: "VISIT_VERSION_CONFLICT" });
    const reloaded: any = await journey.getVisit(orthodonticContext, orthodonticAppointment.id);
    expect(reloaded.orthodonticNote).toMatchObject({ mainNote: "Changed arch wire and reviewed alignment.", status: "DRAFT" });
    const currentAppointment = (await journey.listAppointments(orthodonticContext, { date: "2026-10-12" })).items.find((item: any) => item.id === orthodonticAppointment.id)!;
    orthodonticVisit = await journey.completeVisit(orthodonticContext, orthodonticVisit.id, { expectedVisitVersion: orthodonticVisit.version, expectedAppointmentVersion: currentAppointment.version });
    expect(orthodonticVisit).toMatchObject({ status: "COMPLETED", recommendedDate: null, needsFollowUp: false });
    await expect(journey.completeVisit(orthodonticContext, orthodonticVisit.id, { expectedVisitVersion: orthodonticVisit.version, expectedAppointmentVersion: currentAppointment.version })).resolves.toMatchObject({ id: orthodonticVisit.id, status: "COMPLETED" });
    expect(await db("charges").where({ clinic_id: clinicId, visit_id: orthodonticVisit.id }).count<{count:string}>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("follow_up_tasks").where({ clinic_id: clinicId, source_visit_id: orthodonticVisit.id }).count<{count:string}>("* as count").first()).toMatchObject({ count: "0" });
    const workspace: any = await journey.orthodonticWorkspace(orthodonticContext, orthodonticAppointment.id, {});
    expect(workspace.notes).toHaveLength(1); expect(workspace.notes[0]).toMatchObject({ mainNote: "Changed arch wire and reviewed alignment." });
    await journey.addOrthodonticAddendum(orthodonticContext, workspace.notes[0].id, { clarification: "Synthetic clarification without changing original note", reason: "Documentation clarification" });
    const afterAddendum: any = await journey.orthodonticWorkspace(orthodonticContext, orthodonticAppointment.id, {});
    expect(afterAddendum.notes[0].addenda).toEqual([expect.objectContaining({ clarification: "Synthetic clarification without changing original note" })]);
    expect(await db("orthodontic_follow_up_notes").where({ clinic_id: clinicId, case_id: orthodonticCase.id }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    const [generalAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T16:20:00.000Z"), planned_end_at: new Date("2026-10-12T16:30:00.000Z"), planned_duration_minutes: 10, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "COMPLETED", idempotency_key: `between-orthodontic-${patientId}`, created_by: ownerId }).returning("*");
    await db("visits").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, appointment_id: generalAppointment.id, doctor_id: doctorId, diagnosis: "Synthetic unrelated general visit", outcome: "CONSULTATION_NO_PROCEDURE", status: "COMPLETED", started_at: new Date("2026-10-12T16:20:00.000Z"), ended_at: new Date("2026-10-12T16:25:00.000Z") });
    const [secondAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T16:40:00.000Z"), planned_end_at: new Date("2026-10-12T16:50:00.000Z"), planned_duration_minutes: 10, source: "RECEPTION", purpose: "ORTHODONTIC_FOLLOW_UP", journey_state: "WAITING", idempotency_key: `orthodontic-second-${patientId}`, created_by: ownerId }).returning("*");
    let secondVisit: any = await journey.startVisit(orthodonticContext, secondAppointment.id, { expectedVersion: 1, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    const secondWorkspace: any = await journey.orthodonticWorkspace(orthodonticContext, secondAppointment.id, {});
    expect(secondWorkspace.orthodonticCase).toMatchObject({ id: orthodonticCase.id, responsibleDoctorId: doctorId });
    expect(secondWorkspace.notes[0]).toMatchObject({ id: workspace.notes[0].id, mainNote: "Changed arch wire and reviewed alignment." });
    expect(secondWorkspace.currentVisit).toMatchObject({ id: secondVisit.id, orthodonticNote: null });
    const currentLinkedPlan=await db("treatment_plans").where({clinic_id:clinicId,id:orthodonticCase.treatment_plan_id}).first();
    secondVisit=await journey.reviewCaseContext(orthodonticContext,secondVisit.id,{expectedVisitVersion:secondVisit.version,expectedCaseVersion:secondWorkspace.orthodonticCase.version,expectedPlanVersion:currentLinkedPlan.version});
    secondVisit=await journey.saveVisit(orthodonticContext,secondVisit.id,{expectedVersion:secondVisit.version,needsFollowUp:true,followUpReason:"متابعة تقويم دورية",recommendedDate:"2026-11-09",suggestedDurationMinutes:10,preferredDoctorId:doctorId,followUpSpecialization:"ORTHODONTICS",followUpBookingPurpose:"ORTHODONTIC_FOLLOW_UP",followUpPreferredTimeMinutes:1180,serviceLines:[],orthodonticNote:{mainNote:"Synthetic second immutable orthodontic note"}});
    expect(await db("follow_up_tasks").where({clinic_id:clinicId,source_visit_id:secondVisit.id}).count<{count:string}>("* as count").first()).toMatchObject({count:"0"});
    const secondCurrent=(await journey.listAppointments(orthodonticContext,{date:"2026-10-12"})).items.find((item:any)=>item.id===secondAppointment.id)!;
    secondVisit=await journey.completeVisit(orthodonticContext,secondVisit.id,{expectedVisitVersion:secondVisit.version,expectedAppointmentVersion:secondCurrent.version});
    const orthodonticTask=(await journey.listFollowUps(ctx(ownerId,["followups.view"],["OWNER"]),{status:"OPEN"})).find((item:any)=>item.sourceVisitId===secondVisit.id);
    if(!orthodonticTask)throw new Error("Expected routed orthodontic follow-up task");
    expect(orthodonticTask).toMatchObject({specialization:"ORTHODONTICS",orthodonticCaseId:orthodonticCase.id,preferredDoctorId:doctorId,assignedEmployeeId:callCenterEmployeeId,dueDate:"2026-11-09",preferredTimeMinutes:1180,bookingPurpose:"ORTHODONTIC_FOLLOW_UP"});
    expect(JSON.stringify(orthodonticTask)).not.toContain("Synthetic second immutable orthodontic note");
    const otherDoctor=await db("doctor_profiles as doctor").select("doctor.id").join("employees as employee","employee.id","doctor.employee_id").where("doctor.clinic_id",clinicId).whereNot("doctor.id",doctorId).first();
    expect(otherDoctor).toBeTruthy();
    await expect(journey.createAppointment(ctx(callCenterUserId,["appointments.create"],["CALL_CENTER"]),{branchId,patientId,doctorId:otherDoctor.id,startsLocal:"2026-11-09T19:00",source:"CALL_CENTER",purpose:"ORTHODONTIC_FOLLOW_UP",followUpTaskId:orthodonticTask.id,patientAgreed:true,idempotencyKey:`wrong-orthodontic-doctor-${patientId}`})).rejects.toMatchObject({code:"ORTHODONTIC_DOCTOR_CONTINUITY_REQUIRED"});
    expect((await db("patients").select("file_number").where({ clinic_id: clinicId, id: patientId }).first()).file_number).toBe(originalFileNumber);
    await expect(journey.orthodonticWorkspace(ctx(receptionUserId, ["visits.view"], ["RECEPTION"]), orthodonticAppointment.id, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(journey.orthodonticWorkspace(ctx(ownerId, ["patients.view"], ["CALL_CENTER"]), orthodonticAppointment.id, {})).rejects.toMatchObject({ statusCode: 403 });
    expect(JSON.stringify(await journey.getVisit(ctx(receptionUserId, ["visits.view"], ["RECEPTION"]), orthodonticAppointment.id))).not.toContain("Changed arch wire");
    // The existing course is ready for completion once both clinical visits are finalized.
    await db("orthodontic_cases").where({ id: orthodonticCase.id }).update({ clinical_progress_status: "ACTIVE_TREATMENT" });
    await expect(journey.transitionOrthodonticCase(orthodonticContext, orthodonticAppointment.id, {
      expectedCaseVersion: orthodonticCase.version, clinicalProgressStatus: "COMPLETED", reason: "Synthetic course completed after both visits",
    })).resolves.toMatchObject({ status: "COMPLETED" });
    expect(await db("charges").whereIn("visit_id", [orthodonticVisit.id, secondVisit.id])).toHaveLength(0);
  });

  it("serializes orthodontic case closure with visit start and rejects a stranded historical resume", async () => {
    const doctor = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Synthetic closure race", phone: "01077000881" })).patient;
    await db("patient_medical_safety").insert({ clinic_id: clinicId, patient_id: patient.id, updated_by: doctorUserId, reviewed_by: doctorUserId, reviewed_at: now });
    const [target] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, planned_start_at: "2027-05-01T14:00Z", planned_end_at: "2027-05-01T14:15Z", planned_duration_minutes: 15, purpose: "ORTHODONTIC_FOLLOW_UP", source: "RECEPTION", journey_state: "WAITING", idempotency_key: randomUUID(), created_by: ownerId }).returning("*");
    const [source] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, planned_start_at: "2027-04-01T14:00Z", planned_end_at: "2027-04-01T14:30Z", planned_duration_minutes: 30, purpose: "DENTAL_EXAM", source: "RECEPTION", journey_state: "COMPLETED", idempotency_key: randomUUID(), created_by: ownerId }).returning("*");
    const caseRow: any = await journey.createOrthodonticCase(doctor, source.id, { diagnosisSummary: "Synthetic existing active course" });
    // Representative existing clinical course, without inventing any financial agreement.
    await db("orthodontic_cases").where({ id: caseRow.id }).update({ clinical_progress_status: "ACTIVE_TREATMENT" });
    const close = () => journey.transitionOrthodonticCase(doctor, source.id, { expectedCaseVersion: caseRow.version, clinicalProgressStatus: "COMPLETED", reason: "Synthetic finished course" });
    const start = () => journey.startVisit(doctor, target.id, { expectedVersion: 1, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    const concurrent = await Promise.allSettled([close(), start()]);
    expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const row = await db("orthodontic_cases").where({ id: caseRow.id }).first();
    if (row.status === "ACTIVE") {
      const open: any = (concurrent[1] as PromiseFulfilledResult<any>).value;
      const plan = await db("treatment_plans").where({ id: caseRow.treatment_plan_id }).first();
      const reviewed: any = await journey.reviewCaseContext(doctor, open.id, { expectedVisitVersion: open.version, expectedCaseVersion: caseRow.version, expectedPlanVersion: plan?.version ?? null });
      const saved: any = await journey.saveVisit(doctor, open.id, { expectedVersion: reviewed.version, serviceLines: [], needsFollowUp: false, orthodonticNote: { mainNote: "Synthetic final clinical note" } });
      await journey.completeVisit(doctor, saved.id, { expectedVisitVersion: saved.version, expectedAppointmentVersion: 2 });
      await expect(close()).resolves.toMatchObject({ status: "COMPLETED" });
    }
    // Historical bad state must stay untouched and fail with actionable guidance.
    const [historical] = await db("appointments").insert({
      clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId,
      planned_start_at: "2027-05-02T14:00Z", planned_end_at: "2027-05-02T14:15Z", planned_duration_minutes: 15,
      purpose: "ORTHODONTIC_FOLLOW_UP", source: "RECEPTION", journey_state: "READY_TO_RETURN_TO_DOCTOR",
      idempotency_key: randomUUID(), created_by: ownerId,
    }).returning("*");
    const [stranded] = await db("visits").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, appointment_id: historical.id, doctor_id: doctorId, status: "DRAFT", started_at: now }).returning("*");
    await expect(journey.startVisit(doctor, historical.id, { expectedVersion: historical.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_REQUIRED", message: expect.stringContaining("حالة التقويم") });
    expect(await db("visits").where({ id: stranded.id }).first()).toEqual(stranded);
    expect(await db("appointments").where({ id: historical.id }).first()).toEqual(historical);
    expect(await db("charges").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("payments").where({ patient_id: patient.id })).toHaveLength(0);
  });

  it("serializes resuming the same active-case cashier visit against closure through a different appointment", async () => {
    const doctor = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Synthetic active resume race", phone: "01077000882" })).patient;
    await db("patient_medical_safety").insert({ clinic_id: clinicId, patient_id: patient.id, updated_by: doctorUserId, reviewed_by: doctorUserId, reviewed_at: now });
    const appointment = (purpose: string, journey_state: string, starts: string) => ({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, planned_start_at: starts, planned_end_at: new Date(new Date(starts).getTime() + 15 * 60_000), planned_duration_minutes: 15, purpose, source: "RECEPTION", journey_state, idempotency_key: randomUUID(), created_by: ownerId });
    const [source] = await db("appointments").insert(appointment("DENTAL_EXAM", "COMPLETED", "2027-06-01T14:00:00Z")).returning("*");
    const caseRow: any = await journey.createOrthodonticCase(doctor, source.id, { diagnosisSummary: "Synthetic active course returning from cashier" });
    await db("orthodontic_cases").where({ id: caseRow.id }).update({ clinical_progress_status: "ACTIVE_TREATMENT" });
    const [target] = await db("appointments").insert(appointment("ORTHODONTIC_FOLLOW_UP", "READY_TO_RETURN_TO_DOCTOR", "2027-06-02T14:00:00Z")).returning("*");
    const [paused] = await db("visits").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, appointment_id: target.id, doctor_id: doctorId, status: "DRAFT", version: 1, started_at: now }).returning("*");
    const [resumed, closure] = await Promise.allSettled([
      journey.startVisit(doctor, target.id, { expectedVersion: 1, healthHistoryChanged: false, medicalHistoryVersion: 1 }),
      journey.transitionOrthodonticCase(doctor, source.id, { expectedCaseVersion: caseRow.version, clinicalProgressStatus: "COMPLETED", reason: "Synthetic concurrent closure from the earlier appointment" }),
    ]);
    expect(closure).toMatchObject({ status: "rejected", reason: { code: "ORTHODONTIC_CASE_OPEN_VISIT" } });
    expect(resumed).toMatchObject({ status: "fulfilled", value: { id: paused.id, status: "DRAFT" } });
    expect(await db("visits").where({ appointment_id: target.id })).toHaveLength(1);
    expect(await db("orthodontic_cases").where({ id: caseRow.id }).first()).toMatchObject({ status: "ACTIVE", clinical_progress_status: "ACTIVE_TREATMENT" });
    const sameVisit: any = (resumed as PromiseFulfilledResult<any>).value;
    const plan = await db("treatment_plans").where({ id: caseRow.treatment_plan_id }).first();
    const reviewed: any = await journey.reviewCaseContext(doctor, sameVisit.id, { expectedVisitVersion: sameVisit.version, expectedCaseVersion: caseRow.version, expectedPlanVersion: plan?.version ?? null });
    const saved: any = await journey.saveVisit(doctor, sameVisit.id, { expectedVersion: reviewed.version, serviceLines: [], needsFollowUp: false, orthodonticNote: { mainNote: "Synthetic final note after concurrent resume" } });
    const current = await db("appointments").where({ id: target.id }).first();
    await expect(journey.completeVisit(doctor, sameVisit.id, { expectedVisitVersion: saved.version, expectedAppointmentVersion: current.version })).resolves.toMatchObject({ id: paused.id, status: "COMPLETED", completionType: "NORMAL" });
    expect(await db("charges").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("payments").where({ patient_id: patient.id })).toHaveLength(0);
  });

  it("keeps orthodontic diagnostics clinical-only from request through reviewed proposal", async () => {
    const patient = (await patientService.create(
      ctx(ownerId, ownerPermissions, ["OWNER"]),
      { fullName: "Diagnostic Workflow Synthetic", phone: "01077000997" },
    )).patient;
    const [exam] = await db("appointments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patient.id,
      doctor_id: doctorId,
      planned_start_at: "2026-11-07T14:00:00.000Z",
      planned_end_at: "2026-11-07T14:30:00.000Z",
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "DENTAL_EXAM",
      journey_state: "WAITING",
      idempotency_key: randomUUID(),
      created_by: receptionUserId,
    }).returning("*");
    const doctor = ctx(doctorUserId, [...doctorPermissions, "patient_documents.list", "patient_documents.upload_clinical", "patient_documents.download_clinical"], ["DOCTOR"]);
    const orthodonticCase: any = await journey.createOrthodonticCase(doctor, exam.id, {
      diagnosisSummary: "Possible orthodontic case requiring records",
      clinicalStage: "ASSESSMENT",
    });
    await expect(journey.transitionOrthodonticCase(doctor, exam.id, {
      expectedCaseVersion: orthodonticCase.version,
      clinicalProgressStatus: "ACTIVE_TREATMENT",
      reason: "Must not start before a current proposal exists",
    })).rejects.toMatchObject({ code: "ORTHODONTIC_PROPOSAL_REQUIRED" });

    const diagnostic: any = await journey.requestOrthodonticDiagnostic(doctor, exam.id, {
      expectedCaseVersion: orthodonticCase.version,
      requestedStudy: "Panoramic radiograph",
      clinicalReason: "Assess impacted teeth and supporting structures",
    });
    expect(diagnostic).toMatchObject({ status: "REQUESTED", caseVersion: orthodonticCase.version + 1 });
    await expect(journey.requestOrthodonticDiagnostic(doctor, exam.id, {
      expectedCaseVersion: orthodonticCase.version,
      requestedStudy: "Stale duplicate request",
      clinicalReason: "Must not persist",
    })).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_VERSION_CONFLICT" });

    const [attachment] = await db("patient_attachments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patient.id,
      orthodontic_case_id: orthodonticCase.id,
      category: "RADIOGRAPH",
      title: "Synthetic panoramic result",
      original_filename: "synthetic-panorama.png",
      detected_mime_type: "image/png",
      byte_size: 64,
      sha256_checksum: "a".repeat(64),
      storage_key: `synthetic/${randomUUID()}`,
      availability_status: "AVAILABLE",
      malware_scan_status: "NOT_CONFIGURED",
      idempotency_key: randomUUID(),
      uploaded_by: doctorUserId,
      available_at: now,
    }).returning("*");
    const [otherPatient] = await db("patients").insert({ clinic_id: clinicId, full_name: "Other Diagnostic Synthetic", phone: "01077000998", normalized_phone: "01077000998", created_by: ownerId }).returning("*");
    const [otherAttachment] = await db("patient_attachments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: otherPatient.id,
      category: "RADIOGRAPH",
      title: "Other patient radiograph",
      original_filename: "other.png",
      detected_mime_type: "image/png",
      byte_size: 64,
      sha256_checksum: "b".repeat(64),
      storage_key: `synthetic/${randomUUID()}`,
      availability_status: "AVAILABLE",
      malware_scan_status: "NOT_CONFIGURED",
      idempotency_key: randomUUID(),
      uploaded_by: doctorUserId,
      available_at: now,
    }).returning("*");
    const otherBranchId = randomUUID();
    await db("branches").insert({ id: otherBranchId, clinic_id: clinicId, name: "Other Diagnostic Branch", code: `DIAG-${otherBranchId.slice(0, 6)}` });
    const [crossBranchAttachment] = await db("patient_attachments").insert({
      clinic_id: clinicId,
      branch_id: otherBranchId,
      patient_id: patient.id,
      orthodontic_case_id: orthodonticCase.id,
      category: "RADIOGRAPH",
      title: "Cross-branch radiograph",
      original_filename: "cross-branch.png",
      detected_mime_type: "image/png",
      byte_size: 64,
      sha256_checksum: "c".repeat(64),
      storage_key: `synthetic/${randomUUID()}`,
      availability_status: "AVAILABLE",
      malware_scan_status: "NOT_CONFIGURED",
      idempotency_key: randomUUID(),
      uploaded_by: doctorUserId,
      available_at: now,
    }).returning("*");

    await expect(journey.linkOrthodonticDiagnosticResult(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: diagnostic.caseVersion,
      attachmentId: otherAttachment.id,
    })).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTIC_ATTACHMENT_NOT_FOUND" });
    expect(await db("orthodontic_diagnostic_results").where({ request_id: diagnostic.id })).toHaveLength(0);
    await expect(journey.linkOrthodonticDiagnosticResult(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: diagnostic.caseVersion,
      attachmentId: crossBranchAttachment.id,
    })).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTIC_ATTACHMENT_NOT_FOUND" });
    expect(await db("orthodontic_diagnostic_results").where({ request_id: diagnostic.id })).toHaveLength(0);

    const linked: any = await journey.linkOrthodonticDiagnosticResult(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: diagnostic.caseVersion,
      attachmentId: attachment.id,
    });
    const reviewQuarantine = await db.transaction();
    await reviewQuarantine("patient_attachments").where({ id: attachment.id }).forUpdate().first();
    await reviewQuarantine("patient_attachments").where({ id: attachment.id }).update({ availability_status: "QUARANTINED", quarantined_by: doctorUserId, quarantined_at: now, quarantine_reason: "Synthetic fail-closed verification" });
    let concurrentReviewSettled = false;
    const concurrentReview = journey.reviewOrthodonticDiagnostic(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: linked.caseVersion,
      findings: "Must not use a quarantined result",
    });
    void concurrentReview.then(() => { concurrentReviewSettled = true; }, () => { concurrentReviewSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(concurrentReviewSettled).toBe(false);
    await reviewQuarantine.commit();
    await expect(concurrentReview).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED" });
    const [replacement] = await db("patient_attachments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patient.id,
      orthodontic_case_id: orthodonticCase.id,
      category: "DIAGNOSTIC_IMAGE",
      title: "Synthetic replacement diagnostic result",
      original_filename: "synthetic-replacement.png",
      detected_mime_type: "image/png",
      byte_size: 64,
      sha256_checksum: "d".repeat(64),
      storage_key: `synthetic/${randomUUID()}`,
      availability_status: "AVAILABLE",
      malware_scan_status: "NOT_CONFIGURED",
      idempotency_key: randomUUID(),
      uploaded_by: doctorUserId,
      available_at: now,
    }).returning("*");
    const replacementLinked: any = await journey.linkOrthodonticDiagnosticResult(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: linked.caseVersion,
      attachmentId: replacement.id,
    });
    const [additionalEvidence] = await db("patient_attachments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patient.id,
      orthodontic_case_id: orthodonticCase.id,
      category: "RADIOGRAPH",
      title: "Synthetic supplemental diagnostic result",
      original_filename: "synthetic-supplemental.png",
      detected_mime_type: "image/png",
      byte_size: 64,
      sha256_checksum: "f".repeat(64),
      storage_key: `synthetic/${randomUUID()}`,
      availability_status: "AVAILABLE",
      malware_scan_status: "NOT_CONFIGURED",
      idempotency_key: randomUUID(),
      uploaded_by: doctorUserId,
      available_at: now,
    }).returning("*");
    const additionalLinked: any = await journey.linkOrthodonticDiagnosticResult(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: replacementLinked.caseVersion,
      attachmentId: additionalEvidence.id,
    });
    await expect(journey.proposeOrthodonticTreatment(doctor, exam.id, {
      expectedCaseVersion: additionalLinked.caseVersion,
      proposedTreatment: "Fixed appliance treatment",
      expectedDurationMonths: 18,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
    })).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTICS_REVIEW_REQUIRED" });

    const reviewed: any = await journey.reviewOrthodonticDiagnostic(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: additionalLinked.caseVersion,
      findings: "Diagnostic records support a fixed appliance treatment proposal.",
    });
    expect(reviewed.reviewValid).toBe(true);
    const proposal: any = await journey.proposeOrthodonticTreatment(doctor, exam.id, {
      expectedCaseVersion: reviewed.caseVersion,
      proposedTreatment: "Fixed appliance treatment with staged clinical reviews",
      expectedDurationMonths: 18,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
    });
    expect(proposal).toMatchObject({ version: 1, status: "CURRENT", caseVersion: reviewed.caseVersion + 1 });

    await db("patient_attachments").where({ id: replacement.id }).update({
      availability_status: "QUARANTINED",
      quarantined_by: doctorUserId,
      quarantined_at: now,
      quarantine_reason: "Synthetic one-of-many evidence verification",
    });
    const oneEvidenceRemaining: any = await journey.orthodonticWorkspace(doctor, exam.id, {});
    expect(oneEvidenceRemaining).toMatchObject({ workflowStage: "TREATMENT_PROPOSED", diagnostics: [{ id: diagnostic.id, reviewValid: true }] });

    const proposalQuarantine = await db.transaction();
    await proposalQuarantine("patient_attachments").whereIn("id", [replacement.id, additionalEvidence.id]).forUpdate();
    await proposalQuarantine("patient_attachments").whereIn("id", [replacement.id, additionalEvidence.id]).update({
      availability_status: "QUARANTINED",
      quarantined_by: doctorUserId,
      quarantined_at: now,
      quarantine_reason: "Synthetic post-review fail-closed verification",
    });
    let concurrentProposalSettled = false;
    const concurrentProposal = journey.proposeOrthodonticTreatment(doctor, exam.id, {
      expectedCaseVersion: proposal.caseVersion,
      proposedTreatment: "Must not supersede a proposal without available supporting evidence",
      expectedDurationMonths: 18,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
    });
    void concurrentProposal.then(() => { concurrentProposalSettled = true; }, () => { concurrentProposalSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(concurrentProposalSettled).toBe(false);
    await proposalQuarantine.commit();
    await expect(concurrentProposal).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTICS_REVIEW_REQUIRED" });

    const [postReviewReplacement] = await db("patient_attachments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patient.id,
      orthodontic_case_id: orthodonticCase.id,
      category: "RADIOGRAPH",
      title: "Synthetic post-review replacement",
      original_filename: "synthetic-post-review-replacement.png",
      detected_mime_type: "image/png",
      byte_size: 64,
      sha256_checksum: "e".repeat(64),
      storage_key: `synthetic/${randomUUID()}`,
      availability_status: "AVAILABLE",
      malware_scan_status: "NOT_CONFIGURED",
      idempotency_key: randomUUID(),
      uploaded_by: doctorUserId,
      available_at: now,
    }).returning("*");
    const postReviewLinked: any = await journey.linkOrthodonticDiagnosticResult(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: proposal.caseVersion,
      attachmentId: postReviewReplacement.id,
    });
    await expect(journey.proposeOrthodonticTreatment(doctor, exam.id, {
      expectedCaseVersion: postReviewLinked.caseVersion,
      proposedTreatment: "Must still require an explicit re-review",
      expectedDurationMonths: 18,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
    })).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTICS_REVIEW_REQUIRED" });
    const reReviewed: any = await journey.reviewOrthodonticDiagnostic(doctor, exam.id, diagnostic.id, {
      expectedCaseVersion: postReviewLinked.caseVersion,
      findings: "Replacement evidence reviewed after quarantine.",
    });
    expect(reReviewed.reviewValid).toBe(true);
    const revisedProposal: any = await journey.proposeOrthodonticTreatment(doctor, exam.id, {
      expectedCaseVersion: reReviewed.caseVersion,
      proposedTreatment: "Revised proposal after explicit replacement review",
      expectedDurationMonths: 20,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
    });
    expect(revisedProposal).toMatchObject({ version: 2, status: "CURRENT" });
    expect(await db("orthodontic_diagnostic_reviews").where({ request_id: diagnostic.id }).orderBy("reviewed_at")).toMatchObject([
      { findings: "Diagnostic records support a fixed appliance treatment proposal." },
      { findings: "Replacement evidence reviewed after quarantine." },
    ]);

    const beforeClinicalTransition = {
      charges: await db("charges").where({ patient_id: patient.id }).count<{ count: string }>("* as count").first(),
      obligations: await db("orthodontic_agreement_obligations").where({ patient_id: patient.id }).count<{ count: string }>("* as count").first(),
    };
    const activeTreatment: any = await journey.transitionOrthodonticCase(doctor, exam.id, {
      expectedCaseVersion: revisedProposal.caseVersion,
      clinicalProgressStatus: "ACTIVE_TREATMENT",
      reason: "Diagnostic review and proposal are clinically complete",
    });
    expect(activeTreatment).toMatchObject({ clinicalProgressStatus: "ACTIVE_TREATMENT", version: revisedProposal.caseVersion + 1 });
    const completedTreatment: any = await journey.transitionOrthodonticCase(doctor, exam.id, {
      expectedCaseVersion: activeTreatment.version,
      clinicalProgressStatus: "COMPLETED",
      reason: "Synthetic treatment course completed clinically",
    });
    expect(completedTreatment).toMatchObject({ clinicalProgressStatus: "COMPLETED", status: "COMPLETED", version: activeTreatment.version + 1 });
    expect(await db("charges").where({ patient_id: patient.id }).count<{ count: string }>("* as count").first()).toEqual(beforeClinicalTransition.charges);
    expect(await db("orthodontic_agreement_obligations").where({ patient_id: patient.id }).count<{ count: string }>("* as count").first()).toEqual(beforeClinicalTransition.obligations);
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_id: orthodonticCase.id, action: "ORTHODONTIC_CASE_PROGRESS_CHANGED" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "2" });

    const workspace: any = await journey.orthodonticWorkspace(doctor, exam.id, {});
    expect(workspace).toMatchObject({
      workflowStage: "TREATMENT_PROPOSED",
      orthodonticCase: { id: orthodonticCase.id, version: completedTreatment.version, clinicalProgressStatus: "COMPLETED", status: "COMPLETED" },
      diagnostics: [{ id: diagnostic.id, status: "REVIEWED", reviewedFindings: "Replacement evidence reviewed after quarantine." }],
      currentProposal: { proposedTreatment: "Revised proposal after explicit replacement review", expectedDurationMonths: 20, followUpIntervalDays: 28, followUpDurationMinutes: 15 },
    });
    const serialized = JSON.stringify(workspace);
    for (const forbidden of ["phone", "agreedTotal", "downPayment", "installment", "balance", "referencePrice", "actualCharge"]) expect(serialized).not.toContain(forbidden);
    expect(await db("charges").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("orthodontic_financial_agreements").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("orthodontic_diagnostic_requests").where({ case_id: orthodonticCase.id })).toHaveLength(1);
    expect(await db("orthodontic_case_proposals").where({ case_id: orthodonticCase.id })).toHaveLength(2);
    expect(await db("audit_logs").whereIn("action", ["ORTHODONTIC_DIAGNOSTIC_REQUESTED", "ORTHODONTIC_DIAGNOSTIC_RESULT_LINKED", "ORTHODONTIC_DIAGNOSTIC_REVIEWED", "ORTHODONTIC_TREATMENT_PROPOSED"]).andWhere({ clinic_id: clinicId })).toHaveLength(9);
    const requestAudit = await db("audit_logs").where({ clinic_id: clinicId, action: "ORTHODONTIC_DIAGNOSTIC_REQUESTED", entity_id: diagnostic.id }).first();
    expect(JSON.stringify(requestAudit.metadata)).not.toContain("Panoramic radiograph");
    expect(JSON.stringify(requestAudit.metadata)).not.toContain("Assess impacted teeth");
  });

  it("opens an orthodontic case from the normal dental examination without a separate orthodontic exam", async () => {
    const created = await patientService.create(
      ctx(receptionUserId, ownerPermissions, ["RECEPTION"]),
      { fullName: "Initial Orthodontic Exam Fixture", phone: "01000000152" },
    );
    const [initialExam] = await db("appointments")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: created.patient.id,
        doctor_id: doctorId,
        planned_start_at: new Date("2026-10-20T12:00:00.000Z"),
        planned_end_at: new Date("2026-10-20T12:30:00.000Z"),
        planned_duration_minutes: 30,
        source: "RECEPTION",
        purpose: "DENTAL_EXAM",
        journey_state: "WAITING",
        idempotency_key: `initial-orthodontic-exam-${created.patient.id}`,
        created_by: receptionUserId,
      })
      .returning("*");
    const doctorContext = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const beforeCase: any = await journey.orthodonticFiles(doctorContext, {
      date: "2026-10-20",
    });
    expect(beforeCase.items).toEqual([]);
    const orthodonticCase: any = await journey.createOrthodonticCase(
      doctorContext,
      initialExam.id,
      {
        diagnosisSummary: "Synthetic initial orthodontic assessment",
        actualStartDate: "2026-10-20",
        clinicalStage: "ASSESSMENT",
        estimatedDurationMonths: 12,
      },
    );
    expect(orthodonticCase).not.toHaveProperty("source_visit_id");
    expect(await db("orthodontic_cases").where({ id: orthodonticCase.id }).first()).toMatchObject({ source_visit_id: null });
    const workspace: any = await journey.orthodonticWorkspace(
      doctorContext,
      initialExam.id,
      {},
    );
    expect(workspace).toMatchObject({
      appointment: { id: initialExam.id, purpose: "DENTAL_EXAM" },
      orthodonticCase: {
        id: orthodonticCase.id,
        responsibleDoctorId: doctorId,
      },
    });
    expect(
      await db("orthodontic_obligation_due_events")
        .where({ clinic_id: clinicId, appointment_id: initialExam.id })
        .count<{ count: string }>("* as count")
        .first(),
    ).toMatchObject({ count: "0" });
    const afterCase: any = await journey.orthodonticFiles(doctorContext, { date: "2026-10-20" });
    expect(afterCase.items).toEqual([expect.objectContaining({ appointmentId: initialExam.id, purpose: "DENTAL_EXAM", caseId: orthodonticCase.id, hasActiveCase: true })]);
  });

  it("records paper diagnostic evidence separately from clinical review and financial activation", async () => {
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Paper Diagnostic Synthetic", phone: "01077000996" })).patient;
    const [exam] = await db("appointments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patient.id,
      doctor_id: doctorId,
      planned_start_at: "2026-11-08T14:00:00.000Z",
      planned_end_at: "2026-11-08T14:30:00.000Z",
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "DENTAL_EXAM",
      journey_state: "WAITING",
      idempotency_key: randomUUID(),
      created_by: receptionUserId,
    }).returning("*");
    const doctor = ctx(doctorUserId, [...doctorPermissions, "patient_documents.list", "patient_documents.download_clinical"], ["DOCTOR"]);
    const orthodonticCase: any = await journey.createOrthodonticCase(doctor, exam.id, { diagnosisSummary: "Possible orthodontic case from normal dental examination", clinicalStage: "ASSESSMENT" });
    const requestRow: any = await journey.requestOrthodonticDiagnostic(doctor, exam.id, { expectedCaseVersion: orthodonticCase.version, requestedStudy: "Panoramic radiograph", clinicalReason: "Assess eruption and alignment" });
    const paper: any = await journey.recordOrthodonticPaperDiagnosticResult(doctor, exam.id, requestRow.id, { expectedCaseVersion: requestRow.caseVersion, title: "Panoramic film received on paper", documentDate: "2026-11-08", note: "Original returned to patient" });
    expect(paper).toMatchObject({ evidenceKind: "PAPER", requestId: requestRow.id, caseVersion: requestRow.caseVersion + 1 });
    expect(await db("orthodontic_diagnostic_paper_results").where({ clinic_id: clinicId, request_id: requestRow.id })).toEqual([expect.objectContaining({ title: "Panoramic film received on paper", recorded_by: doctorUserId })]);

    const receivedWorkspace: any = await journey.orthodonticWorkspace(doctor, exam.id, {});
    expect(receivedWorkspace).toMatchObject({ workflowStage: "DIAGNOSTICS_READY", diagnostics: [{ id: requestRow.id, status: "RESULT_ATTACHED", reviewValid: false, results: [{ evidenceKind: "PAPER", attachmentId: null, title: "Panoramic film received on paper" }] }] });
    await expect(journey.proposeOrthodonticTreatment(doctor, exam.id, { expectedCaseVersion: paper.caseVersion, proposedTreatment: "Must remain blocked before review", expectedDurationMonths: 12, followUpIntervalDays: 28, followUpDurationMinutes: 15 })).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTICS_REVIEW_REQUIRED" });
    const reviewed: any = await journey.reviewOrthodonticDiagnostic(doctor, exam.id, requestRow.id, { expectedCaseVersion: paper.caseVersion, findings: "Paper radiograph supports orthodontic planning." });
    const proposal: any = await journey.proposeOrthodonticTreatment(doctor, exam.id, { expectedCaseVersion: reviewed.caseVersion, proposedTreatment: "Clinical orthodontic proposal after paper evidence review", expectedDurationMonths: 12, followUpIntervalDays: 28, followUpDurationMinutes: 15 });
    expect(proposal).toMatchObject({ status: "CURRENT", version: 1 });
    expect(await db("charges").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("orthodontic_financial_agreements").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_id: requestRow.id, action: "ORTHODONTIC_PAPER_DIAGNOSTIC_RECEIVED" })).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ paperResultId: paper.id }) })]);
  });

  it("keeps the clinical case progress aligned with booked and missed orthodontic follow-ups without financial writes", async () => {
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Ortho Progress Synthetic", phone: "01077000998" })).patient;
    const [orthodonticCase] = await db("orthodontic_cases").insert({ clinic_id: clinicId, patient_id: patient.id, origin_branch_id: branchId, responsible_doctor_id: doctorId, diagnosis_summary: "Synthetic progress case", status: "ACTIVE", clinical_progress_status: "ACTIVE_TREATMENT", created_by: doctorUserId }).returning("*");
    const [sourceAppointment, linkedAppointment] = await db("appointments").insert([
      { clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, planned_start_at: "2026-11-20T14:00:00.000Z", planned_end_at: "2026-11-20T14:15:00.000Z", planned_duration_minutes: 15, purpose: "ORTHODONTIC_FOLLOW_UP", source: "RECEPTION", created_by: receptionUserId, idempotency_key: randomUUID() },
      { clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, planned_start_at: "2026-12-18T14:00:00.000Z", planned_end_at: "2026-12-18T14:15:00.000Z", planned_duration_minutes: 15, purpose: "ORTHODONTIC_FOLLOW_UP", source: "CALL_CENTER", created_by: callCenterUserId, idempotency_key: randomUUID() },
    ]).returning("*");
    const [task] = await db("follow_up_tasks").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, source_appointment_id: sourceAppointment.id, orthodontic_case_id: orthodonticCase.id, preferred_doctor_id: doctorId, assigned_employee_id: callCenterEmployeeId, specialization: "ORTHODONTICS", booking_purpose: "ORTHODONTIC_FOLLOW_UP", request_source: "DOCTOR_RECOMMENDATION", suggested_duration_minutes: 15, due_date: "2026-12-18", reason: "Synthetic orthodontic follow-up", created_by: doctorUserId }).returning("*");
    const repository = new KnexJourneyRepository(db);
    await repository.completeFollowUp(clinicId, task.id, callCenterUserId, linkedAppointment.id, now);
    expect(await db("orthodontic_cases").where({ id: orthodonticCase.id }).first()).toMatchObject({ clinical_progress_status: "FOLLOW_UP_SCHEDULED", status: "ACTIVE" });
    await repository.reopenFollowUp(clinicId, task.id, callCenterUserId, "NO_SHOW");
    expect(await db("orthodontic_cases").where({ id: orthodonticCase.id }).first()).toMatchObject({ clinical_progress_status: "FOLLOW_UP_MISSED", status: "ACTIVE" });
    expect(await db("charges").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("orthodontic_agreement_obligations").where({ patient_id: patient.id })).toHaveLength(0);
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_id: orthodonticCase.id, action: "ORTHODONTIC_CASE_PROGRESS_CHANGED" })).toHaveLength(2);
  });

  it("creates one Follow-up Task and records attributed contact attempts", async () => {
    const tasks: any[] = await journey.listFollowUps(ctx(ownerId, ["followups.view"], ["OWNER"]), { status: "OPEN" });
    const task = tasks.find((item) => item.patientId === patientId && item.reasonType === "CLINICAL_RECOMMENDATION"); expect(task).toBeDefined(); expect(task.reason).toBe("Review treatment progress");
    expect(task).toMatchObject({ queueBucket: "ACTIONABLE", linkedAppointmentId: null });
    const beforeContactWindow = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => new Date("2026-10-11T10:00:00.000Z"));
    expect((await beforeContactWindow.listFollowUps(ctx(ownerId, ["followups.view"], ["OWNER"]), { status: "OPEN" })).find((item: any) => item.id === task.id)).toMatchObject({ queueBucket: "UPCOMING" });
    await expect(beforeContactWindow.recordContactAttempt(ctx(callCenterUserId, ["contact_attempts.create"], ["CALL_CENTER"]), task.id, { attemptId: randomUUID(), channel: "CALL", result: "NO_ANSWER" })).rejects.toMatchObject({ code: "FOLLOW_UP_NOT_ACTIONABLE" });
    const followUpAttemptId = randomUUID();
    const attempt: any = await journey.recordContactAttempt(ctx(callCenterUserId, ["contact_attempts.create"], ["CALL_CENTER"]), task.id, { attemptId: followUpAttemptId, channel: "CALL", result: "NO_ANSWER", note: "Fixture attempt" });
    expect(attempt.employee_id).toBeTruthy();
    expect((await journey.listFollowUps(ctx(callCenterUserId, ["followups.view"], ["CALL_CENTER"]), { status: "IN_PROGRESS" })).find((item: any) => item.id === task.id)).toEqual(expect.objectContaining({ queueBucket: "RETRY", failedAttemptCount: 1, attemptCount: 1, lastAttempt: expect.objectContaining({ result: "NO_ANSWER", actor: expect.any(String) }) }));
    expect((await journey.recordContactAttempt(ctx(callCenterUserId, ["contact_attempts.create"], ["CALL_CENTER"]), task.id, { attemptId: followUpAttemptId, channel: "CALL", result: "NO_ANSWER", note: "Fixture attempt" })).id).toBe(attempt.id);
    await journey.recordContactAttempt(ctx(callCenterUserId, ["contact_attempts.create"], ["CALL_CENTER"]), task.id, { attemptId: randomUUID(), channel: "CALL", result: "CONTACTED", note: "Patient agreed to the follow-up booking" });
    const available = await journey.nearestAvailability(ctx(ownerId, ownerPermissions), { branchId, doctorId, fromDate: "2026-10-15", purpose: "GENERAL_FOLLOW_UP", lookahead: "14" });
    const followUpSlot = available.slots[0];
    expect(followUpSlot).toBeDefined();
    const localParts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(followUpSlot.start);
    const part = (type: string) => localParts.find((item) => item.type === type)?.value;
    const followUpAppointment: any = await journey.createAppointment(ctx(callCenterUserId, ["appointments.create"], ["CALL_CENTER"]), { branchId, patientId, doctorId, startsLocal: `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`, source: "CALL_CENTER", purpose: "GENERAL_FOLLOW_UP", followUpTaskId: task.id, patientAgreed: true, idempotencyKey: `follow-up-booking-${patientId}` });
    expect(followUpAppointment.patientId).toBe(patientId);
    expect((await journey.listFollowUps(ctx(ownerId, ["followups.view"], ["OWNER"]), { status: "COMPLETED" })).find((item: any) => item.id === task.id)).toMatchObject({ linkedAppointmentId: followUpAppointment.id, status: "COMPLETED" });
    const patientAttemptId = randomUUID();
    const patientAttempt:any=await journey.recordPatientContactAttempt(ctx(ownerId,["contact_attempts.create"],["CALL_CENTER"]),patientId,{attemptId:patientAttemptId,appointmentId:appointment.id,channel:"WHATSAPP",result:"CONTACTED",note:"Fixture patient contact",appointmentDisposition:"CONFIRMED"});
    expect(patientAttempt.result).toBe("CONTACTED");
    expect((await journey.recordPatientContactAttempt(ctx(ownerId,["contact_attempts.create"],["CALL_CENTER"]),patientId,{attemptId:patientAttemptId,appointmentId:appointment.id,channel:"WHATSAPP",result:"CONTACTED",note:"Fixture patient contact",appointmentDisposition:"CONFIRMED"})).id).toBe(patientAttempt.id);
    await expect(journey.recordPatientContactAttempt(ctx(ownerId,["contact_attempts.create"],["OWNER"]),patientId,{attemptId:randomUUID(),channel:"CALL",result:"CONTACTED"})).rejects.toMatchObject({statusCode:403});
    expect(patientAttempt.appointment_id).toBe(appointment.id);
    expect((await db("appointment_communications").where({ clinic_id: clinicId, appointment_id: appointment.id }).first())?.status).toBe("CONFIRMED_BY_PATIENT");
    expect(await db("contact_attempts").where({ id: patientAttemptId }).count<{count:string}>("* as count").first()).toMatchObject({ count: "1" });
    const communicationJourney:any=await journey.patientJourney(ctx(ownerId,["patients.view","followups.view"]),patientId);
    expect(communicationJourney.timeline.some((event:any)=>event.type==="CONTACT_ATTEMPT"&&event.result==="CONTACTED")).toBe(true);
    expect(communicationJourney.timeline.some((event:any)=>event.type==="APPOINTMENT_DISPOSITION"&&event.disposition==="CONFIRMED")).toBe(true);
    expect((await journey.listFollowUps(ctx(ownerId, ["followups.view"], ["OWNER"]), { status: "COMPLETED" })).some((item: any) => item.id === task.id)).toBe(true);
  });

  it("routes Reception requests, preserves explicit linkage, and keeps unassigned work visible to Owner", async()=>{
    const receptionContext=ctx(receptionUserId,["followups.request","appointments.create","appointments.cancel"],["RECEPTION"]);
    const request:any=await journey.createReceptionFollowUpRequest(receptionContext,patientId,{branchId,specialization:"PROSTHODONTICS_OTHER",targetDate:"2026-10-16",bookingPurpose:"GENERAL_FOLLOW_UP",preferredDoctorId:doctorId,preferredTimeMinutes:1140,reason:"طلب ترتيب متابعة",note:"ملاحظة إدارية آمنة"});
    expect(request).toMatchObject({assigned_employee_id:callCenterEmployeeId,specialization:"PROSTHODONTICS_OTHER",request_source:"RECEPTION_REQUEST"});
    const available=await journey.nearestAvailability(ctx(receptionUserId,["appointments.view"],["RECEPTION"]),{branchId,doctorId,fromDate:"2026-10-16",purpose:"GENERAL_FOLLOW_UP",lookahead:"14"});
    const slot=available.slots[0];expect(slot).toBeTruthy();
    const local=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(slot.start);const part=(type:string)=>local.find(item=>item.type===type)?.value;
    const booked:any=await journey.createAppointment(receptionContext,{branchId,patientId,doctorId,startsLocal:`${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`,source:"RECEPTION",purpose:"GENERAL_FOLLOW_UP",followUpTaskId:request.id,patientAgreed:true,idempotencyKey:`reception-follow-up-${patientId}`});
    expect((await journey.listFollowUps(ctx(ownerId,["followups.view"],["OWNER"]),{status:"COMPLETED"})).find((item:any)=>item.id===request.id)).toMatchObject({linkedAppointmentId:booked.id,status:"COMPLETED"});
    await journey.cancel(receptionContext,booked.id,{expectedVersion:booked.version,reason:"Synthetic cancellation"});
    expect((await journey.listFollowUps(ctx(ownerId,["followups.view"],["OWNER"]),{status:"OPEN"})).find((item:any)=>item.id===request.id)).toMatchObject({linkedAppointmentId:booked.id,linkedAppointmentOutcome:"CANCELLED",status:"OPEN"});

    await db("call_center_specialization_assignments").where({clinic_id:clinicId,branch_id:branchId,specialization:"PROSTHODONTICS_OTHER"}).delete();
    const unassigned:any=await journey.createReceptionFollowUpRequest(receptionContext,patientId,{branchId,specialization:"PROSTHODONTICS_OTHER",targetDate:"2026-10-16",bookingPurpose:"GENERAL_FOLLOW_UP",reason:"طلب غير مسند للاختبار"});
    expect(unassigned.assigned_employee_id).toBeNull();
    expect((await journey.listFollowUps(ctx(ownerId,["followups.view"],["OWNER"]),{status:"OPEN"})).some((item:any)=>item.id===unassigned.id&&item.unassigned)).toBe(true);
    expect((await journey.listFollowUps(ctx(callCenterUserId,["followups.view"],["CALL_CENTER"]),{status:"OPEN"})).some((item:any)=>item.id===unassigned.id)).toBe(false);
    await journey.reassignFollowUp(ctx(ownerId,["followups.assign"],["OWNER"]),unassigned.id,{employeeId:callCenterEmployeeId});
    expect(await db("audit_logs").where({clinic_id:clinicId,entity_id:unassigned.id,action:"FOLLOW_UP_REASSIGNED"}).count<{count:string}>("* as count").first()).toMatchObject({count:"1"});
    await db("call_center_specialization_assignments").insert({clinic_id:clinicId,branch_id:branchId,specialization:"PROSTHODONTICS_OTHER",employee_id:callCenterEmployeeId,created_by:ownerId});
  });

  it("keeps callback work pending and exhausts exactly three failed attempts without side effects",async()=>{
    const receptionContext=ctx(receptionUserId,["followups.request"],["RECEPTION"]);
    const callback:any=await journey.createReceptionFollowUpRequest(receptionContext,patientId,{branchId,specialization:"PROSTHODONTICS_OTHER",targetDate:"2026-10-15",bookingPurpose:"GENERAL_FOLLOW_UP",reason:"Callback fixture"});
    const agent=ctx(callCenterUserId,["contact_attempts.create","followups.view"],["CALL_CENTER"]);
    await journey.recordContactAttempt(agent,callback.id,{attemptId:randomUUID(),channel:"CALL",result:"CALL_BACK_LATER",nextRetryAt:"2026-10-13T10:00:00.000Z"});
    expect((await journey.listFollowUps(agent,{status:"IN_PROGRESS"})).find((item:any)=>item.id===callback.id)).toMatchObject({queueBucket:"UPCOMING"});
    await expect(journey.recordContactAttempt(agent,callback.id,{attemptId:randomUUID(),channel:"CALL",result:"NO_ANSWER"})).rejects.toMatchObject({code:"FOLLOW_UP_NOT_ACTIONABLE"});
    const afterRetry=new JourneyService(new KnexJourneyRepository(db),new ScheduleService(new KnexScheduleRepository(db)),()=>new Date("2026-10-13T10:00:01.000Z"));
    await afterRetry.recordContactAttempt(agent,callback.id,{attemptId:randomUUID(),channel:"CALL",result:"NO_ANSWER"});
    await afterRetry.recordContactAttempt(agent,callback.id,{attemptId:randomUUID(),channel:"WHATSAPP",result:"BUSY"});
    await afterRetry.recordContactAttempt(agent,callback.id,{attemptId:randomUUID(),channel:"CALL",result:"NO_ANSWER",note:"Synthetic final attempt note"});
    expect((await afterRetry.listFollowUps(agent,{status:"IN_PROGRESS"})).find((item:any)=>item.id===callback.id)).toMatchObject({queueBucket:"EXHAUSTED",failedAttemptCount:3,attemptCount:4});
    await expect(afterRetry.recordContactAttempt(agent,callback.id,{attemptId:randomUUID(),channel:"CALL",result:"NO_ANSWER",note:"Must not save"})).rejects.toMatchObject({code:"CONTACT_ATTEMPTS_EXHAUSTED"});
    expect(await db("appointments").where({clinic_id:clinicId,patient_id:patientId,idempotency_key:`callback-${callback.id}`}).count<{count:string}>("* as count").first()).toMatchObject({count:"0"});
  });

  it("keeps Payment separate from explicit Checkout and preserves outstanding balance", async () => {
    const current = (await journey.listAppointments(ctx(ownerId, ownerPermissions), { date: "2026-10-12" })).items.find((item: any) => item.id === appointment.id);
    expect(current).toBeDefined();
    const cashPayment: any = await finance.postPayment(ctx(ownerId, ownerPermissions), { branchId, patientId, visitId: visit.id, amount: "700.00", method: "CASH", idempotencyKey: `payment-${patientId}` });
    expect((await finance.postPayment(ctx(ownerId, ownerPermissions), { branchId, patientId, visitId: visit.id, amount: "700.00", method: "CASH", idempotencyKey: `payment-${patientId}` })).id).toBe(cashPayment.id);
    expect((await journey.listAppointments(ctx(ownerId, ownerPermissions), { date: "2026-10-12" })).items.find((item: any) => item.id === appointment.id)?.journeyState).toBe("READY_FOR_CHECKOUT");
    await finance.postPayment(ctx(receptionUserId, ["payments.create"], ["RECEPTION"]), { branchId, patientId, visitId: visit.id, amount: "100.00", method: "CARD", idempotencyKey: `card-payment-${patientId}` });
    expect((await journey.listAppointments(ctx(ownerId, ownerPermissions), { date: "2026-10-12" })).items.find((item: any) => item.id === appointment.id)?.journeyState).toBe("READY_FOR_CHECKOUT");
    await expect(finance.postPayment(ctx(ownerId, ownerPermissions), { branchId, patientId, visitId: visit.id, amount: "401.00", method: "CARD", idempotencyKey: `overpay-${patientId}` })).rejects.toMatchObject({ code: "PAYMENT_EXCEEDS_AMOUNT_DUE" });
    appointment = await journey.checkout(ctx(ownerId, ownerPermissions), appointment.id, { expectedAppointmentVersion: current!.version, idempotencyKey: `checkout-${patientId}` });
    expect(appointment.journeyState).toBe("COMPLETED");
    const reviewJobs = await db("review_invitation_jobs").where({ clinic_id: clinicId, visit_id: visit.id });
    expect(reviewJobs).toHaveLength(1);
    expect(reviewJobs[0]).toMatchObject({ status: "PENDING_PROVIDER_CONFIGURATION", purpose: "POST_CHECKOUT_REVIEW" });
    expect(new Date(reviewJobs[0].scheduled_for).getTime() - new Date(reviewJobs[0].checkout_at).getTime()).toBe(30 * 60 * 1000);
    const profile = await journey.patientJourney(ctx(ownerId, ownerPermissions), patientId); expect(profile.account).toBeNull();
    expect((await journey.checkout(ctx(ownerId, ownerPermissions), appointment.id, { expectedAppointmentVersion: current!.version, idempotencyKey: `checkout-${patientId}` }))?.id).toBe(appointment.id);
  });

  it("blocks settled checkout while a completed standalone service still needs financial resolution", async () => {
    const appointmentId = randomUUID();
    const visitId = randomUUID();
    const serviceLineId = randomUUID();
    await db("appointments").insert({
      id: appointmentId,
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patientId,
      doctor_id: doctorId,
      planned_start_at: "2026-10-12T19:00:00.000Z",
      planned_end_at: "2026-10-12T19:30:00.000Z",
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "GENERAL_FOLLOW_UP",
      journey_state: "READY_FOR_CHECKOUT",
      idempotency_key: randomUUID(),
      created_by: receptionUserId,
    });
    await db("visits").insert({
      id: visitId,
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patientId,
      appointment_id: appointmentId,
      doctor_id: doctorId,
      diagnosis: "Synthetic completed service awaiting finance",
      outcome: "PERFORMED_SERVICES",
      status: "COMPLETED",
      started_at: "2026-10-12T19:00:00.000Z",
      ended_at: "2026-10-12T19:20:00.000Z",
    });
    await db("visit_service_lines").insert({
      id: serviceLineId,
      clinic_id: clinicId,
      visit_id: visitId,
      service_id: serviceId,
      service_name_snapshot: "Synthetic approved 4000 service",
      reference_price: "4000.00",
      actual_charge: null,
      price_source: "MANUAL",
      clinical_status: "COMPLETED",
      quantity: 1,
      tooth_numbers: [],
      surfaces: [],
    });

    await expect(journey.checkout(
      ctx(receptionUserId, ["checkout.complete"], ["RECEPTION"]),
      appointmentId,
      { expectedAppointmentVersion: 1, idempotencyKey: `unresolved-checkout-${appointmentId}` },
    )).rejects.toMatchObject({ statusCode: 409, code: "CHECKOUT_UNRESOLVED_BILLING" });

    expect(await db("appointments").where({ clinic_id: clinicId, id: appointmentId }).first())
      .toMatchObject({ journey_state: "READY_FOR_CHECKOUT", checkout_idempotency_key: null });
    expect(await db("review_invitation_jobs").where({ clinic_id: clinicId, appointment_id: appointmentId }))
      .toHaveLength(0);
  });

  it("reconciles a paid 150 examination and one approved 4000 completed service without duplicate billing", async () => {
    const walkthroughNow = new Date("2026-10-19T10:00:00.000Z");
    const walkthroughJourney = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => walkthroughNow);
    const walkthroughFinance = new FinanceService(new KnexFinanceRepository(db), () => walkthroughNow);
    const patient = (await patientService.create(
      ctx(receptionUserId, [...ownerPermissions, "patients.create"], ["RECEPTION"]),
      { fullName: "Synthetic 4150 Walkthrough", phone: "01077004150" },
    )).patient;
    const [approvedService] = await db("services").insert({
      clinic_id: clinicId,
      name: "Synthetic Snap On approved 4000",
      category: "GENERAL",
      reference_price: "4000.00",
      pricing_mode: "APPROVED_DEFAULT",
      pricing_unit: "PER_CASE",
      status: "ACTIVE",
    }).returning("*");
    await db("patient_medical_safety").insert({
      clinic_id: clinicId,
      patient_id: patient.id,
      version: 1,
      questionnaire: {},
      updated_by: doctorUserId,
      reviewed_by: doctorUserId,
      reviewed_at: walkthroughNow,
    });
    const [booked] = await db("appointments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patient.id,
      doctor_id: doctorId,
      planned_start_at: "2026-10-19T10:00:00.000Z",
      planned_end_at: "2026-10-19T10:30:00.000Z",
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "DENTAL_EXAM",
      journey_state: "NOT_STARTED",
      idempotency_key: randomUUID(),
      created_by: receptionUserId,
    }).returning("*");
    const reception = ctx(receptionUserId, [...ownerPermissions, "treatment_billing.activate"], ["RECEPTION"]);
    await walkthroughJourney.openCashDay(reception, { branchId, date: "2026-10-19", openingCash: "0.00" });
    let current: any = await walkthroughJourney.checkIn(reception, booked.id, {
      expectedVersion: booked.version,
      initialExamHistoryDecision: "NO_PRIOR_COMPLETED_EXAM",
    });
    await walkthroughFinance.postPayment(reception, {
      patientId: patient.id,
      branchId,
      amount: "150.00",
      method: "CARD",
      idempotencyKey: `walkthrough-exam-${patient.id}`,
    });
    current = await walkthroughJourney.markWaiting(reception, booked.id, { expectedVersion: current.version });
    let clinicalVisit: any = await walkthroughJourney.startVisit(
      ctx(doctorUserId, doctorPermissions, ["DOCTOR"]),
      booked.id,
      { expectedVersion: current.version, healthHistoryChanged: false, medicalHistoryVersion: 1 },
    );
    const lineId = randomUUID();
    clinicalVisit = await walkthroughJourney.saveVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), clinicalVisit.id, {
      expectedVersion: clinicalVisit.version,
      reason: "Synthetic initial exam",
      diagnosis: "Synthetic Snap On indication",
      doctorNotes: null,
      administrativeHandoffNote: "مراجعة الخدمة المكتملة ماليًا",
      administrativeDiagnosisSummary: "خدمة مكتملة",
      needsFollowUp: false,
      outcome: "PERFORMED_SERVICES",
      serviceLines: [{
        clientLineId: lineId,
        serviceId: approvedService.id,
        clinicalStatus: "COMPLETED",
        quantity: 1,
        toothNumbers: [],
        surfaces: [],
        note: null,
      }],
    });
    current = (await walkthroughJourney.listAppointments(reception, { date: "2026-10-19" })).items.find((item: any) => item.id === booked.id);
    clinicalVisit = await walkthroughJourney.completeVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), clinicalVisit.id, {
      expectedVisitVersion: clinicalVisit.version,
      expectedAppointmentVersion: current.version,
    });
    current = (await walkthroughJourney.listAppointments(reception, { date: "2026-10-19" })).items.find((item: any) => item.id === booked.id);
    await expect(walkthroughJourney.checkout(reception, booked.id, {
      expectedAppointmentVersion: current.version,
      idempotencyKey: `walkthrough-early-checkout-${patient.id}`,
    })).rejects.toMatchObject({ code: "CHECKOUT_UNRESOLVED_BILLING" });

    const billing = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now);
    const [queued] = await billing.clinicalServices(reception, patient.id, branchId) as any[];
    expect(queued).toMatchObject({ visitId: clinicalVisit.id, financialStatus: "PENDING", authorizedAmount: "4000.00" });
    const activationKey = `walkthrough-activation-${patient.id}`;
    await billing.activateClinicalService(reception, queued.id, { branchId, idempotencyKey: activationKey });
    await billing.activateClinicalService(reception, queued.id, { branchId, idempotencyKey: activationKey });
    expect(await db("charges").where({ clinic_id: clinicId, service_line_id: queued.id })).toHaveLength(1);
    expect((await walkthroughFinance.patientAccount(reception, patient.id)).summary).toMatchObject({ charges: "4150.00", payments: "150.00", remaining: "4000.00" });

    await walkthroughFinance.postPayment(reception, {
      patientId: patient.id,
      branchId,
      visitId: clinicalVisit.id,
      amount: "4000.00",
      method: "CARD",
      idempotencyKey: `walkthrough-treatment-payment-${patient.id}`,
    });
    expect((await walkthroughFinance.patientAccount(reception, patient.id)).summary).toMatchObject({ charges: "4150.00", payments: "4150.00", remaining: "0.00" });
    const completed = await walkthroughJourney.checkout(reception, booked.id, {
      expectedAppointmentVersion: current.version,
      idempotencyKey: `walkthrough-final-checkout-${patient.id}`,
    });
    expect(completed?.journeyState).toBe("COMPLETED");
    expect(await db("payments").where({ clinic_id: clinicId, patient_id: patient.id })).toHaveLength(2);
    expect(await db("charges").where({ clinic_id: clinicId, patient_id: patient.id })).toHaveLength(2);
  });

  it("enforces permissions and clinic-scopes Patient Journey reads", async () => {
    await expect(journey.listAppointments(ctx(ownerId, []), { date: "2026-10-12" })).rejects.toMatchObject({ statusCode: 403 });
    await expect(finance.postPayment(ctx(ownerId, []), { branchId, patientId, amount: "1.00", method: "CASH", idempotencyKey: `forbidden-${patientId}` })).rejects.toMatchObject({ statusCode: 403 });
    const otherClinic = { ...ctx(ownerId, ownerPermissions), clinic: { id: randomUUID(), name: "Other Clinic" } };
    await expect(journey.patientJourney(otherClinic, patientId)).rejects.toMatchObject({ code: "PATIENT_NOT_FOUND" });
    const callCenterProjection = await journey.patientJourney(ctx(ownerId, ["patients.view"]), patientId);
    expect(callCenterProjection.visits).toEqual([]); expect(callCenterProjection.account).toBeNull();
    expect(callCenterProjection.treatmentPlans).toEqual([]);
    const hiddenBranchId = randomUUID();
    await db("branches").insert({ id: hiddenBranchId, clinic_id: clinicId, name: "Hidden Fixture Branch", code: `HIDDEN-${hiddenBranchId.slice(0, 6)}` });
    const [hiddenAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: hiddenBranchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: "2027-01-02T10:00:00.000Z", planned_end_at: "2027-01-02T10:10:00.000Z", planned_duration_minutes: 10, purpose: "GENERAL_FOLLOW_UP", source: "RECEPTION", created_by: ownerId, idempotency_key: randomUUID() }).returning("id");
    const branchScopedProjection = await journey.patientJourney(ctx(ownerId, ["patients.view"]), patientId);
    expect(branchScopedProjection.appointments.some((item: any) => item.id === hiddenAppointment.id)).toBe(false);
    await expect(journey.patientJourney({ ...ctx(ownerId, ["patients.view"]), branches: [] }, patientId))
      .rejects.toMatchObject({ statusCode: 404, code: "PATIENT_NOT_FOUND" });
    const unassigned = await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Unassigned Doctor Fixture", phone: "01077009999" });
    const newPatientBookingContext = await journey.patientJourney(
      ctx(ownerId, ["patients.view", "appointments.create"], ["CALL_CENTER"]),
      unassigned.patient.id,
    );
    expect(newPatientBookingContext).toMatchObject({
      appointments: [],
      visits: [],
      treatmentPlans: [],
      bookingContext: { classification: "NEW", lastCompletedVisit: null, activeFollowUp: null },
    });
    await expect(journey.patientJourney(ctx(doctorUserId, [...doctorPermissions, "patients.view"], ["DOCTOR"]), unassigned.patient.id)).rejects.toMatchObject({ statusCode: 403, code: "PATIENT_CLINICAL_ACCESS_FORBIDDEN" });
    const billingProjection = await journey.patientJourney(ctx(ownerId, ["patients.view", "treatment_billing.activate"]), patientId);
    expect(billingProjection.treatmentPlans).not.toEqual([]);
    expect(callCenterProjection.timeline.every((event: any) => event.type === "APPOINTMENT_EVENT")).toBe(true);
    expect(JSON.stringify(callCenterProjection.timeline)).not.toContain("Fixture diagnosis");
    expect(JSON.stringify(callCenterProjection.timeline)).not.toContain("Private fixture note");
    const financeProjection = await journey.patientJourney(ctx(ownerId, [...ownerPermissions, "followups.view"]), patientId);
    expect(financeProjection.timeline.some((event: any) => event.type === "PAYMENT" && event.amount === "700.00")).toBe(true);
    expect(financeProjection.timeline.some((event: any) => event.type === "FOLLOW_UP")).toBe(true);
    const callCenterPermissions = ["patients.view", "patients.search", "appointments.view", "appointments.create", "appointments.reschedule", "appointments.cancel", "appointments.mark_no_show"];
    await expect(journey.checkIn(ctx(ownerId, callCenterPermissions), appointment.id, { expectedVersion: appointment.version })).rejects.toMatchObject({ statusCode: 403 });
    await expect(finance.postPayment(ctx(ownerId, callCenterPermissions), { branchId, patientId, amount: "1.00", method: "CASH", idempotencyKey: `call-center-denied-${patientId}` })).rejects.toMatchObject({ statusCode: 403 });
    await expect(journey.postExpense(ctx(doctorUserId, doctorPermissions), { branchId, amount: "1.00", method: "CASH", paidTo: "Fixture supplier", description: "Denied", idempotencyKey: `doctor-denied-${patientId}` })).rejects.toMatchObject({ statusCode: 403 });
    const receptionAppointments = await journey.listAppointments(ctx(receptionUserId, ownerPermissions, ["RECEPTION"]), { date: "2026-10-12" });
    expect(receptionAppointments.items.find((item: any) => item.id === appointment.id)).toMatchObject({ phone: "01000000001" });
    const doctorScoped = await journey.listAppointments(ctx(doctorUserId, [...doctorPermissions, "appointments.view"], ["DOCTOR"]), { date: "2026-10-12", doctorId: randomUUID() });
    expect(doctorScoped.items.every((item: any) => item.doctorId === doctorId)).toBe(true);
    expect(doctorScoped.items.find((item: any) => item.id === appointment.id)).not.toHaveProperty("phone");
    const doctorPatient = await patientService.get(ctx(doctorUserId, [...doctorPermissions, "patients.view"], ["DOCTOR"]), patientId);
    expect(doctorPatient).toMatchObject({ id: patientId, fullName: "Journey Test Patient" });
    expect(doctorPatient).not.toHaveProperty("phone");
    expect(doctorPatient).not.toHaveProperty("email");
    const doctorRange = await journey.listAppointments(ctx(ownerId, ownerPermissions), { dateFrom: "2026-10-01", dateTo: "2026-10-31", doctorId });
    expect(doctorRange).toMatchObject({ dateFrom: "2026-10-01", dateTo: "2026-10-31" });
    expect(doctorRange.items.every((item: any) => item.doctorId === doctorId)).toBe(true);
    await expect(journey.listAppointments(ctx(ownerId, ownerPermissions), { dateFrom: "2026-11-01", dateTo: "2026-10-01" })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT" });
    const authoredVisit = await journey.getVisit(ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), appointment.id);
    expect(authoredVisit.id).toBe(visit.id);
    await expect(journey.getVisit({ ...ctx(doctorUserId, doctorPermissions, ["DOCTOR"]), branches: [] }, appointment.id)).rejects.toMatchObject({ statusCode: 403 });
  });

  it("filters the complete Treatment Plan hierarchy by its attributable source branch", async () => {
    const created = await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Cross Branch Plan Fixture", phone: "01077008881" });
    const scopedPatientId = created.patient.id;
    const otherBranchId = randomUUID();
    await db("branches").insert({ id: otherBranchId, clinic_id: clinicId, name: "Other Plan Branch", code: `PLAN-${otherBranchId.slice(0, 6)}` });
    const appointmentInput = (branch: string, start: string) => ({
      clinic_id: clinicId,
      branch_id: branch,
      patient_id: scopedPatientId,
      doctor_id: doctorId,
      planned_start_at: start,
      planned_end_at: new Date(new Date(start).getTime() + 30 * 60_000),
      planned_duration_minutes: 30,
      purpose: "GENERAL_FOLLOW_UP",
      source: "RECEPTION",
      journey_state: "COMPLETED",
      created_by: ownerId,
      idempotency_key: randomUUID(),
    });
    const [branchAAppointment] = await db("appointments").insert(appointmentInput(branchId, "2025-02-01T10:00:00.000Z")).returning("*");
    const [branchBAppointment] = await db("appointments").insert(appointmentInput(otherBranchId, "2025-02-02T10:00:00.000Z")).returning("*");
    const [branchAVisit] = await db("visits").insert({ clinic_id: clinicId, branch_id: branchId, patient_id: scopedPatientId, appointment_id: branchAAppointment.id, doctor_id: doctorId, status: "COMPLETED", started_at: branchAAppointment.planned_start_at, ended_at: branchAAppointment.planned_end_at }).returning("*");
    const [branchBVisit] = await db("visits").insert({ clinic_id: clinicId, branch_id: otherBranchId, patient_id: scopedPatientId, appointment_id: branchBAppointment.id, doctor_id: doctorId, status: "COMPLETED", started_at: branchBAppointment.planned_start_at, ended_at: branchBAppointment.planned_end_at }).returning("*");
    const [branchAPlan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: scopedPatientId, doctor_id: doctorId, source_visit_id: branchAVisit.id, status: "COMPLETED", notes: "BRANCH_A_PLAN_NOTE", created_by: doctorUserId }).returning("*");
    const [branchBPlan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: scopedPatientId, doctor_id: doctorId, source_visit_id: branchBVisit.id, status: "IN_PROGRESS", notes: "BRANCH_B_PRIVATE_PLAN_NOTE", created_by: doctorUserId }).returning("*");
    const [branchAItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: branchAPlan.id, sequence: 1, service_id: serviceId, description: "BRANCH_A_ITEM", notes: "BRANCH_A_ITEM_NOTE", estimated_cost: "100.00", approval_status: "APPROVED", status: "COMPLETED", execution_status: "COMPLETED" }).returning("*");
    const [branchBItem] = await db("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: branchBPlan.id, sequence: 1, service_id: serviceId, description: "BRANCH_B_PRIVATE_ITEM", notes: "BRANCH_B_PRIVATE_ITEM_NOTE", estimated_cost: "999.00", approval_status: "APPROVED", status: "IN_PROGRESS", execution_status: "IN_PROGRESS" }).returning("*");
    const [legacyPlan] = await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: scopedPatientId, doctor_id: doctorId, status: "CANCELLED", notes: "UNATTRIBUTABLE_LEGACY_NOTE", created_by: doctorUserId }).returning("*");

    const branchAOnly: any = await journey.patientJourney(ctx(ownerId, ["patients.view", "treatment_plans.view"], ["OWNER"]), scopedPatientId);
    expect(branchAOnly.treatmentPlans.map((plan: any) => plan.id)).toEqual([branchAPlan.id]);
    expect(JSON.stringify(branchAOnly.treatmentPlans)).toContain(branchAItem.id);
    expect(JSON.stringify(branchAOnly.treatmentPlans)).not.toContain(branchBPlan.id);
    expect(JSON.stringify(branchAOnly.treatmentPlans)).not.toContain(branchBItem.id);
    expect(JSON.stringify(branchAOnly.treatmentPlans)).not.toContain("BRANCH_B_PRIVATE");
    expect(JSON.stringify(branchAOnly.treatmentPlans)).not.toContain(legacyPlan.id);

    const bothBranches: AuthContext = {
      ...ctx(ownerId, ["patients.view", "treatment_plans.view"], ["OWNER"]),
      branches: [
        { id: branchId, name: "Main" },
        { id: otherBranchId, name: "Other" },
      ],
    };
    const ownerProjection: any = await journey.patientJourney(bothBranches, scopedPatientId);
    expect(new Set(ownerProjection.treatmentPlans.map((plan: any) => plan.id))).toEqual(new Set([branchAPlan.id, branchBPlan.id]));
    expect(JSON.stringify(ownerProjection.treatmentPlans)).toContain(branchBItem.id);
    expect(JSON.stringify(ownerProjection.treatmentPlans)).not.toContain(legacyPlan.id);
  });

  it("returns the Owner dashboard with five branch-scoped canonical transactions", async () => {
    const dashboard: any = await journey.ownerDashboard(ctx(ownerId, [...ownerPermissions, "reports.view"]), { date: "2026-10-12" });
    expect(dashboard.appointments.total).toBeGreaterThan(0); expect(dashboard.doctors.length).toBeGreaterThan(0); expect(dashboard.finance.payments).toBe("950.00");
    expect(dashboard.finance.moneyReceived).toBe(centsToMoney(moneyToCents(dashboard.finance.payments) + moneyToCents(dashboard.finance.prepayments)));
    expect(dashboard.finance).not.toHaveProperty("outstanding");
    expect(dashboard.callCenter).toBeUndefined();
    expect(dashboard.latestTransactions.length).toBeGreaterThan(0);
    expect(dashboard.latestTransactions.length).toBeLessThanOrEqual(5);
    expect(dashboard.latestTransactions.every((item: any) => item.branchId === branchId)).toBe(true);
    expect(dashboard.latestTransactions.map((item: any) => item.type)).toContain("PAYMENT");
    expect(dashboard.latestTransactions.map((item: any) => new Date(item.occurredAt).getTime())).toEqual(
      [...dashboard.latestTransactions].map((item: any) => new Date(item.occurredAt).getTime()).sort((a: number, b: number) => b - a),
    );
    expect(dashboard.alerts).toEqual(expect.objectContaining({ noShowRecovery: expect.any(Number), overdueFollowUps: expect.any(Number), doctorAvailabilityConflicts: expect.any(Number), cashCloseIssues: expect.any(Number) }));
    expect(JSON.stringify(dashboard)).not.toContain("Fixture diagnosis");
    await expect(journey.ownerDashboard(ctx(ownerId, ownerPermissions), { date: "2026-10-12" })).rejects.toMatchObject({ statusCode: 403 });
  });

  it("preserves loaded Doctor and appointment metrics when booking-window setup is missing", async () => {
    const authorized = ctx(ownerId, [...ownerPermissions, "reports.view"]);
    const before: any = await journey.ownerDashboard(authorized, { date: "2026-10-12" });
    const windows = await db("clinic_booking_window_versions").where({ clinic_id: clinicId }).select("*");
    await db("clinic_booking_window_versions").where({ clinic_id: clinicId }).delete();
    try {
      const dashboard: any = await journey.ownerDashboard(authorized, { date: "2026-10-12" });
      expect(dashboard.appointments).toEqual(before.appointments);
      expect(dashboard.doctors).toHaveLength(before.doctors.length);
      expect(dashboard.doctors).toEqual(expect.arrayContaining(before.doctors.map((doctor: any) => expect.objectContaining({
        id: doctor.id,
        appointmentsCount: doctor.appointmentsCount,
        availabilityStatus: "SETUP_REQUIRED",
        scheduleIntervals: [],
      }))));
    } finally {
      await db("clinic_booking_window_versions").insert(windows);
    }
  });

  it("returns only the authenticated Doctor schedule", async () => {
    const schedule: any = await journey.ownDoctorSchedule(ctx(doctorUserId, [...doctorPermissions, "doctor_schedules.view_own"]), { date: "2026-10-12" });
    expect(schedule.doctor.id).toBe(doctorId); expect(schedule.intervals.length).toBeGreaterThan(0);
    await expect(journey.ownDoctorSchedule(ctx(ownerId, ["doctor_schedules.view_own"]), { date: "2026-10-12" })).rejects.toMatchObject({ statusCode: 403 });
  });

  it("keeps Expense and Cash Movement distinct and closes physical cash safely", async () => {
    expect(await journey.postExpense(ctx(ownerId, ownerPermissions), { branchId, categoryId: expenseCategoryId, amount: "10.00", method: "CASH", description: "Optional payee fixture", idempotencyKey: `expense-missing-payee-${patientId}` })).toMatchObject({ paid_to: null });
    const expenseInput = { branchId, categoryId: expenseCategoryId, amount: "300.00", method: "CASH", paidTo: "Fixture supplier", description: "Test supplies", idempotencyKey: `expense-${patientId}` };
    const expense = await journey.postExpense(ctx(ownerId, ownerPermissions), expenseInput);
    expect((await journey.postExpense(ctx(ownerId, ownerPermissions), { ...expenseInput, amount: "300" })).id).toBe(expense.id);
    await expect(journey.postExpense(ctx(ownerId, ownerPermissions), { ...expenseInput, amount: "301.00" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSE", statusCode: 409 });
    const recovery = new FinancialRecoveryService(new FinancialRecoveryRepository(db), {
      BRANCH: {
        prepare: (actor, input) => journey.prepareRecoveryCommand(actor, input),
        execute: (actor, input) => journey.executeRecoveryCommand(actor, input),
        verify: (actor, input) => journey.verifyRecoveryCommand(actor, input),
      },
    }, () => new Date(now));
    const recoveryId = randomUUID();
    const recoveredExpenseCommand = { branchId, categoryId: expenseCategoryId, amount: "11.00", method: "CARD", description: "Lost response recovery fixture", idempotencyKey: recoveryId };
    const recoveryRequest = { recoveryId, resourceType: "BRANCH", resourceId: branchId, operationType: "EXPENSE", command: recoveredExpenseCommand };
    const [firstEnvelope, secondEnvelope] = await Promise.all([
      recovery.create(ctx(ownerId, ownerPermissions, ["OWNER"]), recoveryRequest),
      recovery.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { ...recoveryRequest, recoveryId: randomUUID() }),
    ]);
    expect(secondEnvelope.id).toBe(firstEnvelope.id);
    await expect(recovery.create(ctx(ownerId, ownerPermissions, ["OWNER"]), {
      ...recoveryRequest,
      recoveryId: randomUUID(),
      command: { ...recoveredExpenseCommand, amount: "12.00" },
    })).rejects.toMatchObject({ statusCode: 409, code: "FINANCIAL_RECOVERY_CONFLICT" });
    await recovery.execute(ctx(ownerId, ownerPermissions, ["OWNER"]), firstEnvelope.id);
    await expect(recovery.verify(ctx(ownerId, ownerPermissions, ["OWNER"]), firstEnvelope.id)).resolves.toMatchObject({ outcome: { status: "RECORDED" } });
    const recoveredExpense = await db("expenses").where({ clinic_id: clinicId, idempotency_key: recoveryId }).first();
    expect(recoveredExpense).toBeTruthy();
    expect(await db("expenses").where({ clinic_id: clinicId, idempotency_key: recoveryId }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "EXPENSE", idempotency_key: recoveryId }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("audit_logs").where({ clinic_id: clinicId, action: "EXPENSE_POSTED", entity_id: recoveredExpense.id }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    const revokedRecoveryId = randomUUID();
    const revokedEnvelope = await recovery.create(ctx(ownerId, ownerPermissions, ["OWNER"]), {
      recoveryId: revokedRecoveryId,
      resourceType: "BRANCH",
      resourceId: branchId,
      operationType: "CASH_MOVEMENT",
      command: { branchId, amount: "13.00", direction: "IN", reason: "Revoked recovery fixture", idempotencyKey: revokedRecoveryId },
    });
    await expect(recovery.execute(ctx(ownerId, [], ["OWNER"]), revokedEnvelope.id)).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    await expect(recovery.execute({ ...ctx(ownerId, ownerPermissions, ["OWNER"]), branches: [] }, revokedEnvelope.id)).rejects.toMatchObject({ statusCode: 403 });
    expect(await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: revokedRecoveryId }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
    const cashMovementInput = { branchId, amount: "1000.00", direction: "IN", reason: "Opening support", idempotencyKey: `cash-in-${patientId}` };
    const cashMovement = await journey.postCashMovement(ctx(ownerId, ownerPermissions), cashMovementInput);
    expect((await journey.postCashMovement(ctx(ownerId, ownerPermissions), { ...cashMovementInput, amount: "1000" })).id).toBe(cashMovement.id);
    await expect(journey.postCashMovement(ctx(ownerId, ownerPermissions), { ...cashMovementInput, amount: "1001.00" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSE", statusCode: 409 });
    await expect(journey.postCashMovement(ctx(ownerId, ownerPermissions), { ...cashMovementInput, direction: "OUT" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSE", statusCode: 409 });
    await expect(journey.postCashMovement(ctx(ownerId, ownerPermissions), { ...cashMovementInput, reason: "Changed intent" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSE", statusCode: 409 });
    expect(await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: cashMovementInput.idempotencyKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "CASH_MOVEMENT", idempotency_key: cashMovementInput.idempotencyKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    expect(await db("audit_logs").where({ clinic_id: clinicId, action: "CASH_MOVEMENT_POSTED", entity_id: cashMovement.id }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    const cashApi = express();
    cashApi.use(express.json());
    cashApi.use("/api", createJourneyRouter({ authenticateRequest: async () => ({ context: ctx(ownerId, ownerPermissions), sessionId: randomUUID() }) }, journey));
    cashApi.use(errorMiddleware);
    await request(cashApi).post("/api/finance/cash-movements").set("Authorization", "Bearer synthetic-cash-token").send({ ...cashMovementInput, amount: "1000" }).expect(201).expect((response) => expect(response.body.data.id).toBe(cashMovement.id));
    await request(cashApi).post("/api/finance/cash-movements").set("Authorization", "Bearer synthetic-cash-token").send({ ...cashMovementInput, amount: "1001.00" }).expect(409).expect((response) => expect(response.body.error.code).toBe("IDEMPOTENCY_KEY_REUSE"));
    const concurrentKey = `cash-concurrent-${patientId}`;
    const concurrentIdentical = await Promise.all([
      journey.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "25.00", direction: "IN", reason: "Concurrent deposit", idempotencyKey: concurrentKey }),
      journey.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "25", direction: "IN", reason: "Concurrent deposit", idempotencyKey: concurrentKey }),
    ]);
    expect(new Set(concurrentIdentical.map((row) => row.id)).size).toBe(1);
    expect(await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: concurrentKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
    const changedIntentKey = `cash-concurrent-changed-${patientId}`;
    const concurrentChanged = await Promise.allSettled([
      journey.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "30.00", direction: "IN", reason: "Concurrent changed intent", idempotencyKey: changedIntentKey }),
      journey.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "31.00", direction: "IN", reason: "Concurrent changed intent", idempotencyKey: changedIntentKey }),
    ]);
    expect(concurrentChanged.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(concurrentChanged.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((concurrentChanged.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSE", statusCode: 409 });
    const changedIntentWinner = (concurrentChanged.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<any>).value;
    const persistedChangedIntent = await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: changedIntentKey }).first();
    expect(persistedChangedIntent).toMatchObject({ id: changedIntentWinner.id, amount: changedIntentWinner.amount, direction: "IN" });
    const legacyKey = `cash-legacy-${patientId}`;
    await db("cash_movements").insert({ clinic_id: clinicId, branch_id: branchId, amount: "10.00", direction: "IN", reason: "Legacy partial command", reference_number: `CSH-LEGACY-${patientId.slice(0, 8)}`, idempotency_key: legacyKey, created_by: ownerId, occurred_at: now });
    await expect(journey.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "10.00", direction: "IN", reason: "Legacy partial command", idempotencyKey: legacyKey })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSE", statusCode: 409 });
    await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: legacyKey }).delete();
    const inconsistentKey = `cash-inconsistent-${patientId}`;
    const inconsistentInput = { branchId, amount: "15.00", direction: "IN", reason: "Canonical cash intent", idempotencyKey: inconsistentKey };
    const inconsistent = await journey.postCashMovement(ctx(ownerId, ownerPermissions), inconsistentInput);
    await db("cash_movements").where({ id: inconsistent.id }).update({ amount: "16.00" });
    await expect(journey.postCashMovement(ctx(ownerId, ownerPermissions), inconsistentInput)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSE", statusCode: 409 });
    await db("cash_movements").where({ id: inconsistent.id }).delete();
    await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "CASH_MOVEMENT", idempotency_key: inconsistentKey }).delete();
    const auditFailureKey = `cash-audit-failure-${patientId}`;
    await db.raw(`CREATE FUNCTION test_fail_cash_movement_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic cash audit failure'; END; $$`);
    await db.raw(`CREATE TRIGGER test_fail_cash_movement_audit BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.action = 'CASH_MOVEMENT_POSTED') EXECUTE FUNCTION test_fail_cash_movement_audit()`);
    try {
      await expect(journey.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "12.00", direction: "IN", reason: "Atomic audit failure", idempotencyKey: auditFailureKey })).rejects.toBeTruthy();
    } finally {
      await db.raw(`DROP TRIGGER test_fail_cash_movement_audit ON audit_logs`);
      await db.raw(`DROP FUNCTION test_fail_cash_movement_audit()`);
    }
    expect(await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: auditFailureKey }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
    expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "CASH_MOVEMENT", idempotency_key: auditFailureKey }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
    await journey.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "200.00", direction: "OUT", reason: "Owner withdrawal", idempotencyKey: `cash-out-${patientId}` });
    const supplierService = new SupplierService(new KnexSupplierRepository(db), () => new Date(now));
    const supplierContext = ctx(ownerId, [...ownerPermissions, "suppliers.manage", "suppliers.view", "supplier_invoices.create", "supplier_payments.create"], ["OWNER"]);
    const supplier = await supplierService.create(supplierContext, { name: `Synthetic cash supplier ${patientId}` }) as { id: string };
    journeySupplierIds.push(supplier.id);
    journeySupplierCommandKeys.push(
      `supplier-invoice-${patientId}`,
      `supplier-cash-${patientId}`,
      `supplier-bank-${patientId}`,
      `supplier-refund-${patientId}`,
    );
    const supplierInvoice = await supplierService.invoice(supplierContext, supplier.id, {
      branchId,
      invoiceNumber: `CASH-${patientId}`,
      invoiceDate: "2026-10-12",
      amount: "400.00",
      idempotencyKey: `supplier-invoice-${patientId}`,
    }) as { id: string };
    const cashSupplierPayment = await supplierService.payment(supplierContext, supplier.id, {
      branchId,
      amount: "500.00",
      method: "CASH",
      paymentDate: "2026-10-12",
      externalReference: `CASH-SUPPLIER-${patientId}`,
      idempotencyKey: `supplier-cash-${patientId}`,
      allocations: [{ invoiceId: supplierInvoice.id, amount: "400.00" }],
    }) as { id: string };
    await supplierService.payment(supplierContext, supplier.id, {
      branchId,
      amount: "100.00",
      method: "BANK_TRANSFER",
      paymentDate: "2026-10-12",
      externalReference: `BANK-SUPPLIER-${patientId}`,
      idempotencyKey: `supplier-bank-${patientId}`,
      allocations: [],
    });
    await supplierService.refundPayment(supplierContext, supplier.id, cashSupplierPayment.id, {
      amount: "20.00",
      method: "CASH",
      refundDate: "2026-10-12",
      idempotencyKey: `supplier-refund-${patientId}`,
    });
    const summary: any = await journey.dailySummary(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-12" });
    const expectedMovementIn = centsToMoney(moneyToCents("1000.00") + moneyToCents("25.00") + moneyToCents(persistedChangedIntent.amount));
    const expectedPhysicalCash = centsToMoney(
      moneyToCents("100.00")
      + moneyToCents("700.00")
      + moneyToCents(expectedMovementIn)
      - moneyToCents("310.00")
      - moneyToCents("200.00")
      - moneyToCents("500.00")
      + moneyToCents("20.00"),
    );
    expect(summary).toMatchObject({
      payments: "950.00",
      expenses: "321.00",
      openingCash: "100.00",
      paymentMethods: { CASH: "700.00" },
      cashPrepayments: "0.00",
      cashExpenses: "310.00",
      cashRefunds: "0.00",
      cashPaymentReversals: "0.00",
      cashMovementIn: expectedMovementIn,
      cashMovementOut: "200.00",
      supplierPayments: "600.00",
      cashSupplierPayments: "500.00",
      supplierRefunds: "20.00",
      cashSupplierRefunds: "20.00",
      expectedPhysicalCash,
    });
    await expect(journey.closeCashDay(ctx(ownerId, ownerPermissions), {
      branchId,
      date: "2026-10-12",
      actualCountedCash: centsToMoney(moneyToCents(expectedPhysicalCash) + 100n),
      note: "A note must not force a mismatched normal close",
    })).rejects.toMatchObject({ code: "CASH_DAY_VARIANCE", statusCode: 409 });
    await journey.closeCashDay(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-12", actualCountedCash: expectedPhysicalCash });
    await expect(journey.postExpense(ctx(ownerId, ownerPermissions), { branchId, categoryId: expenseCategoryId, amount: "1.00", method: "CASH", paidTo: "Fixture supplier", description: "Late", idempotencyKey: `late-${patientId}` })).rejects.toMatchObject({ code: "CASH_DAY_CLOSED" });
    await journey.reopenCashDay(ctx(ownerId,ownerPermissions,["OWNER"]),{branchId,date:"2026-10-12",reason:"Correction required"});
    await journey.postExpense(ctx(ownerId,ownerPermissions),{branchId,categoryId:expenseCategoryId,amount:"1.00",method:"CASH",paidTo:"Fixture supplier",description:"After audited reopen",idempotencyKey:`reopen-${patientId}`});
    const expectedAfterReopen = (await journey.dailySummary(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-12" })).expectedPhysicalCash;
    const supplierRaceKey = `supplier-close-race-${patientId}`;
    journeySupplierCommandKeys.push(supplierRaceKey);
    const [supplierCloseResult, supplierPaymentResult] = await Promise.allSettled([
      journey.closeCashDay(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-12", actualCountedCash: expectedAfterReopen }),
      supplierService.payment(supplierContext, supplier.id, {
        branchId,
        amount: "5.00",
        method: "CASH",
        paymentDate: "2026-10-12",
        externalReference: `CASH-RACE-${patientId}`,
        idempotencyKey: supplierRaceKey,
        allocations: [],
      }),
    ]);
    if (supplierCloseResult.status === "fulfilled") {
      expect(supplierPaymentResult.status).toBe("rejected");
      expect((supplierPaymentResult as PromiseRejectedResult).reason).toMatchObject({ code: "CASH_DAY_CLOSED" });
      expect(await db("supplier_payments").where({ idempotency_key: supplierRaceKey })).toHaveLength(0);
      expect(await db("finance_idempotency_commands").where({ idempotency_key: supplierRaceKey })).toHaveLength(0);
    } else {
      expect(supplierCloseResult.reason).toMatchObject({ code: "CASH_DAY_VARIANCE" });
      expect(supplierPaymentResult.status).toBe("fulfilled");
      expect(await db("supplier_payments").where({ idempotency_key: supplierRaceKey })).toHaveLength(1);
      const finalExpected = (await journey.dailySummary(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-12" })).expectedPhysicalCash;
      await journey.closeCashDay(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-12", actualCountedCash: finalExpected });
    }
  });

  it("allows Reception to open and close Daily Cash while only Owner can reopen", async () => {
    const nextDay = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => new Date("2026-10-13T10:00:00.000Z"));
    const nextDayFinance = new FinanceService(new KnexFinanceRepository(db), () => new Date("2026-10-13T10:00:00.000Z"));
    const reception = ctx(receptionUserId, ["cash_day.view", "cash_day.open", "cash_day.close", "payments.create"], ["RECEPTION"]);

    await expect(nextDayFinance.postPayment(ctx(ownerId, ownerPermissions), { branchId, patientId, visitId: visit.id, amount: "1.00", method: "CARD", idempotencyKey: `card-without-cash-day-${patientId}` })).resolves.toMatchObject({ method: "CARD", amount: "1.00" });
    await expect(nextDayFinance.postPayment(ctx(ownerId, ownerPermissions), { branchId, patientId, visitId: visit.id, amount: "1.00", method: "CASH", idempotencyKey: `cash-without-cash-day-${patientId}` })).rejects.toMatchObject({ code: "CASH_DAY_NOT_OPEN" });

    await nextDay.openCashDay(reception, { branchId, date: "2026-10-13", openingCash: "50.00" });
    const raceKey = `cash-close-race-${patientId}`;
    const [closeResult, movementResult] = await Promise.allSettled([
      nextDay.closeCashDay(reception, { branchId, date: "2026-10-13", actualCountedCash: "50.00" }),
      nextDay.postCashMovement(ctx(ownerId, ownerPermissions), { branchId, amount: "5.00", direction: "IN", reason: "Cash close race", idempotencyKey: raceKey }),
    ]);
    if (closeResult.status === "fulfilled") {
      expect(movementResult.status).toBe("rejected");
      expect((movementResult as PromiseRejectedResult).reason).toMatchObject({ code: "CASH_DAY_NOT_OPEN" });
      expect(await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: raceKey }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
      expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "CASH_MOVEMENT", idempotency_key: raceKey }).count({ count: "*" }).first()).toMatchObject({ count: "0" });
    } else {
      expect(closeResult.reason).toMatchObject({ code: "CASH_DAY_VARIANCE" });
      expect(movementResult.status).toBe("fulfilled");
      expect(await db("cash_movements").where({ clinic_id: clinicId, idempotency_key: raceKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
      expect(await db("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: "CASH_MOVEMENT", idempotency_key: raceKey }).count({ count: "*" }).first()).toMatchObject({ count: "1" });
      expect((await nextDay.dailySummary(ctx(ownerId, ownerPermissions), { branchId, date: "2026-10-13" })).expectedPhysicalCash).toBe("55.00");
      await nextDay.closeCashDay(reception, { branchId, date: "2026-10-13", actualCountedCash: "55.00" });
    }
    await expect(nextDayFinance.postPayment(ctx(ownerId, ownerPermissions), { branchId, patientId, visitId: visit.id, amount: "1.00", method: "CARD", idempotencyKey: `card-after-close-${patientId}` })).rejects.toMatchObject({ code: "CASH_DAY_CLOSED" });
    await expect(nextDay.reopenCashDay(reception, { branchId, date: "2026-10-13", reason: "Not allowed" })).rejects.toMatchObject({ statusCode: 403 });
    await expect(nextDay.reopenCashDay(ctx(ownerId, ownerPermissions, ["OWNER"]), { branchId, date: "2026-10-13" })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT" });
    await nextDay.reopenCashDay(ctx(ownerId, ownerPermissions, ["OWNER"]), { branchId, date: "2026-10-13", reason: "Audited fixture correction" });
  });

  it("keeps a queued cash expense on the single Cairo business date that was locked", async () => {
    const midnightBranchId = randomUUID();
    await db("branches").insert({
      id: midnightBranchId,
      clinic_id: clinicId,
      name: "Synthetic Midnight Expense Branch",
      code: `MID_EXP_${randomUUID().slice(0, 8)}`,
      is_active: true,
    });
    await db("cash_days").insert([
      { clinic_id: clinicId, branch_id: midnightBranchId, business_date: "2026-10-13", opening_cash: "200.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: new Date("2026-10-13T20:59:59.900Z") },
      { clinic_id: clinicId, branch_id: midnightBranchId, business_date: "2026-10-14", opening_cash: "200.00", status: "OPEN", version: 1, opened_by: ownerId, opened_at: new Date("2026-10-13T21:00:00.100Z") },
    ]);
    const instants = [
      new Date("2026-10-13T20:59:59.900Z"),
      new Date("2026-10-13T21:00:00.100Z"),
    ];
    const midnightJourney = new JourneyService(
      new KnexJourneyRepository(db),
      new ScheduleService(new KnexScheduleRepository(db)),
      () => instants.shift() ?? new Date("2026-10-13T21:00:00.100Z"),
    );
    const midnightContext = {
      ...ctx(ownerId, ownerPermissions, ["OWNER"]),
      branches: [{ id: midnightBranchId, name: "Synthetic Midnight Expense Branch" }],
    };

    const expense = await midnightJourney.postExpense(midnightContext, {
      branchId: midnightBranchId,
      categoryId: expenseCategoryId,
      amount: "100.00",
      method: "CASH",
      paidTo: "Synthetic midnight supplier",
      idempotencyKey: `midnight-expense-${randomUUID()}`,
    });

    expect(new Date(expense.occurred_at).toISOString()).toBe("2026-10-13T20:59:59.900Z");
    expect((await midnightJourney.dailySummary(midnightContext, { branchId: midnightBranchId, date: "2026-10-13" })).expectedPhysicalCash).toBe("100.00");
    expect((await midnightJourney.dailySummary(midnightContext, { branchId: midnightBranchId, date: "2026-10-14" })).expectedPhysicalCash).toBe("200.00");
  });

  it.each([
    ["COMPLETED", "COMPLETED", false],
    ["DISCONTINUED", "CANCELLED", false],
    ["COMPLETED", "COMPLETED", true],
    ["DISCONTINUED", "CANCELLED", true],
  ])("guards %s on the originating dental examination until that visit is finished", async (progress, lifecycle, legacy) => {
    const doctor = ctx(doctorUserId, [...doctorPermissions, "patients.view", "patient_documents.list", "patient_documents.download_clinical"], ["DOCTOR"]);
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), {
      fullName: `Synthetic ${legacy ? "legacy" : "explicit"} creation examination ${progress}`, phone: legacy ? (progress === "COMPLETED" ? "01077100883" : "01077100884") : (progress === "COMPLETED" ? "01077000883" : "01077000884"),
    })).patient;
    const exam = (starts: string, state: string) => ({
      clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId,
      planned_start_at: starts, planned_end_at: new Date(Date.parse(starts) + 30 * 60_000),
      planned_duration_minutes: 30, purpose: "DENTAL_EXAM", source: "RECEPTION", journey_state: state,
      idempotency_key: randomUUID(), created_by: ownerId,
    });
    const day = legacy ? (progress === "COMPLETED" ? "20" : "21") : (progress === "COMPLETED" ? "14" : "15");
    const conflictCode = legacy ? "ORTHODONTIC_CASE_LEGACY_VISIT_UNRESOLVED" : "ORTHODONTIC_CASE_OPEN_VISIT";
    const [source, otherContext] = await db("appointments").insert([
      exam(`2027-07-${day}T14:00:00Z`, "WAITING"),
      exam(`2027-06-${day}T14:00:00Z`, "COMPLETED"),
    ]).returning("*");
    await db("patient_medical_safety").insert({ clinic_id: clinicId, patient_id: patient.id, updated_by: doctorUserId, reviewed_by: doctorUserId, reviewed_at: now });
    const start = (id: string, version: number) => journey.startVisit(doctor, id, { expectedVersion: version, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    const started: any = await start(source.id, source.version);
    const draft: any = await journey.saveVisit(doctor, started.id, { expectedVersion: started.version, diagnosis: "Synthetic examination finding", outcome: "CONSULTATION_NO_PROCEDURE", needsFollowUp: false, serviceLines: [] });
    const created: any = await journey.createOrthodonticCase(doctor, source.id, { diagnosisSummary: "Synthetic case created during the examination" });
    // Only this synthetic fixture models a historical NULL; the separate real upgrade gate creates it with the actual Migration86 application.
    if (legacy) await db("orthodontic_cases").where({ id: created.id }).update({ source_visit_id: null });
    await expect(journey.createOrthodonticCase(doctor, otherContext.id, { diagnosisSummary: "Repeated creation through another appointment" })).resolves.toMatchObject({ id: created.id });
    const diagnostic: any = await journey.requestOrthodonticDiagnostic(doctor, source.id, { expectedCaseVersion: created.version, requestedStudy: "Synthetic study", clinicalReason: "Synthetic study reason" });
    const paper: any = await journey.recordOrthodonticPaperDiagnosticResult(doctor, source.id, diagnostic.id, { expectedCaseVersion: diagnostic.caseVersion, title: "Synthetic paper result" });
    const review: any = await journey.reviewOrthodonticDiagnostic(doctor, source.id, diagnostic.id, { expectedCaseVersion: paper.caseVersion, findings: "Synthetic reviewed finding" });
    const proposal: any = await journey.proposeOrthodonticTreatment(doctor, source.id, { expectedCaseVersion: review.caseVersion, proposedTreatment: "Synthetic clinical plan", expectedDurationMonths: 12, followUpIntervalDays: 28, followUpDurationMinutes: 15 });
    const active = await journey.transitionOrthodonticCase(doctor, source.id, { expectedCaseVersion: proposal.caseVersion, clinicalProgressStatus: "ACTIVE_TREATMENT", reason: "Synthetic clinical decision after review" });
    const [unrelated] = await db("appointments").insert(exam(`2027-08-${day}T14:00:00Z`, "WAITING")).returning("*");
    const closeInput = { expectedCaseVersion: active.version, clinicalProgressStatus: progress, reason: "Synthetic requested terminal decision" };
    const close = (actor: AuthContext = doctor, appointmentId: string = otherContext.id) => journey.transitionOrthodonticCase(actor, appointmentId, closeInput);
    const snapshot = () => Promise.all([
      db("orthodontic_cases").where({ id: created.id }).first(),
      db("appointments").where({ id: source.id }).first(),
      db("visits").where({ appointment_id: source.id }),
      db("orthodontic_diagnostic_requests").where({ id: diagnostic.id }),
      db("orthodontic_diagnostic_reviews").where({ request_id: diagnostic.id }),
      db("orthodontic_case_proposals").where({ case_id: created.id }),
      db("audit_logs").where({ entity_id: created.id, action: "ORTHODONTIC_CASE_PROGRESS_CHANGED" }),
    ]);
    const noAddedActivity = async () => {
      for (const table of ["charges", "payments", "clinical_executions", "orthodontic_agreement_obligations"]) {
        expect(await db(table).where({ clinic_id: clinicId, patient_id: patient.id }), table).toHaveLength(0);
      }
    };
    const before = await snapshot();
    expect(before[1]).toMatchObject({ journey_state: "WITH_DOCTOR" });
    expect(before[2]).toMatchObject([{ id: draft.id, status: "DRAFT", reviewed_case_id: null }]);
    try {
      for (const appointmentId of [source.id, otherContext.id]) {
        await expect(close(doctor, appointmentId)).rejects.toMatchObject({
          code: conflictCode, statusCode: 409, message: expect.stringContaining(legacy ? "غير محسوم" : "أنهِ الزيارة"),
          details: { blockingAppointmentId: source.id },
        });
      }
      expect(await snapshot()).toEqual(before);
      expect(before[0]).toMatchObject({ source_visit_id: legacy ? null : draft.id });
      await noAddedActivity();

      if (progress === "DISCONTINUED") {
        // Representative cashier-return state without creating financial fixtures.
        await db("appointments").where({ id: source.id }).update({ journey_state: "READY_TO_RETURN_TO_DOCTOR" });
        const [resumed, closure] = await Promise.allSettled([start(source.id, before[1].version), close()]);
        expect(resumed).toMatchObject({ status: "fulfilled", value: { id: draft.id, status: "DRAFT" } });
        expect(closure).toMatchObject({ status: "rejected", reason: { code: conflictCode, statusCode: 409 } });
      }
    } finally {
      const current = await db("appointments").where({ id: source.id }).first();
      await expect(journey.completeVisit(doctor, draft.id, { expectedVisitVersion: draft.version, expectedAppointmentVersion: current.version })).resolves.toMatchObject({ status: "COMPLETED" });
    }
    const unrelatedVisit: any = await start(unrelated.id, unrelated.version);
    // A duplicate creation from an unrelated open exam cannot move provenance.
    const replay = await journey.createOrthodonticCase(doctor, unrelated.id, { diagnosisSummary: "Repeated creation during an unrelated examination" });
    expect(replay).toMatchObject({ id: created.id });
    expect(await db("orthodontic_cases").where({ id: created.id }).first()).toMatchObject({ source_visit_id: legacy ? null : draft.id });

    const anotherDoctor = await db("doctor_profiles as profile").join("employees as employee", "employee.id", "profile.employee_id")
      .where("profile.clinic_id", clinicId).whereNot("profile.id", doctorId).whereNotNull("employee.user_id").select("employee.user_id").first();
    await expect(close(ctx(anotherDoctor.user_id, doctorPermissions, ["DOCTOR"]))).rejects.toMatchObject({ statusCode: 404 });
    const branchGrant = db("user_branches").where({ user_id: doctorUserId, branch_id: branchId });
    const assignment = await branchGrant.clone().first();
    await branchGrant.delete();
    try {
      await expect(close()).rejects.toMatchObject({ statusCode: 404 });
    } finally { await db("user_branches").insert(assignment); }
    const [otherBranch] = await db("branches").insert({ clinic_id: clinicId, code: `A2_${day}`, name: "Synthetic alternate case branch", is_active: true }).returning("id");
    const assignedDoctor = await db("doctor_profiles").where({ id: doctorId }).first("employee_id");
    await db("user_branches").insert({ clinic_id: clinicId, branch_id: otherBranch.id, user_id: doctorUserId });
    await db("employee_branches").insert({ clinic_id: clinicId, branch_id: otherBranch.id, employee_id: assignedDoctor.employee_id });
    const [outOfCaseBranch] = await db("appointments").insert({
      ...exam(`2027-09-${day}T14:00:00Z`, "COMPLETED"), branch_id: otherBranch.id,
    }).returning("id");
    await expect(close({ ...doctor, branches: [{ id: otherBranch.id, name: "Synthetic alternate case branch" }] }, outOfCaseBranch.id)).rejects.toMatchObject({ statusCode: 404, code: "ORTHODONTIC_CASE_NOT_FOUND" });
    const readClinical = await db("permissions").where({ code: "patients.view_clinical" }).first();
    await db("permissions").where({ id: readClinical.id }).update({ is_active: false });
    try {
      await expect(close()).rejects.toMatchObject({ statusCode: 404 });
    } finally { await db("permissions").where({ id: readClinical.id }).update({ is_active: readClinical.is_active }); }

    await expect(close()).resolves.toMatchObject({ id: created.id, status: lifecycle, clinicalProgressStatus: progress });
    expect(await db("visits").where({ id: unrelatedVisit.id }).first()).toMatchObject({ status: "DRAFT" });
    const unrelatedDraft: any = await journey.saveVisit(doctor, unrelatedVisit.id, { expectedVersion: unrelatedVisit.version, diagnosis: "Synthetic unrelated examination", outcome: "CONSULTATION_NO_PROCEDURE", needsFollowUp: false, serviceLines: [] });
    await journey.completeVisit(doctor, unrelatedVisit.id, { expectedVisitVersion: unrelatedDraft.version, expectedAppointmentVersion: unrelated.version + 1 });
    await noAddedActivity();
    expect(replay).not.toHaveProperty("source_visit_id");
  });

  it("preserves a finished dental examination as historical context when a case is first opened later", async () => {
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Synthetic historical exam", phone: "01077000885" })).patient;
    const [appointment] = await db("appointments").insert({
      clinic_id: clinicId, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId,
      planned_start_at: "2027-09-16T14:00Z", planned_end_at: "2027-09-16T14:15Z", planned_duration_minutes: 15,
      purpose: "DENTAL_EXAM", source: "RECEPTION", journey_state: "COMPLETED", idempotency_key: randomUUID(), created_by: ownerId,
    }).returning("*");
    const [completed] = await db("visits").insert({
      clinic_id: clinicId, appointment_id: appointment.id, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId,
      status: "COMPLETED", started_at: appointment.planned_start_at, ended_at: appointment.planned_end_at,
    }).returning("*");
    const doctor = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const created = await journey.createOrthodonticCase(doctor, appointment.id, { diagnosisSummary: "Synthetic case opened after completed exam" });
    expect(created).toMatchObject({ status: "ACTIVE" });
    expect(created).not.toHaveProperty("source_visit_id");
    expect(await db("orthodontic_cases").where({ id: created.id }).first()).toMatchObject({ source_visit_id: null });
    expect(await db("visits").where({ id: completed.id }).first()).toEqual(completed);
    expect(await db("appointments").where({ id: appointment.id }).first()).toEqual(appointment);
  });

  it("returns the open-Visit conflict without disclosing a blocker in an unauthorized branch", async () => {
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Synthetic restricted blocker", phone: "01077000886" })).patient;
    const [restricted] = await db("branches").insert({ clinic_id: clinicId, code: "A2_RESTRICTED", name: "Synthetic restricted branch", is_active: true }).returning("id");
    const appointmentRow = (branch: string, state: string, starts: string, ends: string) => ({
      clinic_id: clinicId, branch_id: branch, patient_id: patient.id, doctor_id: doctorId, planned_start_at: starts, planned_end_at: ends,
      planned_duration_minutes: 15, purpose: "DENTAL_EXAM", source: "RECEPTION", journey_state: state, idempotency_key: randomUUID(), created_by: ownerId,
    });
    const [contextAppointment, blockedAppointment] = await db("appointments").insert([
      appointmentRow(branchId, "COMPLETED", "2027-09-17T14:00Z", "2027-09-17T14:15Z"),
      appointmentRow(restricted.id, "WITH_DOCTOR", "2027-09-18T14:00Z", "2027-09-18T14:15Z"),
    ]).returning("*");
    const doctor = ctx(doctorUserId, [...doctorPermissions, "patients.view"], ["DOCTOR"]);
    const created = await journey.createOrthodonticCase(doctor, contextAppointment.id, { diagnosisSummary: "Synthetic active case" });
    const persistedCase = await db("orthodontic_cases").where({ id: created.id }).first();
    const assigned = await db("doctor_profiles").where({ id: doctorId }).first("employee_id");
    await db("employee_branches").insert({ clinic_id: clinicId, branch_id: restricted.id, employee_id: assigned.employee_id });
    const staleContext = { ...doctor, branches: [...doctor.branches, { id: restricted.id, name: "Synthetic restricted branch" }] };
    const [blockedVisit] = await db("visits").insert({
      clinic_id: clinicId, appointment_id: blockedAppointment.id, branch_id: restricted.id, patient_id: patient.id, doctor_id: doctorId,
      status: "DRAFT", started_at: blockedAppointment.planned_start_at,
      reviewed_case_id: created.id, reviewed_case_version: created.version, case_context_reviewed_at: now,
      case_context_reviewed_by: doctorUserId, case_context_visit_version: 1,
    }).returning("*");
    const discontinue = () => journey.transitionOrthodonticCase(staleContext, contextAppointment.id, {
      expectedCaseVersion: created.version, clinicalProgressStatus: "DISCONTINUED", reason: "Synthetic requested terminal decision",
    });
    await expect(discontinue()).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_OPEN_VISIT", statusCode: 409, details: undefined });
    await db("user_branches").insert({ clinic_id: clinicId, branch_id: restricted.id, user_id: doctorUserId });
    await expect(discontinue()).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_OPEN_VISIT", statusCode: 409, details: { blockingAppointmentId: blockedAppointment.id } });
    expect(await db("visits").where({ id: blockedVisit.id }).first()).toEqual(blockedVisit);
    expect(await db("orthodontic_cases").where({ id: created.id }).first()).toEqual(persistedCase);
  });

  it("denies creation replay through another assigned branch after origin access is revoked", async () => {
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: "Synthetic orthodontic creation replay", phone: "01077481954" })).patient;
    const [alternate] = await db("branches").insert({ clinic_id: clinicId, name: "Synthetic replay branch", code: "A2_REPLAY", is_active: true }).returning("id");
    const assigned = await db("doctor_profiles").where({ id: doctorId }).first("employee_id");
    await db("user_branches").insert({ clinic_id: clinicId, user_id: doctorUserId, branch_id: alternate.id });
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: assigned.employee_id, branch_id: alternate.id });
    const appointmentRow = (targetBranchId: string, date: string, state: string) => ({
      clinic_id: clinicId, branch_id: targetBranchId, patient_id: patient.id, doctor_id: doctorId,
      planned_start_at: `${date}T14:00:00Z`, planned_end_at: `${date}T14:15:00Z`, planned_duration_minutes: 15,
      purpose: "DENTAL_EXAM", source: "RECEPTION", journey_state: state, idempotency_key: randomUUID(), created_by: ownerId,
    });
    const [origin, other] = await db("appointments").insert([
      appointmentRow(branchId, "2033-09-19", "WITH_DOCTOR"),
      appointmentRow(alternate.id, "2033-09-20", "COMPLETED"),
    ]).returning("*");
    const [visit] = await db("visits").insert({ clinic_id: clinicId, appointment_id: origin.id, branch_id: branchId, patient_id: patient.id, doctor_id: doctorId, status: "DRAFT", started_at: origin.planned_start_at }).returning("id");
    const doctor = ctx(doctorUserId, doctorPermissions, ["DOCTOR"]);
    const replay = (appointmentId: string, actor = doctor) => journey.createOrthodonticCase(actor, appointmentId, { diagnosisSummary: "Synthetic repeated creation" });
    const created = await journey.createOrthodonticCase(doctor, origin.id, { diagnosisSummary: "Synthetic original creation" });
    const snapshot = () => Promise.all([
      db("orthodontic_cases").where({ clinic_id: clinicId, patient_id: patient.id }).orderBy("id"),
      db("audit_logs").where({ clinic_id: clinicId, entity_id: created.id }).orderBy("id"),
    ]);
    const before = await snapshot();
    expect(before[0]).toMatchObject([{ id: created.id, source_visit_id: visit.id }]);
    expect(before[1]).toMatchObject([{ action: "ORTHODONTIC_CASE_CREATED" }]);

    const originGrant = db("user_branches").where({ user_id: doctorUserId, branch_id: branchId });
    const assignment = await originGrant.clone().first();
    await originGrant.delete();
    try {
      const alternateOnly = { ...doctor, branches: [{ id: alternate.id, name: "Synthetic replay branch" }] };
      await expect(replay(other.id, alternateOnly)).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_NOT_FOUND", statusCode: 404, details: undefined });
      expect(await snapshot()).toEqual(before);
    } finally { await db("user_branches").insert(assignment); }

    const authorizedReplay = await replay(origin.id);
    expect(authorizedReplay).toEqual(created);
    expect(created).not.toHaveProperty("source_visit_id");
    expect(authorizedReplay).not.toHaveProperty("source_visit_id");
    expect(await snapshot()).toEqual(before);
  });

  it.each(["finish-first", "terminal-first"])("serializes a legacy Visit finish and terminal decision: %s", async (order) => {
    const doctorId = randomUUID(), doctorUserId = randomUUID(), employeeId = randomUUID();
    await db("users").insert({ id: doctorUserId, clinic_id: clinicId, username: `legacy.race.${doctorUserId}`, email: `legacy.${doctorUserId}@example.invalid`, display_name: "Synthetic isolated legacy Doctor", password_hash: "test-only", status: "ACTIVE" });
    await db("employees").insert({ id: employeeId, clinic_id: clinicId, user_id: doctorUserId, full_name: "Synthetic isolated legacy Doctor", employment_status: "ACTIVE" });
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: employeeId, branch_id: branchId });
    await db("user_branches").insert({ clinic_id: clinicId, user_id: doctorUserId, branch_id: branchId });
    await db("user_roles").insert({ clinic_id: clinicId, user_id: doctorUserId, role_id: (await db("roles").where({ clinic_id: clinicId, code: "DOCTOR" }).first()).id });
    await db("doctor_profiles").insert({ id: doctorId, clinic_id: clinicId, employee_id: employeeId, specialty: "SYNTHETIC_TEST_ONLY", status: "ACTIVE" });
    const doctor = ctx(doctorUserId, [...doctorPermissions, "patients.view"], ["DOCTOR"]);
    const patient = (await patientService.create(ctx(ownerId, ownerPermissions, ["OWNER"]), { fullName: `Synthetic legacy finish race ${order}`, phone: order === "finish-first" ? "01077200883" : "01077200884" })).patient;
    const day = order === "finish-first" ? "11" : "12";
    const [appointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, doctor_id: doctorId, patient_id: patient.id, purpose: "DENTAL_EXAM", source: "RECEPTION", planned_start_at: `2029-01-${day}T12:00Z`, planned_end_at: `2029-01-${day}T12:30Z`, planned_duration_minutes: 30, journey_state: "WAITING", created_by: ownerId, idempotency_key: randomUUID() }).returning("*");
    await db("patient_medical_safety").insert({ clinic_id: clinicId, patient_id: patient.id, updated_by: doctorUserId, reviewed_by: doctorUserId, reviewed_at: now });
    const visit: any = await journey.startVisit(doctor, appointment.id, { expectedVersion: appointment.version, healthHistoryChanged: false, medicalHistoryVersion: 1 });
    const draft: any = await journey.saveVisit(doctor, visit.id, { expectedVersion: visit.version, diagnosis: "Synthetic concurrent legacy assessment", outcome: "CONSULTATION_NO_PROCEDURE", needsFollowUp: false, serviceLines: [] });
    const caseRow: any = await journey.createOrthodonticCase(doctor, appointment.id, { diagnosisSummary: "Synthetic legacy race case" });
    // Historical fixture representation; true86->87 provenance is covered by the separate API/browser runner.
    await db("orthodontic_cases").where({ id: caseRow.id }).update({ source_visit_id: null });
    const version = (await db("appointments").where({ id: appointment.id }).first()).version;
    const finish = () => journey.completeVisit(doctor, visit.id, { expectedVisitVersion: draft.version, expectedAppointmentVersion: version });
    const close = () => journey.transitionOrthodonticCase(doctor, appointment.id, { expectedCaseVersion: caseRow.version, clinicalProgressStatus: "DISCONTINUED", reason: "Synthetic reviewed terminal decision" });
    const gate = await db.transaction();
    await gate("doctor_profiles").where({ id: doctorId }).forUpdate().first();
    const settle = (promise: Promise<unknown>) => promise.then(value => ({ status: "fulfilled", value }), reason => ({ status: "rejected", reason }));
    let first: ReturnType<typeof settle> | undefined, second: ReturnType<typeof settle> | undefined;
    try {
      first = settle(order === "finish-first" ? finish() : close());
      await expect.poll(async () => Number((await db.raw("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%live_doctor_mutation_authorization%' AND pid<>pg_backend_pid()")).rows[0].n)).toBeGreaterThanOrEqual(1);
      second = settle(order === "finish-first" ? close() : finish());
      await expect.poll(async () => Number((await db.raw("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%live_doctor_mutation_authorization%' AND pid<>pg_backend_pid()")).rows[0].n)).toBeGreaterThanOrEqual(2);
    } finally { await gate.rollback(); }
    const outcomes = await Promise.all([first!, second!]);
    expect(outcomes[order === "finish-first" ? 0 : 1]).toMatchObject({ status: "fulfilled", value: { status: "COMPLETED" } });
    if (order === "terminal-first") {
      expect(outcomes[0]).toMatchObject({ status: "rejected", reason: { code: "ORTHODONTIC_CASE_LEGACY_VISIT_UNRESOLVED", statusCode: 409 } });
      await expect(close()).resolves.toMatchObject({ status: "CANCELLED" });
    } else expect(outcomes[1]).toMatchObject({ status: "fulfilled", value: { status: "CANCELLED" } });
    expect(await db("visits").where({ id: visit.id }).first()).toMatchObject({ status: "COMPLETED", diagnosis: "Synthetic concurrent legacy assessment" });
    expect(await db("orthodontic_cases").where({ id: caseRow.id }).first()).toMatchObject({ status: "CANCELLED", source_visit_id: null, version: caseRow.version + 1 });
    expect(await db("audit_logs").where({ entity_id: caseRow.id, action: "ORTHODONTIC_CASE_PROGRESS_CHANGED" })).toHaveLength(1);
    for (const table of ["charges", "payments", "clinical_executions", "orthodontic_agreement_obligations"]) expect(await db(table).where({ patient_id: patient.id }), table).toHaveLength(0);
  });

  let legacyFixtureIndex = 0;
  it.each([
    ["legacy pre-existing dental appointment", "DENTAL_EXAM", "2026-10-01", false, false, true],
    ["legacy pre-existing orthodontic examination", "ORTHODONTIC_EXAM", "2026-10-01", false, false, true],
    ["legacy later-created unrelated dental appointment", "DENTAL_EXAM", "2026-10-03", false, false, false],
    ["legacy unrelated general follow-up", "GENERAL_FOLLOW_UP", "2026-10-01", false, false, false],
    ["legacy explicit plan source despite later appointment", "DENTAL_EXAM", "2026-10-03", true, false, true],
    ["new explicit source preserves its guard", "DENTAL_EXAM", "2026-10-03", false, true, true],
    ["legacy unrelated Doctor examination", "DENTAL_EXAM", "2026-10-01", false, false, false],
    ["legacy unrelated branch examination", "DENTAL_EXAM", "2026-10-01", false, false, false],
    ["legacy closed examination", "DENTAL_EXAM", "2026-10-01", false, false, false],
    ["precision older by744us", "DENTAL_EXAM", "2026-11-18T10:05:57.183210Z", false, false, true, "2026-11-18T10:05:57.183954Z", 744],
    ["precision older by500us", "DENTAL_EXAM", "2026-11-18T10:05:57.183454Z", false, false, true, "2026-11-18T10:05:57.183954Z", 500],
    ["precision exactly equal", "DENTAL_EXAM", "2026-11-18T10:05:57.183954Z", false, false, true, "2026-11-18T10:05:57.183954Z", 0],
    ["precision newer by500us", "DENTAL_EXAM", "2026-11-18T10:05:57.183954Z", false, false, false, "2026-11-18T10:05:57.183454Z", -500],
    ["precision clearly newer", "DENTAL_EXAM", "2026-11-18T10:05:57.184954Z", false, false, false, "2026-11-18T10:05:57.183954Z", -1000],
    ["precision clearly older", "DENTAL_EXAM", "2026-11-18T10:05:57.182954Z", false, false, true, "2026-11-18T10:05:57.183954Z", 1000],
  ] as const)("resolves %s without fabricating historical provenance", async (label, purpose, appointmentDate, planSource, explicitSource, blocked, caseDate: string = "2026-10-02", expectedMicroseconds?: number) => {
    const fixtureDay = ++legacyFixtureIndex;
    const doctor = ctx(doctorUserId, [...doctorPermissions, "patients.view"], ["DOCTOR"]);
    const [patient] = await db("patients").insert({ clinic_id: clinicId, full_name: `Synthetic ${label}`, phone: "01077123456", normalized_phone: "201077123456", created_by: ownerId, status: "ACTIVE" }).returning("*");
    const visitDoctorId = label.includes("unrelated Doctor") ? (await db("doctor_profiles").where({ clinic_id: clinicId }).whereNot("id", doctorId).first()).id : doctorId;
    const visitBranchId = label.includes("unrelated branch") ? (await db("branches").insert({ clinic_id: clinicId, code: `LEGACY_${randomUUID().slice(0, 8)}`, name: "Synthetic unrelated branch", is_active: true }).returning("id"))[0].id : branchId;
    const [appointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: visitBranchId, doctor_id: visitDoctorId, patient_id: patient.id, purpose, source: "RECEPTION", planned_start_at: new Date(Date.UTC(2028, 1, fixtureDay, 12)), planned_end_at: new Date(Date.UTC(2028, 1, fixtureDay, 12, 30)), planned_duration_minutes: 30, journey_state: "COMPLETED", created_by: ownerId, idempotency_key: randomUUID(), created_at: appointmentDate }).returning("*");
    // The historical appointment is non-current; the unrelated authorized context below is used for the transition.
    const [contextAppointment] = await db("appointments").insert({ clinic_id: clinicId, branch_id: branchId, doctor_id: doctorId, patient_id: patient.id, purpose: "DENTAL_EXAM", source: "RECEPTION", planned_start_at: new Date(Date.UTC(2028, 1, fixtureDay + 15, 12)), planned_end_at: new Date(Date.UTC(2028, 1, fixtureDay + 15, 12, 30)), planned_duration_minutes: 30, journey_state: "COMPLETED", created_by: ownerId, idempotency_key: randomUUID() }).returning("*");
    const [visit] = await db("visits").insert({ clinic_id: clinicId, branch_id: visitBranchId, doctor_id: visitDoctorId, patient_id: patient.id, appointment_id: appointment.id, status: label.includes("closed") ? "COMPLETED" : "DRAFT", ended_at: label.includes("closed") ? new Date(Date.UTC(2028, 1, fixtureDay, 12, 30)) : null, started_at: new Date(Date.UTC(2028, 1, fixtureDay, 12)), created_at: "2026-10-04", diagnosis: "Synthetic retained diagnosis" }).returning("*");
    let planId: string | null = null;
    if (planSource) planId = (await db("treatment_plans").insert({ clinic_id: clinicId, patient_id: patient.id, doctor_id: doctorId, source_visit_id: visit.id, created_by: doctorUserId }).returning("id"))[0].id;
    const [caseRow] = await db("orthodontic_cases").insert({ clinic_id: clinicId, patient_id: patient.id, origin_branch_id: branchId, responsible_doctor_id: doctorId, treatment_plan_id: planId, source_visit_id: explicitSource ? visit.id : null, diagnosis_summary: "Synthetic legacy diagnosis", clinical_progress_status: "ACTIVE_TREATMENT", status: "ACTIVE", created_by: doctorUserId, created_at: caseDate }).returning("*");
    const before = () => Promise.all([
      db("orthodontic_cases").where({ id: caseRow.id }).first(), db("visits").where({ id: visit.id }).first(), db("appointments").where({ id: appointment.id }).first(),
      db("audit_logs").where({ entity_id: caseRow.id }), db("charges").where({ patient_id: patient.id }), db("payments").where({ patient_id: patient.id }), db("clinical_executions").where({ patient_id: patient.id }),
    ]);
    // Exact PostgreSQL fixture values never round-trip through JS Date on insertion.
    // A JS-bound comparison loses the older/equal submillisecond candidates.
    if (expectedMicroseconds !== undefined) {
      const precision = (await db.raw(`SELECT a.created_at::text AS appointment_time, c.created_at::text AS case_time,
        extract(epoch FROM (c.created_at - a.created_at)) * 1000000 AS microseconds,
        a.created_at <= c.created_at AS eligible
        FROM appointments a JOIN orthodontic_cases c ON c.clinic_id=a.clinic_id AND c.patient_id=a.patient_id
        WHERE a.id=? AND c.id=?`, [appointment.id, caseRow.id])).rows[0];
      expect(Number(precision.microseconds)).toBe(expectedMicroseconds);
      expect(precision.eligible).toBe(blocked);
      console.log(JSON.stringify({ boundary: label, ...precision }));
    }
    const immutable = await before();
    const transition = (progress: string) => journey.transitionOrthodonticCase(doctor, contextAppointment.id, { expectedCaseVersion: caseRow.version, clinicalProgressStatus: progress, reason: "Synthetic terminal decision" });
    if (blocked) {
      for (const progress of ["COMPLETED", "DISCONTINUED"]) {
        await expect(transition(progress)).rejects.toMatchObject({ statusCode: 409, code: planSource || explicitSource ? "ORTHODONTIC_CASE_OPEN_VISIT" : "ORTHODONTIC_CASE_LEGACY_VISIT_UNRESOLVED" });
        expect(await before()).toEqual(immutable);
      }
    } else {
      await expect(transition("COMPLETED")).resolves.toMatchObject({ status: "COMPLETED" });
    }
    expect((await db("orthodontic_cases").where({ id: caseRow.id }).first()).source_visit_id).toBe(explicitSource ? visit.id : null);
  });

});
