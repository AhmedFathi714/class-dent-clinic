import { randomUUID } from "node:crypto";
import express from "express";
import type { Knex } from "knex";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { AuthContext } from "../auth/auth.types";
import { KnexAuthRepository } from "../auth/infrastructure/knex-auth.repository";
import { DoctorService } from "../doctors/application/doctor.service";
import { createDoctorRouter } from "../doctors/doctor.routes";
import { KnexDoctorRepository } from "../doctors/infrastructure/knex-doctor.repository";
import { JourneyService } from "../journey/application/journey.service";
import { KnexJourneyRepository } from "../journey/infrastructure/knex-journey.repository";
import { ScheduleService } from "./application/schedule.service";
import { KnexScheduleRepository } from "./infrastructure/knex-schedule.repository";
import { createScheduleRouter } from "./schedule.routes";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

class DoctorLockBarrier {
  private reachedResolve!: () => void;
  private releaseResolve!: () => void;
  readonly reached = new Promise<void>((resolve) => { this.reachedResolve = resolve; });
  private readonly released = new Promise<void>((resolve) => { this.releaseResolve = resolve; });
  signalReached() { this.reachedResolve(); }
  release() { this.releaseResolve(); }
  waitForRelease() { return this.released; }
}

class BarrierJourneyRepository extends KnexJourneyRepository {
  constructor(private readonly runner: Knex | Knex.Transaction, private readonly barrier: DoctorLockBarrier) { super(runner); }
  override transaction<T>(work: (repository: KnexJourneyRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.runner && this.runner.isTransaction) return work(this);
    return (this.runner as Knex).transaction((trx) => work(new BarrierJourneyRepository(trx, this.barrier)));
  }
  override async lockBookableDoctor(clinicId: string, doctorId: string, branchId: string) {
    this.barrier.signalReached();
    await this.barrier.waitForRelease();
    return super.lockBookableDoctor(clinicId, doctorId, branchId);
  }
}

class AuthorizationLockBarrierRepository extends KnexJourneyRepository {
  constructor(private readonly runner: Knex | Knex.Transaction, private readonly barrier: DoctorLockBarrier) { super(runner); }
  override transaction<T>(work: (repository: KnexJourneyRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.runner && this.runner.isTransaction) return work(this);
    return (this.runner as Knex).transaction((trx) => work(new AuthorizationLockBarrierRepository(trx, this.barrier)));
  }
  override async lockAppointmentMutationAuthorization(clinicId: string, userId: string, branchId: string, permissionCode: string) {
    const authorized = await super.lockAppointmentMutationAuthorization(clinicId, userId, branchId, permissionCode);
    this.barrier.signalReached();
    await this.barrier.waitForRelease();
    return authorized;
  }
}

describe.skipIf(!enabled)("Doctor Schedule PostgreSQL integration", () => {
  const clinicA = randomUUID(); const clinicB = randomUUID();
  const branchA = randomUUID(); const branchA2 = randomUUID(); const branchB = randomUUID();
  const actorId = randomUUID(); const ownerGuardUserId = randomUUID(); const otherUserId = randomUUID();
  const employeeId = randomUUID(); const otherEmployeeId = randomUUID();
  const doctorId = randomUUID(); const otherDoctorId = randomUUID();
  const schedulerRoleId = randomUUID(); const restrictedRoleId = randomUUID();
  const now = new Date("2026-10-11T10:00:00.000Z");
  const service = new ScheduleService(new KnexScheduleRepository(db), undefined, () => new Date(now));
  let firstVersionId = ""; let exceptionId = ""; let availableOverrideId = "";

  const context = (permissions = ["doctor_schedules.view", "doctor_schedules.manage", "doctor_schedule_exceptions.manage"]): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: actorId, username: "schedule.owner", email: "schedule.owner@example.invalid", name: "Schedule Owner", initials: "S", status: "ACTIVE" },
    clinic: { id: clinicA, name: "Schedule A" }, branches: [{ id: branchA, name: "A" }, { id: branchA2, name: "A2" }], roles: ["OWNER"], permissions,
  });
  const interval = (branchId = branchA, weekdayIso = 1, startMinute = 960, endMinute = 1320) => ({ branchId, weekdayIso, startMinute, endMinute });
  const restoreActorAuthorization = async () => {
    await db.transaction(async (trx) => {
      await trx("user_roles").where({ clinic_id: clinicA, user_id: actorId }).delete();
      await trx("user_roles").insert({ clinic_id: clinicA, user_id: actorId, role_id: schedulerRoleId });
      await trx("user_branches").where({ clinic_id: clinicA, user_id: actorId }).delete();
      await trx("user_branches").insert([
        { clinic_id: clinicA, user_id: actorId, branch_id: branchA },
        { clinic_id: clinicA, user_id: actorId, branch_id: branchA2 },
      ]);
    });
  };

  beforeAll(async () => {
    await db("clinics").insert([
      { id: clinicA, name: "Schedule A", code: `SCHED_A_${clinicA.slice(0, 8)}`, timezone: "Africa/Cairo" },
      { id: clinicB, name: "Schedule B", code: `SCHED_B_${clinicB.slice(0, 8)}`, timezone: "Africa/Cairo" },
    ]);
    await db("branches").insert([
      { id: branchA, clinic_id: clinicA, name: "A", code: "A" }, { id: branchA2, clinic_id: clinicA, name: "A2", code: "A2" },
      { id: branchB, clinic_id: clinicB, name: "B", code: "B" },
    ]);
    await db("roles").insert([
      { id: schedulerRoleId, clinic_id: clinicA, code: "OWNER", name: "Schedule Owner" },
      { id: restrictedRoleId, clinic_id: clinicA, code: "FINANCE_VIEWER", name: "Restricted Viewer" },
    ]);
    const permissionRows = await db("permissions").select("id", "code").whereIn("code", [
      "users.manage", "appointments.create", "appointments.reschedule", "appointments.outcome.correct",
      "doctor_schedules.view", "doctor_schedules.manage", "doctor_schedule_exceptions.manage",
    ]);
    await db("role_permissions").insert(permissionRows.map((permission) => ({ clinic_id: clinicA, role_id: schedulerRoleId, permission_id: permission.id })));
    await db("users").insert([
      { id: actorId, clinic_id: clinicA, username: "schedule.owner", email: "schedule.owner@example.invalid", display_name: "Schedule Owner", password_hash: "test", status: "ACTIVE" },
      { id: ownerGuardUserId, clinic_id: clinicA, username: "schedule.owner.guard", email: "schedule.owner.guard@example.invalid", display_name: "Schedule Owner Guard", password_hash: "test", status: "ACTIVE" },
      { id: otherUserId, clinic_id: clinicB, username: "schedule.other", email: "schedule.other@example.invalid", display_name: "Other Doctor", password_hash: "test", status: "ACTIVE" },
    ]);
    await db("user_roles").insert([
      { clinic_id: clinicA, user_id: actorId, role_id: schedulerRoleId },
      { clinic_id: clinicA, user_id: ownerGuardUserId, role_id: schedulerRoleId },
    ]);
    await db("user_branches").insert([
      { clinic_id: clinicA, user_id: ownerGuardUserId, branch_id: branchA },
      { clinic_id: clinicA, user_id: ownerGuardUserId, branch_id: branchA2 },
      { clinic_id: clinicA, user_id: actorId, branch_id: branchA },
      { clinic_id: clinicA, user_id: actorId, branch_id: branchA2 },
    ]);
    await db("employees").insert([
      { id: employeeId, clinic_id: clinicA, user_id: actorId, full_name: "Schedule Doctor", employment_status: "ACTIVE", created_by: actorId, updated_by: actorId },
      { id: otherEmployeeId, clinic_id: clinicB, user_id: otherUserId, full_name: "Other Doctor", employment_status: "ACTIVE", created_by: otherUserId, updated_by: otherUserId },
    ]);
    await db("employee_branches").insert([
      { clinic_id: clinicA, employee_id: employeeId, branch_id: branchA }, { clinic_id: clinicA, employee_id: employeeId, branch_id: branchA2 },
      { clinic_id: clinicB, employee_id: otherEmployeeId, branch_id: branchB },
    ]);
    await db("doctor_profiles").insert([
      { id: doctorId, clinic_id: clinicA, employee_id: employeeId, status: "ACTIVE" },
      { id: otherDoctorId, clinic_id: clinicB, employee_id: otherEmployeeId, status: "ACTIVE" },
    ]);
    await db("clinic_booking_window_versions").insert([
      { id: randomUUID(), clinic_id: clinicA, effective_from: "2026-10-11", revision: 1, start_minute: 720, end_minute: 1320, created_by: actorId },
      { id: randomUUID(), clinic_id: clinicB, effective_from: "2026-10-11", revision: 1, start_minute: 720, end_minute: 1320, created_by: otherUserId },
    ]);
  });

  afterAll(async () => {
    await db("security_audit_events").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("appointment_outcome_corrections").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("appointment_history").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("appointments").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("patients").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("audit_logs").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_schedule_exceptions").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_weekly_intervals").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_schedule_versions").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("clinic_booking_window_versions").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_profiles").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("employee_branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("employees").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("user_roles").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("user_branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("users").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("role_permissions").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("roles").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("clinics").whereIn("id", [clinicA, clinicB]).delete();
    await db.destroy();
  });

  it("reports a missing effective Clinic booking window as setup-required without inventing hours", async () => {
    const windows = await db("clinic_booking_window_versions").where({ clinic_id: clinicA }).select("*");
    await db("clinic_booking_window_versions").where({ clinic_id: clinicA }).delete();
    try {
      await expect(service.getSchedule(context(["doctor_schedules.view"]), doctorId, "2026-10-12")).rejects.toMatchObject({
        statusCode: 409,
        code: "CLINIC_BOOKING_WINDOW_REQUIRED",
        details: { date: "2026-10-12" },
      });
      await expect(service.getWorkingIntervalsForBooking(clinicA, doctorId, branchA, "2026-10-12")).rejects.toMatchObject({
        statusCode: 409,
        code: "CLINIC_BOOKING_WINDOW_REQUIRED",
      });
    } finally {
      await db("clinic_booking_window_versions").insert(windows);
    }
  });

  it("serializes concurrent version creation and keeps one immutable revision", async () => {
    const results = await Promise.allSettled([
      service.createVersion(context(), doctorId, { expectedCurrentRevision: 0, effectiveFrom: "2026-10-12", intervals: [interval()] }),
      service.createVersion(context(), doctorId, { expectedCurrentRevision: 0, effectiveFrom: "2026-10-12", intervals: [interval()] }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const row = await db("doctor_schedule_versions").where({ doctor_id: doctorId }).first();
    firstVersionId = row.id;
    expect(row.revision).toBe(1);
    expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "SCHEDULE_VERSION_CONFLICT" });
  });

  it("rejects cross-branch overlaps, window violations, foreign branches, and stale revisions", async () => {
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-10-12", intervals: [interval()] })).rejects.toMatchObject({ code: "SCHEDULE_VERSION_CONFLICT" });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-11-01", intervals: [interval(branchA), interval(branchA2)] })).rejects.toMatchObject({ code: "SCHEDULE_INTERVAL_OVERLAP" });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-11-01", intervals: [interval(branchA, 1, 700, 1320)] })).rejects.toMatchObject({ code: "SCHEDULE_OUTSIDE_CLINIC_WINDOW" });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-11-01", intervals: [interval(branchA, 1, 720, 1380)] })).rejects.toMatchObject({ code: "SCHEDULE_OUTSIDE_CLINIC_WINDOW" });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-11-01", intervals: [interval(branchA, 1, 900, 900)] })).rejects.toMatchObject({ code: "SCHEDULE_INTERVAL_INVALID" });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-11-01", intervals: [interval(branchB)] })).rejects.toMatchObject({ code: "DOCTOR_BRANCH_NOT_ASSIGNED" });
    await db("branches").where({ id: branchA2 }).update({ is_active: false });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-11-01", intervals: [interval(branchA2)] })).rejects.toMatchObject({ code: "DOCTOR_BRANCH_NOT_ASSIGNED" });
    await db("branches").where({ id: branchA2 }).update({ is_active: true });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 0, effectiveFrom: "2026-11-01", intervals: [interval()] })).rejects.toMatchObject({ code: "SCHEDULE_VERSION_CONFLICT" });
  });

  it("resolves effective historical versions and cancels only future versions", async () => {
    const second = await service.createVersion(context(), doctorId, { expectedCurrentRevision: 1, effectiveFrom: "2026-11-01", intervals: [interval(branchA, 7, 780, 1110)] });
    expect(second.intervals).toEqual([expect.objectContaining({ branchId: branchA, weekdayIso: 7, startMinute: 780, endMinute: 1110 })]);
    expect(await service.getSchedule(context(["doctor_schedules.view"]), doctorId, "2026-10-12")).toMatchObject({ effectiveRevision: 1, latestRevision: 2 });
    expect(await service.getSchedule(context(["doctor_schedules.view"]), doctorId, "2026-11-01")).toMatchObject({ effectiveRevision: 2, latestRevision: 2 });
    await service.cancelVersion(context(), doctorId, second.id, { expectedCurrentRevision: 2 });
    expect((await service.getSchedule(context(["doctor_schedules.view"]), doctorId, "2026-11-01")).effectiveRevision).toBe(1);
    const afterEffectiveDate = new ScheduleService(new KnexScheduleRepository(db), undefined, () => new Date("2026-10-13T10:00:00.000Z"));
    await expect(afterEffectiveDate.cancelVersion(context(), doctorId, firstVersionId, { expectedCurrentRevision: 2 })).rejects.toMatchObject({ code: "SCHEDULE_VERSION_NOT_CANCELLABLE" });
  });

  it("enforces active Doctor state and clinic scoping", async () => {
    await db("doctor_profiles").where({ id: doctorId }).update({ status: "INACTIVE" });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 2, effectiveFrom: "2026-12-01", intervals: [] })).rejects.toMatchObject({ code: "DOCTOR_INACTIVE" });
    await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
    await db("employees").where({ id: employeeId }).update({ employment_status: "INACTIVE" });
    await expect(service.createVersion(context(), doctorId, { expectedCurrentRevision: 2, effectiveFrom: "2026-12-01", intervals: [] })).rejects.toMatchObject({ code: "DOCTOR_INACTIVE" });
    await db("employees").where({ id: employeeId }).update({ employment_status: "ACTIVE" });
    await expect(service.getSchedule(context(), otherDoctorId, "2026-10-12")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("allows branch-local exceptions but denies branch-scoped global schedule mutations", async () => {
    const branchScoped = { ...context(), branches: [{ id: branchA, name: "A" }] };
    await expect(service.createVersion(branchScoped, doctorId, {
      expectedCurrentRevision: 2,
      effectiveFrom: "2026-12-01",
      intervals: [interval(branchA)],
    })).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    await expect(service.createException(branchScoped, doctorId, {
      branchId: null,
      exceptionType: "UNAVAILABLE",
      startsLocal: "2026-10-20T15:00",
      endsLocal: "2026-10-20T16:00",
    })).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    await expect(service.createException(branchScoped, doctorId, {
      branchId: branchA,
      exceptionType: "AVAILABLE_OVERRIDE",
      startsLocal: "2026-10-20T15:00",
      endsLocal: "2026-10-20T16:00",
    })).resolves.toMatchObject({ branchId: branchA, exceptionType: "AVAILABLE_OVERRIDE" });
  });

  it("creates, updates, applies, and explicitly cancels future exceptions", async () => {
    const created = await service.createException(context(), doctorId, { branchId: null, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-12T15:00", endsLocal: "2026-10-12T16:00", reason: "Internal fixture" });
    exceptionId = created.id;
    const updated = await service.updateException(context(), doctorId, exceptionId, { expectedVersion: 1, startsLocal: "2026-10-12T14:00", endsLocal: "2026-10-12T16:00" });
    expect(updated.version).toBe(2);
    await expect(service.updateException(context(), doctorId, exceptionId, { expectedVersion: 1, reason: "stale" })).rejects.toMatchObject({ code: "SCHEDULE_EXCEPTION_VERSION_CONFLICT" });
    const working = await service.getWorkingIntervals(context(["doctor_schedules.view"]), doctorId, branchA, "2026-10-12");
    expect(working.map((value) => [value.start.toISOString(), value.end.toISOString()])).toEqual([
      ["2026-10-12T13:00:00.000Z", "2026-10-12T19:00:00.000Z"],
    ]);
    const cancelled = await service.cancelException(context(), doctorId, exceptionId, { expectedVersion: 2 });
    expect(cancelled).toMatchObject({ status: "CANCELLED", version: 3 });
    expect(await service.getWorkingIntervals(context(["doctor_schedules.view"]), doctorId, branchA, "2026-10-12")).toHaveLength(1);
  });

  it("validates override branch/window rules and keeps past exceptions read-only", async () => {
    await expect(service.createException(context(), doctorId, { branchId: null, exceptionType: "AVAILABLE_OVERRIDE", startsLocal: "2026-10-13T12:00", endsLocal: "2026-10-13T13:00" })).rejects.toMatchObject({ code: "SCHEDULE_EXCEPTION_INVALID" });
    await expect(service.createException(context(), doctorId, { branchId: branchA, exceptionType: "AVAILABLE_OVERRIDE", startsLocal: "2026-10-13T11:00", endsLocal: "2026-10-13T13:00" })).rejects.toMatchObject({ code: "SCHEDULE_OUTSIDE_CLINIC_WINDOW" });
    const availableOverride = await service.createException(context(), doctorId, { branchId: branchA, exceptionType: "AVAILABLE_OVERRIDE", startsLocal: "2026-10-13T12:00", endsLocal: "2026-10-13T13:00" });
    availableOverrideId = availableOverride.id;
    expect(availableOverride).toMatchObject({ exceptionType: "AVAILABLE_OVERRIDE", branchId: branchA });
    expect(await service.createException(context(), doctorId, { branchId: null, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-14T12:00", endsLocal: "2026-10-14T22:00" })).toMatchObject({ exceptionType: "UNAVAILABLE", branchId: null });
    const [past] = await db("doctor_schedule_exceptions").insert({ clinic_id: clinicA, doctor_id: doctorId, branch_id: null, exception_type: "UNAVAILABLE", starts_at: new Date("2026-10-10T10:00:00Z"), ends_at: new Date("2026-10-10T11:00:00Z"), created_by: actorId }).returning("*");
    await expect(service.updateException(context(), doctorId, past.id, { expectedVersion: 1, reason: "blocked" })).rejects.toMatchObject({ code: "SCHEDULE_EXCEPTION_INVALID" });
  });

  it("refuses an unavailable exception that would hide an existing appointment", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Schedule Safety Fixture", phone: "01000000001", normalized_phone: "201000000001", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T12:15:00.000Z"), planned_end_at: new Date("2026-10-12T12:45:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "CONSULTATION", idempotency_key: `schedule-safety-${appointmentId}`, created_by: actorId });
    const auditBefore = Number((await db("audit_logs").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0);
    const api = express(); api.use(express.json());
    api.use("/api/doctors/:doctorId/schedule", createScheduleRouter({ authenticateRequest: async () => ({ context: context(), sessionId: randomUUID() }) }, service));
    api.use(notFoundMiddleware); api.use(errorMiddleware);
    const response = await request(api).post(`/api/doctors/${doctorId}/schedule/exceptions`).set("Authorization", "Bearer owner").send({ branchId: branchA, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-12T15:00", endsLocal: "2026-10-12T16:00", reason: "Must not hide booking" });
    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({ code: "SCHEDULE_HAS_FUTURE_APPOINTMENTS", details: { affectedCount: 1 } });
    await expect(service.createException(context(), doctorId, { branchId: branchA, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-12T15:00", endsLocal: "2026-10-12T16:00", reason: "Must not hide booking" })).rejects.toMatchObject({ statusCode: 409, code: "SCHEDULE_HAS_FUTURE_APPOINTMENTS" });
    expect(Number((await db("audit_logs").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(auditBefore);
    await db("appointments").where({ id: appointmentId }).delete(); await db("patients").where({ id: patientId }).delete();
  });

  it("refuses to cancel the only availability covering a future reserved appointment", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Schedule Override Safety Fixture", phone: "01000000002", normalized_phone: "201000000002", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-13T09:15:00.000Z"), planned_end_at: new Date("2026-10-13T09:45:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "CONSULTATION", idempotency_key: `schedule-override-safety-${appointmentId}`, created_by: actorId });
    try {
      await expect(service.cancelException(context(), doctorId, availableOverrideId, { expectedVersion: 1 })).rejects.toMatchObject({ statusCode: 409, code: "SCHEDULE_HAS_FUTURE_APPOINTMENTS" });
      expect(await db("doctor_schedule_exceptions").where({ id: availableOverrideId }).first()).toMatchObject({ status: "ACTIVE", version: 1 });
      expect(await db("appointments").where({ id: appointmentId }).first()).toMatchObject({ outcome: null, doctor_id: doctorId });
    } finally {
      await db("appointments").where({ id: appointmentId }).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("refuses direct Doctor deactivation while a future reserved appointment exists", async () => {
    const patientId = randomUUID(); const otherPatientId = randomUUID(); const appointmentId = randomUUID(); const otherAppointmentId = randomUUID();
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    await db("patients").insert([
      { id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Doctor Deactivation Safety Fixture", phone: "01000000003", normalized_phone: "201000000003", status: "ACTIVE", created_by: actorId },
      { id: otherPatientId, clinic_id: clinicA, file_number: `SC-${otherPatientId.slice(0,6)}`, full_name: "Doctor Multi Branch Safety Fixture", phone: "01000000004", normalized_phone: "201000000004", status: "ACTIVE", created_by: actorId },
    ]);
    await db("appointments").insert([
      { id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-18T14:00:00.000Z"), planned_end_at: new Date("2026-10-18T14:30:00.000Z"), planned_duration_minutes: 30, source: "CALL_CENTER", purpose: "DENTAL_EXAM", idempotency_key: `doctor-deactivation-safety-${appointmentId}`, created_by: actorId },
      { id: otherAppointmentId, clinic_id: clinicA, branch_id: branchA2, patient_id: otherPatientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-18T15:00:00.000Z"), planned_end_at: new Date("2026-10-18T15:30:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotency_key: `doctor-deactivation-safety-${otherAppointmentId}`, created_by: actorId },
    ]);
    try {
      const api = express();
      api.use(express.json());
      api.use("/api/doctors", createDoctorRouter({ authenticateRequest: async (token: string) => ({ context: context(token === "owner" ? ["doctors.manage"] : []), sessionId: token }) }, doctors));
      api.use(notFoundMiddleware); api.use(errorMiddleware);
      const denied = await request(api).post(`/api/doctors/${doctorId}/deactivate`).set("Authorization", "Bearer restricted").send({});
      expect(denied.status).toBe(403);
      const conflict = await request(api).post(`/api/doctors/${doctorId}/deactivate`).set("Authorization", "Bearer owner").send({});
      expect(conflict.status).toBe(409);
      expect(conflict.body.error).toMatchObject({ code: "DOCTOR_HAS_FUTURE_APPOINTMENTS", details: { affectedCount: 2 } });
      await expect(doctors.deactivate(context(), doctorId)).rejects.toMatchObject({ statusCode: 409, code: "DOCTOR_HAS_FUTURE_APPOINTMENTS", details: { affectedCount: 2, remainingCount: 0 } });
      expect(await db("doctor_profiles").where({ id: doctorId }).first()).toMatchObject({ status: "ACTIVE" });
      expect(await db("appointments").whereIn("id", [appointmentId, otherAppointmentId])).toHaveLength(2);
      expect(await db("audit_logs").where({ clinic_id: clinicA, entity_id: doctorId, action: "DOCTOR_DEACTIVATED" })).toHaveLength(0);
    } finally {
      await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
      await db("appointments").whereIn("id", [appointmentId, otherAppointmentId]).delete();
      await db("patients").whereIn("id", [patientId, otherPatientId]).delete();
    }
  });

  it("rejects a recurring-version change on partial overlap and permits it after the booking is cancelled", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Recurring Schedule Safety Fixture", phone: "01000000005", normalized_phone: "201000000005", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-19T15:45:00.000Z"), planned_end_at: new Date("2026-10-19T16:15:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotency_key: `recurring-schedule-safety-${appointmentId}`, created_by: actorId });
    try {
      const change = { expectedCurrentRevision: 2, effectiveFrom: "2026-10-19", intervals: [interval(branchA, 1, 960, 1140)] };
      await expect(service.createVersion(context(), doctorId, change)).rejects.toMatchObject({ statusCode: 409, code: "SCHEDULE_HAS_FUTURE_APPOINTMENTS", details: { affectedCount: 1 } });
      expect(await db("doctor_schedule_versions").where({ doctor_id: doctorId }).max({ revision: "revision" }).first()).toMatchObject({ revision: 2 });
      await db("appointments").where({ id: appointmentId }).update({ outcome: "CANCELLED", cancelled_by: actorId, cancelled_at: now, cancellation_reason: "Synthetic conflict resolution" });
      await expect(service.createVersion(context(), doctorId, change)).resolves.toMatchObject({ revision: 3, effectiveFrom: "2026-10-19" });
    } finally {
      await db("appointments").where({ id: appointmentId }).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("allows deactivation only after all blocking appointments are resolved", async () => {
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    const deactivated = await doctors.deactivate(context(), doctorId);
    expect(deactivated.status).toBe("INACTIVE");
    expect(await db("audit_logs").where({ clinic_id: clinicA, entity_id: doctorId, action: "DOCTOR_DEACTIVATED" })).toHaveLength(1);
    await expect(doctors.reactivate(context(), doctorId)).resolves.toMatchObject({ status: "ACTIVE" });
  });

  it("records one direct Doctor audit for repeated and concurrent duplicate deactivation", async () => {
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    const countAudits = async () => Number((await db("audit_logs").where({ clinic_id: clinicA, entity_id: doctorId, action: "DOCTOR_DEACTIVATED" }).count<{ count: string }>("* as count").first())?.count ?? 0);
    const countReactivations = async () => Number((await db("audit_logs").where({ clinic_id: clinicA, entity_id: doctorId, action: "DOCTOR_REACTIVATED" }).count<{ count: string }>("* as count").first())?.count ?? 0);
    const before = await countAudits();
    const reactivationsBefore = await countReactivations();
    try {
      await expect(doctors.deactivate(context(), doctorId)).resolves.toMatchObject({ status: "INACTIVE" });
      await expect(doctors.deactivate(context(), doctorId)).resolves.toMatchObject({ status: "INACTIVE" });
      expect(await countAudits()).toBe(before + 1);
      await expect(doctors.reactivate(context(), doctorId)).resolves.toMatchObject({ status: "ACTIVE" });
      await expect(Promise.all([doctors.deactivate(context(), doctorId), doctors.deactivate(context(), doctorId)])).resolves.toEqual([
        expect.objectContaining({ status: "INACTIVE" }),
        expect.objectContaining({ status: "INACTIVE" }),
      ]);
      expect(await countAudits()).toBe(before + 2);
      expect(await countReactivations()).toBe(reactivationsBefore + 1);
    } finally {
      await db("doctor_profiles").where({ clinic_id: clinicA, id: doctorId }).update({ status: "ACTIVE" });
    }
  });

  it("serializes booking against an availability withdrawal and rechecks after the Doctor lock", async () => {
    const patientId = randomUUID(); const barrier = new DoctorLockBarrier();
    const journey = new JourneyService(new BarrierJourneyRepository(db, barrier), service, () => new Date(now));
    const bookingContext = context(["appointments.create"]);
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Booking Withdrawal Race Fixture", phone: "01000000006", normalized_phone: "201000000006", status: "ACTIVE", created_by: actorId });
    let exception: Awaited<ReturnType<ScheduleService["createException"]>> | undefined;
    const booking = journey.createAppointment(bookingContext, {
      branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T18:00", source: "RECEPTION", purpose: "DENTAL_EXAM", idempotencyKey: `withdrawal-race-${patientId}`,
    });
    try {
      await barrier.reached;
      exception = await service.createException(context(), doctorId, { branchId: null, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-12T17:30", endsLocal: "2026-10-12T18:30", reason: "Synthetic controlled global race" });
      barrier.release();
      await expect(booking).rejects.toMatchObject({ statusCode: 409, code: "APPOINTMENT_TIME_UNAVAILABLE" });
      expect(await db("appointments").where({ clinic_id: clinicA, idempotency_key: `withdrawal-race-${patientId}` })).toHaveLength(0);
      expect(await db("doctor_schedule_exceptions").where({ id: exception.id }).first()).toMatchObject({ status: "ACTIVE" });
    } finally {
      barrier.release();
      await booking.catch(() => undefined);
      if (exception) {
        await db("audit_logs").where({ clinic_id: clinicA, entity_id: exception.id }).delete();
        await db("doctor_schedule_exceptions").where({ id: exception.id }).delete();
      }
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("serializes booking against Doctor deactivation and cannot commit both", async () => {
    const patientId = randomUUID(); const barrier = new DoctorLockBarrier();
    const journey = new JourneyService(new BarrierJourneyRepository(db, barrier), service, () => new Date(now));
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Booking Deactivation Race Fixture", phone: "01000000007", normalized_phone: "201000000007", status: "ACTIVE", created_by: actorId });
    const booking = journey.createAppointment(context(["appointments.create"]), {
      branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T19:00", source: "CALL_CENTER", purpose: "DENTAL_EXAM", idempotencyKey: `deactivation-race-${patientId}`,
    });
    try {
      await barrier.reached;
      await expect(doctors.deactivate(context(), doctorId)).resolves.toMatchObject({ status: "INACTIVE" });
      barrier.release();
      await expect(booking).rejects.toMatchObject({ statusCode: 409, code: "DOCTOR_NOT_AVAILABLE" });
      expect(await db("appointments").where({ clinic_id: clinicA, idempotency_key: `deactivation-race-${patientId}` })).toHaveLength(0);
      expect(await db("doctor_profiles").where({ id: doctorId }).first()).toMatchObject({ status: "INACTIVE" });
    } finally {
      barrier.release();
      await booking.catch(() => undefined);
      await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("serializes rescheduling against availability withdrawal and preserves the original slot", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID(); const barrier = new DoctorLockBarrier();
    const journey = new JourneyService(new BarrierJourneyRepository(db, barrier), service, () => new Date(now));
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Reschedule Withdrawal Race Fixture", phone: "01000000008", normalized_phone: "201000000008", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T17:00:00.000Z"), planned_end_at: new Date("2026-10-12T17:30:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "GENERAL_FOLLOW_UP", idempotency_key: `reschedule-race-${appointmentId}`, created_by: actorId });
    let exception: Awaited<ReturnType<ScheduleService["createException"]>> | undefined;
    const reschedule = journey.reschedule(context(["appointments.reschedule"]), appointmentId, {
      expectedVersion: 1, branchId: branchA, doctorId, startsLocal: "2026-10-12T21:00", reason: "Synthetic controlled race",
    });
    try {
      await barrier.reached;
      exception = await service.createException(context(), doctorId, { branchId: branchA, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-12T20:30", endsLocal: "2026-10-12T21:30", reason: "Synthetic reschedule race" });
      barrier.release();
      await expect(reschedule).rejects.toMatchObject({ statusCode: 409, code: "APPOINTMENT_TIME_UNAVAILABLE" });
      expect(await db("appointments").where({ id: appointmentId }).first()).toMatchObject({
        version: 1,
        planned_start_at: new Date("2026-10-12T17:00:00.000Z"),
        planned_end_at: new Date("2026-10-12T17:30:00.000Z"),
      });
      expect(await db("appointment_history").where({ appointment_id: appointmentId })).toHaveLength(0);
    } finally {
      barrier.release();
      await reschedule.catch(() => undefined);
      if (exception) {
        await db("audit_logs").where({ clinic_id: clinicA, entity_id: exception.id }).delete();
        await db("doctor_schedule_exceptions").where({ id: exception.id }).delete();
      }
      await db("appointments").where({ id: appointmentId }).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("denies a booking when its permission is revoked while it waits for the Doctor lock", async () => {
    const patientId = randomUUID(); const barrier = new DoctorLockBarrier(); const key = `permission-revocation-${patientId}`;
    const journey = new JourneyService(new BarrierJourneyRepository(db, barrier), service, () => new Date(now));
    const auth = new KnexAuthRepository();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Permission Revocation Fixture", phone: "01000000009", normalized_phone: "201000000009", status: "ACTIVE", created_by: actorId });
    const before = {
      history: Number((await db("appointment_history").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0),
      audits: Number((await db("audit_logs").where({ clinic_id: clinicA, actor_user_id: actorId }).count<{ count: string }>("* as count").first())?.count ?? 0),
      notifications: Number((await db("review_invitation_jobs").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0),
      charges: Number((await db("charges").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0),
    };
    const booking = journey.createAppointment(context(["appointments.create"]), {
      branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T18:30", source: "RECEPTION", purpose: "DENTAL_EXAM", idempotencyKey: key,
    });
    try {
      await barrier.reached;
      await auth.setUserRoles(actorId, clinicA, [restrictedRoleId], ownerGuardUserId);
      barrier.release();
      await expect(booking).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("appointments").where({ clinic_id: clinicA, idempotency_key: key })).toHaveLength(0);
      expect(Number((await db("appointment_history").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.history);
      expect(Number((await db("audit_logs").where({ clinic_id: clinicA, actor_user_id: actorId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.audits);
      expect(Number((await db("review_invitation_jobs").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.notifications);
      expect(Number((await db("charges").where({ clinic_id: clinicA }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(before.charges);
    } finally {
      barrier.release(); await booking.catch(() => undefined); await restoreActorAuthorization();
      await db("appointments").where({ clinic_id: clinicA, idempotency_key: key }).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("denies a booking when branch access is revoked while it waits for the Doctor lock", async () => {
    const patientId = randomUUID(); const barrier = new DoctorLockBarrier(); const key = `branch-revocation-${patientId}`;
    const journey = new JourneyService(new BarrierJourneyRepository(db, barrier), service, () => new Date(now));
    const auth = new KnexAuthRepository();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Branch Revocation Fixture", phone: "01000000010", normalized_phone: "201000000010", status: "ACTIVE", created_by: actorId });
    const booking = journey.createAppointment(context(["appointments.create"]), {
      branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T19:30", source: "CALL_CENTER", purpose: "DENTAL_EXAM", idempotencyKey: key,
    });
    try {
      await barrier.reached;
      await auth.setUserBranches(actorId, clinicA, [branchA2], ownerGuardUserId);
      barrier.release();
      await expect(booking).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("appointments").where({ clinic_id: clinicA, idempotency_key: key })).toHaveLength(0);
      expect(await db("appointment_history").where({ clinic_id: clinicA }).andWhere("appointment_id", "in", db("appointments").select("id").where({ clinic_id: clinicA, idempotency_key: key }))).toHaveLength(0);
    } finally {
      barrier.release(); await booking.catch(() => undefined); await restoreActorAuthorization();
      await db("appointments").where({ clinic_id: clinicA, idempotency_key: key }).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("preserves the original appointment when reschedule authorization is revoked after the Doctor wait starts", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID(); const barrier = new DoctorLockBarrier();
    const journey = new JourneyService(new BarrierJourneyRepository(db, barrier), service, () => new Date(now));
    const auth = new KnexAuthRepository();
    const originalStart = new Date("2026-10-12T17:00:00.000Z"); const originalEnd = new Date("2026-10-12T17:30:00.000Z");
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Reschedule Authorization Fixture", phone: "01000000011", normalized_phone: "201000000011", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: originalStart, planned_end_at: originalEnd, planned_duration_minutes: 30, source: "RECEPTION", purpose: "DENTAL_EXAM", idempotency_key: `reschedule-auth-${appointmentId}`, created_by: actorId });
    const mutation = journey.reschedule(context(["appointments.reschedule"]), appointmentId, { expectedVersion: 1, branchId: branchA, doctorId, startsLocal: "2026-10-12T21:00", reason: "Synthetic revoked authorization" });
    try {
      await barrier.reached;
      await auth.setUserRoles(actorId, clinicA, [restrictedRoleId], ownerGuardUserId);
      barrier.release();
      await expect(mutation).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("appointments").where({ id: appointmentId }).first()).toMatchObject({ version: 1, planned_start_at: originalStart, planned_end_at: originalEnd });
      expect(await db("appointment_history").where({ appointment_id: appointmentId })).toHaveLength(0);
    } finally {
      barrier.release(); await mutation.catch(() => undefined); await restoreActorAuthorization();
      await db("appointments").where({ id: appointmentId }).delete(); await db("patients").where({ id: patientId }).delete();
    }
  });

  it("does not reactivate a cancelled reservation after the actor loses branch access", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID(); const barrier = new DoctorLockBarrier();
    const journey = new JourneyService(new BarrierJourneyRepository(db, barrier), service, () => new Date(now));
    const auth = new KnexAuthRepository();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Outcome Authorization Fixture", phone: "01000000012", normalized_phone: "201000000012", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T18:00:00.000Z"), planned_end_at: new Date("2026-10-12T18:30:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "DENTAL_EXAM", journey_state: "NOT_STARTED", outcome: "CANCELLED", cancelled_by: actorId, cancelled_at: now, cancellation_reason: "Synthetic cancellation", version: 1, idempotency_key: `outcome-auth-${appointmentId}`, created_by: actorId });
    const mutation = journey.correctOutcome(context(["appointments.outcome.correct"]), appointmentId, { expectedVersion: 1, reason: "Synthetic correction" });
    try {
      await barrier.reached;
      await auth.setUserBranches(actorId, clinicA, [branchA2], ownerGuardUserId);
      barrier.release();
      await expect(mutation).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("appointments").where({ id: appointmentId }).first()).toMatchObject({ outcome: "CANCELLED", version: 1 });
      expect(await db("appointment_history").where({ appointment_id: appointmentId })).toHaveLength(0);
    } finally {
      barrier.release(); await mutation.catch(() => undefined); await restoreActorAuthorization();
      await db("appointments").where({ id: appointmentId }).delete(); await db("patients").where({ id: patientId }).delete();
    }
  });

  it("serializes an authorized booking before a later branch revocation", async () => {
    const patientId = randomUUID(); const barrier = new DoctorLockBarrier(); const key = `authorized-before-revocation-${patientId}`;
    const journey = new JourneyService(new AuthorizationLockBarrierRepository(db, barrier), service, () => new Date(now));
    const auth = new KnexAuthRepository();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Authorization Linearization Fixture", phone: "01000000013", normalized_phone: "201000000013", status: "ACTIVE", created_by: actorId });
    const booking = journey.createAppointment(context(["appointments.create"]), {
      branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T20:00", source: "RECEPTION", purpose: "DENTAL_EXAM", idempotencyKey: key,
    });
    try {
      await barrier.reached;
      const revocation = auth.setUserBranches(actorId, clinicA, [branchA2], ownerGuardUserId);
      await Promise.resolve();
      barrier.release();
      await expect(booking).resolves.toMatchObject({ patientId, doctorId, branchId: branchA });
      await expect(revocation).resolves.toMatchObject({ value: expect.objectContaining({ id: actorId }) });
      expect(await db("appointments").where({ clinic_id: clinicA, idempotency_key: key })).toHaveLength(1);
      expect(await db("appointment_history").where({ clinic_id: clinicA }).andWhere("appointment_id", "in", db("appointments").select("id").where({ clinic_id: clinicA, idempotency_key: key }))).toHaveLength(1);
    } finally {
      barrier.release(); await booking.catch(() => undefined); await restoreActorAuthorization();
      const ids = db("appointments").select("id").where({ clinic_id: clinicA, idempotency_key: key });
      await db("appointment_history").where({ clinic_id: clinicA }).whereIn("appointment_id", ids).delete();
      await db("appointments").where({ clinic_id: clinicA, idempotency_key: key }).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("denies a forged cross-clinic scheduling context and preserves an authorized control", async () => {
    const patientId = randomUUID(); const authorizedKey = `authorized-control-${patientId}`; const deniedKey = `cross-clinic-control-${patientId}`;
    const journey = new JourneyService(new KnexJourneyRepository(db), service, () => new Date(now));
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Scope Control Fixture", phone: "01000000014", normalized_phone: "201000000014", status: "ACTIVE", created_by: actorId });
    try {
      await expect(journey.createAppointment(context(["appointments.create"]), {
        branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T20:30", source: "RECEPTION", purpose: "DENTAL_EXAM", idempotencyKey: authorizedKey,
      })).resolves.toMatchObject({ patientId, branchId: branchA });
      const forged = { ...context(["appointments.create"]), user: { ...context().user, id: otherUserId } };
      await expect(journey.createAppointment(forged, {
        branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T21:00", source: "RECEPTION", purpose: "DENTAL_EXAM", idempotencyKey: deniedKey,
      })).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("appointments").where({ clinic_id: clinicA, idempotency_key: deniedKey })).toHaveLength(0);
    } finally {
      const ids = db("appointments").select("id").whereIn("idempotency_key", [authorizedKey, deniedKey]);
      await db("appointment_history").where({ clinic_id: clinicA }).whereIn("appointment_id", ids).delete();
      await db("appointments").whereIn("idempotency_key", [authorizedKey, deniedKey]).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("does not disclose an idempotent booking replay after the account is disabled", async () => {
    const patientId = randomUUID(); const key = `disabled-replay-${patientId}`;
    const journey = new JourneyService(new KnexJourneyRepository(db), service, () => new Date(now));
    const auth = new KnexAuthRepository();
    const bookingInput = { branchId: branchA, patientId, doctorId, startsLocal: "2026-10-12T21:30", source: "RECEPTION", purpose: "DENTAL_EXAM", idempotencyKey: key };
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Disabled Replay Fixture", phone: "01000000017", normalized_phone: "201000000017", status: "ACTIVE", created_by: actorId });
    try {
      await expect(journey.createAppointment(context(["appointments.create"]), bookingInput)).resolves.toMatchObject({ patientId, branchId: branchA });
      await expect(auth.setUserStatus(actorId, clinicA, "DISABLED", now, ownerGuardUserId)).resolves.toMatchObject({ value: expect.objectContaining({ status: "DISABLED" }) });
      await expect(journey.createAppointment(context(["appointments.create"]), bookingInput)).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("appointments").where({ clinic_id: clinicA, idempotency_key: key })).toHaveLength(1);
    } finally {
      await auth.setUserStatus(actorId, clinicA, "ACTIVE", now, ownerGuardUserId);
      const ids = db("appointments").select("id").where({ clinic_id: clinicA, idempotency_key: key });
      await db("appointment_history").where({ clinic_id: clinicA }).whereIn("appointment_id", ids).delete();
      await db("appointments").where({ clinic_id: clinicA, idempotency_key: key }).delete();
      await db("patients").where({ id: patientId }).delete();
    }
  });

  it("rolls back direct Doctor deactivation when its mandatory audit insert fails", async () => {
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    const functionName = "batch07_reject_doctor_deactivation_audit";
    const triggerName = "batch07_reject_doctor_deactivation_audit_trigger";
    await db.raw(`CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger AS $$ BEGIN IF NEW.action = 'DOCTOR_DEACTIVATED' AND NEW.entity_id = '${doctorId}'::uuid THEN RAISE EXCEPTION 'synthetic doctor audit outage'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await db.raw(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
    try {
      await expect(doctors.deactivate(context(), doctorId)).rejects.toThrow("synthetic doctor audit outage");
      expect(await db("doctor_profiles").where({ id: doctorId }).first()).toMatchObject({ status: "ACTIVE" });
    } finally {
      await db.raw(`DROP TRIGGER IF EXISTS ${triggerName} ON audit_logs`);
      await db.raw(`DROP FUNCTION IF EXISTS ${functionName}()`);
      await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
    }
  });

  it("denies cross-clinic and unauthorized direct Doctor deactivation without state or audit changes", async () => {
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    const auditBefore = Number((await db("audit_logs").where({ clinic_id: clinicA, entity_id: doctorId }).count<{ count: string }>("* as count").first())?.count ?? 0);
    await expect(doctors.deactivate({ ...context(["doctors.manage"]), clinic: { id: clinicB, name: "Other" }, branches: [{ id: branchB, name: "B" }] }, doctorId)).rejects.toMatchObject({ statusCode: 404 });
    const api = express(); api.use(express.json());
    api.use("/api/doctors", createDoctorRouter({ authenticateRequest: async () => ({ context: context([]), sessionId: randomUUID() }) }, doctors));
    api.use(notFoundMiddleware); api.use(errorMiddleware);
    await request(api).post(`/api/doctors/${doctorId}/deactivate`).set("Authorization", "Bearer restricted").send({}).expect(403);
    expect(await db("doctor_profiles").where({ id: doctorId }).first()).toMatchObject({ status: "ACTIVE" });
    expect(Number((await db("audit_logs").where({ clinic_id: clinicA, entity_id: doctorId }).count<{ count: string }>("* as count").first())?.count ?? 0)).toBe(auditBefore);
  });

  it("serializes cancellation before Doctor deactivation without leaving a partial reservation", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID();
    const journey = new JourneyService(new KnexJourneyRepository(db), service, () => new Date(now));
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Cancellation Deactivation Fixture", phone: "01000000015", normalized_phone: "201000000015", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T18:00:00.000Z"), planned_end_at: new Date("2026-10-12T18:30:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "DENTAL_EXAM", idempotency_key: `cancel-deactivate-${appointmentId}`, created_by: actorId });
    const blocker = await db.transaction();
    await blocker("doctor_profiles").where({ clinic_id: clinicA, id: doctorId }).forUpdate().first();
    const deactivation = doctors.deactivate(context(), doctorId);
    try {
      await expect(journey.cancel(context(["appointments.cancel"]), appointmentId, { expectedVersion: 1, reason: "Synthetic cancellation wins" })).resolves.toMatchObject({ outcome: "CANCELLED" });
      await blocker.commit();
      await expect(deactivation).resolves.toMatchObject({ status: "INACTIVE" });
      expect(await db("appointments").where({ id: appointmentId }).first()).toMatchObject({ outcome: "CANCELLED", version: 2 });
    } finally {
      if (!blocker.isCompleted()) await blocker.rollback();
      await deactivation.catch(() => undefined);
      await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
      await db("appointment_history").where({ appointment_id: appointmentId }).delete();
      await db("appointments").where({ id: appointmentId }).delete(); await db("patients").where({ id: patientId }).delete();
    }
  });

  it("serializes outcome reactivation before Doctor deactivation and keeps the Doctor active", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID(); const barrier = new DoctorLockBarrier();
    const journey = new JourneyService(new AuthorizationLockBarrierRepository(db, barrier), service, () => new Date(now));
    const doctors = new DoctorService(new KnexDoctorRepository(db), () => new Date(now));
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Reactivation Deactivation Fixture", phone: "01000000016", normalized_phone: "201000000016", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T16:00:00.000Z"), planned_end_at: new Date("2026-10-12T16:30:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "DENTAL_EXAM", journey_state: "NOT_STARTED", outcome: "CANCELLED", cancelled_by: actorId, cancelled_at: now, cancellation_reason: "Synthetic cancellation", version: 1, idempotency_key: `reactivate-deactivate-${appointmentId}`, created_by: actorId });
    const correction = journey.correctOutcome(context(["appointments.outcome.correct"]), appointmentId, { expectedVersion: 1, reason: "Synthetic restoration wins" });
    let deactivation: Promise<unknown> | undefined;
    try {
      await barrier.reached;
      deactivation = doctors.deactivate(context(), doctorId);
      await Promise.resolve();
      barrier.release();
      await expect(correction).resolves.toMatchObject({ outcome: null, version: 2 });
      await expect(deactivation).rejects.toMatchObject({ statusCode: 409, code: "DOCTOR_HAS_FUTURE_APPOINTMENTS" });
      expect(await db("doctor_profiles").where({ id: doctorId }).first()).toMatchObject({ status: "ACTIVE" });
    } finally {
      barrier.release(); await correction.catch(() => undefined); await deactivation?.catch(() => undefined);
      await db("doctor_profiles").where({ id: doctorId }).update({ status: "ACTIVE" });
      await db("appointment_outcome_corrections").where({ appointment_id: appointmentId }).delete();
      await db("appointment_history").where({ appointment_id: appointmentId }).delete();
      await db("appointments").where({ id: appointmentId }).delete(); await db("patients").where({ id: patientId }).delete();
    }
  });

  it("enforces own-view identity, route permissions, audit, and no DELETE surface", async () => {
    const own = context(["doctor_schedules.view_own"]);
    expect((await service.getSchedule(own, doctorId, "2026-10-12")).doctor.id).toBe(doctorId);
    const notOwn = { ...own, user: { ...own.user, id: randomUUID() } };
    await expect(service.getSchedule(notOwn, doctorId, "2026-10-12")).rejects.toMatchObject({ statusCode: 403 });
    class Auth implements RequestAuthenticator { async authenticateRequest(token: string) { return { context: token === "restricted" ? { ...context(["doctor_schedules.view"]), roles: ["RECEPTION"] } : context(token === "view" ? ["doctor_schedules.view"] : context().permissions), sessionId: token }; } }
    const app = express(); app.use(express.json()); app.use("/api/doctors/:doctorId/schedule", createScheduleRouter(new Auth(), service)); app.use(notFoundMiddleware); app.use(errorMiddleware);
    expect((await request(app).get(`/api/doctors/${doctorId}/schedule?date=2026-10-12`).set("Authorization", "Bearer view")).status).toBe(200);
    expect((await request(app).post(`/api/doctors/${doctorId}/schedule/versions`).set("Authorization", "Bearer view").send({ expectedCurrentRevision: 2, effectiveFrom: "2027-01-01", intervals: [] })).status).toBe(403);
    expect((await request(app).delete(`/api/doctors/${doctorId}/schedule/versions/${firstVersionId}`).set("Authorization", "Bearer all")).status).toBe(404);
    for (const suffix of ['versions', `versions/${firstVersionId}/cancel`, 'exceptions', `exceptions/${exceptionId}/cancel`]) {
      expect((await request(app).post(`/api/doctors/${doctorId}/schedule/${suffix}`).set('Authorization', 'Bearer restricted').send({})).status).toBe(403);
    }
    expect((await request(app).patch(`/api/doctors/${doctorId}/schedule/exceptions/${exceptionId}`).set('Authorization', 'Bearer restricted').send({})).status).toBe(403);
    const grants = await db('role_permissions as rp').join('roles as r', 'r.id', 'rp.role_id').join('permissions as p','p.id','rp.permission_id').whereIn('p.code',['doctor_schedules.manage','doctor_schedule_exceptions.manage']).select('r.code');
    expect(grants.length).toBeGreaterThan(0);
    expect(grants.every(row=>row.code==='OWNER')).toBe(true);
    const actions = new Set((await db("audit_logs").select("action").where({ clinic_id: clinicA, entity_type: "DOCTOR_SCHEDULE" })).map((row) => row.action));
    expect(actions.has("DOCTOR_SCHEDULE_VERSION_CREATED")).toBe(true);
    expect(actions.has("DOCTOR_SCHEDULE_VERSION_CANCELLED")).toBe(true);
    expect(actions.has("DOCTOR_SCHEDULE_EXCEPTION_CREATED")).toBe(true);
    expect(actions.has("DOCTOR_SCHEDULE_EXCEPTION_UPDATED")).toBe(true);
    expect(actions.has("DOCTOR_SCHEDULE_EXCEPTION_CANCELLED")).toBe(true);
  });
  it("projects complete Owner management history without exposing other branch exceptions or Doctor history", async () => {
    const future = await service.createVersion(context(), doctorId, { expectedCurrentRevision: await new KnexScheduleRepository(db).findLatestRevision(clinicA, doctorId), effectiveFrom: "2097-02-01", intervals: [interval()] });
    const exception = await service.createException(context(), doctorId, { branchId: branchA, exceptionType: "UNAVAILABLE", startsLocal: "2097-02-03T17:00", endsLocal: "2097-02-03T18:00", reason: "Synthetic management history" });
    const hidden = await service.createException(context(), doctorId, { branchId: branchA2, exceptionType: "UNAVAILABLE", startsLocal: "2097-02-04T17:00", endsLocal: "2097-02-04T18:00" });
    const owner = await service.getSchedule({ ...context(), branches: [{ id: branchA, name: "A" }] }, doctorId, "2026-10-11") as any;
    expect(owner.management.versions.some((row: any) => row.id === future.id && row.effectiveFrom === "2097-02-01")).toBe(true);
    expect(owner.management.exceptions.some((row: any) => row.id === exception.id && row.version === 1)).toBe(true);
    expect(owner.management.exceptions.some((row: any) => row.id === hidden.id)).toBe(false);
    const doctor = await service.getSchedule({ ...context(["doctor_schedules.view_own"]), roles: ["DOCTOR"] }, doctorId, "2026-10-11") as any;
    expect(doctor).not.toHaveProperty("management");
    await service.cancelException(context(), doctorId, exception.id, { expectedVersion: 1 });
    await service.cancelException(context(), doctorId, hidden.id, { expectedVersion: 1 });
    await service.cancelVersion(context(), doctorId, future.id, { expectedCurrentRevision: future.revision });
  });


  it("rejects canceling an exception outside the current Owner branch scope", async () => {
    const exception = await service.createException(context(), doctorId, { branchId: branchA2, exceptionType: "UNAVAILABLE", startsLocal: "2097-04-01T17:00", endsLocal: "2097-04-01T18:00" });
    await expect(service.cancelException({ ...context(), branches: [{ id: branchA, name: "A" }] }, doctorId, exception.id, { expectedVersion: 1 })).rejects.toMatchObject({ code: "AUTH_FORBIDDEN" });
    expect((await db("doctor_schedule_exceptions").where({ id: exception.id }).first()).status).toBe("ACTIVE");
  });

});
