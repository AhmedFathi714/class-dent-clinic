import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../database/knex";
import { doctorCanAccessCurrentPatient } from "./doctor-patient-access";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as {
  assertSafeTestDatabase: () => string;
};
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Doctor patient relationship authorization", () => {
  let clinicId = "";
  let branchId = "";
  let hiddenBranchId = "";
  let ownerId = "";
  let doctorUserId = "";
  let employeeId = "";
  let doctorId = "";
  let sequence = 0;

  const createPatient = async (label: string) => {
    sequence += 1;
    const [patient] = await db("patients").insert({
      clinic_id: clinicId,
      file_number: `AUTH-${randomUUID().slice(0, 8)}`,
      full_name: `Synthetic ${label}`,
      phone: `01099${String(sequence).padStart(6, "0")}`,
      normalized_phone: `201099${String(sequence).padStart(6, "0")}`,
      status: "ACTIVE",
      created_by: ownerId,
      updated_by: ownerId,
    }).returning("*");
    return patient;
  };

  const createAppointment = async (
    patientId: string,
    overrides: Record<string, unknown> = {},
  ) => {
    sequence += 1;
    const start = new Date(`2099-01-${String(sequence).padStart(2, "0")}T10:00:00.000Z`);
    const [appointment] = await db("appointments").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: patientId,
      doctor_id: doctorId,
      planned_start_at: start,
      planned_end_at: new Date(start.getTime() + 30 * 60_000),
      planned_duration_minutes: 30,
      purpose: "GENERAL_FOLLOW_UP",
      source: "RECEPTION",
      journey_state: "NOT_STARTED",
      created_by: ownerId,
      idempotency_key: randomUUID(),
      ...overrides,
    }).returning("*");
    return appointment;
  };

  const canAccess = (patientId: string, branches = [branchId]) =>
    doctorCanAccessCurrentPatient(db, clinicId, doctorUserId, patientId, branches);

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    clinicId = clinic.id;
    branchId = (await db("branches").where({ clinic_id: clinicId, code: "MAIN" }).first()).id;
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    hiddenBranchId = randomUUID();
    await db("branches").insert({
      id: hiddenBranchId,
      clinic_id: clinicId,
      code: `AUTH-${hiddenBranchId.slice(0, 6)}`,
      name: "Synthetic unauthorized branch",
    });
    doctorUserId = randomUUID();
    await db("users").insert({
      id: doctorUserId,
      clinic_id: clinicId,
      username: `privacy.doctor.${doctorUserId.slice(0, 8)}`,
      display_name: "Synthetic Privacy Doctor",
      email: `privacy.${doctorUserId.slice(0, 8)}@example.invalid`,
      password_hash: "synthetic-not-a-login",
      status: "ACTIVE",
    });
    [employeeId] = await db("employees").insert({
      clinic_id: clinicId,
      user_id: doctorUserId,
      full_name: "Synthetic Privacy Doctor",
      employment_status: "ACTIVE",
      created_by: ownerId,
      updated_by: ownerId,
    }).returning("id").then((rows) => rows.map((row) => row.id));
    [doctorId] = await db("doctor_profiles").insert({
      clinic_id: clinicId,
      employee_id: employeeId,
      specialty: "Synthetic",
      status: "ACTIVE",
    }).returning("id").then((rows) => rows.map((row) => row.id));
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("denies cancelled, no-show, expired, unrelated and unauthorized-branch appointments", async () => {
    const cancelled = await createPatient("cancelled appointment");
    await createAppointment(cancelled.id, {
      planned_start_at: "2025-01-01T10:00:00.000Z",
      planned_end_at: "2025-01-01T10:30:00.000Z",
      outcome: "CANCELLED",
      cancelled_by: ownerId,
      cancelled_at: "2025-01-01T09:00:00.000Z",
      cancellation_reason: "Synthetic cancellation",
    });
    expect(await canAccess(cancelled.id)).toBe(false);

    const noShow = await createPatient("no-show appointment");
    await createAppointment(noShow.id, {
      planned_start_at: "2025-01-02T10:00:00.000Z",
      planned_end_at: "2025-01-02T10:30:00.000Z",
      outcome: "NO_SHOW",
      no_show_by: ownerId,
      no_show_at: "2025-01-02T10:30:00.000Z",
    });
    expect(await canAccess(noShow.id)).toBe(false);

    const expired = await createPatient("expired appointment");
    await createAppointment(expired.id, {
      planned_start_at: "2025-01-03T10:00:00.000Z",
      planned_end_at: "2025-01-03T10:30:00.000Z",
    });
    expect(await canAccess(expired.id)).toBe(false);

    const unrelated = await createPatient("unrelated doctor");
    expect(await canAccess(unrelated.id)).toBe(false);

    const hidden = await createPatient("unauthorized branch");
    await createAppointment(hidden.id, { branch_id: hiddenBranchId });
    expect(await canAccess(hidden.id)).toBe(false);
  });

  it("allows a current appointment, active Visit, active Plan or active Orthodontic Case", async () => {
    const upcoming = await createPatient("upcoming appointment");
    await createAppointment(upcoming.id);
    expect(await canAccess(upcoming.id)).toBe(true);

    const activeVisit = await createPatient("active visit");
    const activeAppointment = await createAppointment(activeVisit.id, {
      journey_state: "WITH_DOCTOR",
    });
    await db("visits").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: activeVisit.id,
      appointment_id: activeAppointment.id,
      doctor_id: doctorId,
      status: "DRAFT",
      started_at: new Date(),
    });
    expect(await canAccess(activeVisit.id)).toBe(true);

    const activePlan = await createPatient("active plan");
    const completedAppointment = await createAppointment(activePlan.id, {
      journey_state: "COMPLETED",
      planned_start_at: "2025-01-04T10:00:00.000Z",
      planned_end_at: "2025-01-04T10:30:00.000Z",
    });
    const [completedVisit] = await db("visits").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: activePlan.id,
      appointment_id: completedAppointment.id,
      doctor_id: doctorId,
      status: "COMPLETED",
      started_at: "2025-01-04T10:00:00.000Z",
      ended_at: "2025-01-04T10:20:00.000Z",
    }).returning("*");
    await db("treatment_plans").insert({
      clinic_id: clinicId,
      patient_id: activePlan.id,
      doctor_id: doctorId,
      source_visit_id: completedVisit.id,
      status: "IN_PROGRESS",
      created_by: doctorUserId,
    });
    expect(await canAccess(activePlan.id)).toBe(true);

    const activeCase = await createPatient("active orthodontic case");
    await db("orthodontic_cases").insert({
      clinic_id: clinicId,
      patient_id: activeCase.id,
      origin_branch_id: branchId,
      responsible_doctor_id: doctorId,
      diagnosis_summary: "Synthetic active case",
      status: "ACTIVE",
      created_by: doctorUserId,
    });
    expect(await canAccess(activeCase.id)).toBe(true);
  });

  it("does not turn a completed Visit into lifetime Patient 360 access and denies inactive Doctors", async () => {
    const completedOnly = await createPatient("completed visit only");
    const completedAppointment = await createAppointment(completedOnly.id, {
      journey_state: "COMPLETED",
      planned_start_at: "2025-01-05T10:00:00.000Z",
      planned_end_at: "2025-01-05T10:30:00.000Z",
    });
    await db("visits").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      patient_id: completedOnly.id,
      appointment_id: completedAppointment.id,
      doctor_id: doctorId,
      status: "COMPLETED",
      started_at: "2025-01-05T10:00:00.000Z",
      ended_at: "2025-01-05T10:20:00.000Z",
    });
    expect(await canAccess(completedOnly.id)).toBe(false);

    const upcoming = await createPatient("inactive doctor");
    await createAppointment(upcoming.id);
    await db("doctor_profiles").where({ id: doctorId }).update({ status: "INACTIVE" });
    expect(await canAccess(upcoming.id)).toBe(false);
    await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
    await db("users").where({ id: doctorUserId }).update({ status: "DISABLED" });
    expect(await canAccess(upcoming.id)).toBe(false);
    await db("users").where({ id: doctorUserId }).update({ status: "ACTIVE" });
    await db("employees").where({ id: employeeId }).update({ employment_status: "INACTIVE" });
    expect(await canAccess(upcoming.id)).toBe(false);
  });
});
