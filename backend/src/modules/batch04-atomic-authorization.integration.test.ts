import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { db } from "../shared/database/knex";
import { AppError } from "../shared/errors/appError";
import { errorMiddleware } from "../shared/middleware/error.middleware";
import type { RequestAuthenticator } from "../shared/middleware/auth.middleware";
import type { AuthContext } from "./auth/auth.types";
import { KnexAuthRepository } from "./auth/infrastructure/knex-auth.repository";
import { CommunicationService } from "./communications/application/communication.service";
import { createCommunicationRouter } from "./communications/communication.routes";
import { DisabledMessageProvider } from "./communications/infrastructure/disabled-message-provider";
import { KnexCommunicationRepository } from "./communications/infrastructure/knex-communication.repository";
import { JourneyService } from "./journey/application/journey.service";
import { KnexJourneyRepository } from "./journey/infrastructure/knex-journey.repository";
import { createJourneyRouter } from "./journey/journey.routes";
import { OperationsService } from "./operations/application/operations.service";
import { KnexOperationsRepository } from "./operations/infrastructure/knex-operations.repository";
import { ScheduleService } from "./schedules/application/schedule.service";
import { KnexScheduleRepository } from "./schedules/infrastructure/knex-schedule.repository";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../scripts/test-database-guard") as {
  assertSafeTestDatabase: () => string;
};
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("P1 Batch 04 atomic mutation and communications containment", () => {
  const branchB = randomUUID();
  const users = {
    operatorA: randomUUID(),
    operatorWide: randomUUID(),
    assigneeB: randomUUID(),
    callCenterBasic: randomUUID(),
    callCenterOver: randomUUID(),
    confirmationOver: randomUUID(),
    doctorOver: randomUUID(),
    financeViewerOver: randomUUID(),
    ownerOperator: randomUUID(),
  };
  const operatorRole = randomUUID();
  const assigneeEmployee = randomUUID();
  const patientId = randomUUID();
  const outboundJobId = randomUUID();
  const permissionCodes = [
    "appointments.view",
    "checkout.complete",
    "followups.assign",
    "communications.view",
    "communications.create",
    "communications.reconcile",
    "communications.preferences.manage",
    "operations.work.view",
  ];
  const permissionIds: Record<string, string> = {};
  let clinicId = "";
  let branchA = "";
  let ownerId = "";
  let doctorId = "";
  const roleIds: Record<string, string> = {};
  let cached: Record<string, AuthContext> = {};
  let appointmentSequence = 0;

  const authRepository = new KnexAuthRepository();
  const journey = new JourneyService(
    new KnexJourneyRepository(db),
    new ScheduleService(new KnexScheduleRepository(db)),
    () => new Date("2026-11-15T10:00:00.000Z"),
  );
  const communications = new CommunicationService(
    new KnexCommunicationRepository(db),
    new DisabledMessageProvider(),
    () => new Date("2026-11-15T10:00:00.000Z"),
  );
  const authenticator: RequestAuthenticator = {
    async authenticateRequest(token) {
      const context = cached[token];
      if (!context) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      return { context, sessionId: `batch04-${token}` };
    },
  };
  const app = express();
  app.use(express.json());
  app.use("/api/journey", createJourneyRouter(authenticator, journey));
  app.use("/api/communications", createCommunicationRouter(authenticator, communications));
  app.use(errorMiddleware);

  const contextFor = async (userId: string) => {
    const context = await authRepository.getAuthContext(userId);
    if (!context?.isActive) throw new Error("Synthetic Batch 04 context is missing");
    return context;
  };

  const createAppointment = async (branchId: string) => {
    appointmentSequence += 1;
    const start = new Date(Date.UTC(2039, 0, 1, 8 + appointmentSequence, 0, 0));
    const [appointment] = await db("appointments")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        doctor_id: doctorId,
        planned_start_at: start,
        planned_end_at: new Date(start.getTime() + 30 * 60_000),
        planned_duration_minutes: 30,
        source: "RECEPTION",
        purpose: "GENERAL_FOLLOW_UP",
        journey_state: "COMPLETED",
        idempotency_key: `batch04-${randomUUID()}`,
        created_by: ownerId,
      })
      .returning("*");
    return appointment;
  };

  const createHandoff = async (branchId: string) => {
    const appointment = await createAppointment(branchId);
    const [visit] = await db("visits")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        appointment_id: appointment.id,
        patient_id: patientId,
        doctor_id: doctorId,
        status: "COMPLETED",
        started_at: appointment.planned_start_at,
        ended_at: appointment.planned_end_at,
      })
      .returning("*");
    const [handoff] = await db("reception_handoffs")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        visit_id: visit.id,
        appointment_id: appointment.id,
        patient_id: patientId,
        doctor_id: doctorId,
        diagnosis_summary: "Synthetic administrative summary",
        visit_summary: "Synthetic operational handoff",
        amount_due: "321.00",
        payment_notes: "Synthetic private payment note",
        created_by: ownerId,
      })
      .returning("*");
    return handoff;
  };

  const createFollowUp = async (branchId: string, assignedEmployeeId: string | null = assigneeEmployee) => {
    const [task] = await db("follow_up_tasks")
      .insert({
        clinic_id: clinicId,
        branch_id: branchId,
        patient_id: patientId,
        assigned_employee_id: assignedEmployeeId,
        due_date: "2026-11-15",
        reason: "Synthetic branch-owned follow-up",
        reason_type: "RECEPTION_REQUEST",
        specialization: "PROSTHODONTICS_OTHER",
        booking_purpose: "FOLLOW_UP",
        request_source: "RECEPTION_REQUEST",
        requested_by: users.operatorWide,
        created_by: users.operatorWide,
      })
      .returning("*");
    return task;
  };

  const restoreAuthorization = async () => {
    await db("user_branches")
      .insert([
        { clinic_id: clinicId, user_id: users.operatorA, branch_id: branchA },
        { clinic_id: clinicId, user_id: users.operatorWide, branch_id: branchA },
        { clinic_id: clinicId, user_id: users.operatorWide, branch_id: branchB },
        { clinic_id: clinicId, user_id: users.assigneeB, branch_id: branchB },
        { clinic_id: clinicId, user_id: users.callCenterBasic, branch_id: branchA },
        { clinic_id: clinicId, user_id: users.callCenterOver, branch_id: branchA },
        { clinic_id: clinicId, user_id: users.confirmationOver, branch_id: branchA },
        { clinic_id: clinicId, user_id: users.doctorOver, branch_id: branchA },
        { clinic_id: clinicId, user_id: users.financeViewerOver, branch_id: branchA },
        { clinic_id: clinicId, user_id: users.ownerOperator, branch_id: branchA },
      ])
      .onConflict(["user_id", "branch_id"])
      .ignore();
    await db("role_permissions")
      .insert(permissionCodes.map((code) => ({ clinic_id: clinicId, role_id: operatorRole, permission_id: permissionIds[code] })))
      .onConflict(["role_id", "permission_id"])
      .ignore();
    await db("role_permissions")
      .insert({ clinic_id: clinicId, role_id: roleIds.RECEPTION, permission_id: permissionIds["checkout.complete"] })
      .onConflict(["role_id", "permission_id"])
      .ignore();
  };

  beforeAll(async () => {
    const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
    clinicId = clinic.id;
    branchA = (await db("branches").where({ clinic_id: clinicId, code: "MAIN" }).first()).id;
    ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id;
    doctorId = (await db("doctor_profiles").where({ clinic_id: clinicId, status: "ACTIVE" }).first()).id;
    for (const role of await db("roles").select("id", "code").where({ clinic_id: clinicId }).whereIn("code", ["OWNER", "RECEPTION", "DOCTOR", "CALL_CENTER", "CONFIRMATION_AGENT", "FINANCE_VIEWER"])) {
      roleIds[role.code] = role.id;
    }
    expect(Object.keys(roleIds).sort()).toEqual(["CALL_CENTER", "CONFIRMATION_AGENT", "DOCTOR", "FINANCE_VIEWER", "OWNER", "RECEPTION"]);
    for (const permission of await db("permissions").select("id", "code").whereIn("code", permissionCodes)) {
      permissionIds[permission.code] = permission.id;
    }
    expect(Object.keys(permissionIds).sort()).toEqual([...permissionCodes].sort());

    await db("branches").insert({ id: branchB, clinic_id: clinicId, code: `B04_${branchB.slice(0, 8)}`, name: "Synthetic Batch 04 Branch B", is_active: true });
    await db("users").insert(Object.entries(users).map(([key, id]) => ({
      id,
      clinic_id: clinicId,
      username: `batch04.${key}.${id.slice(0, 8)}`,
      email: `batch04.${key}.${id.slice(0, 8)}@example.invalid`,
      display_name: `Synthetic Batch 04 ${key}`,
      status: "ACTIVE",
    })));
    await db("roles").insert({ id: operatorRole, clinic_id: clinicId, code: `B04_OPERATOR_${operatorRole.slice(0, 8)}`, name: "Synthetic Batch 04 Operator", is_active: true });
    await db("role_permissions").insert(permissionCodes.map((code) => ({ clinic_id: clinicId, role_id: operatorRole, permission_id: permissionIds[code] })));
    await db("user_roles").insert([
      { clinic_id: clinicId, user_id: users.operatorA, role_id: roleIds.RECEPTION },
      { clinic_id: clinicId, user_id: users.operatorA, role_id: operatorRole },
      { clinic_id: clinicId, user_id: users.operatorWide, role_id: roleIds.RECEPTION },
      { clinic_id: clinicId, user_id: users.operatorWide, role_id: operatorRole },
      { clinic_id: clinicId, user_id: users.assigneeB, role_id: roleIds.CALL_CENTER },
      { clinic_id: clinicId, user_id: users.callCenterBasic, role_id: roleIds.CALL_CENTER },
      { clinic_id: clinicId, user_id: users.callCenterOver, role_id: roleIds.CALL_CENTER },
      { clinic_id: clinicId, user_id: users.callCenterOver, role_id: operatorRole },
      { clinic_id: clinicId, user_id: users.confirmationOver, role_id: roleIds.CONFIRMATION_AGENT },
      { clinic_id: clinicId, user_id: users.confirmationOver, role_id: operatorRole },
      { clinic_id: clinicId, user_id: users.doctorOver, role_id: roleIds.DOCTOR },
      { clinic_id: clinicId, user_id: users.doctorOver, role_id: operatorRole },
      { clinic_id: clinicId, user_id: users.financeViewerOver, role_id: roleIds.FINANCE_VIEWER },
      { clinic_id: clinicId, user_id: users.financeViewerOver, role_id: operatorRole },
      { clinic_id: clinicId, user_id: users.ownerOperator, role_id: roleIds.OWNER },
    ]);
    await db("user_branches").insert([
      { clinic_id: clinicId, user_id: users.operatorA, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.operatorWide, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.operatorWide, branch_id: branchB },
      { clinic_id: clinicId, user_id: users.assigneeB, branch_id: branchB },
      { clinic_id: clinicId, user_id: users.callCenterBasic, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.callCenterOver, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.confirmationOver, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.doctorOver, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.financeViewerOver, branch_id: branchA },
      { clinic_id: clinicId, user_id: users.ownerOperator, branch_id: branchA },
    ]);
    await db("employees").insert({
      id: assigneeEmployee,
      clinic_id: clinicId,
      user_id: users.assigneeB,
      full_name: "Synthetic Batch 04 Assignee",
      employment_status: "ACTIVE",
      created_by: ownerId,
      updated_by: ownerId,
    });
    await db("employee_branches").insert({ clinic_id: clinicId, employee_id: assigneeEmployee, branch_id: branchB });
    await db("patients").insert({
      id: patientId,
      clinic_id: clinicId,
      file_number: `B04-${patientId.slice(0, 8)}`,
      full_name: "Synthetic Batch 04 Patient",
      phone: "01000000404",
      normalized_phone: "201000000404",
      status: "ACTIVE",
      created_by: ownerId,
      updated_by: ownerId,
    });

    const communicationSource = await createAppointment(branchB);
    await db("outbound_message_jobs").insert({
      id: outboundJobId,
      clinic_id: clinicId,
      branch_id: branchB,
      patient_id: patientId,
      source_type: "APPOINTMENT",
      source_id: communicationSource.id,
      source_version: String(communicationSource.version),
      channel: "WHATSAPP",
      template_code: "APPOINTMENT_REMINDER_24H",
      recipient_snapshot: "201000000404",
      consent_basis: "Synthetic stored consent",
      scheduled_for: "2039-01-01T07:00:00.000Z",
      status: "BLOCKED_CONFIGURATION",
      idempotency_key: "batch04-stored-message",
      created_by: users.operatorWide,
    });

    cached = {
      operatorA: await contextFor(users.operatorA),
      operatorWide: await contextFor(users.operatorWide),
      assigneeB: await contextFor(users.assigneeB),
      callCenterBasic: await contextFor(users.callCenterBasic),
      callCenterOver: await contextFor(users.callCenterOver),
      confirmationOver: await contextFor(users.confirmationOver),
      doctorOver: await contextFor(users.doctorOver),
      financeViewerOver: await contextFor(users.financeViewerOver),
      ownerOperator: await contextFor(users.ownerOperator),
      receptionNoPermission: {
        ...(await contextFor(users.operatorA)),
        permissions: (await contextFor(users.operatorA)).permissions.filter((permission) => permission !== "checkout.complete"),
      },
      crossClinic: {
        ...(await contextFor(users.operatorWide)),
        clinic: { id: randomUUID(), name: "Synthetic Other Clinic" },
      },
    };
  });

  afterEach(restoreAuthorization);
  afterAll(async () => {
    const userIds = Object.values(users);
    await db.transaction(async (trx) => {
      await trx("audit_logs").where({ clinic_id: clinicId }).whereIn("actor_user_id", userIds).delete();
      await trx("contact_attempts").where({ clinic_id: clinicId, patient_id: patientId }).delete();
      await trx("reception_handoffs").where({ clinic_id: clinicId, patient_id: patientId }).delete();
      await trx("follow_up_tasks").where({ clinic_id: clinicId, patient_id: patientId }).delete();
      await trx("outbound_message_events").where({ clinic_id: clinicId }).whereIn("job_id", trx("outbound_message_jobs").select("id").where({ clinic_id: clinicId, patient_id: patientId })).delete();
      await trx("outbound_message_jobs").where({ clinic_id: clinicId, patient_id: patientId }).delete();
      await trx("patient_communication_preferences").where({ clinic_id: clinicId, patient_id: patientId }).delete();
      await trx("visits").where({ clinic_id: clinicId, patient_id: patientId }).delete();
      await trx("appointments").where({ clinic_id: clinicId, patient_id: patientId }).delete();
      await trx("patients").where({ clinic_id: clinicId, id: patientId }).delete();
      await trx("employee_branches").where({ clinic_id: clinicId, employee_id: assigneeEmployee }).delete();
      await trx("employees").where({ clinic_id: clinicId, id: assigneeEmployee }).delete();
      await trx("user_branches").where({ clinic_id: clinicId }).whereIn("user_id", userIds).delete();
      await trx("user_roles").where({ clinic_id: clinicId }).whereIn("user_id", userIds).delete();
      await trx("role_permissions").where({ clinic_id: clinicId, role_id: operatorRole }).delete();
      await trx("users").where({ clinic_id: clinicId }).whereIn("id", userIds).delete();
      await trx("roles").where({ clinic_id: clinicId, id: operatorRole }).delete();
      await trx("branches").where({ clinic_id: clinicId, id: branchB }).delete();
    });
    await db.destroy();
  });

  it("BH-03 denies Branch B handoff acknowledgement before state or audit writes", async () => {
    const handoff = await createHandoff(branchB);
    const missingId = randomUUID();
    const beforeAudit = Number((await db("audit_logs").where({ entity_id: handoff.id }).count<{ count: string }>("* as count").first())?.count ?? 0);

    const denied = await request(app)
      .post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`)
      .set("Authorization", "Bearer operatorA")
      .send({ branchId: branchA });
    const missing = await request(app)
      .post(`/api/journey/operations/reception-handoffs/${missingId}/acknowledge`)
      .set("Authorization", "Bearer operatorA")
      .send({});

    expect(denied.status).toBe(404);
    expect(denied.body.error.code).toBe(missing.body.error.code);
    expect(await db("reception_handoffs").where({ id: handoff.id }).first()).toMatchObject({ status: "PENDING", acknowledged_by: null, acknowledged_at: null });
    expect(Number((await db("audit_logs").where({ entity_id: handoff.id }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(beforeAudit);
  });

  it("BH-03 allows an authorized stored-branch acknowledgement without contact-data disclosure", async () => {
    const handoff = await createHandoff(branchA);
    const response = await request(app)
      .post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`)
      .set("Authorization", "Bearer operatorA")
      .send({})
      .expect(200);
    expect(response.body.data).toMatchObject({ id: handoff.id, branch_id: branchA, status: "ACKNOWLEDGED" });
    expect(response.body.data).not.toHaveProperty("phone");
    expect(response.body.data).not.toHaveProperty("email");
    expect(response.body.data).not.toHaveProperty("address");
    expect(response.body.data).not.toHaveProperty("amount_due");
    expect(response.body.data).not.toHaveProperty("payment_notes");
    expect(response.body.data).not.toHaveProperty("acknowledged_by");
    expect(Number((await db("audit_logs").where({ action: "RECEPTION_HANDOFF_ACKNOWLEDGED", entity_id: handoff.id }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(1);
  });

  it.each([
    ["CALL_CENTER with appointments.view", "callCenterBasic"],
    ["CALL_CENTER with checkout.complete", "callCenterOver"],
    ["CONFIRMATION_AGENT with over-permissions", "confirmationOver"],
    ["DOCTOR with over-permissions", "doctorOver"],
    ["FINANCE_VIEWER with over-permissions", "financeViewerOver"],
    ["RECEPTION without checkout.complete", "receptionNoPermission"],
  ])("BH-03 denies %s without mutation or financial disclosure", async (_label, token) => {
    const handoff = await createHandoff(branchA);
    const response = await request(app)
      .post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(response.status).toBe(403);
    expect(JSON.stringify(response.body)).not.toContain("321.00");
    expect(JSON.stringify(response.body)).not.toContain("Synthetic private payment note");
    expect(await db("reception_handoffs").where({ id: handoff.id }).first()).toMatchObject({ status: "PENDING", acknowledged_by: null, acknowledged_at: null });
    expect(await db("audit_logs").where({ action: "RECEPTION_HANDOFF_ACKNOWLEDGED", entity_id: handoff.id })).toHaveLength(0);
  });

  it("BH-03 permits OWNER acknowledgement with the same safe response projection", async () => {
    const handoff = await createHandoff(branchA);
    const response = await request(app)
      .post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`)
      .set("Authorization", "Bearer ownerOperator")
      .send({})
      .expect(200);
    expect(response.body.data).toMatchObject({ id: handoff.id, status: "ACKNOWLEDGED" });
    expect(response.body.data).not.toHaveProperty("amount_due");
    expect(response.body.data).not.toHaveProperty("payment_notes");
    expect(await db("audit_logs").where({ action: "RECEPTION_HANDOFF_ACKNOWLEDGED", entity_id: handoff.id })).toHaveLength(1);
  });

  it("BH-03 restricts handoff listing to eligible roles and returns only operational fields", async () => {
    const handoff = await createHandoff(branchA);
    const otherBranchHandoff = await createHandoff(branchB);
    const denied = await request(app)
      .get("/api/journey/operations/reception-handoffs?status=PENDING")
      .set("Authorization", "Bearer callCenterOver");
    expect(denied.status).toBe(403);
    expect(JSON.stringify(denied.body)).not.toContain("321.00");
    expect(JSON.stringify(denied.body)).not.toContain("Synthetic private payment note");

    const allowed = await request(app)
      .get("/api/journey/operations/reception-handoffs?status=PENDING")
      .set("Authorization", "Bearer operatorA")
      .expect(200);
    const row = allowed.body.data.find((item: { id: string }) => item.id === handoff.id);
    expect(row).toMatchObject({ id: handoff.id, branch_id: branchA, status: "PENDING" });
    expect(allowed.body.data.some((item: { id: string }) => item.id === otherBranchHandoff.id)).toBe(false);
    expect(row).not.toHaveProperty("amount_due");
    expect(row).not.toHaveProperty("payment_notes");
    expect(row).not.toHaveProperty("acknowledged_by");
    expect(row).not.toHaveProperty("diagnosis_summary");
  });

  it("BH-03 rolls the acknowledgement back when its audit insert fails", async () => {
    const handoff = await createHandoff(branchB);
    const suffix = handoff.id.replaceAll("-", "");
    const trigger = `batch04_audit_${suffix}`;
    const fn = `batch04_audit_failure_${suffix}`;
    await db.raw(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$`);
    await db.raw(`CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.action = 'RECEPTION_HANDOFF_ACKNOWLEDGED' AND NEW.entity_id = '${handoff.id}'::uuid) EXECUTE FUNCTION ${fn}()`);
    try {
      await request(app)
        .post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`)
        .set("Authorization", "Bearer operatorWide")
        .send({})
        .expect(500);
      expect(await db("reception_handoffs").where({ id: handoff.id }).first()).toMatchObject({ status: "PENDING", acknowledged_by: null, acknowledged_at: null });
    } finally {
      await db.raw(`DROP TRIGGER IF EXISTS ${trigger} ON audit_logs`);
      await db.raw(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
  });

  it("BH-03 honors live branch and permission revocation even with a cached request context", async () => {
    const branchRevoked = await createHandoff(branchB);
    await db("user_branches").where({ user_id: users.operatorWide, branch_id: branchB }).delete();
    await request(app)
      .post(`/api/journey/operations/reception-handoffs/${branchRevoked.id}/acknowledge`)
      .set("Authorization", "Bearer operatorWide")
      .send({})
      .expect(404);
    expect(await db("reception_handoffs").where({ id: branchRevoked.id }).first()).toMatchObject({ status: "PENDING" });
    await restoreAuthorization();

    const permissionRevoked = await createHandoff(branchB);
    await db("role_permissions").whereIn("role_id", [operatorRole, roleIds.RECEPTION]).where({ permission_id: permissionIds["checkout.complete"] }).delete();
    await request(app)
      .post(`/api/journey/operations/reception-handoffs/${permissionRevoked.id}/acknowledge`)
      .set("Authorization", "Bearer operatorWide")
      .send({})
      .expect(404);
    expect(await db("reception_handoffs").where({ id: permissionRevoked.id }).first()).toMatchObject({ status: "PENDING" });
  });

  it("BH-03 commits one acknowledgement and one audit under concurrent retries", async () => {
    const handoff = await createHandoff(branchB);
    const calls = await Promise.all([
      request(app).post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`).set("Authorization", "Bearer operatorWide").send({}),
      request(app).post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`).set("Authorization", "Bearer operatorWide").send({}),
    ]);
    expect(calls.map((response) => response.status).sort()).toEqual([200, 404]);
    expect(await db("reception_handoffs").where({ id: handoff.id }).first()).toMatchObject({ status: "ACKNOWLEDGED", acknowledged_by: users.operatorWide });
    expect(Number((await db("audit_logs").where({ action: "RECEPTION_HANDOFF_ACKNOWLEDGED", entity_id: handoff.id }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(1);
  });

  it("BH-03 serializes an in-flight acknowledgement behind branch revocation and then denies it", async () => {
    const handoff = await createHandoff(branchB);
    const revocation = await db.transaction();
    let committed = false;
    try {
      await revocation("user_branches").where({ user_id: users.operatorWide, branch_id: branchB }).delete();
      const responsePromise = request(app)
        .post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`)
        .set("Authorization", "Bearer operatorWide")
        .send({})
        .then((response) => response);
      let blocked = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const activity = await db("pg_stat_activity")
          .select("wait_event_type")
          .whereRaw("query LIKE '%live_branch_mutation_authorization%'")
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
      expect(await db("reception_handoffs").where({ id: handoff.id }).first()).toMatchObject({ status: "PENDING" });
      expect(await db("audit_logs").where({ action: "RECEPTION_HANDOFF_ACKNOWLEDGED", entity_id: handoff.id })).toHaveLength(0);
    } finally {
      if (!committed) await revocation.rollback();
    }
  });

  it("BH-03 fails closed for a cross-clinic direct identifier", async () => {
    const handoff = await createHandoff(branchB);
    await request(app)
      .post(`/api/journey/operations/reception-handoffs/${handoff.id}/acknowledge`)
      .set("Authorization", "Bearer crossClinic")
      .send({})
      .expect(404);
    expect(await db("reception_handoffs").where({ id: handoff.id }).first()).toMatchObject({ status: "PENDING" });
  });

  it("BH-04 derives the stored task branch and denies forged cross-branch reassignment", async () => {
    const task = await createFollowUp(branchB);
    const response = await request(app)
      .patch(`/api/journey/follow-ups/${task.id}/assignee`)
      .set("Authorization", "Bearer operatorA")
      .send({ employeeId: null, branchId: branchA });
    expect(response.status).toBe(404);
    expect(await db("follow_up_tasks").where({ id: task.id }).first()).toMatchObject({ assigned_employee_id: assigneeEmployee });
    expect(await db("audit_logs").where({ action: "FOLLOW_UP_REASSIGNED", entity_id: task.id })).toHaveLength(0);
  });

  it("BH-04 allows a branch-authorized actor to clear a task owned by that branch", async () => {
    const task = await createFollowUp(branchA);
    const response = await request(app)
      .patch(`/api/journey/follow-ups/${task.id}/assignee`)
      .set("Authorization", "Bearer operatorA")
      .send({ employeeId: null })
      .expect(200);
    expect(response.body.data).toMatchObject({ id: task.id, branch_id: branchA, assigned_employee_id: null });
    expect(Number((await db("audit_logs").where({ action: "FOLLOW_UP_REASSIGNED", entity_id: task.id }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(1);
  });

  it("BH-04 honors live branch and permission revocation with no reassignment audit", async () => {
    const branchRevoked = await createFollowUp(branchB);
    await db("user_branches").where({ user_id: users.operatorWide, branch_id: branchB }).delete();
    await request(app)
      .patch(`/api/journey/follow-ups/${branchRevoked.id}/assignee`)
      .set("Authorization", "Bearer operatorWide")
      .send({ employeeId: null })
      .expect(404);
    expect(await db("follow_up_tasks").where({ id: branchRevoked.id }).first()).toMatchObject({ assigned_employee_id: assigneeEmployee });
    await restoreAuthorization();

    const permissionRevoked = await createFollowUp(branchB);
    await db("role_permissions").where({ role_id: operatorRole, permission_id: permissionIds["followups.assign"] }).delete();
    await request(app)
      .patch(`/api/journey/follow-ups/${permissionRevoked.id}/assignee`)
      .set("Authorization", "Bearer operatorWide")
      .send({ employeeId: null })
      .expect(404);
    expect(await db("follow_up_tasks").where({ id: permissionRevoked.id }).first()).toMatchObject({ assigned_employee_id: assigneeEmployee });
    expect(await db("audit_logs").where({ action: "FOLLOW_UP_REASSIGNED", entity_id: permissionRevoked.id })).toHaveLength(0);
  });

  it("BH-04 permits A+B assignment and makes concurrent identical retries audit-idempotent", async () => {
    const task = await createFollowUp(branchB, null);
    const calls = await Promise.all([
      request(app).patch(`/api/journey/follow-ups/${task.id}/assignee`).set("Authorization", "Bearer operatorWide").send({ employeeId: assigneeEmployee }),
      request(app).patch(`/api/journey/follow-ups/${task.id}/assignee`).set("Authorization", "Bearer operatorWide").send({ employeeId: assigneeEmployee }),
    ]);
    expect(calls.map((response) => response.status)).toEqual([200, 200]);
    expect(await db("follow_up_tasks").where({ id: task.id }).first()).toMatchObject({ assigned_employee_id: assigneeEmployee });
    expect(Number((await db("audit_logs").where({ action: "FOLLOW_UP_REASSIGNED", entity_id: task.id }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(1);
  });

  it("BH-04 rejects reassignment after the task has moved to a closed state", async () => {
    const task = await createFollowUp(branchB);
    await db("follow_up_tasks").where({ id: task.id }).update({
      status: "CANCELLED",
      completed_by: users.operatorWide,
      completed_at: "2026-11-15T09:59:00.000Z",
    });
    const response = await request(app)
      .patch(`/api/journey/follow-ups/${task.id}/assignee`)
      .set("Authorization", "Bearer operatorWide")
      .send({ employeeId: null });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("FOLLOW_UP_CLOSED");
    expect(await db("follow_up_tasks").where({ id: task.id }).first()).toMatchObject({ status: "CANCELLED", assigned_employee_id: assigneeEmployee });
    expect(await db("audit_logs").where({ action: "FOLLOW_UP_REASSIGNED", entity_id: task.id })).toHaveLength(0);
  });

  it("BH-04 fails closed for a cross-clinic direct task identifier", async () => {
    const task = await createFollowUp(branchB);
    await request(app)
      .patch(`/api/journey/follow-ups/${task.id}/assignee`)
      .set("Authorization", "Bearer crossClinic")
      .send({ employeeId: null })
      .expect(404);
    expect(await db("follow_up_tasks").where({ id: task.id }).first()).toMatchObject({ assigned_employee_id: assigneeEmployee });
  });

  it("BO-004 contains automated jobs at routes and direct service boundaries without revealing stored recipients", async () => {
    const before = {
      jobs: await db("outbound_message_jobs").where({ clinic_id: clinicId }).orderBy("id"),
      events: await db("outbound_message_events").where({ clinic_id: clinicId }).orderBy("id"),
      audits: await db("audit_logs").where({ clinic_id: clinicId, entity_type: "OUTBOUND_MESSAGE_JOB" }).orderBy("id"),
    };
    const blocked = [
      request(app).get("/api/communications/jobs").set("Authorization", "Bearer operatorWide"),
      request(app).post("/api/communications/jobs").set("Authorization", "Bearer operatorWide").send({ sourceType: "APPOINTMENT", sourceId: randomUUID(), sourceVersion: "1", channel: "WHATSAPP", templateCode: "APPOINTMENT_REMINDER_24H", scheduledFor: "2039-01-01T07:00:00.000Z", idempotencyKey: "batch04-blocked-new" }),
      request(app).post(`/api/communications/jobs/${outboundJobId}/process`).set("Authorization", "Bearer operatorWide").send({}),
    ];
    for (const response of await Promise.all(blocked)) {
      expect(response.status).toBe(410);
      expect(response.body.error.code).toBe("AUTOMATED_COMMUNICATIONS_DEFERRED");
      expect(response.body).not.toHaveProperty("data");
      expect(JSON.stringify(response.body)).not.toContain("201000000404");
    }
    await expect(communications.list(cached.operatorWide)).rejects.toMatchObject({ statusCode: 410, code: "AUTOMATED_COMMUNICATIONS_DEFERRED" });
    await expect(communications.create(cached.operatorWide, {})).rejects.toMatchObject({ statusCode: 410, code: "AUTOMATED_COMMUNICATIONS_DEFERRED" });
    await expect(communications.process(cached.operatorWide, outboundJobId)).rejects.toMatchObject({ statusCode: 410, code: "AUTOMATED_COMMUNICATIONS_DEFERRED" });
    expect(await db("outbound_message_jobs").where({ clinic_id: clinicId }).orderBy("id")).toEqual(before.jobs);
    expect(await db("outbound_message_events").where({ clinic_id: clinicId }).orderBy("id")).toEqual(before.events);
    expect(await db("audit_logs").where({ clinic_id: clinicId, entity_type: "OUTBOUND_MESSAGE_JOB" }).orderBy("id")).toEqual(before.audits);
  });

  it("BO-004 removes deferred automated jobs from the reachable Operations work-center projection", async () => {
    const work = await new OperationsService(
      new KnexOperationsRepository(db),
      () => new Date("2026-11-15T10:00:00.000Z"),
    ).list(cached.operatorWide);
    expect(work.items.filter((item) => item.sourceType === "MESSAGE_FAILURE")).toEqual([]);
    expect(JSON.stringify(work)).not.toContain(outboundJobId);
    expect(JSON.stringify(work)).not.toContain("201000000404");
  });

  it("BO-004 preserves contact consent and the manual Call Center follow-up workflow", async () => {
    const preference = await request(app)
      .put(`/api/communications/patients/${patientId}/preference`)
      .set("Authorization", "Bearer operatorWide")
      .send({ channel: "WHATSAPP", status: "OPTED_IN", source: "Synthetic explicit consent" })
      .expect(200);
    expect(preference.body.data).toMatchObject({ patient_id: patientId, consent_status: "OPTED_IN" });

    const task = await createFollowUp(branchB);
    const attempt = await request(app)
      .post(`/api/journey/follow-ups/${task.id}/contact-attempts`)
      .set("Authorization", "Bearer assigneeB")
      .send({ attemptId: randomUUID(), channel: "CALL", result: "NO_ANSWER", note: "Synthetic manual attempt" });
    expect(attempt.status, JSON.stringify(attempt.body)).toBe(201);
    expect(await db("contact_attempts").where({ follow_up_task_id: task.id })).toEqual([
      expect.objectContaining({ employee_id: assigneeEmployee, channel: "CALL", result: "NO_ANSWER" }),
    ]);
  });
});
