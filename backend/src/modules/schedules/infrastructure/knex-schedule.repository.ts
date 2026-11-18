import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type { NewExceptionRecord, ScheduleRepository } from "../contracts/schedule.repository";
import type {
  BookingWindow,
  NewWeeklyInterval,
  ScheduleDoctorContext,
  ScheduleException,
  ScheduleExceptionStatus,
  ScheduleExceptionType,
  ScheduleVersion,
  WeeklyInterval,
} from "../schedule.types";

type VersionRow = { id: string; doctor_id: string; effective_from: string | Date; revision: number; cancelled_at: Date | null };
type IntervalRow = { id: string; branch_id: string; weekday_iso: number; start_minute: number; end_minute: number };
type ExceptionRow = { id: string; doctor_id: string; branch_id: string | null; exception_type: ScheduleExceptionType; starts_at: Date; ends_at: Date; status: ScheduleExceptionStatus; version: number; reason: string | null; created_at: Date; updated_at: Date; cancelled_at: Date | null };

const dateOnly = (value: string | Date) => value instanceof Date
  ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`
  : String(value).slice(0, 10);

export class KnexScheduleRepository implements ScheduleRepository {
  constructor(private readonly connection: Knex | Knex.Transaction = db) {}

  transaction<T>(work: (repository: ScheduleRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) return work(this);
    return (this.connection as Knex).transaction((trx) => work(new KnexScheduleRepository(trx)));
  }

  async lockDoctor(clinicId: string, doctorId: string): Promise<void> {
    await this.connection("doctor_profiles").select("id").where({ clinic_id: clinicId, id: doctorId }).forUpdate().first();
  }

  async findDoctorContext(clinicId: string, doctorId: string): Promise<ScheduleDoctorContext | null> {
    const row = await this.connection("doctor_profiles")
      .select("doctor_profiles.id", "doctor_profiles.employee_id", "doctor_profiles.specialty", "doctor_profiles.status as doctor_status", "employees.user_id", "employees.full_name", "employees.employment_status")
      .join("employees", function joinEmployee() {
        this.on("employees.id", "=", "doctor_profiles.employee_id")
          .andOn("employees.clinic_id", "=", "doctor_profiles.clinic_id");
      })
      .where({ "doctor_profiles.clinic_id": clinicId, "doctor_profiles.id": doctorId })
      .first();
    if (!row) return null;
    const branches = await this.connection("employee_branches")
      .select("branches.id", "branches.name", "branches.is_active")
      .join("branches", function joinBranch() {
        this.on("branches.id", "=", "employee_branches.branch_id")
          .andOn("branches.clinic_id", "=", "employee_branches.clinic_id");
      })
      .where({ "employee_branches.clinic_id": clinicId, "employee_branches.employee_id": row.employee_id })
      .orderBy("branches.name");
    return {
      id: String(row.id), userId: row.user_id ? String(row.user_id) : null, fullName: String(row.full_name), specialty: row.specialty ? String(row.specialty) : null,
      doctorStatus: row.doctor_status, employmentStatus: row.employment_status,
      workBranches: branches.map((branch) => ({ id: String(branch.id), name: String(branch.name), isActive: Boolean(branch.is_active) })),
    };
  }

  async findClinicTimezone(clinicId: string): Promise<string | null> {
    const row = await this.connection("clinics").select("timezone").where({ id: clinicId }).first();
    return row ? String(row.timezone) : null;
  }

  async findEffectiveBookingWindow(clinicId: string, localDate: string): Promise<BookingWindow | null> {
    const row = await this.connection("clinic_booking_window_versions").select("id", "effective_from", "revision", "start_minute", "end_minute")
      .where({ clinic_id: clinicId }).whereNull("cancelled_at").andWhere("effective_from", "<=", localDate)
      .orderBy("effective_from", "desc").first();
    return row ? { id: String(row.id), effectiveFrom: dateOnly(row.effective_from), revision: Number(row.revision), startMinute: Number(row.start_minute), endMinute: Number(row.end_minute) } : null;
  }

  async findEffectiveSchedule(clinicId: string, doctorId: string, localDate: string): Promise<ScheduleVersion | null> {
    const row = await this.connection("doctor_schedule_versions").where({ clinic_id: clinicId, doctor_id: doctorId })
      .whereNull("cancelled_at").andWhere("effective_from", "<=", localDate).orderBy("effective_from", "desc").first();
    return row ? this.hydrateVersion(row as VersionRow) : null;
  }

  async listScheduleVersions(clinicId: string, doctorId: string): Promise<ScheduleVersion[]> {
    const rows = await this.connection("doctor_schedule_versions").where({ clinic_id: clinicId, doctor_id: doctorId }).orderBy("effective_from", "desc").orderBy("revision", "desc");
    return Promise.all(rows.map((row) => this.hydrateVersion(row as VersionRow)));
  }

  async listScheduleExceptions(clinicId: string, doctorId: string): Promise<ScheduleException[]> {
    const rows = await this.connection("doctor_schedule_exceptions").where({ clinic_id: clinicId, doctor_id: doctorId }).orderBy("starts_at", "desc").orderBy("id");
    return rows.map((row) => this.mapException(row as ExceptionRow));
  }

  async findLatestRevision(clinicId: string, doctorId: string): Promise<number> {
    const row = await this.connection("doctor_schedule_versions").max({ revision: "revision" }).where({ clinic_id: clinicId, doctor_id: doctorId }).first();
    return Number(row?.revision ?? 0);
  }

  async findScheduleVersion(clinicId: string, doctorId: string, versionId: string): Promise<ScheduleVersion | null> {
    const row = await this.connection("doctor_schedule_versions").where({ clinic_id: clinicId, doctor_id: doctorId, id: versionId }).first();
    return row ? this.hydrateVersion(row as VersionRow) : null;
  }

  async findNextEffectiveDate(clinicId: string, doctorId: string, afterDate: string): Promise<string | null> {
    const row = await this.connection("doctor_schedule_versions").select("effective_from").where({ clinic_id: clinicId, doctor_id: doctorId }).whereNull("cancelled_at").andWhere("effective_from", ">", afterDate).orderBy("effective_from").first();
    return row ? dateOnly(row.effective_from) : null;
  }

  async listActiveAppointments(clinicId: string, doctorId: string, startsAt: Date, endsBefore?: Date): Promise<Array<{ branchId: string; startsAt: Date; endsAt: Date }>> {
    const query = this.connection("appointments").select("branch_id", "planned_start_at", "planned_end_at").where({ clinic_id: clinicId, doctor_id: doctorId }).whereNull("outcome").andWhere("planned_end_at", ">", startsAt);
    if (endsBefore) query.andWhere("planned_start_at", "<", endsBefore);
    const rows = await query.orderBy("planned_start_at");
    return rows.map((row) => ({ branchId: String(row.branch_id), startsAt: row.planned_start_at as Date, endsAt: row.planned_end_at as Date }));
  }

  async countOverlappingAppointments(clinicId: string, doctorId: string, branchId: string | null, startsAt: Date, endsAt: Date): Promise<number> {
    const query = this.connection("appointments").count({ count: "id" }).where({ clinic_id: clinicId, doctor_id: doctorId }).whereNull("outcome").andWhere("planned_start_at", "<", endsAt).andWhere("planned_end_at", ">", startsAt);
    if (branchId) query.andWhere("branch_id", branchId);
    const [row] = await query;
    return Number(row?.count ?? 0);
  }

  async listActiveExceptions(clinicId: string, doctorId: string, startsBefore: Date, endsAfter: Date): Promise<ScheduleException[]> {
    const rows = await this.connection("doctor_schedule_exceptions").where({ clinic_id: clinicId, doctor_id: doctorId, status: "ACTIVE" })
      .andWhere("starts_at", "<", startsBefore).andWhere("ends_at", ">", endsAfter).orderBy("starts_at");
    return rows.map((row) => this.mapException(row as ExceptionRow));
  }

  async findException(clinicId: string, doctorId: string, exceptionId: string): Promise<ScheduleException | null> {
    const row = await this.connection("doctor_schedule_exceptions").where({ clinic_id: clinicId, doctor_id: doctorId, id: exceptionId }).first();
    return row ? this.mapException(row as ExceptionRow) : null;
  }

  async createScheduleVersion(input: { clinicId: string; doctorId: string; effectiveFrom: string; revision: number; actorUserId: string; intervals: NewWeeklyInterval[] }): Promise<ScheduleVersion> {
    const [rawRow] = await this.connection("doctor_schedule_versions").insert({
      clinic_id: input.clinicId, doctor_id: input.doctorId, effective_from: input.effectiveFrom,
      revision: input.revision, created_by: input.actorUserId,
    }).returning("*");
    const row = rawRow as VersionRow;
    if (input.intervals.length) await this.connection("doctor_weekly_intervals").insert(input.intervals.map((interval) => ({
      clinic_id: input.clinicId, schedule_version_id: row.id, branch_id: interval.branchId,
      weekday_iso: interval.weekdayIso, start_minute: interval.startMinute, end_minute: interval.endMinute,
    })));
    await this.audit(input.clinicId, input.actorUserId, row.id, "DOCTOR_SCHEDULE_VERSION_CREATED", { doctorId: input.doctorId, scheduleRevision: input.revision });
    return this.hydrateVersion(row);
  }

  async cancelScheduleVersion(input: { clinicId: string; doctorId: string; versionId: string; actorUserId: string; cancelledAt: Date }): Promise<ScheduleVersion | null> {
    const [rawRow] = await this.connection("doctor_schedule_versions").where({ clinic_id: input.clinicId, doctor_id: input.doctorId, id: input.versionId }).whereNull("cancelled_at")
      .update({ cancelled_at: input.cancelledAt, cancelled_by: input.actorUserId }).returning("*");
    if (!rawRow) return null;
    const row = rawRow as VersionRow;
    await this.audit(input.clinicId, input.actorUserId, row.id, "DOCTOR_SCHEDULE_VERSION_CANCELLED", { doctorId: input.doctorId, scheduleRevision: row.revision });
    return this.hydrateVersion(row);
  }

  async createException(input: { clinicId: string; doctorId: string; actorUserId: string; exception: NewExceptionRecord }): Promise<ScheduleException> {
    const [rawRow] = await this.connection("doctor_schedule_exceptions").insert({
      clinic_id: input.clinicId, doctor_id: input.doctorId, branch_id: input.exception.branchId,
      exception_type: input.exception.exceptionType, starts_at: input.exception.startsAt, ends_at: input.exception.endsAt,
      reason: input.exception.reason, created_by: input.actorUserId,
    }).returning("*");
    const row = rawRow as ExceptionRow;
    await this.audit(input.clinicId, input.actorUserId, row.id, "DOCTOR_SCHEDULE_EXCEPTION_CREATED", { doctorId: input.doctorId, branchId: input.exception.branchId });
    return this.mapException(row);
  }

  async updateException(input: { clinicId: string; doctorId: string; exceptionId: string; expectedVersion: number; actorUserId: string; exception: NewExceptionRecord }): Promise<ScheduleException | "VERSION_CONFLICT" | null> {
    const existing = await this.connection("doctor_schedule_exceptions").select("id", "version", "status").where({ clinic_id: input.clinicId, doctor_id: input.doctorId, id: input.exceptionId }).first();
    if (!existing) return null;
    if (existing.status !== "ACTIVE" || Number(existing.version) !== input.expectedVersion) return "VERSION_CONFLICT";
    const [rawRow] = await this.connection("doctor_schedule_exceptions").where({ id: input.exceptionId, version: input.expectedVersion, status: "ACTIVE" }).update({
      branch_id: input.exception.branchId, exception_type: input.exception.exceptionType,
      starts_at: input.exception.startsAt, ends_at: input.exception.endsAt, reason: input.exception.reason,
      version: input.expectedVersion + 1,
    }).returning("*");
    if (!rawRow) return "VERSION_CONFLICT";
    const row = rawRow as ExceptionRow;
    await this.audit(input.clinicId, input.actorUserId, row.id, "DOCTOR_SCHEDULE_EXCEPTION_UPDATED", { doctorId: input.doctorId, branchId: input.exception.branchId });
    return this.mapException(row);
  }

  async cancelException(input: { clinicId: string; doctorId: string; exceptionId: string; expectedVersion: number; actorUserId: string; cancelledAt: Date }): Promise<ScheduleException | "VERSION_CONFLICT" | null> {
    const existing = await this.connection("doctor_schedule_exceptions").select("id", "version", "status").where({ clinic_id: input.clinicId, doctor_id: input.doctorId, id: input.exceptionId }).first();
    if (!existing) return null;
    if (existing.status !== "ACTIVE" || Number(existing.version) !== input.expectedVersion) return "VERSION_CONFLICT";
    const [rawRow] = await this.connection("doctor_schedule_exceptions").where({ id: input.exceptionId, version: input.expectedVersion, status: "ACTIVE" }).update({
      status: "CANCELLED", cancelled_at: input.cancelledAt, cancelled_by: input.actorUserId, version: input.expectedVersion + 1,
    }).returning("*");
    if (!rawRow) return "VERSION_CONFLICT";
    const row = rawRow as ExceptionRow;
    await this.audit(input.clinicId, input.actorUserId, row.id, "DOCTOR_SCHEDULE_EXCEPTION_CANCELLED", { doctorId: input.doctorId, branchId: row.branch_id });
    return this.mapException(row);
  }

  private async hydrateVersion(row: VersionRow): Promise<ScheduleVersion> {
    const intervalRows = await this.connection("doctor_weekly_intervals").where({ schedule_version_id: row.id }).orderBy(["weekday_iso", "start_minute"]);
    const intervals: WeeklyInterval[] = intervalRows.map((rawInterval) => { const interval = rawInterval as IntervalRow; return ({ id: String(interval.id), branchId: String(interval.branch_id), weekdayIso: Number(interval.weekday_iso), startMinute: Number(interval.start_minute), endMinute: Number(interval.end_minute) }); });
    return { id: String(row.id), doctorId: String(row.doctor_id), effectiveFrom: dateOnly(row.effective_from), revision: Number(row.revision), cancelledAt: row.cancelled_at, intervals };
  }

  private mapException = (row: ExceptionRow): ScheduleException => ({
    id: String(row.id), doctorId: String(row.doctor_id), branchId: row.branch_id ? String(row.branch_id) : null,
    exceptionType: row.exception_type, startsAt: row.starts_at, endsAt: row.ends_at, status: row.status,
    version: Number(row.version), reason: row.reason, createdAt: row.created_at, updatedAt: row.updated_at, cancelledAt: row.cancelled_at,
  });

  private async audit(clinicId: string, actorUserId: string, entityId: string, action: string, metadata: Record<string, unknown>) {
    await this.connection("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actorUserId, action, entity_type: "DOCTOR_SCHEDULE", entity_id: entityId, metadata: JSON.stringify(metadata) });
  }
}
