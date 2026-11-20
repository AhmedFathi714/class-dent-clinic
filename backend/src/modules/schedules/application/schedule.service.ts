import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import type { NewExceptionRecord, ScheduleRepository } from "../contracts/schedule.repository";
import { assertLocalDate, localDateAt, localMinuteToDateTime, zonedLocalDateTimeToUtc } from "../domain/clinic-time";
import { WorkingIntervalCalculator } from "../domain/working-interval-calculator";
import type { NewWeeklyInterval, ScheduleDoctorContext, ScheduleException, ScheduleExceptionType } from "../schedule.types";

export class ScheduleService {
  constructor(
    private readonly repository: ScheduleRepository,
    private readonly calculator = new WorkingIntervalCalculator(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getSchedule(context: AuthContext, doctorId: string, requestedDate?: string) {
    this.uuid(doctorId);
    const [doctor, timezone] = await Promise.all([
      this.doctor(context.clinic.id, doctorId),
      this.repository.findClinicTimezone(context.clinic.id),
    ]);
    this.assertViewScope(context, doctor);
    if (!timezone) throw this.invalid("timezone");
    const date = requestedDate ? this.date(requestedDate) : localDateAt(this.now(), timezone);
    const window = await this.window(context.clinic.id, date);
    const range = this.windowRange(date, timezone, window.startMinute, window.endMinute);
    const [version, latestRevision, exceptions] = await Promise.all([
      this.repository.findEffectiveSchedule(context.clinic.id, doctorId, date),
      this.repository.findLatestRevision(context.clinic.id, doctorId),
      this.repository.listActiveExceptions(context.clinic.id, doctorId, range.end, range.start),
    ]);
    const branchIds = this.visibleBranches(context, doctor);
    const canManage = context.roles.includes("OWNER") && (context.permissions.includes("doctor_schedules.manage") || context.permissions.includes("doctor_schedule_exceptions.manage"));
    const management = canManage ? await Promise.all([
      this.repository.listScheduleVersions(context.clinic.id, doctorId),
      this.repository.listScheduleExceptions(context.clinic.id, doctorId),
    ]) : null;
    const allBranchesVisible = doctor.workBranches.filter((branch) => branch.isActive).every((branch) => branchIds.has(branch.id));
    return {
      doctor: { id: doctor.id, fullName: doctor.fullName, specialty: doctor.specialty, status: doctor.doctorStatus },
      date, timezone,
      bookingWindow: window,
      ...(management ? { management: {
        versions: management[0].map((row) => ({ ...row, intervals: row.intervals.filter((interval) => branchIds.has(interval.branchId)), manageable: allBranchesVisible })),
        exceptions: management[1].filter((row) => row.branchId === null ? allBranchesVisible : branchIds.has(row.branchId)),
      } } : {}),
      effectiveRevision: version?.revision ?? 0,
      latestRevision,
      effectiveFrom: version?.effectiveFrom ?? null,
      intervals: (version?.intervals ?? []).filter((interval) => branchIds.has(interval.branchId)),
      exceptions: exceptions.filter((exception) => exception.branchId === null || branchIds.has(exception.branchId)),
    };
  }

  async createVersion(context: AuthContext, doctorId: string, input: Record<string, unknown>) {
    this.requirePermission(context, "doctor_schedules.manage"); this.uuid(doctorId);
    const expectedCurrentRevision = this.nonNegativeInteger(input.expectedCurrentRevision, "expectedCurrentRevision");
    const effectiveFrom = this.date(input.effectiveFrom);
    const intervals = this.intervals(input.intervals);
    return this.repository.transaction(async (repository) => {
      await repository.lockDoctor(context.clinic.id, doctorId);
      const doctor = await this.doctor(context.clinic.id, doctorId, repository);
      const timezone = await repository.findClinicTimezone(context.clinic.id);
      const latestRevision = await repository.findLatestRevision(context.clinic.id, doctorId);
      const existingAtDate = await repository.findEffectiveSchedule(context.clinic.id, doctorId, effectiveFrom);
      this.activeDoctor(doctor);
      if (!timezone) throw this.invalid("timezone");
      if (effectiveFrom < localDateAt(this.now(), timezone)) throw this.invalid("effectiveFrom");
      if (latestRevision !== expectedCurrentRevision) throw new AppError("Schedule revision is stale", 409, "SCHEDULE_VERSION_CONFLICT");
      if (existingAtDate?.effectiveFrom === effectiveFrom) throw new AppError("An active schedule already starts on this date", 409, "SCHEDULE_VERSION_CONFLICT");
      this.assertManageableBranches(context, doctor, doctor.workBranches.filter((branch) => branch.isActive).map((branch) => branch.id));
      this.assertManageableBranches(context, doctor, intervals.map((interval) => interval.branchId));
      this.assertNoOverlap(intervals);
      const window = await this.window(context.clinic.id, effectiveFrom, repository);
      if (intervals.some((interval) => interval.startMinute < window.startMinute || interval.endMinute > window.endMinute)) {
        throw new AppError("Schedule interval is outside the Clinic booking window", 400, "SCHEDULE_OUTSIDE_CLINIC_WINDOW");
      }
      const nextDate = await repository.findNextEffectiveDate(context.clinic.id, doctorId, effectiveFrom);
      const startsAt = zonedLocalDateTimeToUtc(`${effectiveFrom}T00:00`, timezone);
      const endsBefore = nextDate ? zonedLocalDateTimeToUtc(`${nextDate}T00:00`, timezone) : undefined;
      const created = await repository.createScheduleVersion({ clinicId: context.clinic.id, doctorId, effectiveFrom, revision: latestRevision + 1, actorUserId: context.user.id, intervals });
      await this.assertAppointmentsRemainAvailable(repository, context.clinic.id, doctorId, timezone, startsAt, endsBefore);
      return created;
    });
  }

  async cancelVersion(context: AuthContext, doctorId: string, versionId: string, input: Record<string, unknown>) {
    this.requirePermission(context, "doctor_schedules.manage"); this.uuid(doctorId); this.uuid(versionId);
    const expectedCurrentRevision = this.nonNegativeInteger(input.expectedCurrentRevision, "expectedCurrentRevision");
    return this.repository.transaction(async (repository) => {
      await repository.lockDoctor(context.clinic.id, doctorId);
      const doctor = await this.doctor(context.clinic.id, doctorId, repository);
      const timezone = await repository.findClinicTimezone(context.clinic.id);
      const latestRevision = await repository.findLatestRevision(context.clinic.id, doctorId);
      const version = await repository.findScheduleVersion(context.clinic.id, doctorId, versionId);
      if (!timezone) throw this.invalid("timezone");
      if (latestRevision !== expectedCurrentRevision) throw new AppError("Schedule revision is stale", 409, "SCHEDULE_VERSION_CONFLICT");
      if (!version || version.cancelledAt || version.effectiveFrom <= localDateAt(this.now(), timezone)) throw new AppError("Schedule version cannot be cancelled", 409, "SCHEDULE_VERSION_NOT_CANCELLABLE");
      this.assertManageableBranches(context, doctor, doctor.workBranches.filter((branch) => branch.isActive).map((branch) => branch.id));
      const startsAt = zonedLocalDateTimeToUtc(`${version.effectiveFrom}T00:00`, timezone);
      const nextDate = await repository.findNextEffectiveDate(context.clinic.id, doctorId, version.effectiveFrom);
      const cancelled = await repository.cancelScheduleVersion({ clinicId: context.clinic.id, doctorId, versionId, actorUserId: context.user.id, cancelledAt: this.now() });
      if (!cancelled) throw new AppError("Schedule version cannot be cancelled", 409, "SCHEDULE_VERSION_NOT_CANCELLABLE");
      await this.assertAppointmentsRemainAvailable(repository, context.clinic.id, doctorId, timezone, startsAt, nextDate ? zonedLocalDateTimeToUtc(`${nextDate}T00:00`, timezone) : undefined);
      return cancelled;
    });
  }

  async createException(context: AuthContext, doctorId: string, input: Record<string, unknown>) {
    this.requirePermission(context, "doctor_schedule_exceptions.manage"); this.uuid(doctorId);
    return this.repository.transaction(async (repository) => {
      await repository.lockDoctor(context.clinic.id, doctorId);
      const doctor = await this.doctor(context.clinic.id, doctorId, repository);
      const timezone = await repository.findClinicTimezone(context.clinic.id);
      this.activeDoctor(doctor); if (!timezone) throw this.invalid("timezone");
      const exception = await this.exceptionInput(context, doctor, timezone, input, undefined, repository);
      if (exception.endsAt <= this.now()) throw this.exceptionInvalid("endsLocal");
      const created = await repository.createException({ clinicId: context.clinic.id, doctorId, actorUserId: context.user.id, exception });
      await this.assertAppointmentsRemainAvailable(repository, context.clinic.id, doctorId, timezone, exception.startsAt, exception.endsAt);
      return created;
    });
  }

  async updateException(context: AuthContext, doctorId: string, exceptionId: string, input: Record<string, unknown>) {
    this.requirePermission(context, "doctor_schedule_exceptions.manage"); this.uuid(doctorId); this.uuid(exceptionId);
    const expectedVersion = this.positiveInteger(input.expectedVersion, "expectedVersion");
    return this.repository.transaction(async (repository) => {
      await repository.lockDoctor(context.clinic.id, doctorId);
      const doctor = await this.doctor(context.clinic.id, doctorId, repository);
      const timezone = await repository.findClinicTimezone(context.clinic.id);
      const existing = await repository.findException(context.clinic.id, doctorId, exceptionId);
      this.activeDoctor(doctor); if (!timezone) throw this.exceptionInvalid("timezone");
      if (!existing) throw new AppError("Schedule exception was not found", 404, "SCHEDULE_EXCEPTION_NOT_FOUND");
      if (existing.status !== "ACTIVE" || existing.startsAt <= this.now()) throw this.exceptionInvalid("exceptionId");
      this.assertManageableBranches(context, doctor, existing.branchId ? [existing.branchId] : doctor.workBranches.filter((branch) => branch.isActive).map((branch) => branch.id));
      const exception = await this.exceptionInput(context, doctor, timezone, input, existing, repository);
      if (exception.startsAt <= this.now()) throw this.exceptionInvalid("startsLocal");
      const updated = await repository.updateException({ clinicId: context.clinic.id, doctorId, exceptionId, expectedVersion, actorUserId: context.user.id, exception });
      if (updated === "VERSION_CONFLICT") throw new AppError("Schedule exception revision is stale", 409, "SCHEDULE_EXCEPTION_VERSION_CONFLICT");
      if (!updated) throw new AppError("Schedule exception was not found", 404, "SCHEDULE_EXCEPTION_NOT_FOUND");
      await this.assertAppointmentsRemainAvailable(
        repository,
        context.clinic.id,
        doctorId,
        timezone,
        new Date(Math.min(existing.startsAt.getTime(), exception.startsAt.getTime())),
        new Date(Math.max(existing.endsAt.getTime(), exception.endsAt.getTime())),
      );
      return updated;
    });
  }

  async cancelException(context: AuthContext, doctorId: string, exceptionId: string, input: Record<string, unknown>) {
    this.requirePermission(context, "doctor_schedule_exceptions.manage"); this.uuid(doctorId); this.uuid(exceptionId);
    const expectedVersion = this.positiveInteger(input.expectedVersion, "expectedVersion");
    return this.repository.transaction(async (repository) => {
      await repository.lockDoctor(context.clinic.id, doctorId);
      const timezone = await repository.findClinicTimezone(context.clinic.id);
      const existing = await repository.findException(context.clinic.id, doctorId, exceptionId);
      if (!timezone) throw this.exceptionInvalid("timezone");
      if (!existing) throw new AppError("Schedule exception was not found", 404, "SCHEDULE_EXCEPTION_NOT_FOUND");
      if (existing.status !== "ACTIVE" || existing.startsAt <= this.now()) throw this.exceptionInvalid("exceptionId");
      const doctor = await this.doctor(context.clinic.id, doctorId, repository);
      this.assertManageableBranches(context, doctor, existing.branchId ? [existing.branchId] : doctor.workBranches.filter((branch) => branch.isActive).map((branch) => branch.id));
      const cancelled = await repository.cancelException({ clinicId: context.clinic.id, doctorId, exceptionId, expectedVersion, actorUserId: context.user.id, cancelledAt: this.now() });
      if (cancelled === "VERSION_CONFLICT") throw new AppError("Schedule exception revision is stale", 409, "SCHEDULE_EXCEPTION_VERSION_CONFLICT");
      if (!cancelled) throw new AppError("Schedule exception was not found", 404, "SCHEDULE_EXCEPTION_NOT_FOUND");
      await this.assertAppointmentsRemainAvailable(repository, context.clinic.id, doctorId, timezone, existing.startsAt, existing.endsAt);
      return cancelled;
    });
  }

  async getWorkingIntervals(context: AuthContext, doctorId: string, branchId: string, localDate: string) {
    this.uuid(doctorId); this.uuid(branchId); const date = this.date(localDate);
    const [doctor, timezone] = await Promise.all([this.doctor(context.clinic.id, doctorId), this.repository.findClinicTimezone(context.clinic.id)]);
    this.assertViewScope(context, doctor); this.activeDoctor(doctor);
    if (!timezone) throw this.invalid("timezone");
    if (!doctor.workBranches.some((branch) => branch.id === branchId && branch.isActive)) throw new AppError("Doctor is not assigned to this branch", 400, "DOCTOR_BRANCH_NOT_ASSIGNED");
    if (!this.visibleBranches(context, doctor).has(branchId)) throw new AppError("Branch access is forbidden", 403, "AUTH_FORBIDDEN");
    const window = await this.window(context.clinic.id, date); const range = this.windowRange(date, timezone, window.startMinute, window.endMinute);
    const [version, exceptions] = await Promise.all([
      this.repository.findEffectiveSchedule(context.clinic.id, doctorId, date),
      this.repository.listActiveExceptions(context.clinic.id, doctorId, range.end, range.start),
    ]);
    return this.calculator.calculate({ branchId, localDate: date, timezone, bookingWindow: window, weeklyIntervals: version?.intervals ?? [], exceptions });
  }

  async getWorkingIntervalsForBooking(clinicId: string, doctorId: string, branchId: string, localDate: string) {
    this.uuid(doctorId); this.uuid(branchId); const date = this.date(localDate);
    const [doctor, timezone] = await Promise.all([this.doctor(clinicId, doctorId), this.repository.findClinicTimezone(clinicId)]);
    this.activeDoctor(doctor);
    if (!timezone) throw this.invalid("timezone");
    if (!doctor.workBranches.some((branch) => branch.id === branchId && branch.isActive)) throw new AppError("Doctor is not assigned to this branch", 400, "DOCTOR_BRANCH_NOT_ASSIGNED");
    const window = await this.window(clinicId, date); const range = this.windowRange(date, timezone, window.startMinute, window.endMinute);
    const [version, exceptions] = await Promise.all([
      this.repository.findEffectiveSchedule(clinicId, doctorId, date),
      this.repository.listActiveExceptions(clinicId, doctorId, range.end, range.start),
    ]);
    return this.calculator.calculate({ branchId, localDate: date, timezone, bookingWindow: window, weeklyIntervals: version?.intervals ?? [], exceptions });
  }

  async getAvailabilityStatusForOperations(clinicId: string, doctorId: string, branchId: string, localDate: string) {
    const date = this.date(localDate);
    const [workingIntervals, timezone] = await Promise.all([
      this.getWorkingIntervalsForBooking(clinicId, doctorId, branchId, date),
      this.repository.findClinicTimezone(clinicId),
    ]);
    if (workingIntervals.length > 0) return "SCHEDULED" as const;
    if (!timezone) throw this.invalid("timezone");
    const window = await this.window(clinicId, date);
    const range = this.windowRange(date, timezone, window.startMinute, window.endMinute);
    const exceptions = await this.repository.listActiveExceptions(clinicId, doctorId, range.end, range.start);
    return exceptions.some((exception) => exception.exceptionType === "UNAVAILABLE" && (exception.branchId === null || exception.branchId === branchId))
      ? "UNAVAILABLE" as const
      : "NOT_SCHEDULED" as const;
  }

  private async exceptionInput(context: AuthContext, doctor: ScheduleDoctorContext, timezone: string, input: Record<string, unknown>, existing: ScheduleException | undefined, repository: ScheduleRepository): Promise<NewExceptionRecord> {
    const exceptionType = ("exceptionType" in input ? input.exceptionType : existing?.exceptionType) as ScheduleExceptionType;
    if (!(["UNAVAILABLE", "AVAILABLE_OVERRIDE"] as unknown[]).includes(exceptionType)) throw this.exceptionInvalid("exceptionType");
    const branchId = "branchId" in input ? this.optionalUuid(input.branchId, "branchId") : existing?.branchId ?? null;
    if (exceptionType === "AVAILABLE_OVERRIDE" && !branchId) throw this.exceptionInvalid("branchId");
    if (branchId) this.assertManageableBranches(context, doctor, [branchId]);
    else this.assertManageableBranches(context, doctor, doctor.workBranches.filter((branch) => branch.isActive).map((branch) => branch.id));
    let startsAt = existing?.startsAt; let endsAt = existing?.endsAt;
    try {
      if ("startsLocal" in input) startsAt = zonedLocalDateTimeToUtc(String(input.startsLocal), timezone);
      if ("endsLocal" in input) endsAt = zonedLocalDateTimeToUtc(String(input.endsLocal), timezone);
    } catch { throw this.exceptionInvalid("localDateTime"); }
    if (!startsAt || !endsAt || startsAt >= endsAt) throw this.exceptionInvalid("interval");
    const reason = "reason" in input ? this.reason(input.reason) : existing?.reason ?? null;
    if (exceptionType === "AVAILABLE_OVERRIDE") {
      const startDate = localDateAt(startsAt, timezone); const endDate = localDateAt(new Date(endsAt.getTime() - 1), timezone);
      if (startDate !== endDate) throw this.exceptionInvalid("interval");
      const window = await this.window(context.clinic.id, startDate, repository);
      const range = this.windowRange(startDate, timezone, window.startMinute, window.endMinute);
      if (startsAt < range.start || endsAt > range.end) throw new AppError("Override is outside the Clinic booking window", 400, "SCHEDULE_OUTSIDE_CLINIC_WINDOW");
    }
    return { branchId, exceptionType, startsAt, endsAt, reason };
  }

  private async doctor(clinicId: string, doctorId: string, repository = this.repository) { const doctor = await repository.findDoctorContext(clinicId, doctorId); if (!doctor) throw new AppError("Doctor was not found", 404, "DOCTOR_NOT_FOUND"); return doctor; }
  private activeDoctor(doctor: ScheduleDoctorContext) { if (doctor.doctorStatus !== "ACTIVE" || doctor.employmentStatus !== "ACTIVE") throw new AppError("Doctor is inactive", 409, "DOCTOR_INACTIVE"); }
  private async window(clinicId: string, date: string, repository = this.repository) {
    const window = await repository.findEffectiveBookingWindow(clinicId, date);
    if (!window) {
      throw new AppError(
        "Clinic booking hours must be configured before schedules or availability can be calculated",
        409,
        "CLINIC_BOOKING_WINDOW_REQUIRED",
        { date },
      );
    }
    return window;
  }
  private windowRange(date: string, timezone: string, startMinute: number, endMinute: number) { try { return { start: zonedLocalDateTimeToUtc(localMinuteToDateTime(date, startMinute), timezone), end: zonedLocalDateTimeToUtc(localMinuteToDateTime(date, endMinute), timezone) }; } catch { throw this.invalid("timezone"); } }
  private assertViewScope(context: AuthContext, doctor: ScheduleDoctorContext) { if (context.permissions.includes("doctor_schedules.view")) return; if (context.permissions.includes("doctor_schedules.view_own") && doctor.userId === context.user.id) return; throw new AppError("You do not have permission to view this schedule", 403, "AUTH_FORBIDDEN"); }
  private requirePermission(context: AuthContext, permission: string) { if (!context.permissions.includes(permission)) throw new AppError("You do not have permission to perform this action", 403, "AUTH_FORBIDDEN"); }
  private visibleBranches(context: AuthContext, doctor: ScheduleDoctorContext) { if (context.permissions.includes("doctor_schedules.view_own") && doctor.userId === context.user.id && !context.permissions.includes("doctor_schedules.view")) return new Set(doctor.workBranches.map((branch) => branch.id)); return new Set(context.branches.map((branch) => branch.id)); }
  private assertManageableBranches(context: AuthContext, doctor: ScheduleDoctorContext, ids: string[]) { const assigned = new Set(doctor.workBranches.filter((branch) => branch.isActive).map((branch) => branch.id)); const accessible = new Set(context.branches.map((branch) => branch.id)); for (const id of new Set(ids)) { if (!assigned.has(id)) throw new AppError("Doctor is not assigned to this active branch", 400, "DOCTOR_BRANCH_NOT_ASSIGNED"); if (!accessible.has(id)) throw new AppError("Branch access is forbidden", 403, "AUTH_FORBIDDEN"); } }
  private intervals(value: unknown): NewWeeklyInterval[] { if (!Array.isArray(value) || value.length > 50) throw this.invalid("intervals"); return value.map((item) => { if (!item || typeof item !== "object" || Array.isArray(item)) throw this.invalid("intervals"); const row = item as Record<string, unknown>; const allowed = ["branchId", "weekdayIso", "startMinute", "endMinute"]; if (Object.keys(row).some((key) => !allowed.includes(key))) throw this.invalid("intervals"); const branchId = String(row.branchId ?? ""); this.uuid(branchId); const weekdayIso = this.integer(row.weekdayIso, "weekdayIso"); const startMinute = this.integer(row.startMinute, "startMinute"); const endMinute = this.integer(row.endMinute, "endMinute"); if (weekdayIso < 1 || weekdayIso > 7 || startMinute < 0 || endMinute > 1440 || startMinute >= endMinute) throw new AppError("Doctor hours must form a valid local-day interval", 400, "SCHEDULE_INTERVAL_INVALID"); return { branchId, weekdayIso, startMinute, endMinute }; }); }
  private assertNoOverlap(intervals: NewWeeklyInterval[]) { for (let day = 1; day <= 7; day += 1) { const rows = intervals.filter((item) => item.weekdayIso === day).sort((a, b) => a.startMinute - b.startMinute); for (let index = 1; index < rows.length; index += 1) if (rows[index].startMinute < rows[index - 1].endMinute) throw new AppError("Schedule intervals overlap", 409, "SCHEDULE_INTERVAL_OVERLAP"); } }
  private async assertAppointmentsRemainAvailable(repository: ScheduleRepository, clinicId: string, doctorId: string, timezone: string, startsAt: Date, endsBefore?: Date) {
    const appointments = await repository.listActiveAppointments(clinicId, doctorId, startsAt, endsBefore);
    const affected: Array<{ branchId: string; startsAt: string; endsAt: string }> = [];
    for (const appointment of appointments) {
      const date = localDateAt(appointment.startsAt, timezone);
      const window = await this.window(clinicId, date, repository);
      const range = this.windowRange(date, timezone, window.startMinute, window.endMinute);
      const [version, exceptions] = await Promise.all([
        repository.findEffectiveSchedule(clinicId, doctorId, date),
        repository.listActiveExceptions(clinicId, doctorId, range.end, range.start),
      ]);
      const intervals = this.calculator.calculate({
        branchId: appointment.branchId,
        localDate: date,
        timezone,
        bookingWindow: window,
        weeklyIntervals: version?.intervals ?? [],
        exceptions,
      });
      if (!intervals.some((interval) => interval.start <= appointment.startsAt && interval.end >= appointment.endsAt)) {
        affected.push({ branchId: appointment.branchId, startsAt: appointment.startsAt.toISOString(), endsAt: appointment.endsAt.toISOString() });
      }
    }
    if (affected.length) {
      throw new AppError("Schedule change conflicts with future appointments", 409, "SCHEDULE_HAS_FUTURE_APPOINTMENTS", {
        affectedCount: affected.length,
        affectedIntervals: affected.slice(0, 10),
        remainingCount: Math.max(0, affected.length - 10),
      });
    }
  }
  private date(value: unknown) { try { if (typeof value !== "string") throw new Error(); return assertLocalDate(value); } catch { throw this.invalid("date"); } }
  private integer(value: unknown, field: string) { if (typeof value !== "number" || !Number.isInteger(value)) throw this.invalid(field); return value; }
  private positiveInteger(value: unknown, field: string) { const number = this.integer(value, field); if (number < 1) throw this.invalid(field); return number; }
  private nonNegativeInteger(value: unknown, field: string) { const number = this.integer(value, field); if (number < 0) throw this.invalid(field); return number; }
  private optionalUuid(value: unknown, field: string) { if (value === null || value === undefined || value === "") return null; const id = String(value); try { this.uuid(id); } catch { throw this.exceptionInvalid(field); } return id; }
  private reason(value: unknown) { if (value === null || value === undefined || value === "") return null; if (typeof value !== "string" || value.trim().length > 500) throw this.exceptionInvalid("reason"); return value.trim(); }
  private uuid(value: string) { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw this.invalid("id"); }
  private invalid(field: string) { return new AppError(`Invalid ${field}`, 400, "SCHEDULE_INTERVAL_INVALID", { field }); }
  private exceptionInvalid(field: string) { return new AppError(`Invalid ${field}`, 400, "SCHEDULE_EXCEPTION_INVALID", { field }); }
}
