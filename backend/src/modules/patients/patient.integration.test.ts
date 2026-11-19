import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { KnexPatientRepository } from "./infrastructure/knex-patient.repository";
import { KnexPatientUnitOfWork } from "./infrastructure/knex-patient-unit-of-work";
import { PostgresPatientHistoryReader } from "./infrastructure/postgres-patient-history-reader";
import { PatientService } from "./application/patient.service";
import type { AuthContext } from "../auth/auth.types";
import { createPatientRouter } from "./patient.routes";
import { errorMiddleware } from "../../shared/middleware/error.middleware";

const runDatabaseTests = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (runDatabaseTests) assertSafeTestDatabase();

describe.skipIf(!runDatabaseTests)("Patient PostgreSQL integration", () => {
  const createdPatientIds: string[] = [];
  const createdAppointmentIds: string[] = [];
  let clinicId: string | undefined;
  let initialCounter: string | undefined;
  let syntheticBranchId: string | undefined;

  afterAll(async () => {
    if (createdAppointmentIds.length > 0) await db("appointments").whereIn("id", createdAppointmentIds).delete();
    if (createdPatientIds.length > 0) await db("patient_registration_origins").whereIn("patient_id", createdPatientIds).delete();
    if (createdPatientIds.length > 0) await db("patient_medical_safety_history").whereIn("patient_id", createdPatientIds).delete();
    if (createdPatientIds.length > 0) await db("patient_medical_safety").whereIn("patient_id", createdPatientIds).delete();
    if (createdPatientIds.length > 0) await db("audit_logs").whereIn("entity_id", createdPatientIds).delete();
    if (createdPatientIds.length > 0) await db("patients").whereIn("id", createdPatientIds).delete();
    if (syntheticBranchId) await db("branches").where("id", syntheticBranchId).delete();
    if (clinicId) {
      if (initialCounter === undefined) await db("patient_file_counters").where("clinic_id", clinicId).delete();
      else await db("patient_file_counters").where("clinic_id", clinicId).update({ last_value: initialCounter });
    }
    await db.destroy();
  });

  async function connectPatientToBranch(patientId: string, branchId?: string) {
    const user = await db("users").select("id", "clinic_id").where("status", "ACTIVE").first<any>();
    const branch = branchId
      ? await db("branches").where({ id: branchId, clinic_id: user.clinic_id }).first<any>()
      : await db("branches").where({ clinic_id: user.clinic_id, is_active: true }).first<any>();
    const doctor = await db("doctor_profiles").where({ clinic_id: user.clinic_id }).first<any>();
    const id = randomUUID();
    const minute = createdAppointmentIds.length;
    const start = new Date(Date.UTC(2098, 0, 2, 8, minute));
    await db("appointments").insert({
      id,
      clinic_id: user.clinic_id,
      branch_id: branch.id,
      patient_id: patientId,
      doctor_id: doctor.id,
      planned_start_at: start,
      planned_end_at: new Date(start.getTime() + 30 * 60_000),
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "CONSULTATION",
      journey_state: "NOT_STARTED",
      outcome: "CANCELLED",
      cancelled_by: user.id,
      cancelled_at: start,
      cancellation_reason: "Synthetic branch authorization fixture",
      idempotency_key: `patient-branch-${id}`,
      created_by: user.id,
    });
    createdAppointmentIds.push(id);
    return { user, branch, doctor };
  }

  async function twoActiveBranches(targetClinicId: string) {
    let branches = await db("branches")
      .where({ clinic_id: targetClinicId, is_active: true })
      .orderBy("created_at")
      .limit(2);
    if (branches.length === 1) {
      syntheticBranchId = randomUUID();
      await db("branches").insert({
        id: syntheticBranchId,
        clinic_id: targetClinicId,
        name: "Synthetic Patient Privacy Branch",
        code: `PAT-${syntheticBranchId.slice(0, 8)}`,
        is_active: true,
      });
      branches = await db("branches")
        .where({ clinic_id: targetClinicId, is_active: true })
        .orderBy("created_at")
        .limit(2);
    }
    return branches;
  }

  it("registers concurrent patient identities without issuing clinic file numbers", async () => {
    const user = await db("users")
      .select("id", "clinic_id")
      .where("status", "ACTIVE")
      .orderBy("created_at", "asc")
      .first<{ id: string; clinic_id: string }>();
    expect(user).toBeTruthy();
    clinicId = user!.clinic_id;
    const counter = await db("patient_file_counters")
      .select("last_value")
      .where("clinic_id", clinicId)
      .first<{ last_value: string }>();
    initialCounter = counter?.last_value;

    const repository = new KnexPatientRepository(db);
    const patients = await Promise.all(Array.from({ length: 20 }, (_, index) => repository.create(
      user!.clinic_id,
      user!.id,
      {
        fullName: `اختبار تزامن ${index}`,
        phone: `0109000${String(index).padStart(4, "0")}`,
        normalizedPhone: `20109000${String(index).padStart(4, "0")}`,
        secondaryPhone: null,
        email: null,
        dateOfBirth: null,
        gender: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
        occupation: null,
        referralSource: null,
        referralSourceNote: null,
      },
    )));
    createdPatientIds.push(...patients.map((patient) => patient.id));

    expect(patients.every((patient) => patient.fileNumber === null)).toBe(true);
    expect(patients.every((patient) => patient.fileNumberIssuedAt === null && patient.fileNumberIssuedBy === null)).toBe(true);
    expect(patients.every((patient) => patient.clinicId === user!.clinic_id)).toBe(true);
  });

  it("rolls back the patient mutation when the atomic unit of work fails", async () => {
    const user = await db("users").select("id", "clinic_id").where("status", "ACTIVE").first<{ id: string; clinic_id: string }>();
    expect(user).toBeTruthy();
    let attemptedPatientId: string | undefined;

    await expect(new KnexPatientUnitOfWork(db).execute(async ({ patients }) => {
      const patient = await patients.create(user!.clinic_id, user!.id, {
        fullName: "اختبار تراجع المعاملة",
        phone: "01098887777",
        normalizedPhone: "201098887777",
        secondaryPhone: null,
        email: null,
        dateOfBirth: null,
        gender: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
        occupation: null,
        referralSource: null,
        referralSourceNote: null,
      });
      attemptedPatientId = patient.id;
      throw new Error("simulate audit failure");
    })).rejects.toThrow("simulate audit failure");

    expect(attemptedPatientId).toBeTruthy();
    const persisted = await db("patients").where("id", attemptedPatientId!).first();
    expect(persisted).toBeUndefined();
  });

  it("reads administrative history from audit data and keeps it clinic scoped", async () => {
    const user = await db("users").select("id", "clinic_id", "username", "email", "display_name")
      .where("status", "ACTIVE").first<{
        id: string; clinic_id: string; username: string; email: string; display_name: string;
      }>();
    expect(user).toBeTruthy();
    const context: AuthContext = {
      user: { mustChangePassword: false, temporaryPasswordExpiresAt: null,
        id: user!.id,
        username: user!.username,
        email: user!.email,
        name: user!.display_name,
        initials: user!.display_name.slice(0, 1),
        status: "ACTIVE",
      },
      clinic: { id: user!.clinic_id, name: "Integration Clinic" },
      branches: [],
      roles: ["OWNER"],
      permissions: ["patients.view", "patients.create", "patients.update"],
    };
    const service = new PatientService(
      new KnexPatientRepository(db),
      new KnexPatientUnitOfWork(db),
      new PostgresPatientHistoryReader(db),
    );
    const registrationBranch = await db("branches").where({ clinic_id: user!.clinic_id, is_active: true }).first<any>();
    context.branches = [{ id: registrationBranch.id, name: registrationBranch.name }];
    const created = await service.create(context, { fullName: "اختبار السجل الإداري", phone: "01097776666" });
    createdPatientIds.push(created.patient.id);
    const link = await connectPatientToBranch(created.patient.id);
    context.branches = [{ id: link.branch.id, name: link.branch.name }];
    await service.update(context, created.patient.id, { address: "القاهرة" });

    const history = await service.history(context, created.patient.id, 1, 10);
    expect(history.items.map((item) => item.type)).toEqual(["PATIENT_UPDATED", "PATIENT_CREATED"]);
    expect(history.items[0].changes).toEqual([{ field: "address", from: null, to: "القاهرة" }]);
    expect(history.items[0].actor).toEqual({ id: user!.id, displayName: user!.display_name });

    const otherClinic = { ...context, clinic: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Other" } };
    await expect(service.history(otherClinic, created.patient.id, 1, 10)).rejects.toMatchObject({
      statusCode: 404,
      code: "PATIENT_NOT_FOUND",
    });
  });

  it("persists medical safety information with clinic scope and optimistic concurrency", async () => {
    const user = await db("users").select("id", "clinic_id", "username", "email", "display_name").where("status", "ACTIVE").first<any>();
    const context: AuthContext = { user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: user.id, username: user.username, email: user.email, name: user.display_name, initials: "I", status: "ACTIVE" }, clinic: { id: user.clinic_id, name: "Integration Clinic" }, branches: [], roles: ["OWNER"], permissions: ["patients.view", "patients.view_clinical", "clinical.visit.edit"] };
    const service = new PatientService(new KnexPatientRepository(db), new KnexPatientUnitOfWork(db), new PostgresPatientHistoryReader(db));
    const repository = new KnexPatientRepository(db);
    const patient = await repository.create(user.clinic_id, user.id, { fullName: "اختبار السلامة الطبية", phone: "01096665555", normalizedPhone: "201096665555", secondaryPhone: null, email: null, dateOfBirth: null, gender: null, address: null, emergencyContactName: null, emergencyContactPhone: null, emergencyContactRelationship: null, occupation: null, referralSource: null, referralSourceNote: null });
    createdPatientIds.push(patient.id);
    const link = await connectPatientToBranch(patient.id);
    context.branches = [{ id: link.branch.id, name: link.branch.name }];
    const saved = await service.saveMedicalSafety(context, patient.id, { allergies: "Fixture allergy", chronicConditions: null, currentMedications: null, importantMedicalNotes: null, expectedVersion: 0 });
    expect(saved).toMatchObject({ allergies: "Fixture allergy", version: 1, reviewedBy: user.display_name });
    expect(saved.lastReviewedAt).toBeInstanceOf(Date);
    expect(saved.history).toEqual([expect.objectContaining({ version: 1, reviewedBy: user.display_name })]);
    await expect(service.saveMedicalSafety(context, patient.id, { allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null, expectedVersion: 0 })).rejects.toMatchObject({ code: "PATIENT_MEDICAL_SAFETY_CONFLICT" });
    const otherClinic = { ...context, clinic: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Other" } };
    await expect(service.medicalSafety(otherClinic, patient.id)).rejects.toMatchObject({ code: "PATIENT_NOT_FOUND" });
    const audit = await db("audit_logs").where({ entity_id: patient.id, action: "PATIENT_MEDICAL_SAFETY_UPDATED" }).first();
    expect(JSON.stringify(audit.metadata)).not.toContain("Fixture allergy");
  });

  it("fails closed for a branch-only patient and exposes mixed patients only through authorized branches", async () => {
    const user = await db("users").select("id", "clinic_id", "username", "email", "display_name").where("status", "ACTIVE").first<any>();
    const branches = await twoActiveBranches(user.clinic_id);
    expect(branches).toHaveLength(2);
    const repository = new KnexPatientRepository(db);
    const service = new PatientService(repository, new KnexPatientUnitOfWork(db), new PostgresPatientHistoryReader(db));
    const patient = await repository.create(user.clinic_id, user.id, { fullName: "Synthetic Branch Privacy", phone: "01095554444", normalizedPhone: "201095554444", secondaryPhone: null, email: null, dateOfBirth: null, gender: null, address: null, emergencyContactName: null, emergencyContactPhone: null, emergencyContactRelationship: null, occupation: null, referralSource: null, referralSourceNote: null });
    createdPatientIds.push(patient.id);
    await connectPatientToBranch(patient.id, branches[1].id);
    const ownerA: AuthContext = { user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: user.id, username: user.username, email: user.email, name: user.display_name, initials: "O", status: "ACTIVE" }, clinic: { id: user.clinic_id, name: "Integration Clinic" }, branches: [{ id: branches[0].id, name: branches[0].name }], roles: ["OWNER"], permissions: ["patients.view", "patients.view_clinical"] };
    const ownerB = { ...ownerA, branches: [{ id: branches[1].id, name: branches[1].name }] };
    const app = express();
    app.use(express.json());
    app.use("/api/patients", createPatientRouter({
      async authenticateRequest(token: string) {
        if (token === "owner-a") return { context: ownerA, sessionId: "session-a" };
        if (token === "owner-b") return { context: ownerB, sessionId: "session-b" };
        throw new Error("invalid synthetic token");
      },
    }, service));
    app.use(errorMiddleware);
    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
    const deniedProfile = await request(app).get(`/api/patients/${patient.id}`).set(auth("owner-a"));
    const missingProfile = await request(app).get(`/api/patients/${randomUUID()}`).set(auth("owner-a"));
    expect(deniedProfile.status).toBe(404);
    expect(deniedProfile.body.error).toMatchObject(missingProfile.body.error);
    await request(app).get(`/api/patients/${patient.id}/medical-safety`).set(auth("owner-a")).expect(404);
    await request(app).get(`/api/patients/${patient.id}/dental-chart`).set(auth("owner-a")).expect(404);
    const allowed = await request(app).get(`/api/patients/${patient.id}`).set(auth("owner-b")).expect(200);
    expect(allowed.body.data.id).toBe(patient.id);
  });

  it("scopes Doctor patient search to current clinical relationships and never searches contact numbers", async () => {
    const doctor = await db("doctor_profiles as doctor")
      .select(
        "doctor.id as doctor_id",
        "doctor.clinic_id",
        "employee.user_id",
        "employee_branch.branch_id",
        "account.username",
        "account.email",
        "account.display_name",
        "branch.name as branch_name",
      )
      .join("employees as employee", function joinEmployee() {
        this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id");
      })
      .join("users as account", function joinAccount() {
        this.on("account.id", "=", "employee.user_id").andOn("account.clinic_id", "=", "doctor.clinic_id");
      })
      .join("employee_branches as employee_branch", function joinEmployeeBranch() {
        this.on("employee_branch.employee_id", "=", "employee.id").andOn("employee_branch.clinic_id", "=", "doctor.clinic_id");
      })
      .join("branches as branch", function joinBranch() {
        this.on("branch.id", "=", "employee_branch.branch_id").andOn("branch.clinic_id", "=", "doctor.clinic_id");
      })
      .where({
        "doctor.status": "ACTIVE",
        "employee.employment_status": "ACTIVE",
        "account.status": "ACTIVE",
        "branch.is_active": true,
      })
      .first<any>();
    expect(doctor).toBeTruthy();

    const repository = new KnexPatientRepository(db);
    const common = { secondaryPhone: null, email: null, dateOfBirth: null, gender: null, address: null, emergencyContactName: null, emergencyContactPhone: null, emergencyContactRelationship: null, occupation: null, referralSource: null, referralSourceNote: null } as const;
    const assigned = await repository.create(doctor.clinic_id, doctor.user_id, {
      ...common,
      fullName: "Synthetic Assigned Doctor Search",
      phone: "01093330001",
      normalizedPhone: "201093330001",
    });
    const unrelated = await repository.create(doctor.clinic_id, doctor.user_id, {
      ...common,
      fullName: "Synthetic Unrelated Doctor Search",
      phone: "01093330002",
      normalizedPhone: "201093330002",
    });
    const crossBranch = await repository.create(doctor.clinic_id, doctor.user_id, {
      ...common,
      fullName: "Synthetic Cross Branch Doctor Search",
      phone: "01093330003",
      normalizedPhone: "201093330003",
    });
    createdPatientIds.push(assigned.id, unrelated.id, crossBranch.id);
    await connectPatientToBranch(unrelated.id, doctor.branch_id);

    const availableBranches = await twoActiveBranches(doctor.clinic_id);
    const unauthorizedBranch = availableBranches.find((branch) => branch.id !== doctor.branch_id);
    expect(unauthorizedBranch).toBeTruthy();
    const crossBranchAppointmentId = randomUUID();
    await db("appointments").insert({
      id: crossBranchAppointmentId,
      clinic_id: doctor.clinic_id,
      branch_id: unauthorizedBranch.id,
      patient_id: crossBranch.id,
      doctor_id: doctor.doctor_id,
      planned_start_at: new Date("2097-06-18T08:00:00.000Z"),
      planned_end_at: new Date("2097-06-18T08:30:00.000Z"),
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "CONSULTATION",
      journey_state: "NOT_STARTED",
      idempotency_key: `doctor-cross-branch-${crossBranchAppointmentId}`,
      created_by: doctor.user_id,
    });
    createdAppointmentIds.push(crossBranchAppointmentId);

    const appointmentId = randomUUID();
    const plannedStart = new Date("2097-06-17T08:00:00.000Z");
    await db("appointments").insert({
      id: appointmentId,
      clinic_id: doctor.clinic_id,
      branch_id: doctor.branch_id,
      patient_id: assigned.id,
      doctor_id: doctor.doctor_id,
      planned_start_at: plannedStart,
      planned_end_at: new Date(plannedStart.getTime() + 30 * 60_000),
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "CONSULTATION",
      journey_state: "NOT_STARTED",
      idempotency_key: `doctor-patient-search-${appointmentId}`,
      created_by: doctor.user_id,
    });
    createdAppointmentIds.push(appointmentId);

    const context: AuthContext = {
      user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: doctor.user_id, username: doctor.username, email: doctor.email, name: doctor.display_name, initials: "D", status: "ACTIVE" },
      clinic: { id: doctor.clinic_id, name: "Integration Clinic" },
      branches: [{ id: doctor.branch_id, name: doctor.branch_name }],
      roles: ["DOCTOR"],
      permissions: ["patients.search", "patients.view", "patients.view_clinical", "clinical.visit.edit"],
    };
    const service = new PatientService(repository, new KnexPatientUnitOfWork(db), new PostgresPatientHistoryReader(db));

    const allowed = await service.search(context, { query: "Synthetic Assigned", page: 1, limit: 20 });
    const assignedPhone = await service.search(context, { query: "01093330001", normalizedPhoneQuery: "201093330001", page: 1, limit: 20 });
    const forbiddenPhone = await service.search(context, { query: "01093330002", normalizedPhoneQuery: "201093330002", page: 1, limit: 20 });

    expect(allowed.items).toEqual([expect.objectContaining({ id: assigned.id, fullName: assigned.fullName })]);
    expect(allowed.items[0]).not.toHaveProperty("phone");
    expect(assignedPhone).toMatchObject({ items: [], total: 0 });
    expect(forbiddenPhone).toMatchObject({ items: [], total: 0 });

    const app = express();
    app.use(express.json());
    app.use("/api/patients", createPatientRouter({
      async authenticateRequest() {
        return { context, sessionId: "session-doctor-privacy" };
      },
    }, service));
    app.use(errorMiddleware);
    const authorization = { Authorization: "Bearer synthetic-doctor" };
    const assignedProfile = await request(app).get(`/api/patients/${assigned.id}`).set(authorization);
    const deniedProfile = await request(app).get(`/api/patients/${unrelated.id}`).set(authorization);
    const missingProfile = await request(app).get(`/api/patients/${randomUUID()}`).set(authorization);

    expect(assignedProfile.status).toBe(200);
    expect(assignedProfile.body.data).toMatchObject({ id: assigned.id, fullName: assigned.fullName });
    expect(assignedProfile.body.data).not.toHaveProperty("phone");
    expect(deniedProfile.status).toBe(404);
    expect(deniedProfile.body.error).toEqual(missingProfile.body.error);
    const deniedCrossBranchProfile = await request(app).get(`/api/patients/${crossBranch.id}`).set(authorization);
    expect(deniedCrossBranchProfile.status).toBe(404);
    expect(deniedCrossBranchProfile.body.error).toEqual(missingProfile.body.error);
    for (const route of ["history", "medical-safety", "health-intakes", "dental-chart"]) {
      const denied = await request(app).get(`/api/patients/${unrelated.id}/${route}`).set(authorization);
      const missing = await request(app).get(`/api/patients/${randomUUID()}/${route}`).set(authorization);
      expect(denied.status, route).toBe(404);
      expect(denied.body.error, route).toEqual(missing.body.error);
    }
    const mutationRequests = [
      (patientId: string) => request(app).put(`/api/patients/${patientId}/medical-safety`).set(authorization).send({ expectedVersion: 0, questionnaire: {} }),
      (patientId: string) => request(app).post(`/api/patients/${patientId}/dental-chart/events`).set(authorization).send({ toothNumber: 8, eventType: "FINDING", condition: "CARIES", surfaces: [] }),
    ];
    for (const mutation of mutationRequests) {
      const denied = await mutation(unrelated.id);
      const missing = await mutation(randomUUID());
      expect(denied.status).toBe(404);
      expect(denied.body.error).toEqual(missing.body.error);
    }

    await db("appointments").where({ id: appointmentId, clinic_id: doctor.clinic_id }).update({
      outcome: "CANCELLED",
      cancelled_by: doctor.user_id,
      cancelled_at: new Date(),
      cancellation_reason: "Synthetic assignment revocation",
    });
    const revokedProfile = await request(app).get(`/api/patients/${assigned.id}`).set(authorization);
    expect(revokedProfile.status).toBe(404);
    expect(revokedProfile.body.error).toEqual(missingProfile.body.error);
  });

  it("grants the registration branch immediate profile access without inventing an appointment", async () => {
    const user = await db("users")
      .select("id", "clinic_id", "username", "email", "display_name")
      .where("status", "ACTIVE")
      .first<any>();
    const branches = await twoActiveBranches(user.clinic_id);
    expect(branches).toHaveLength(2);

    const ownerA: AuthContext = {
      user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: user.id, username: user.username, email: user.email, name: user.display_name, initials: "O", status: "ACTIVE" },
      clinic: { id: user.clinic_id, name: "Integration Clinic" },
      branches: [{ id: branches[0].id, name: branches[0].name }],
      roles: ["OWNER"],
      permissions: ["patients.create", "patients.view"],
    };
    const ownerB: AuthContext = { ...ownerA, branches: [{ id: branches[1].id, name: branches[1].name }] };
    const service = new PatientService(
      new KnexPatientRepository(db),
      new KnexPatientUnitOfWork(db),
      new PostgresPatientHistoryReader(db),
    );
    const app = express();
    app.use(express.json());
    app.use("/api/patients", createPatientRouter({
      async authenticateRequest(token: string) {
        if (token === "owner-a") return { context: ownerA, sessionId: "session-a" };
        if (token === "owner-b") return { context: ownerB, sessionId: "session-b" };
        throw new Error("invalid synthetic token");
      },
    }, service));
    app.use(errorMiddleware);

    const idempotencyKey = randomUUID();
    const forbidden = await request(app)
      .post("/api/patients")
      .set("Authorization", "Bearer owner-a")
      .send({
        fullName: "Synthetic Forbidden Registration Branch",
        phone: "01094443332",
        registrationBranchId: branches[1].id,
        idempotencyKey: randomUUID(),
      });
    expect(forbidden.status).toBe(403);
    expect(await db("patients").where({ clinic_id: user.clinic_id, normalized_phone: "201094443332" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });

    const response = await request(app)
      .post("/api/patients")
      .set("Authorization", "Bearer owner-a")
      .send({
        fullName: "Synthetic Registration Provenance",
        phone: "01094443333",
        registrationBranchId: branches[0].id,
        idempotencyKey,
      });
    expect(response.status).toBe(201);
    const patientId = response.body.data.patient.id as string;
    createdPatientIds.push(patientId);

    await request(app).get(`/api/patients/${patientId}`).set("Authorization", "Bearer owner-a").expect(200);
    await request(app).get(`/api/patients/${patientId}`).set("Authorization", "Bearer owner-b").expect(404);
    expect(await db("appointments").where({ patient_id: patientId }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("visits").where({ patient_id: patientId }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("charges").where({ patient_id: patientId }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });

    const retry = await request(app)
      .post("/api/patients")
      .set("Authorization", "Bearer owner-a")
      .send({
        fullName: "Synthetic Registration Provenance",
        phone: "01094443333",
        registrationBranchId: branches[0].id,
        idempotencyKey,
      })
      .expect(201);
    expect(retry.body.data.patient.id).toBe(patientId);
    expect(await db("patients").where({ clinic_id: user.clinic_id, normalized_phone: "201094443333" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    const reusedKey = await request(app)
      .post("/api/patients")
      .set("Authorization", "Bearer owner-a")
      .send({
        fullName: "Synthetic Different Registration",
        phone: "01094443331",
        registrationBranchId: branches[0].id,
        idempotencyKey,
      });
    expect(reusedKey.status).toBe(409);
    expect(reusedKey.body.error.code).toBe("PATIENT_IDEMPOTENCY_KEY_REUSED");

    const concurrentPhone = "01093332222";
    const [first, second] = await Promise.all([
      request(app).post("/api/patients").set("Authorization", "Bearer owner-a").send({
        fullName: "Synthetic Concurrent Registration One",
        phone: concurrentPhone,
        registrationBranchId: branches[0].id,
        idempotencyKey: randomUUID(),
      }),
      request(app).post("/api/patients").set("Authorization", "Bearer owner-a").send({
        fullName: "Synthetic Concurrent Registration Two",
        phone: concurrentPhone,
        registrationBranchId: branches[0].id,
        idempotencyKey: randomUUID(),
      }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const concurrentPatientId = (first.status === 201 ? first : second).body.data.patient.id as string;
    createdPatientIds.push(concurrentPatientId);
    expect(await db("patients").where({ clinic_id: user.clinic_id, normalized_phone: "201093332222" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });

    const doctor = await db("doctor_profiles").where({ clinic_id: user.clinic_id }).first<any>();
    const appointmentId = randomUUID();
    await db("appointments").insert({
      id: appointmentId,
      clinic_id: user.clinic_id,
      branch_id: branches[1].id,
      patient_id: patientId,
      doctor_id: doctor.id,
      planned_start_at: "2098-02-01T10:00:00.000Z",
      planned_end_at: "2098-02-01T10:30:00.000Z",
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "CONSULTATION",
      journey_state: "NOT_STARTED",
      idempotency_key: randomUUID(),
      created_by: user.id,
    });
    createdAppointmentIds.push(appointmentId);
    await request(app).get(`/api/patients/${patientId}`).set("Authorization", "Bearer owner-b").expect(200);
  });
});
