import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import type { AuthContext } from "../auth/auth.types";
import { KnexAuthRepository } from "../auth/infrastructure/knex-auth.repository";
import { ScheduleService } from "../schedules/application/schedule.service";
import { KnexScheduleRepository } from "../schedules/infrastructure/knex-schedule.repository";
import { JourneyService } from "./application/journey.service";
import { KnexJourneyRepository } from "./infrastructure/knex-journey.repository";
import { createJourneyRouter } from "./journey.routes";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as {
  assertSafeTestDatabase: () => string;
};
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Doctor clinical mutation live authorization", () => {
  let clinicId = "";
  let branchAId = "";
  const branchBId = randomUUID();
  const doctorUserId = randomUUID();
  const employeeId = randomUUID();
  const doctorId = randomUUID();
  const patientId = randomUUID();
  let ownerId = "";
  let staleDoctorContext: AuthContext;
  let api: express.Express;
  let freshApi: express.Express;
  let visitSequence = 0;
  let doctorRoleId = "";
  let doctorPermissionRows: Array<{ id: string; code: string }> = [];

  const doctorPermissions = [
    "visits.view",
    "visits.start",
    "visits.edit",
    "visits.complete",
    "patients.view_clinical",
    "treatment_plans.view",
    "treatment_plans.manage",
    "treatment_plan.manage",
  ];

  const createDraftVisit = async (branchId: string) => {
    const day = 10 + visitSequence++;
    const appointmentId = randomUUID();
    const [appointment] = await db("appointments")
      .insert({
        id: appointmentId,
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        doctor_id: doctorId,
        planned_start_at: `2026-11-${String(day).padStart(2, "0")}T14:00:00.000Z`,
        planned_end_at: `2026-11-${String(day).padStart(2, "0")}T14:30:00.000Z`,
        planned_duration_minutes: 30,
        source: "RECEPTION",
        purpose: "GENERAL_FOLLOW_UP",
        journey_state: "WITH_DOCTOR",
        idempotency_key: randomUUID(),
        created_by: ownerId,
      })
      .returning("*");
    const [visit] = await db("visits")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        doctor_id: doctorId,
        appointment_id: appointment.id,
        status: "DRAFT",
        started_at: "2026-11-10T14:00:00.000Z",
      })
      .returning("*");
    return { appointment, visit };
  };

  const createWaitingAppointment = async (branchId: string, purpose = "GENERAL_FOLLOW_UP") => {
    const day = 10 + visitSequence++;
    const [appointment] = await db("appointments")
      .insert({
        id: randomUUID(),
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        doctor_id: doctorId,
        planned_start_at: `2026-12-${String(day - 9).padStart(2, "0")}T14:00:00.000Z`,
        planned_end_at: `2026-12-${String(day - 9).padStart(2, "0")}T14:30:00.000Z`,
        planned_duration_minutes: 30,
        source: "RECEPTION",
        purpose,
        journey_state: "WAITING",
        idempotency_key: randomUUID(),
        created_by: ownerId,
      })
      .returning("*");
    return appointment;
  };

  const revokeBranchB = async () => {
    await db("user_branches").where({ user_id: doctorUserId, branch_id: branchBId }).delete();
  };

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    clinicId = clinic.id;
    branchAId = (await db("branches").where({ clinic_id: clinicId, code: "MAIN" }).first()).id;
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    const doctorRole = await db("roles").where({ clinic_id: clinicId, code: "DOCTOR" }).first();
    doctorRoleId = doctorRole.id;
    doctorPermissionRows = await db("permissions").select("id", "code").whereIn("code", doctorPermissions);

    await db("branches").insert({
      id: branchBId,
      clinic_id: clinicId,
      code: `SEC-${branchBId.slice(0, 8)}`,
      name: "Synthetic Security Branch B",
      is_active: true,
    });
    await db("users").insert({
      id: doctorUserId,
      clinic_id: clinicId,
      username: `security.doctor.${doctorUserId.slice(0, 8)}`,
      email: `security.doctor.${doctorUserId.slice(0, 8)}@example.invalid`,
      display_name: "Synthetic Security Doctor",
      password_hash: "synthetic-not-a-login",
      status: "ACTIVE",
    });
    await db("user_roles").insert({ clinic_id: clinicId, user_id: doctorUserId, role_id: doctorRole.id });
    await db("user_branches").insert([
      { clinic_id: clinicId, user_id: doctorUserId, branch_id: branchAId },
      { clinic_id: clinicId, user_id: doctorUserId, branch_id: branchBId },
    ]);
    await db("employees").insert({
      id: employeeId,
      clinic_id: clinicId,
      user_id: doctorUserId,
      full_name: "Synthetic Security Doctor",
      employment_status: "ACTIVE",
      created_by: ownerId,
      updated_by: ownerId,
    });
    await db("employee_branches").insert([
      { clinic_id: clinicId, employee_id: employeeId, branch_id: branchAId },
      { clinic_id: clinicId, employee_id: employeeId, branch_id: branchBId },
    ]);
    await db("doctor_profiles").insert({
      id: doctorId,
      clinic_id: clinicId,
      employee_id: employeeId,
      specialty: "Synthetic",
      status: "ACTIVE",
    });
    await db("patients").insert({
      id: patientId,
      clinic_id: clinicId,
      file_number: `SEC-${patientId.slice(0, 8)}`,
      full_name: "Synthetic Security Patient",
      phone: "01000000777",
      normalized_phone: "201000000777",
      status: "ACTIVE",
      created_by: ownerId,
    });

    staleDoctorContext = {
      user: { mustChangePassword: false, temporaryPasswordExpiresAt: null,
        id: doctorUserId,
        username: "security.doctor",
        email: "security.doctor@example.invalid",
        name: "Synthetic Security Doctor",
        initials: "S",
        status: "ACTIVE",
      },
      clinic: { id: clinicId, name: clinic.name },
      branches: [
        { id: branchAId, name: "Main" },
        { id: branchBId, name: "Synthetic Security Branch B" },
      ],
      roles: ["DOCTOR"],
      permissions: doctorPermissions,
    };

    const journey = new JourneyService(
      new KnexJourneyRepository(db),
      new ScheduleService(new KnexScheduleRepository(db)),
      () => new Date("2026-11-10T14:05:00.000Z"),
    );
    api = express();
    api.use(express.json());
    api.use(
      "/api",
      createJourneyRouter(
        {
          authenticateRequest: async () => ({
            context: staleDoctorContext,
            sessionId: randomUUID(),
          }),
        },
        journey,
      ),
    );
    api.use(errorMiddleware);

    freshApi = express();
    freshApi.use(express.json());
    freshApi.use(
      "/api",
      createJourneyRouter(
        {
          authenticateRequest: async () => {
            const current = await new KnexAuthRepository().getAuthContext(doctorUserId);
            if (!current) throw new Error("Synthetic Doctor context disappeared");
            return { context: current, sessionId: randomUUID() };
          },
        },
        journey,
      ),
    );
    freshApi.use(errorMiddleware);
  });

  afterAll(async () => {
    await db.destroy();
  });

  const restoreDoctorAuthorization = async () => {
    staleDoctorContext = {
      ...staleDoctorContext,
      roles: ["DOCTOR"],
      permissions: doctorPermissions,
    };
    await db("users").where({ id: doctorUserId }).update({ status: "ACTIVE" });
    await db("employees").where({ id: employeeId }).update({ employment_status: "ACTIVE" });
    await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
    await db("branches").where({ id: branchBId }).update({ is_active: true });
    await db("roles").where({ id: doctorRoleId }).update({ is_active: true });
    await db("permissions").whereIn("id", doctorPermissionRows.map((row) => row.id)).update({ is_active: true });
    await db("user_roles")
      .insert({ clinic_id: clinicId, user_id: doctorUserId, role_id: doctorRoleId })
      .onConflict(["user_id", "role_id"])
      .ignore();
    await db("role_permissions")
      .insert(doctorPermissionRows.map((permission) => ({
        clinic_id: clinicId,
        role_id: doctorRoleId,
        permission_id: permission.id,
      })))
      .onConflict(["role_id", "permission_id"])
      .ignore();
    await db("user_branches")
      .insert([
        { clinic_id: clinicId, user_id: doctorUserId, branch_id: branchAId },
        { clinic_id: clinicId, user_id: doctorUserId, branch_id: branchBId },
      ])
      .onConflict(["user_id", "branch_id"])
      .ignore();
    await db("employee_branches")
      .insert([
        { clinic_id: clinicId, employee_id: employeeId, branch_id: branchAId },
        { clinic_id: clinicId, employee_id: employeeId, branch_id: branchBId },
      ])
      .onConflict(["employee_id", "branch_id"])
      .ignore();
  };

  beforeEach(restoreDoctorAuthorization);
  afterEach(restoreDoctorAuthorization);

  it("denies a known Branch B Visit mutation after live branch revocation without writes", async () => {
    const authorized = await createDraftVisit(branchBId);
    await request(api)
      .put(`/api/visits/${authorized.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({
        expectedVersion: authorized.visit.version,
        diagnosis: "Authorized synthetic update",
        outcome: "CONSULTATION_NO_PROCEDURE",
        serviceLines: [],
      })
      .expect(200);

    const denied = await createDraftVisit(branchBId);
    await revokeBranchB();

    const before = {
      visit: await db("visits").where({ id: denied.visit.id }).first(),
      plans: Number((await db("treatment_plans").where({ patient_id: patientId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      planItems: Number((await db("treatment_plan_items").where({ clinic_id: clinicId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      revisions: Number((await db("treatment_plan_revisions").where({ clinic_id: clinicId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      audits: Number((await db("audit_logs").where({ clinic_id: clinicId, actor_user_id: doctorUserId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      charges: Number((await db("charges").where({ patient_id: patientId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      billingUnits: Number((await db("treatment_billing_units").where({ patient_id: patientId }).count<{ count: string }>("* as count").first())?.count ?? 0),
    };

    const deniedResponse = await request(freshApi)
      .put(`/api/visits/${denied.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({
        expectedVersion: denied.visit.version,
        diagnosis: "Must not persist",
        outcome: "CONSULTATION_NO_PROCEDURE",
        serviceLines: [],
        treatmentPlan: {
          expectedVersion: null,
          notes: "Must not create a plan",
          items: [{ description: "Must not create a plan item" }],
        },
      })
      .expect(404);
    await request(api)
      .put(`/api/visits/${denied.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({ expectedVersion: denied.visit.version, diagnosis: "Stale context must also fail", serviceLines: [] })
      .expect(404);
    const missingResponse = await request(api)
      .put(`/api/visits/${randomUUID()}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({ expectedVersion: 1, serviceLines: [] })
      .expect(404);

    expect(deniedResponse.body.error.code).toBe("VISIT_NOT_FOUND");
    expect(missingResponse.body.error.code).toBe(deniedResponse.body.error.code);
    expect(await db("visits").where({ id: denied.visit.id }).first()).toMatchObject(before.visit);
    expect(Number((await db("treatment_plans").where({ patient_id: patientId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.plans);
    expect(Number((await db("treatment_plan_items").where({ clinic_id: clinicId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.planItems);
    expect(Number((await db("treatment_plan_revisions").where({ clinic_id: clinicId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.revisions);
    expect(Number((await db("audit_logs").where({ clinic_id: clinicId, actor_user_id: doctorUserId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.audits);
    expect(Number((await db("charges").where({ patient_id: patientId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.charges);
    expect(Number((await db("treatment_billing_units").where({ patient_id: patientId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.billingUnits);
  });

  it("keeps Branch A usable while Branch B is revoked and ignores forged branch intent", async () => {
    const branchAVisit = await createDraftVisit(branchAId);
    const branchBVisit = await createDraftVisit(branchBId);
    await revokeBranchB();

    await request(api)
      .put(`/api/visits/${branchAVisit.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({
        expectedVersion: branchAVisit.visit.version,
        diagnosis: "Authorized Branch A update",
        outcome: "CONSULTATION_NO_PROCEDURE",
        serviceLines: [],
      })
      .expect(200);

    const response = await request(api)
      .put(`/api/visits/${branchBVisit.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({
        expectedVersion: branchBVisit.visit.version,
        branchId: branchAId,
        diagnosis: "Forged Branch A intent",
        outcome: "CONSULTATION_NO_PROCEDURE",
        serviceLines: [],
      })
      .expect(404);
    expect(response.body.error.code).toBe("VISIT_NOT_FOUND");
    expect(await db("visits").where({ id: branchBVisit.visit.id }).first()).toMatchObject({
      version: branchBVisit.visit.version,
      diagnosis: null,
    });
  });

  it("denies inactive account, Doctor profile, employee, branch, and live permission states", async () => {
    const target = await createDraftVisit(branchBId);
    const assertDenied = async () => {
      const response = await request(api)
        .put(`/api/visits/${target.visit.id}/draft`)
        .set("Authorization", "Bearer synthetic-stale-token")
        .send({ expectedVersion: target.visit.version, diagnosis: "Must not persist", serviceLines: [] })
        .expect(404);
      expect(response.body.error.code).toBe("VISIT_NOT_FOUND");
    };

    await db("users").where({ id: doctorUserId }).update({ status: "DISABLED" });
    await assertDenied();
    await db("users").where({ id: doctorUserId }).update({ status: "ACTIVE" });

    await db("doctor_profiles").where({ id: doctorId }).update({ status: "INACTIVE" });
    await assertDenied();
    await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });

    await db("employees").where({ id: employeeId }).update({ employment_status: "INACTIVE" });
    await assertDenied();
    await db("employees").where({ id: employeeId }).update({ employment_status: "ACTIVE" });

    await db("branches").where({ id: branchBId }).update({ is_active: false });
    await assertDenied();
    await db("branches").where({ id: branchBId }).update({ is_active: true });

    await db("employee_branches").where({ employee_id: employeeId, branch_id: branchBId }).delete();
    await assertDenied();
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: employeeId, branch_id: branchBId });

    await db("user_roles").where({ user_id: doctorUserId, role_id: doctorRoleId }).delete();
    await assertDenied();
    await db("user_roles").insert({ clinic_id: clinicId, user_id: doctorUserId, role_id: doctorRoleId });

    const editPermission = doctorPermissionRows.find((row) => row.code === "visits.edit")!;
    await db("role_permissions").where({ role_id: doctorRoleId, permission_id: editPermission.id }).delete();
    await assertDenied();

    expect(await db("visits").where({ id: target.visit.id }).first()).toMatchObject({
      version: target.visit.version,
      diagnosis: null,
    });
  });

  it("does not let a mixed DOCTOR and RECEPTION account replace missing Doctor branch authorization", async () => {
    const receptionRole = await db("roles").where({ clinic_id: clinicId, code: "RECEPTION" }).first();
    await db("user_roles")
      .insert({ clinic_id: clinicId, user_id: doctorUserId, role_id: receptionRole.id })
      .onConflict(["user_id", "role_id"])
      .ignore();
    staleDoctorContext = { ...staleDoctorContext, roles: ["DOCTOR", "RECEPTION"] };
    const target = await createDraftVisit(branchBId);
    await revokeBranchB();

    const response = await request(api)
      .put(`/api/visits/${target.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({ expectedVersion: target.visit.version, diagnosis: "Mixed-role bypass", serviceLines: [] })
      .expect(404);
    expect(response.body.error.code).toBe("VISIT_NOT_FOUND");
    expect(await db("visits").where({ id: target.visit.id }).first()).toMatchObject({ version: target.visit.version });
  });

  it("denies cross-clinic Visit probing with the same response as a missing Visit", async () => {
    const otherClinicId = randomUUID();
    const otherBranchId = randomUUID();
    const otherUserId = randomUUID();
    const otherEmployeeId = randomUUID();
    const otherDoctorId = randomUUID();
    const otherPatientId = randomUUID();
    await db("clinics").insert({ id: otherClinicId, code: `SEC-${otherClinicId.slice(0, 8)}`, name: "Synthetic Other Clinic", timezone: "Africa/Cairo" });
    await db("branches").insert({ id: otherBranchId, clinic_id: otherClinicId, code: "MAIN", name: "Other Main" });
    await db("users").insert({ id: otherUserId, clinic_id: otherClinicId, username: `other.${otherUserId.slice(0, 8)}`, email: `other.${otherUserId.slice(0, 8)}@example.invalid`, display_name: "Other Doctor", password_hash: "synthetic", status: "ACTIVE" });
    await db("employees").insert({ id: otherEmployeeId, clinic_id: otherClinicId, user_id: otherUserId, full_name: "Other Doctor", employment_status: "ACTIVE", created_by: otherUserId, updated_by: otherUserId });
    await db("doctor_profiles").insert({ id: otherDoctorId, clinic_id: otherClinicId, employee_id: otherEmployeeId, status: "ACTIVE" });
    await db("patients").insert({ id: otherPatientId, clinic_id: otherClinicId, file_number: `OTHER-${otherPatientId.slice(0, 6)}`, full_name: "Other Patient", phone: "01000000888", normalized_phone: "201000000888", status: "ACTIVE", created_by: otherUserId });
    const [otherAppointment] = await db("appointments").insert({ clinic_id: otherClinicId, branch_id: otherBranchId, patient_id: otherPatientId, doctor_id: otherDoctorId, planned_start_at: "2026-11-20T14:00:00.000Z", planned_end_at: "2026-11-20T14:30:00.000Z", planned_duration_minutes: 30, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", journey_state: "WITH_DOCTOR", idempotency_key: randomUUID(), created_by: otherUserId }).returning("*");
    const [otherVisit] = await db("visits").insert({ clinic_id: otherClinicId, branch_id: otherBranchId, patient_id: otherPatientId, doctor_id: otherDoctorId, appointment_id: otherAppointment.id, status: "DRAFT", started_at: "2026-11-20T14:00:00.000Z" }).returning("*");

    const probed = await request(api)
      .put(`/api/visits/${otherVisit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({ expectedVersion: otherVisit.version, serviceLines: [] })
      .expect(404);
    const missing = await request(api)
      .put(`/api/visits/${randomUUID()}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({ expectedVersion: 1, serviceLines: [] })
      .expect(404);
    expect(probed.body.error.code).toBe(missing.body.error.code);
  });

  it("protects Treatment Plan updates with a separate live permission group", async () => {
    const target = await createDraftVisit(branchBId);
    const created = await request(api)
      .put(`/api/visits/${target.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({
        expectedVersion: target.visit.version,
        diagnosis: "Plan creation fixture",
        outcome: "CONSULTATION_NO_PROCEDURE",
        serviceLines: [],
        treatmentPlan: {
          expectedVersion: null,
          notes: "Authorized plan",
          items: [{ description: "Authorized plan item" }],
        },
      })
      .expect(200);
    const plan = created.body.data.treatmentPlan;
    const managePermissionIds = doctorPermissionRows
      .filter((row) => ["treatment_plans.manage", "treatment_plan.manage"].includes(row.code))
      .map((row) => row.id);
    await db("role_permissions").where({ role_id: doctorRoleId }).whereIn("permission_id", managePermissionIds).delete();

    await request(api)
      .put(`/api/visits/${target.visit.id}/draft`)
      .set("Authorization", "Bearer synthetic-stale-token")
      .send({
        expectedVersion: created.body.data.version,
        diagnosis: "Must not update",
        outcome: "CONSULTATION_NO_PROCEDURE",
        serviceLines: [],
        treatmentPlan: {
          expectedVersion: plan.version,
          notes: "Must not update",
          items: plan.items.map((item: { id: string; description: string }) => ({ ...item, description: "Must not update" })),
        },
      })
      .expect(404);
    expect(await db("treatment_plans").where({ id: plan.id }).first()).toMatchObject({ notes: "Authorized plan", version: plan.version });
    expect(await db("visits").where({ id: target.visit.id }).first()).toMatchObject({ version: created.body.data.version, diagnosis: "Plan creation fixture" });
  });

  it("denies all sibling Doctor Visit mutations after Branch B revocation", async () => {
    const target = await createDraftVisit(branchBId);
    const completed = await createDraftVisit(branchBId);
    await db("visits").where({ id: completed.visit.id }).update({ status: "COMPLETED", ended_at: "2026-11-20T15:00:00.000Z" });
    const waiting = await createWaitingAppointment(branchBId);
    const orthodonticAppointment = await createWaitingAppointment(branchBId, "ORTHODONTIC_EXAM");
    const [orthodonticCase] = await db("orthodontic_cases").insert({ clinic_id: clinicId, patient_id: patientId, origin_branch_id: branchBId, responsible_doctor_id: doctorId, diagnosis_summary: "Synthetic case", status: "ACTIVE", created_by: doctorUserId }).returning("*");
    const noteId = randomUUID();
    await db("orthodontic_follow_up_notes").insert({ id: noteId, clinic_id: clinicId, case_id: orthodonticCase.id, visit_id: completed.visit.id, author_doctor_id: doctorId, main_note: "Synthetic finalized note", status: "FINALIZED", finalized_at: "2026-11-20T15:00:00.000Z" });
    await revokeBranchB();

    const requests = [
      request(api).post(`/api/appointments/${waiting.id}/visits/start`).set("Authorization", "Bearer synthetic-stale-token").send({ expectedVersion: waiting.version, healthHistoryChanged: false, medicalHistoryVersion: 1 }),
      request(api).post(`/api/visits/${target.visit.id}/send-to-cashier`).set("Authorization", "Bearer synthetic-stale-token").send({ expectedVisitVersion: target.visit.version, expectedAppointmentVersion: target.appointment.version }),
      request(api).post(`/api/visits/${target.visit.id}/review-case-context`).set("Authorization", "Bearer synthetic-stale-token").send({ expectedVisitVersion: target.visit.version, expectedCaseVersion: 1, expectedPlanVersion: null }),
      request(api).post(`/api/visits/${target.visit.id}/complete`).set("Authorization", "Bearer synthetic-stale-token").send({ expectedVisitVersion: target.visit.version, expectedAppointmentVersion: target.appointment.version }),
      request(api).post(`/api/visits/${target.visit.id}/interrupt`).set("Authorization", "Bearer synthetic-stale-token").send({ expectedVisitVersion: target.visit.version, expectedAppointmentVersion: target.appointment.version, reason: "Synthetic interruption" }),
      request(api).post(`/api/visits/${completed.visit.id}/addenda`).set("Authorization", "Bearer synthetic-stale-token").send({ clarification: "Must not add", reason: "Synthetic reason" }),
      request(api).post(`/api/appointments/${orthodonticAppointment.id}/orthodontic-case`).set("Authorization", "Bearer synthetic-stale-token").send({ diagnosisSummary: "Must not create" }),
      request(api).post(`/api/orthodontic-notes/${noteId}/addenda`).set("Authorization", "Bearer synthetic-stale-token").send({ clarification: "Must not add", reason: "Synthetic reason" }),
    ];
    const responses = await Promise.all(requests);
    expect(responses.map((response) => response.status)).toEqual(Array(requests.length).fill(404));
    expect(await db("visits").where({ id: target.visit.id }).first()).toMatchObject({ version: target.visit.version, status: "DRAFT" });
    expect(await db("clinical_visit_addenda").where({ visit_id: completed.visit.id })).toHaveLength(0);
    expect(await db("orthodontic_note_addenda").where({ note_id: noteId })).toHaveLength(0);
    expect(await db("orthodontic_cases").where({ patient_id: patientId })).toHaveLength(1);
  });

  it("serializes revocation ahead of an in-flight mutation and then denies it", async () => {
    const target = await createDraftVisit(branchBId);
    const revocation = await db.transaction();
    let committed = false;
    try {
      await revocation("user_branches").where({ user_id: doctorUserId, branch_id: branchBId }).delete();
      const responsePromise = request(api)
        .put(`/api/visits/${target.visit.id}/draft`)
        .set("Authorization", "Bearer synthetic-stale-token")
        .send({ expectedVersion: target.visit.version, diagnosis: "Must wait then deny", serviceLines: [] })
        .then((response) => response);

      let blocked = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const activity = await db("pg_stat_activity")
          .select("wait_event_type")
          .whereRaw("query LIKE '%live_doctor_mutation_authorization%'")
          .where({ datname: db.client.config.connection.database })
          .whereNotNull("wait_event_type")
          .first();
        if (activity?.wait_event_type === "Lock") {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await revocation.commit();
      committed = true;
      const response = await responsePromise;
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("VISIT_NOT_FOUND");
      expect(await db("visits").where({ id: target.visit.id }).first()).toMatchObject({ version: target.visit.version, diagnosis: null });
    } finally {
      if (!committed) await revocation.rollback();
    }
  });

  it("serializes live permission revocation ahead of an in-flight mutation", async () => {
    const target = await createDraftVisit(branchBId);
    const editPermission = doctorPermissionRows.find((row) => row.code === "visits.edit")!;
    const revocation = await db.transaction();
    let committed = false;
    try {
      await revocation("role_permissions")
        .where({ role_id: doctorRoleId, permission_id: editPermission.id })
        .delete();
      const responsePromise = request(api)
        .put(`/api/visits/${target.visit.id}/draft`)
        .set("Authorization", "Bearer synthetic-stale-token")
        .send({ expectedVersion: target.visit.version, diagnosis: "Must wait then deny", serviceLines: [] })
        .then((response) => response);

      let blocked = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const activity = await db("pg_stat_activity")
          .select("wait_event_type")
          .whereRaw("query LIKE '%live_doctor_shared_authorization%'")
          .where({ datname: db.client.config.connection.database })
          .whereNotNull("wait_event_type")
          .first();
        if (activity?.wait_event_type === "Lock") {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await revocation.commit();
      committed = true;
      const response = await responsePromise;
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("VISIT_NOT_FOUND");
      expect(await db("visits").where({ id: target.visit.id }).first()).toMatchObject({
        version: target.visit.version,
        diagnosis: null,
      });
    } finally {
      if (!committed) await revocation.rollback();
    }
  });
});
