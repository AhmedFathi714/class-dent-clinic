import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { CrmService } from "./application/crm.service";
import { KnexLeadRepository } from "./infrastructure/knex-lead.repository";
import { createCrmRouter } from "./crm.routes";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { PatientRegistrationAdapter } from "./infrastructure/patient-registration.adapter";
import { createPatientModule } from "../patients/patient.factory";
import { KnexPatientRepository } from "../patients/infrastructure/knex-patient.repository";
import type { LeadRepository } from "./contracts/lead.repository";
import type { PatientRegistration } from "./contracts/patient-registration";
import type { CrmUnitOfWork } from "./contracts/crm-unit-of-work";
import { KnexCrmUnitOfWork } from "./infrastructure/knex-crm-unit-of-work";
import { KnexCrmDirectoryRepository } from "./infrastructure/knex-crm-directory.repository";
import { JourneyLeadBookingAdapter } from "./infrastructure/journey-lead-booking.adapter";
import { createJourneyModule } from "../journey/journey.factory";

const runDatabaseTests = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as {
  assertSafeTestDatabase: () => string;
};
if (runDatabaseTests) assertSafeTestDatabase();

describe.skipIf(!runDatabaseTests)("CRM PostgreSQL integration", () => {
  const leadIds: string[] = [];
  let clinicId: string;
  let branchId: string;
  let actorUserId: string;
  let assignedEmployeeId: string;
  let assignedEmployeeName: string;
  let assignedEmployeeOriginalStatus: string;
  let assignedUserId: string;
  let assignedUserOriginalStatus: string;
  let assignedEmployeeHadBranch: boolean;
  let assignedUserHadRole: boolean;
  let callCenterRoleId: string;
  let bookingDoctorId: string;
  let bookingDoctorEmployeeId: string;
  let context: AuthContext;
  const service = (repository: LeadRepository = new KnexLeadRepository(), unitOfWork: CrmUnitOfWork = new KnexCrmUnitOfWork()) => new CrmService(repository, unitOfWork, new KnexCrmDirectoryRepository());

  it("keeps V2 Family Group schema out of the V1 migration", async () => {
    await expect(Promise.all([
      db.schema.hasTable("crm_family_groups"),
      db.schema.hasTable("crm_family_members"),
      db.schema.hasTable("crm_family_contacts"),
    ])).resolves.toEqual([false, false, false]);
    await expect(db.schema.hasColumn("crm_contact_consent_events", "identity_key")).resolves.toBe(true);
  });

  beforeAll(async () => {
    const clinic = await db("clinics").select("id").first<{ id: string }>();
    expect(clinic).toBeTruthy();
    clinicId = clinic!.id;
    const branch = await db("branches")
      .select("id")
      .where({ clinic_id: clinicId, is_active: true })
      .first<{ id: string }>();
    expect(branch).toBeTruthy();
    branchId = branch!.id;
    const actor = await db("users")
      .select("id")
      .where({ clinic_id: clinicId, status: "ACTIVE" })
      .first<{ id: string }>();
    expect(actor).toBeTruthy();
    actorUserId = actor!.id;
    const assignedEmployee = await db("employees as employee")
      .select(
        "employee.id",
        "employee.user_id",
        "employee.full_name",
        "employee.employment_status",
        "user.status as user_status",
      )
      .join("users as user", function joinUser() {
        this.on("user.id", "=", "employee.user_id").andOn("user.clinic_id", "=", "employee.clinic_id");
      })
      .where({ "employee.clinic_id": clinicId, "user.username": "callcenter" })
      .first<{ id: string; user_id: string; full_name: string; employment_status: string; user_status: string }>();
    expect(assignedEmployee).toBeTruthy();
    assignedEmployeeId = assignedEmployee!.id;
    assignedUserId = assignedEmployee!.user_id;
    assignedEmployeeName = assignedEmployee!.full_name;
    assignedEmployeeOriginalStatus = assignedEmployee!.employment_status;
    assignedUserOriginalStatus = assignedEmployee!.user_status;
    assignedEmployeeHadBranch = Boolean(await db("employee_branches").where({ employee_id: assignedEmployeeId, branch_id: branchId }).first("employee_id"));
    const callCenterRole = await db("roles").where({ clinic_id: clinicId, code: "CALL_CENTER" }).first<{ id: string }>("id");
    expect(callCenterRole).toBeTruthy();
    callCenterRoleId = callCenterRole!.id;
    assignedUserHadRole = Boolean(await db("user_roles").where({ user_id: assignedUserId, role_id: callCenterRoleId }).first("user_id"));
    await db("employees").where({ id: assignedEmployeeId }).update({ employment_status: "ACTIVE" });
    await db("users").where({ id: assignedUserId }).update({ status: "ACTIVE" });
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: assignedEmployeeId, branch_id: branchId })
      .onConflict(["employee_id", "branch_id"]).ignore();
    await db("user_roles").insert({ clinic_id: clinicId, user_id: assignedUserId, role_id: callCenterRoleId })
      .onConflict(["user_id", "role_id"]).ignore();

    bookingDoctorId = randomUUID();
    bookingDoctorEmployeeId = randomUUID();
    const scheduleVersionId = randomUUID();
    await db("employees").insert({
      id: bookingDoctorEmployeeId,
      clinic_id: clinicId,
      user_id: null,
      full_name: "Synthetic CRM Booking Doctor",
      employment_status: "ACTIVE",
      created_by: actorUserId,
      updated_by: actorUserId,
    });
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: bookingDoctorEmployeeId, branch_id: branchId });
    await db("doctor_profiles").insert({
      id: bookingDoctorId,
      clinic_id: clinicId,
      employee_id: bookingDoctorEmployeeId,
      specialty: "GENERAL_DENTISTRY",
      status: "ACTIVE",
    });
    await db("doctor_schedule_versions").insert({
      id: scheduleVersionId,
      clinic_id: clinicId,
      doctor_id: bookingDoctorId,
      effective_from: "2026-10-01",
      revision: 1,
      created_by: actorUserId,
    });
    await db("doctor_weekly_intervals").insert(Array.from({ length: 7 }, (_, index) => ({
      id: randomUUID(),
      clinic_id: clinicId,
      schedule_version_id: scheduleVersionId,
      branch_id: branchId,
      weekday_iso: index + 1,
      start_minute: 960,
      end_minute: 1320,
    })));
    context = {
      user: { id: actorUserId, username: "crm-test", email: "crm@test.invalid", name: "CRM Test", initials: "CT", status: "ACTIVE" },
      clinic: { id: clinicId, name: "Class Dent" },
      branches: [{ id: branchId, name: "Test Branch" }],
      roles: ["CALL_CENTER"],
      permissions: ["leads.view", "leads.create", "leads.update", "leads.communicate", "leads.close", "leads.reopen", "leads.convert", "appointments.create"],
    };
  });

  afterAll(async () => {
    await db("employees").where({ id: assignedEmployeeId }).update({ employment_status: assignedEmployeeOriginalStatus });
    await db("users").where({ id: assignedUserId }).update({ status: assignedUserOriginalStatus });
    if (!assignedEmployeeHadBranch) {
      await db("employee_branches").where({ employee_id: assignedEmployeeId, branch_id: branchId }).delete();
    }
    if (!assignedUserHadRole) {
      await db("user_roles").where({ user_id: assignedUserId, role_id: callCenterRoleId }).delete();
    }
    await db.destroy();
  });

  it("keeps shared-phone Leads separate while enforcing the approved lifecycle", async () => {
    const sharedPhone = "201000009991";
    const rows = ["أسرة اختبار أولى", "أسرة اختبار ثانية"].map((fullName, index) => ({
      id: randomUUID(),
      clinic_id: clinicId,
      branch_id: branchId,
      full_name: fullName,
      phone: "01000009991",
      normalized_phone: sharedPhone,
      acquisition_source: "اختبار معزول",
      status: "NEW",
      version: 1,
      idempotency_key: `crm-shared-phone-${index}-${randomUUID()}`,
      created_by: actorUserId,
      updated_by: actorUserId,
    }));
    leadIds.push(...rows.map((row) => row.id));

    await expect(db("crm_leads").insert(rows).returning("id")).resolves.toHaveLength(2);
    await expect(
      db("crm_leads").where({ id: rows[0].id }).update({ status: "CLOSED" }),
    ).rejects.toThrow();
    await expect(
      db("crm_leads")
        .where({ id: rows[0].id })
        .update({ status: "CLOSED", closed_reason: "طلب إيقاف المتابعة", closed_at: db.fn.now(), closed_by: actorUserId }),
    ).resolves.toBe(1);
    await expect(
      db("crm_leads").where({ id: rows[1].id }).update({ status: "UNKNOWN" }),
    ).rejects.toThrow();
  });

  it("maps Lead permissions only to OWNER and CALL_CENTER roles", async () => {
    const leadPermissions = await db("permissions")
      .select("id", "code")
      .whereIn("code", [
        "leads.view",
        "leads.create",
        "leads.update",
        "leads.communicate",
        "leads.close",
        "leads.reopen",
        "leads.convert",
      ]);
    expect(leadPermissions).toHaveLength(7);

    const roleCodes = await db("role_permissions as role_permission")
      .distinct("role.code")
      .join("roles as role", "role.id", "role_permission.role_id")
      .where({ "role.clinic_id": clinicId })
      .whereIn("role_permission.permission_id", leadPermissions.map((permission) => permission.id))
      .orderBy("role.code")
      .pluck("role.code");
    expect(roleCodes).toEqual(["CALL_CENTER", "OWNER"]);

    const crm = service();
    const assignees = await crm.assignees(context);
    expect(assignees).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: assignedEmployeeId, name: assignedEmployeeName, branchIds: expect.arrayContaining([branchId]) }),
    ]));
  });

  it("creates, searches, communicates, closes, and reopens a branch-scoped Lead", async () => {
    const crm = service();
    const idempotencyKey = `crm-flow-${randomUUID()}`;
    const created = await crm.create(context, {
      branchId,
      fullName: "عميل محتمل للاختبار",
      phone: "01000008881",
      acquisitionSource: "INSTAGRAM",
      assignedEmployeeId,
      identityConfirmed: true,
      idempotencyKey,
    });
    leadIds.push(created.lead.id);
    expect(created.lead).toMatchObject({ status: "NEW", branchId, fullName: "عميل محتمل للاختبار" });
    expect((await crm.list(context, { search: "08881", status: "NEW", page: 1, limit: 20 })).items).toHaveLength(1);

    const contacted = await crm.communicate(context, created.lead.id, {
      channel: "CALL",
      outcome: "NO_ANSWER",
      note: "لم يتم الرد",
      idempotencyKey: `crm-contact-${randomUUID()}`,
      expectedVersion: created.lead.version,
    });
    expect(contacted.lead).toMatchObject({ status: "ACTIVE", nextFollowUpAt: null });
    expect(contacted.communication.outcome).toBe("NO_ANSWER");
    const operationalQueue = await crm.list(context, { status: "ACTIVE", page: 1, limit: 20 });
    expect(operationalQueue.items.find((item) => item.id === created.lead.id)).toMatchObject({
      assignedEmployeeName,
      latestOutcome: "NO_ANSWER",
    });

    const closed = await crm.close(context, created.lead.id, {
      reason: "انتهت المتابعة بناءً على طلب العميل",
      expectedVersion: contacted.lead.version,
    });
    expect(closed.status).toBe("CLOSED");

    const reopened = await crm.reopen(context, created.lead.id, { expectedVersion: closed.version });
    expect(reopened.status).toBe("ACTIVE");
    const auditActions = await db("audit_logs").where({ entity_id: created.lead.id }).orderBy("created_at").pluck("action");
    expect(auditActions).toEqual(expect.arrayContaining(["LEAD_CREATED", "LEAD_CONTACT_RECORDED", "LEAD_CLOSED", "LEAD_REOPENED"]));
    await expect(crm.get({ ...context, branches: [{ id: randomUUID(), name: "Other Branch" }] }, created.lead.id)).rejects.toMatchObject({ statusCode: 404, code: "LEAD_NOT_FOUND" });
    await expect(crm.get({ ...context, clinic: { id: randomUUID(), name: "Other Clinic" } }, created.lead.id)).rejects.toMatchObject({ statusCode: 404, code: "LEAD_NOT_FOUND" });
  });

  it("keeps follow-up outcomes append-only and respects do-not-contact", async () => {
    const crm = service();
    const created = await crm.create(context, { branchId, fullName: "متابعة عميل للاختبار", phone: "01000008884", acquisitionSource: "إحالة", identityConfirmed: true, idempotencyKey: `crm-followup-${randomUUID()}` });
    leadIds.push(created.lead.id);
    const key = `crm-followup-contact-${randomUUID()}`;
    const followed = await crm.communicate(context, created.lead.id, { channel: "WHATSAPP", outcome: "FOLLOW_UP_REQUIRED", reason: "طلب التواصل الأسبوع القادم", nextFollowUpAt: "2030-01-10T10:00:00.000Z", idempotencyKey: key, expectedVersion: created.lead.version });
    const retry = await crm.communicate(context, created.lead.id, { channel: "WHATSAPP", outcome: "FOLLOW_UP_REQUIRED", reason: "طلب التواصل الأسبوع القادم", nextFollowUpAt: "2030-01-10T10:00:00.000Z", idempotencyKey: key, expectedVersion: created.lead.version });
    expect(retry.communication.id).toBe(followed.communication.id);
    expect((await crm.list(context, { followUp: "UPCOMING", page: 1, limit: 20 })).items.map((item) => item.id)).toContain(created.lead.id);
    const stopped = await crm.communicate(context, created.lead.id, { channel: "CALL", outcome: "DO_NOT_CONTACT", reason: "طلب عدم التواصل", idempotencyKey: `crm-dnc-${randomUUID()}`, expectedVersion: followed.lead.version });
    expect(stopped.lead).toMatchObject({ status: "CLOSED", doNotContact: true, nextFollowUpAt: null });
    await expect(crm.reopen(context, created.lead.id, { expectedVersion: stopped.lead.version })).rejects.toMatchObject({ code: "LEAD_DO_NOT_CONTACT" });
    expect((await crm.get(context, created.lead.id)).communications).toHaveLength(2);
    expect(await db("audit_logs").where({ entity_id: created.lead.id }).pluck("action")).toEqual(expect.arrayContaining(["LEAD_CONTACT_RECORDED", "LEAD_CLOSED"]));
  });

  it("enforces Lead permissions at the API boundary", async () => {
    const crm = service();
    const app = express();
    app.use(express.json());
    app.use("/api/crm", createCrmRouter({
      authenticateRequest: async (token: string) => ({
        context: token === "allowed" ? context : { ...context, roles: ["CONFIRMATION_AGENT"], permissions: [] },
        sessionId: randomUUID(),
      }),
    }, crm));
    app.use(errorMiddleware);
    await request(app).get("/api/crm/leads").set("authorization", "Bearer denied").expect(403);
    const response = await request(app).post("/api/crm/leads").set("authorization", "Bearer allowed").send({
      branchId,
      fullName: "عميل API للاختبار",
      phone: "01000008882",
      acquisitionSource: "FACEBOOK",
      identityConfirmed: true,
      idempotencyKey: `crm-api-${randomUUID()}`,
    }).expect(201);
    leadIds.push(response.body.data.lead.id);
    expect(response.body.data.lead).toMatchObject({ status: "NEW", identityVerified: true });
  });

  it("converts a Lead to one branch-provenanced Patient without fabricating operations", async () => {
    const crm = service();
    const created = await crm.create(context, {
      branchId,
      fullName: "تحويل عميل للاختبار",
      phone: "01000008883",
      acquisitionSource: "إعلان رقمي",
      identityConfirmed: true,
      idempotencyKey: `crm-convert-${randomUUID()}`,
    });
    leadIds.push(created.lead.id);
    const converted = await crm.convert(context, created.lead.id, {
      mode: "CREATE_NEW",
      allowPossibleDuplicate: true,
      expectedVersion: created.lead.version,
    });
    expect(converted.lead).toMatchObject({ status: "CONVERTED", patientId: converted.patient.id });
    expect(converted.patient.fileNumber).toBeNull();
    const retry = await crm.convert(context, created.lead.id, { mode: "CREATE_NEW", allowPossibleDuplicate: true, expectedVersion: created.lead.version });
    expect(retry.patient.id).toBe(converted.patient.id);
    expect(await db("patient_registration_origins").where({ clinic_id: clinicId, patient_id: converted.patient.id, branch_id: branchId }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("appointments").where({ clinic_id: clinicId, patient_id: converted.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("visits").where({ clinic_id: clinicId, patient_id: converted.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("charges").where({ clinic_id: clinicId, patient_id: converted.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });

    const doctor = await db("doctor_profiles").where({ clinic_id: clinicId, status: "ACTIVE" }).first<{ id: string }>("id");
    expect(doctor).toBeTruthy();
    const appointmentId = randomUUID();
    await db("appointments").insert({
      id: appointmentId, clinic_id: clinicId, branch_id: branchId, patient_id: converted.patient.id, doctor_id: doctor!.id,
      planned_start_at: new Date("2027-01-10T10:00:00.000Z"), planned_end_at: new Date("2027-01-10T10:30:00.000Z"),
      planned_duration_minutes: 30, source: "CALL_CENTER", purpose: "DENTAL_EXAM", journey_state: "NOT_STARTED",
      idempotency_key: `crm-booking-${appointmentId}`, created_by: actorUserId,
    });
    const booked = await crm.communicate(context, created.lead.id, {
      channel: "CALL", outcome: "BOOKED", appointmentId, idempotencyKey: `crm-booked-${appointmentId}`,
      expectedVersion: converted.lead.version,
    });
    expect(booked.lead.status).toBe("CONVERTED");
    expect(booked.communication).toMatchObject({ outcome: "BOOKED", appointmentId });
  });

  it("associates an authorized existing Patient and converges concurrent new-Patient conversion", async () => {
    const patients = createPatientModule();
    const crm = service();
    const existing = await patients.create(context, { fullName: "مريض موجود للربط", phone: "01000008885", registrationBranchId: branchId, idempotencyKey: `crm-existing-${randomUUID()}` });
    const lead = await crm.create(context, { branchId, fullName: "مريض موجود للربط", phone: "01000008885", acquisitionSource: "اتصال", identityConfirmed: true, idempotencyKey: `crm-link-${randomUUID()}` });
    leadIds.push(lead.lead.id);
    expect(lead.duplicateCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "PATIENT", id: existing.patient.id, reasons: expect.arrayContaining(["SAME_PHONE"]) }),
    ]));
    const linked = await crm.convert(context, lead.lead.id, { mode: "EXISTING", patientId: existing.patient.id, expectedVersion: lead.lead.version });
    expect(linked.patient.id).toBe(existing.patient.id);

    const concurrentLead = await crm.create(context, { branchId, fullName: "تحويل متزامن للاختبار", phone: "01000008886", acquisitionSource: "إعلان", identityConfirmed: true, idempotencyKey: `crm-concurrent-${randomUUID()}` });
    leadIds.push(concurrentLead.lead.id);
    await expect(crm.update(context, concurrentLead.lead.id, {
      fullName: "تحديث بإصدار قديم",
      expectedVersion: concurrentLead.lead.version + 99,
    })).rejects.toMatchObject({ code: "LEAD_VERSION_CONFLICT" });
    expect(await db("crm_leads").where({ id: concurrentLead.lead.id }).first("full_name", "version"))
      .toMatchObject({ full_name: concurrentLead.lead.fullName, version: concurrentLead.lead.version });
    const results = await Promise.all([
      crm.convert(context, concurrentLead.lead.id, { mode: "CREATE_NEW", allowPossibleDuplicate: true, expectedVersion: concurrentLead.lead.version }),
      crm.convert(context, concurrentLead.lead.id, { mode: "CREATE_NEW", allowPossibleDuplicate: true, expectedVersion: concurrentLead.lead.version }),
    ]);
    expect(results[0].patient.id).toBe(results[1].patient.id);
    expect(await db("patients").where({ clinic_id: clinicId, normalized_phone: "201000008886" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });

    const [conflictingPatientA, conflictingPatientB] = await Promise.all([
      patients.create(context, { fullName: "مريض تعارض أول", phone: "01000008893", registrationBranchId: branchId, idempotencyKey: `crm-conflict-patient-a-${randomUUID()}` }),
      patients.create(context, { fullName: "مريض تعارض ثان", phone: "01000008894", registrationBranchId: branchId, idempotencyKey: `crm-conflict-patient-b-${randomUUID()}` }),
    ]);
    const conflictingLead = await crm.create(context, {
      branchId,
      fullName: "تحويل متعارض للاختبار",
      phone: "01000008895",
      acquisitionSource: "اختبار تعارض",
      identityConfirmed: true,
      idempotencyKey: `crm-conflicting-convert-${randomUUID()}`,
    });
    leadIds.push(conflictingLead.lead.id);
    const conflictingResults = await Promise.allSettled([
      crm.convert(context, conflictingLead.lead.id, { mode: "EXISTING", patientId: conflictingPatientA.patient.id, expectedVersion: conflictingLead.lead.version }),
      crm.convert(context, conflictingLead.lead.id, { mode: "EXISTING", patientId: conflictingPatientB.patient.id, expectedVersion: conflictingLead.lead.version }),
    ]);
    expect(conflictingResults.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(conflictingResults.filter((result) => result.status === "rejected")).toHaveLength(1);
    const finalLink = await db("crm_leads").where({ id: conflictingLead.lead.id }).first<{ patient_id: string }>("patient_id");
    expect([conflictingPatientA.patient.id, conflictingPatientB.patient.id]).toContain(finalLink!.patient_id);
  });

  it("rolls back Patient and registration provenance when conversion fails after Patient registration", async () => {
    const failingUnitOfWork: CrmUnitOfWork = {
      execute: (work) => db.transaction(async (trx) => {
        const adapter = new PatientRegistrationAdapter(createPatientModule(trx), new KnexPatientRepository(trx));
        const failAfterRegistration: PatientRegistration = {
          async createFromLead(auth, lead, allowPossibleDuplicate) {
            await adapter.createFromLead(auth, lead, allowPossibleDuplicate);
            throw new Error("INJECTED_AFTER_PATIENT_REGISTRATION");
          },
          getAuthorizedExisting: (...args) => adapter.getAuthorizedExisting(...args),
        };
        return work({ leads: new KnexLeadRepository(trx), patients: failAfterRegistration, bookings: new JourneyLeadBookingAdapter(trx) });
      }),
    };
    const crm = service(new KnexLeadRepository(), failingUnitOfWork);
    const created = await crm.create(context, {
      branchId,
      fullName: "تحويل ذري للاختبار",
      phone: "01000008887",
      acquisitionSource: "اختبار فشل ذري",
      identityConfirmed: true,
      idempotencyKey: `crm-atomic-convert-${randomUUID()}`,
    });
    leadIds.push(created.lead.id);

    await expect(crm.convert(context, created.lead.id, {
      mode: "CREATE_NEW",
      allowPossibleDuplicate: true,
      expectedVersion: created.lead.version,
    })).rejects.toThrow("INJECTED_AFTER_PATIENT_REGISTRATION");

    expect(await db("patients").where({ clinic_id: clinicId, normalized_phone: "201000008887" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("patient_registration_origins").where({ clinic_id: clinicId, idempotency_key: `crm-lead-${created.lead.id}` }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("crm_leads").where({ id: created.lead.id }).first("status", "patient_id")).toMatchObject({ status: "NEW", patient_id: null });
  });

  const auditFailingService = () => {
    const failingUnitOfWork: CrmUnitOfWork = {
      execute: (work) => db.transaction((trx) => {
        const transactional = new KnexLeadRepository(trx);
        const repository = new Proxy(transactional, {
          get(target, property, receiver) {
            if (property === "audit") return async () => { throw new Error("INJECTED_AUDIT_FAILURE"); };
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }) as LeadRepository;
        return work({
          leads: repository,
          patients: new PatientRegistrationAdapter(createPatientModule(trx), new KnexPatientRepository(trx)),
          bookings: new JourneyLeadBookingAdapter(trx),
        });
      }),
    };
    return service(new KnexLeadRepository(), failingUnitOfWork);
  };

  it("rolls back every Lead lifecycle mutation when its mandatory audit write fails", async () => {
    const creator = service();
    const failing = auditFailingService();

    const createKey = `crm-audit-create-${randomUUID()}`;
    await expect(failing.create(context, {
      branchId,
      fullName: "فشل تدقيق الإنشاء",
      phone: "01000008890",
      acquisitionSource: "اختبار تدقيق",
      idempotencyKey: createKey,
    })).rejects.toThrow("INJECTED_AUDIT_FAILURE");
    expect(await db("crm_leads").where({ clinic_id: clinicId, idempotency_key: createKey }).first("id")).toBeUndefined();

    const updatedCandidate = await creator.create(context, {
      branchId,
      fullName: "فشل تدقيق التحديث",
      phone: "01000008891",
      acquisitionSource: "اختبار تدقيق",
      identityConfirmed: true,
      idempotencyKey: `crm-audit-update-${randomUUID()}`,
    });
    leadIds.push(updatedCandidate.lead.id);
    await expect(failing.update(context, updatedCandidate.lead.id, {
      fullName: "اسم يجب ألا يُحفظ",
      expectedVersion: updatedCandidate.lead.version,
    })).rejects.toThrow("INJECTED_AUDIT_FAILURE");
    expect(await db("crm_leads").where({ id: updatedCandidate.lead.id }).first("full_name", "version"))
      .toMatchObject({ full_name: updatedCandidate.lead.fullName, version: updatedCandidate.lead.version });

    await expect(failing.update(context, updatedCandidate.lead.id, {
      assignedEmployeeId,
      expectedVersion: updatedCandidate.lead.version,
    })).rejects.toThrow("INJECTED_AUDIT_FAILURE");
    expect(await db("crm_leads").where({ id: updatedCandidate.lead.id }).first("assigned_employee_id", "version"))
      .toMatchObject({ assigned_employee_id: null, version: updatedCandidate.lead.version });

    await expect(failing.communicate(context, updatedCandidate.lead.id, {
      channel: "CALL",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-audit-contact-${randomUUID()}`,
      expectedVersion: updatedCandidate.lead.version,
    })).rejects.toThrow("INJECTED_AUDIT_FAILURE");
    expect(await db("crm_lead_communications").where({ lead_id: updatedCandidate.lead.id }).count<{ count: string }>("* as count").first())
      .toMatchObject({ count: "0" });
    expect(await db("crm_leads").where({ id: updatedCandidate.lead.id }).first("status", "version"))
      .toMatchObject({ status: "NEW", version: updatedCandidate.lead.version });

    await expect(failing.close(context, updatedCandidate.lead.id, {
      reason: "اختبار فشل سجل التدقيق",
      expectedVersion: updatedCandidate.lead.version,
    })).rejects.toThrow("INJECTED_AUDIT_FAILURE");
    expect(await db("crm_leads").where({ id: updatedCandidate.lead.id }).first("status", "closed_at", "version"))
      .toMatchObject({ status: "NEW", closed_at: null, version: updatedCandidate.lead.version });

    const closed = await creator.close(context, updatedCandidate.lead.id, {
      reason: "إغلاق تمهيدي لاختبار reopen",
      expectedVersion: updatedCandidate.lead.version,
    });
    await expect(failing.reopen(context, updatedCandidate.lead.id, {
      expectedVersion: closed.version,
    })).rejects.toThrow("INJECTED_AUDIT_FAILURE");
    expect(await db("crm_leads").where({ id: updatedCandidate.lead.id }).first("status", "version"))
      .toMatchObject({ status: "CLOSED", version: closed.version });

    const convertCandidate = await creator.create(context, {
      branchId,
      fullName: "فشل تدقيق التحويل",
      phone: "01000008892",
      acquisitionSource: "اختبار تدقيق",
      identityConfirmed: true,
      idempotencyKey: `crm-audit-convert-${randomUUID()}`,
    });
    leadIds.push(convertCandidate.lead.id);
    await expect(failing.convert(context, convertCandidate.lead.id, {
      mode: "CREATE_NEW",
      allowPossibleDuplicate: true,
      expectedVersion: convertCandidate.lead.version,
    })).rejects.toThrow("INJECTED_AUDIT_FAILURE");
    expect(await db("patients").where({ clinic_id: clinicId, normalized_phone: "201000008892" }).count<{ count: string }>("* as count").first())
      .toMatchObject({ count: "0" });
    expect(await db("patient_registration_origins").where({ clinic_id: clinicId, idempotency_key: `crm-lead-${convertCandidate.lead.id}` }).count<{ count: string }>("* as count").first())
      .toMatchObject({ count: "0" });
    expect(await db("crm_leads").where({ id: convertCandidate.lead.id }).first("status", "patient_id", "version"))
      .toMatchObject({ status: "NEW", patient_id: null, version: convertCandidate.lead.version });
  });

  it("keeps a newly submitted identity outbound-restricted until staff explicitly confirms it", async () => {
    const crm = service();
    const idempotencyKey = `crm-unverified-create-${randomUUID()}`;
    const created = await crm.create(context, {
      branchId,
      fullName: "هوية غير مؤكدة للاختبار",
      phone: "01000007760",
      acquisitionSource: "اختبار تأكيد الهوية",
      idempotencyKey,
    });
    leadIds.push(created.lead.id);

    expect(created.lead).toMatchObject({ identityVerified: false, contactRestricted: true, contactRestrictionReason: "IDENTITY_UNVERIFIED" });
    await expect(crm.create(context, {
      branchId,
      fullName: "هوية غير مؤكدة للاختبار",
      phone: "01000007760",
      acquisitionSource: "اختبار تأكيد الهوية",
      identityConfirmed: true,
      idempotencyKey,
    })).rejects.toMatchObject({ code: "LEAD_IDEMPOTENCY_KEY_REUSED" });
    await expect(crm.communicate(context, created.lead.id, {
      channel: "CALL",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-unverified-outbound-${randomUUID()}`,
      expectedVersion: created.lead.version,
    })).rejects.toMatchObject({ code: "LEAD_IDENTITY_UNVERIFIED" });
    await expect(crm.communicate(context, created.lead.id, {
      direction: "INBOUND",
      channel: "CALL",
      outcome: "NO_BOOKING",
      reason: "اتصال وارد",
      idempotencyKey: `crm-unverified-inbound-${randomUUID()}`,
      expectedVersion: created.lead.version,
    })).resolves.toMatchObject({ communication: { direction: "INBOUND" } });
  });

  it("does not let cosmetic name changes bypass a verified person opt-out", async () => {
    const crm = service();
    const original = await crm.create(context, {
      branchId,
      fullName: "منى أحمد علي",
      phone: "+20 100 000 7761",
      acquisitionSource: "اختبار تطبيع الهوية",
      identityConfirmed: true,
      idempotencyKey: `crm-cosmetic-dnc-original-${randomUUID()}`,
    });
    leadIds.push(original.lead.id);
    await crm.communicate(context, original.lead.id, {
      channel: "CALL",
      outcome: "DO_NOT_CONTACT",
      reason: "طلب صريح بعدم التواصل",
      idempotencyKey: `crm-cosmetic-dnc-suppress-${randomUUID()}`,
      expectedVersion: original.lead.version,
    });

    const cosmeticDuplicate = await crm.create(context, {
      branchId,
      fullName: "  منى أحمد علي.  ",
      phone: "0020 100 000 7761",
      acquisitionSource: "اختبار تطبيع الهوية",
      identityConfirmed: true,
      idempotencyKey: `crm-cosmetic-dnc-duplicate-${randomUUID()}`,
    });
    leadIds.push(cosmeticDuplicate.lead.id);

    await expect(crm.communicate(context, cosmeticDuplicate.lead.id, {
      channel: "WHATSAPP",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-cosmetic-dnc-attempt-${randomUUID()}`,
      expectedVersion: cosmeticDuplicate.lead.version,
    })).rejects.toMatchObject({ code: "LEAD_DO_NOT_CONTACT" });
    const concurrentDuplicates = await Promise.all([
      crm.create(context, {
        branchId, fullName: "منى، أحمد علي", phone: "01000007761", acquisitionSource: "اختبار تطبيع متزامن",
        identityConfirmed: true, idempotencyKey: `crm-cosmetic-concurrent-a-${randomUUID()}`,
      }),
      crm.create(context, {
        branchId, fullName: "مـنى أحمـد على", phone: "+٢٠ ١٠٠ ٠٠٠ ٧٧٦١", acquisitionSource: "اختبار تطبيع متزامن",
        identityConfirmed: true, idempotencyKey: `crm-cosmetic-concurrent-b-${randomUUID()}`,
      }),
    ]);
    leadIds.push(...concurrentDuplicates.map(({ lead }) => lead.id));
    const blocked = await Promise.allSettled(concurrentDuplicates.map(({ lead }, index) => crm.communicate(context, lead.id, {
      channel: index === 0 ? "CALL" : "WHATSAPP",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-cosmetic-concurrent-attempt-${index}-${randomUUID()}`,
      expectedVersion: lead.version,
    })));
    expect(blocked.every((result) => result.status === "rejected" && (result.reason as { code?: string }).code === "LEAD_DO_NOT_CONTACT")).toBe(true);
    const subjects = await db("crm_contact_subjects")
      .where({ clinic_id: clinicId, normalized_phone: "201000007761" })
      .orderBy("created_at")
      .select("identity_key");
    expect(new Set(subjects.map((subject) => subject.identity_key)).size).toBe(1);
  });

  it("blocks a same-phone name variant until Owner documents consent for that exact identity", async () => {
    const crm = service();
    const ownerContext = { ...context, roles: ["OWNER"] };
    const original = await crm.create(context, {
      branchId,
      fullName: "شخص أوقف التواصل",
      phone: "01000007769",
      acquisitionSource: "اختبار رقم مشترك",
      identityConfirmed: true,
      idempotencyKey: `crm-shared-phone-original-${randomUUID()}`,
    });
    leadIds.push(original.lead.id);
    await crm.communicate(context, original.lead.id, {
      channel: "CALL",
      outcome: "DO_NOT_CONTACT",
      reason: "طلب صريح بعدم التواصل",
      idempotencyKey: `crm-shared-phone-suppress-${randomUUID()}`,
      expectedVersion: original.lead.version,
    });

    const distinctCandidate = await crm.create(context, {
      branchId,
      fullName: "شخص مختلف يستخدم الرقم",
      phone: "+20 100 000 7769",
      acquisitionSource: "اختبار رقم مشترك",
      identityConfirmed: true,
      idempotencyKey: `crm-shared-phone-distinct-${randomUUID()}`,
    });
    leadIds.push(distinctCandidate.lead.id);
    expect(distinctCandidate.lead).toMatchObject({
      contactRestricted: true,
      contactRestrictionReason: "IDENTITY_AMBIGUOUS",
    });
    const sharedPhoneList = await crm.list(context, { search: "01000007769", page: 1, limit: 20 });
    expect(sharedPhoneList.items.find((lead) => lead.id === distinctCandidate.lead.id)).toMatchObject({
      contactRestricted: true,
      contactRestrictionReason: "IDENTITY_AMBIGUOUS",
    });

    await expect(crm.communicate(context, distinctCandidate.lead.id, {
      channel: "CALL",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-shared-phone-blocked-${randomUUID()}`,
      expectedVersion: distinctCandidate.lead.version,
    })).rejects.toMatchObject({ code: "LEAD_CONTACT_IDENTITY_AMBIGUOUS" });

    await expect(crm.communicate(context, distinctCandidate.lead.id, {
      direction: "INBOUND",
      channel: "CALL",
      outcome: "NO_BOOKING",
      reason: "اتصال وارد من صاحب الهوية المختلفة",
      idempotencyKey: `crm-shared-phone-inbound-${randomUUID()}`,
      expectedVersion: distinctCandidate.lead.version,
    })).resolves.toMatchObject({ communication: { direction: "INBOUND" } });

    const restoration = await crm.restoreContactConsent(ownerContext, distinctCandidate.lead.id, {
      channel: "CALL",
      reason: "تم التحقق من أن صاحب الطلب شخص مستقل",
      consentProviderName: "شخص مختلف يستخدم الرقم",
      providerRelationship: "نفس الشخص",
      contactPurpose: "متابعة طلب الحجز",
      verificationMethod: "اتصال وارد موثق ومراجعة الهوية",
      idempotencyKey: `crm-shared-phone-restore-${randomUUID()}`,
      expectedVersion: distinctCandidate.lead.version + 1,
    });
    expect(restoration).toMatchObject({ eventType: "RESTORED", channel: "CALL" });

    await expect(crm.communicate(context, distinctCandidate.lead.id, {
      channel: "CALL",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-shared-phone-allowed-${randomUUID()}`,
      expectedVersion: distinctCandidate.lead.version + 1,
    })).resolves.toMatchObject({ communication: { outcome: "NO_ANSWER" } });
    await expect(new KnexLeadRepository().contactRestriction(clinicId, original.lead.id, "CALL"))
      .resolves.toMatchObject({ restricted: true, reason: "DO_NOT_CONTACT" });
    await expect(crm.communicate(context, original.lead.id, {
      channel: "CALL",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-shared-phone-original-still-blocked-${randomUUID()}`,
      expectedVersion: original.lead.version + 1,
    })).rejects.toMatchObject({ code: "LEAD_NOT_ACTIONABLE" });
  });

  it("never replays a consent restoration idempotency result across people", async () => {
    const crm = service();
    const ownerContext = { ...context, roles: ["OWNER"] };
    const leads = await Promise.all([
      crm.create(context, {
        branchId,
        fullName: "شخص موافقة أول",
        phone: "01000007762",
        acquisitionSource: "اختبار idempotency",
        identityConfirmed: true,
        idempotencyKey: `crm-consent-person-a-${randomUUID()}`,
      }),
      crm.create(context, {
        branchId,
        fullName: "شخص موافقة ثان",
        phone: "01000007763",
        acquisitionSource: "اختبار idempotency",
        identityConfirmed: true,
        idempotencyKey: `crm-consent-person-b-${randomUUID()}`,
      }),
    ]);
    leadIds.push(...leads.map(({ lead }) => lead.id));
    const suppressed = await Promise.all(leads.map(({ lead }, index) => crm.communicate(context, lead.id, {
      channel: "CALL",
      outcome: "DO_NOT_CONTACT",
      reason: "طلب إيقاف التواصل",
      idempotencyKey: `crm-consent-suppress-${index}-${randomUUID()}`,
      expectedVersion: lead.version,
    })));
    const sharedKey = `crm-consent-cross-person-${randomUUID()}`;
    const evidence = {
      channel: "CALL",
      reason: "موافقة موثقة",
      consentProviderName: "صاحب الرقم",
      providerRelationship: "نفس الشخص",
      contactPurpose: "متابعة الحجز",
      verificationMethod: "اتصال وارد موثق",
      idempotencyKey: sharedKey,
    };
    const restored = await crm.restoreContactConsent(ownerContext, leads[0].lead.id, {
      ...evidence,
      expectedVersion: suppressed[0].lead.version,
    });
    const retry = await crm.restoreContactConsent(ownerContext, leads[0].lead.id, {
      ...evidence,
      expectedVersion: suppressed[0].lead.version,
    });
    expect(retry.id).toBe(restored.id);

    await expect(crm.restoreContactConsent(ownerContext, leads[1].lead.id, {
      ...evidence,
      expectedVersion: suppressed[1].lead.version,
    })).rejects.toMatchObject({ code: "LEAD_CONSENT_IDEMPOTENCY_REUSED" });
  });

  it("binds consent restoration retries to subject, association, scope, actor, and canonical intent", async () => {
    const crm = service();
    const ownerContext = { ...context, roles: ["OWNER"] };
    const patients = createPatientModule();
    const created = await Promise.all([
      crm.create(context, {
        branchId, fullName: "صاحب موافقة مرتبط أول", phone: "01000007764", acquisitionSource: "اختبار موافقة",
        identityConfirmed: true, idempotencyKey: `crm-consent-bound-a-${randomUUID()}`,
      }),
      crm.create(context, {
        branchId, fullName: "صاحب موافقة مرتبط ثان", phone: "01000007765", acquisitionSource: "اختبار موافقة",
        identityConfirmed: true, idempotencyKey: `crm-consent-bound-b-${randomUUID()}`,
      }),
    ]);
    leadIds.push(...created.map(({ lead }) => lead.id));
    const linkedPatients = await Promise.all([
      patients.create(context, { fullName: "مريض موافقة أول", phone: "01000007764", registrationBranchId: branchId, idempotencyKey: `crm-consent-patient-a-${randomUUID()}` }),
      patients.create(context, { fullName: "مريض موافقة ثان", phone: "01000007765", registrationBranchId: branchId, idempotencyKey: `crm-consent-patient-b-${randomUUID()}` }),
    ]);
    const repository = new KnexLeadRepository();
    await Promise.all(created.map(({ lead }, index) => repository.attachContactSubjectPatient(clinicId, lead.id, linkedPatients[index].patient.id)));
    const suppressed = await Promise.all(created.map(({ lead }, index) => crm.communicate(context, lead.id, {
      channel: "CALL", outcome: "DO_NOT_CONTACT", reason: "طلب عدم التواصل",
      idempotencyKey: `crm-consent-bound-suppress-${index}-${randomUUID()}`, expectedVersion: lead.version,
    })));
    const key = `crm-consent-bound-retry-${randomUUID()}`;
    const evidence = {
      channel: "CALL",
      reason: "موافقة موثقة",
      consentProviderName: "صاحب الرقم",
      providerRelationship: "نفس الشخص",
      contactPurpose: "متابعة الحجز",
      verificationMethod: "اتصال وارد موثق",
      idempotencyKey: key,
      expectedVersion: suppressed[0].lead.version,
    };

    const [first, identicalConcurrent] = await Promise.all([
      crm.restoreContactConsent(ownerContext, created[0].lead.id, evidence),
      crm.restoreContactConsent(ownerContext, created[0].lead.id, {
        ...evidence,
        reason: "  موافقة   موثقة  ",
        contactPurpose: " متابعة  الحجز ",
      }),
    ]);
    expect(identicalConcurrent.id).toBe(first.id);
    expect(first).toMatchObject({
      leadId: created[0].lead.id,
      patientId: linkedPatients[0].patient.id,
      eventType: "RESTORED",
    });
    expect(await db("crm_contact_consent_events").where({ clinic_id: clinicId, idempotency_key: key }).count<{ count: string }>("* as count").first())
      .toMatchObject({ count: "1" });
    const subject = await db("crm_contact_subjects").where({ clinic_id: clinicId, lead_id: created[0].lead.id }).first<{ id: string }>("id");
    expect(first.subjectId).toBe(subject!.id);
    const audit = await db("audit_logs")
      .where({ clinic_id: clinicId, entity_id: created[0].lead.id, action: "LEAD_CONTACT_CONSENT_RESTORED" })
      .first<{ metadata: { subjectId: string; consentEventId: string; patientId: string } }>("metadata");
    expect(audit?.metadata).toMatchObject({ subjectId: subject!.id, consentEventId: first.id, patientId: linkedPatients[0].patient.id });

    for (const changed of [
      { ...evidence, contactPurpose: "متابعة العلاج" },
      { ...evidence, channel: "WHATSAPP" },
      { ...evidence, verificationMethod: "مراجعة داخل الفرع" },
    ]) {
      await expect(crm.restoreContactConsent(ownerContext, created[0].lead.id, changed))
        .rejects.toMatchObject({ code: "LEAD_CONSENT_IDEMPOTENCY_REUSED" });
    }
    await expect(crm.restoreContactConsent({ ...ownerContext, user: { ...ownerContext.user, id: assignedUserId } }, created[0].lead.id, evidence))
      .rejects.toMatchObject({ code: "LEAD_CONSENT_IDEMPOTENCY_REUSED" });
    await expect(crm.restoreContactConsent({ ...ownerContext, branches: [] }, created[0].lead.id, evidence))
      .rejects.toMatchObject({ code: "LEAD_NOT_FOUND" });
    await expect(crm.restoreContactConsent(context, created[0].lead.id, evidence))
      .rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });

    const crossKey = `crm-consent-bound-cross-${randomUUID()}`;
    const crossEvidence = { ...evidence, idempotencyKey: crossKey };
    const crossResults = await Promise.allSettled([
      crm.restoreContactConsent(ownerContext, created[0].lead.id, crossEvidence),
      crm.restoreContactConsent(ownerContext, created[1].lead.id, { ...crossEvidence, expectedVersion: suppressed[1].lead.version }),
    ]);
    expect(crossResults.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(crossResults.filter((result) => result.status === "rejected" && (result.reason as { code?: string }).code === "LEAD_CONSENT_IDEMPOTENCY_REUSED")).toHaveLength(1);
  });

  it("enforces consent restoration authorization and person binding through HTTP before replay disclosure", async () => {
    const crm = service();
    const ownerContext = { ...context, roles: ["OWNER"] };
    const leads = await Promise.all([
      crm.create(context, { branchId, fullName: "موافقة HTTP أول", phone: "01000007766", acquisitionSource: "اختبار HTTP", identityConfirmed: true, idempotencyKey: `crm-http-consent-a-${randomUUID()}` }),
      crm.create(context, { branchId, fullName: "موافقة HTTP ثان", phone: "01000007767", acquisitionSource: "اختبار HTTP", identityConfirmed: true, idempotencyKey: `crm-http-consent-b-${randomUUID()}` }),
    ]);
    leadIds.push(...leads.map(({ lead }) => lead.id));
    const suppressed = await Promise.all(leads.map(({ lead }, index) => crm.communicate(context, lead.id, {
      channel: "CALL", outcome: "DO_NOT_CONTACT", reason: "طلب عدم التواصل",
      idempotencyKey: `crm-http-consent-suppress-${index}-${randomUUID()}`, expectedVersion: lead.version,
    })));
    const app = express();
    app.use(express.json());
    app.use("/api/crm", createCrmRouter({
      authenticateRequest: async (token: string) => ({
        context: token === "owner" ? ownerContext : token === "branchless" ? { ...ownerContext, branches: [] } : context,
        sessionId: randomUUID(),
      }),
    }, crm));
    app.use(errorMiddleware);
    const key = `crm-http-consent-key-${randomUUID()}`;
    const body = {
      channel: "ALL", reason: "موافقة موثقة", consentProviderName: "صاحب الرقم", providerRelationship: "نفس الشخص",
      contactPurpose: "متابعة الحجز", verificationMethod: "اتصال وارد موثق", idempotencyKey: key,
      expectedVersion: suppressed[0].lead.version,
    };
    const restored = await request(app).post(`/api/crm/leads/${leads[0].lead.id}/contact-consent/restore`)
      .set("authorization", "Bearer owner").send(body).expect(200);
    expect(restored.body.data).toMatchObject({ leadId: leads[0].lead.id, eventType: "RESTORED" });
    await request(app).post(`/api/crm/leads/${leads[0].lead.id}/contact-consent/restore`)
      .set("authorization", "Bearer call-center").send(body).expect(403);
    await request(app).post(`/api/crm/leads/${leads[0].lead.id}/contact-consent/restore`)
      .set("authorization", "Bearer branchless").send(body).expect(404);
    const conflict = await request(app).post(`/api/crm/leads/${leads[1].lead.id}/contact-consent/restore`)
      .set("authorization", "Bearer owner").send({ ...body, expectedVersion: suppressed[1].lead.version }).expect(409);
    expect(conflict.body.error.code).toBe("LEAD_CONSENT_IDEMPOTENCY_REUSED");
  });

  it("rolls back consent event, state, identity verification, and audit when state persistence fails", async () => {
    const crm = service();
    const ownerContext = { ...context, roles: ["OWNER"] };
    const created = await crm.create(context, {
      branchId, fullName: "فشل ذري للموافقة", phone: "01000007768", acquisitionSource: "اختبار تراجع",
      identityConfirmed: true, idempotencyKey: `crm-consent-rollback-${randomUUID()}`,
    });
    leadIds.push(created.lead.id);
    const suppressed = await crm.communicate(context, created.lead.id, {
      channel: "CALL", outcome: "DO_NOT_CONTACT", reason: "طلب عدم التواصل",
      idempotencyKey: `crm-consent-rollback-suppress-${randomUUID()}`, expectedVersion: created.lead.version,
    });
    const key = `crm-consent-rollback-restore-${randomUUID()}`;
    await db.raw(`
      CREATE OR REPLACE FUNCTION crm_test_fail_consent_state_update() RETURNS trigger AS $$
      BEGIN
        IF NEW.last_event_id IS DISTINCT FROM OLD.last_event_id THEN
          RAISE EXCEPTION 'INJECTED_CONSENT_STATE_FAILURE';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER crm_test_fail_consent_state_update
      BEFORE UPDATE ON crm_contact_consent_states
      FOR EACH ROW EXECUTE FUNCTION crm_test_fail_consent_state_update();
    `);
    try {
      await expect(crm.restoreContactConsent(ownerContext, created.lead.id, {
        channel: "ALL", reason: "موافقة موثقة", consentProviderName: "صاحب الرقم", providerRelationship: "نفس الشخص",
        contactPurpose: "متابعة الحجز", verificationMethod: "اتصال وارد موثق", idempotencyKey: key,
        expectedVersion: suppressed.lead.version,
      })).rejects.toThrow("INJECTED_CONSENT_STATE_FAILURE");
    } finally {
      await db.raw("DROP TRIGGER IF EXISTS crm_test_fail_consent_state_update ON crm_contact_consent_states; DROP FUNCTION IF EXISTS crm_test_fail_consent_state_update();");
    }
    expect(await db("crm_contact_consent_events").where({ clinic_id: clinicId, idempotency_key: key }).first("id")).toBeUndefined();
    const subject = await db("crm_contact_subjects").where({ clinic_id: clinicId, lead_id: created.lead.id }).first("identity_key", "identity_verified_at");
    expect(subject.identity_verified_at).toBeTruthy();
    expect(await db("crm_contact_consent_states").where({ clinic_id: clinicId, identity_key: subject.identity_key }).first("call_allowed", "whatsapp_allowed"))
      .toMatchObject({ call_allowed: false, whatsapp_allowed: false });
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_id: created.lead.id, action: "LEAD_CONTACT_CONSENT_RESTORED" }).first("id")).toBeUndefined();
  });

  it("does not let an exact duplicate Lead bypass a person opt-out", async () => {
    const crm = service();
    const original = await crm.create(context, {
      branchId,
      fullName: "شخص رافض للتواصل",
      phone: "+20 100 000 8889",
      acquisitionSource: "اختبار موافقة",
      identityConfirmed: true,
      idempotencyKey: `crm-dnc-original-${randomUUID()}`,
    });
    leadIds.push(original.lead.id);
    await crm.communicate(context, original.lead.id, {
      channel: "CALL",
      outcome: "DO_NOT_CONTACT",
      reason: "طلب صريح بعدم التواصل",
      idempotencyKey: `crm-dnc-original-contact-${randomUUID()}`,
      expectedVersion: original.lead.version,
    });
    const linkedPatient = await createPatientModule().create(context, {
      fullName: original.lead.fullName,
      phone: original.lead.phone,
      registrationBranchId: branchId,
      idempotencyKey: `crm-dnc-linked-patient-${randomUUID()}`,
    });
    await new KnexLeadRepository().attachContactSubjectPatient(clinicId, original.lead.id, linkedPatient.patient.id);

    const duplicate = await crm.create(context, {
      branchId,
      fullName: "شخص رافض للتواصل",
      phone: "0020 100 000 8889",
      acquisitionSource: "اختبار تكرار",
      identityConfirmed: true,
      idempotencyKey: `crm-dnc-duplicate-${randomUUID()}`,
    });
    leadIds.push(duplicate.lead.id);

    await expect(crm.communicate(context, duplicate.lead.id, {
      channel: "WHATSAPP",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-dnc-bypass-${randomUUID()}`,
      expectedVersion: duplicate.lead.version,
    })).rejects.toMatchObject({ code: "LEAD_DO_NOT_CONTACT" });
    const concurrentBlocked = await Promise.allSettled([
      crm.communicate(context, duplicate.lead.id, { channel: "CALL", outcome: "NO_ANSWER", idempotencyKey: `crm-dnc-concurrent-a-${randomUUID()}`, expectedVersion: duplicate.lead.version }),
      crm.communicate(context, duplicate.lead.id, { channel: "WHATSAPP", outcome: "NO_ANSWER", idempotencyKey: `crm-dnc-concurrent-b-${randomUUID()}`, expectedVersion: duplicate.lead.version }),
    ]);
    expect(concurrentBlocked.every((result) => result.status === "rejected" && (result.reason as { code?: string }).code === "LEAD_DO_NOT_CONTACT")).toBe(true);

    await expect(crm.communicate(context, duplicate.lead.id, {
      direction: "INBOUND",
      channel: "CALL",
      outcome: "NO_BOOKING",
      reason: "اتصال وارد بدون إعادة موافقة",
      idempotencyKey: `crm-dnc-inbound-${randomUUID()}`,
      expectedVersion: duplicate.lead.version,
    })).resolves.toMatchObject({ communication: { direction: "INBOUND" } });
    await expect(crm.communicate(context, duplicate.lead.id, {
      channel: "CALL",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-dnc-still-blocked-${randomUUID()}`,
      expectedVersion: duplicate.lead.version + 1,
    })).rejects.toMatchObject({ code: "LEAD_DO_NOT_CONTACT" });

    const ownerContext = { ...context, roles: ["OWNER"] };
    const restorationInput = {
      channel: "ALL",
      reason: "موافقة جديدة موثقة",
      consentProviderName: "شخص رافض للتواصل",
      providerRelationship: "نفس الشخص",
      contactPurpose: "متابعة طلب حجز جديد",
      verificationMethod: "تأكيد هاتفي وارد",
      idempotencyKey: `crm-consent-restore-${randomUUID()}`,
      expectedVersion: duplicate.lead.version + 1,
    };
    await expect(crm.restoreContactConsent(context, duplicate.lead.id, restorationInput)).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    const restored = await crm.restoreContactConsent(ownerContext, duplicate.lead.id, {
      ...restorationInput,
    });
    expect(restored).toMatchObject({ eventType: "RESTORED", channel: "ALL" });
    expect(await db("audit_logs").where({ entity_id: duplicate.lead.id, action: "LEAD_CONTACT_CONSENT_RESTORED" }).first()).toBeTruthy();
    await expect(crm.communicate(context, duplicate.lead.id, {
      channel: "WHATSAPP",
      outcome: "NO_ANSWER",
      idempotencyKey: `crm-dnc-restored-contact-${randomUUID()}`,
      expectedVersion: duplicate.lead.version + 1,
    })).resolves.toMatchObject({ communication: { outcome: "NO_ANSWER" } });
  });

  it("recognizes shared-phone people separately without inferring a relationship", async () => {
    const crm = service();
    const sharedPhone = "01000007771";
    const first = await crm.create(context, {
      branchId, fullName: "أحمد نتيجة التعرف", phone: sharedPhone,
      acquisitionSource: "اختبار التعرف", identityConfirmed: true, idempotencyKey: `crm-recognize-a-${randomUUID()}`,
    });
    const second = await crm.create(context, {
      branchId, fullName: "منى نتيجة التعرف", phone: sharedPhone,
      acquisitionSource: "اختبار التعرف", identityConfirmed: true, idempotencyKey: `crm-recognize-b-${randomUUID()}`,
    });
    leadIds.push(first.lead.id, second.lead.id);
    const patient = await createPatientModule().create(context, {
      fullName: "مريض نتيجة التعرف",
      phone: sharedPhone,
      dateOfBirth: "1992-04-11",
      registrationBranchId: branchId,
      idempotencyKey: `crm-recognize-patient-${randomUUID()}`,
    });

    const recognized = await crm.recognize(context, { query: "+20 100 000 7771", branchId });
    expect(recognized.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "LEAD", id: first.lead.id, fullName: "أحمد نتيجة التعرف", displayReference: expect.stringMatching(/^LD-[0-9A-F]{8}$/) }),
      expect.objectContaining({ kind: "LEAD", id: second.lead.id, fullName: "منى نتيجة التعرف", displayReference: expect.stringMatching(/^LD-[0-9A-F]{8}$/) }),
      expect.objectContaining({ kind: "PATIENT", id: patient.patient.id, fullName: "مريض نتيجة التعرف", dateOfBirth: "1992-04-11" }),
    ]));
    expect(recognized.requiresIdentityConfirmation).toBe(true);
  });

  it("converts and books through one retry-safe transaction without fabricating clinical or financial rows", async () => {
    const crm = service();
    const availability = await createJourneyModule().nearestAvailability(context, {
      branchId, doctorId: bookingDoctorId, fromDate: "2026-10-29", purpose: "DENTAL_EXAM", lookahead: 30,
    });
    expect(availability.slots.length).toBeGreaterThan(1);
    const toLocal = (date: Date) => {
      const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
        .formatToParts(date).reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
      return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    };
    const created = await crm.create(context, {
      branchId, fullName: "حجز ذري للاختبار", phone: "01000007772", acquisitionSource: "اختبار حجز",
      identityConfirmed: true,
      idempotencyKey: `crm-atomic-book-lead-${randomUUID()}`,
    });
    leadIds.push(created.lead.id);
    const key = `crm-atomic-book-${randomUUID()}`;
    const input = {
      mode: "CREATE_NEW", allowPossibleDuplicate: true, expectedVersion: created.lead.version,
      branchId, doctorId: bookingDoctorId, startsLocal: toLocal(availability.slots[0].start),
      source: "CALL_CENTER", purpose: "DENTAL_EXAM", channel: "CALL", patientAgreed: true,
      idempotencyKey: key,
    };
    const booked = await crm.bookLead(context, created.lead.id, input);
    expect(booked.lead).toMatchObject({ status: "CONVERTED", patientId: booked.patient.id });
    expect(booked.communication).toMatchObject({ outcome: "BOOKED", appointmentId: booked.appointment.id });
    const retry = await crm.bookLead(context, created.lead.id, input);
    expect(retry.appointment.id).toBe(booked.appointment.id);
    expect(retry.patient.id).toBe(booked.patient.id);
    expect(await db("appointments").where({ clinic_id: clinicId, patient_id: booked.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    expect(await db("visits").where({ clinic_id: clinicId, patient_id: booked.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("charges").where({ clinic_id: clinicId, patient_id: booked.patient.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
  });

  it("rolls back Patient and Appointment when the mandatory booking audit fails", async () => {
    const creator = service();
    const availability = await createJourneyModule().nearestAvailability(context, {
      branchId, doctorId: bookingDoctorId, fromDate: "2026-10-29", purpose: "DENTAL_EXAM", lookahead: 30,
    });
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(availability.slots[0].start).reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
    const created = await creator.create(context, {
      branchId, fullName: "فشل حجز ذري للاختبار", phone: "01000007773", acquisitionSource: "اختبار تراجع حجز",
      identityConfirmed: true,
      idempotencyKey: `crm-failing-book-lead-${randomUUID()}`,
    });
    leadIds.push(created.lead.id);
    const failingUnitOfWork: CrmUnitOfWork = {
      execute: (work) => db.transaction((trx) => {
        const transactional = new KnexLeadRepository(trx);
        const repository = new Proxy(transactional, {
          get(target, property, receiver) {
            if (property === "audit") return async (...args: unknown[]) => {
              if (args[2] === "LEAD_CONVERTED") throw new Error("INJECTED_BOOKING_AUDIT_FAILURE");
              return transactional.audit(args[0] as string, args[1] as string, args[2] as string, args[3] as string, args[4] as string, args[5] as Record<string, unknown>);
            };
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }) as LeadRepository;
        return work({
          leads: repository,
          patients: new PatientRegistrationAdapter(createPatientModule(trx), new KnexPatientRepository(trx)),
          bookings: new JourneyLeadBookingAdapter(trx),
        });
      }),
    };
    const failing = service(new KnexLeadRepository(), failingUnitOfWork);
    await expect(failing.bookLead(context, created.lead.id, {
      mode: "CREATE_NEW", allowPossibleDuplicate: true, expectedVersion: created.lead.version,
      branchId, doctorId: bookingDoctorId, startsLocal: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`,
      source: "CALL_CENTER", purpose: "DENTAL_EXAM", channel: "CALL", patientAgreed: true,
      idempotencyKey: `crm-failing-book-${randomUUID()}`,
    })).rejects.toThrow("INJECTED_BOOKING_AUDIT_FAILURE");
    expect(await db("patients").where({ clinic_id: clinicId, normalized_phone: "201000007773" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    expect(await db("crm_leads").where({ id: created.lead.id }).first("status", "patient_id")).toMatchObject({ status: "NEW", patient_id: null });
  });
});
