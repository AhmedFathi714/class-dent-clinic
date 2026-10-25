import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { AuthContext } from "../auth/auth.types";
import { ScheduleService } from "./application/schedule.service";
import { KnexScheduleRepository } from "./infrastructure/knex-schedule.repository";
import { createScheduleRouter } from "./schedule.routes";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Doctor Schedule PostgreSQL integration", () => {
  const clinicA = randomUUID(); const clinicB = randomUUID();
  const branchA = randomUUID(); const branchA2 = randomUUID(); const branchB = randomUUID();
  const actorId = randomUUID(); const otherUserId = randomUUID();
  const employeeId = randomUUID(); const otherEmployeeId = randomUUID();
  const doctorId = randomUUID(); const otherDoctorId = randomUUID();
  const now = new Date("2026-10-11T10:00:00.000Z");
  const service = new ScheduleService(new KnexScheduleRepository(db), undefined, () => new Date(now));
  let firstVersionId = ""; let exceptionId = "";

  const context = (permissions = ["doctor_schedules.view", "doctor_schedules.manage", "doctor_schedule_exceptions.manage"]): AuthContext => ({
    user: { id: actorId, username: "schedule.owner", email: "schedule.owner@example.invalid", name: "Schedule Owner", initials: "S", status: "ACTIVE" },
    clinic: { id: clinicA, name: "Schedule A" }, branches: [{ id: branchA, name: "A" }, { id: branchA2, name: "A2" }], roles: ["OWNER"], permissions,
  });
  const interval = (branchId = branchA, weekdayIso = 1, startMinute = 960, endMinute = 1320) => ({ branchId, weekdayIso, startMinute, endMinute });

  beforeAll(async () => {
    await db("clinics").insert([
      { id: clinicA, name: "Schedule A", code: `SCHED_A_${clinicA.slice(0, 8)}`, timezone: "Africa/Cairo" },
      { id: clinicB, name: "Schedule B", code: `SCHED_B_${clinicB.slice(0, 8)}`, timezone: "Africa/Cairo" },
    ]);
    await db("branches").insert([
      { id: branchA, clinic_id: clinicA, name: "A", code: "A" }, { id: branchA2, clinic_id: clinicA, name: "A2", code: "A2" },
      { id: branchB, clinic_id: clinicB, name: "B", code: "B" },
    ]);
    await db("users").insert([
      { id: actorId, clinic_id: clinicA, username: "schedule.owner", email: "schedule.owner@example.invalid", display_name: "Schedule Owner", password_hash: "test", status: "ACTIVE" },
      { id: otherUserId, clinic_id: clinicB, username: "schedule.other", email: "schedule.other@example.invalid", display_name: "Other Doctor", password_hash: "test", status: "ACTIVE" },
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
    await db("audit_logs").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_schedule_exceptions").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_weekly_intervals").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_schedule_versions").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("clinic_booking_window_versions").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_profiles").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("employee_branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("employees").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("users").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("clinics").whereIn("id", [clinicA, clinicB]).delete();
    await db.destroy();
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
    expect(await service.createException(context(), doctorId, { branchId: branchA, exceptionType: "AVAILABLE_OVERRIDE", startsLocal: "2026-10-13T12:00", endsLocal: "2026-10-13T13:00" })).toMatchObject({ exceptionType: "AVAILABLE_OVERRIDE", branchId: branchA });
    expect(await service.createException(context(), doctorId, { branchId: null, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-14T12:00", endsLocal: "2026-10-14T22:00" })).toMatchObject({ exceptionType: "UNAVAILABLE", branchId: null });
    const [past] = await db("doctor_schedule_exceptions").insert({ clinic_id: clinicA, doctor_id: doctorId, branch_id: null, exception_type: "UNAVAILABLE", starts_at: new Date("2026-10-10T10:00:00Z"), ends_at: new Date("2026-10-10T11:00:00Z"), created_by: actorId }).returning("*");
    await expect(service.updateException(context(), doctorId, past.id, { expectedVersion: 1, reason: "blocked" })).rejects.toMatchObject({ code: "SCHEDULE_EXCEPTION_INVALID" });
  });

  it("refuses an unavailable exception that would hide an existing appointment", async () => {
    const patientId = randomUUID(); const appointmentId = randomUUID();
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `SC-${patientId.slice(0,6)}`, full_name: "Schedule Safety Fixture", phone: "01000000001", normalized_phone: "201000000001", status: "ACTIVE", created_by: actorId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2026-10-12T12:15:00.000Z"), planned_end_at: new Date("2026-10-12T12:45:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "CONSULTATION", idempotency_key: `schedule-safety-${appointmentId}`, created_by: actorId });
    await expect(service.createException(context(), doctorId, { branchId: branchA, exceptionType: "UNAVAILABLE", startsLocal: "2026-10-12T15:00", endsLocal: "2026-10-12T16:00", reason: "Must not hide booking" })).rejects.toMatchObject({ statusCode: 409, code: "SCHEDULE_HAS_FUTURE_APPOINTMENTS" });
    await db("appointments").where({ id: appointmentId }).delete(); await db("patients").where({ id: patientId }).delete();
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
});
