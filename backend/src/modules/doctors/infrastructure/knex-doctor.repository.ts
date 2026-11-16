import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type { DoctorRepository } from "../contracts/doctor.repository";
import type { DoctorProfile, DoctorSearchCriteria, DoctorStatus } from "../doctor.types";

type DoctorRow = { id: string; clinic_id: string; employee_id: string; specialty: string | null; status: DoctorStatus; created_at: Date; updated_at: Date; full_name: string; employment_status: "ACTIVE" | "INACTIVE" };

export class DoctorProfileConflictError extends Error {}
export class DoctorFutureAppointmentsConflictError extends Error {
  constructor(public readonly details: { affectedCount: number; affectedIntervals: Array<{ branchId: string; startsAt: string; endsAt: string }>; remainingCount: number }) {
    super("Doctor has future appointments");
  }
}

export class KnexDoctorRepository implements DoctorRepository {
  constructor(private readonly knex: Knex = db) {}

  async list(clinicId: string, criteria: DoctorSearchCriteria): Promise<DoctorProfile[]> {
    const query = this.base().where("doctor_profiles.clinic_id", clinicId);
    if (criteria.activeOnly) query.andWhere("doctor_profiles.status", "ACTIVE").andWhere("employees.employment_status", "ACTIVE");
    if (criteria.employeeId) query.andWhere("doctor_profiles.employee_id", criteria.employeeId);
    const rows = await query.orderBy("employees.full_name");
    return Promise.all(rows.map((row) => this.hydrate(row)));
  }

  async findById(clinicId: string, doctorId: string): Promise<DoctorProfile | null> {
    const row = await this.base().where({ "doctor_profiles.clinic_id": clinicId, "doctor_profiles.id": doctorId }).first();
    return row ? this.hydrate(row) : null;
  }

  async employeeCanBecomeDoctor(clinicId: string, employeeId: string): Promise<boolean> {
    return Boolean(await this.knex("employees").select("id").where({ clinic_id: clinicId, id: employeeId, employment_status: "ACTIVE" }).whereNotNull("user_id").first());
  }

  async create(clinicId: string, employeeId: string, specialty: string | null, actorUserId: string): Promise<DoctorProfile> {
    try {
      return await this.knex.transaction(async (trx) => {
        const [row] = await trx("doctor_profiles").insert({ clinic_id: clinicId, employee_id: employeeId, specialty, status: "ACTIVE" }).returning("*");
        await this.audit(trx, clinicId, actorUserId, row.id, "DOCTOR_CREATED", ["employeeId", "specialty", "status"]);
        return this.findWith(trx, clinicId, row.id);
      });
    } catch (error) {
      if (typeof error === "object" && error && "constraint" in error && error.constraint === "doctor_profiles_employee_unique") throw new DoctorProfileConflictError();
      throw error;
    }
  }

  async update(clinicId: string, doctorId: string, specialty: string | null, actorUserId: string): Promise<DoctorProfile | null> {
    return this.knex.transaction(async (trx) => {
      const [row] = await trx("doctor_profiles").where({ clinic_id: clinicId, id: doctorId }).update({ specialty }).returning("id");
      if (!row) return null;
      await this.audit(trx, clinicId, actorUserId, doctorId, "DOCTOR_UPDATED", ["specialty"]);
      return this.findWith(trx, clinicId, doctorId);
    });
  }

  async setStatus(clinicId: string, doctorId: string, status: DoctorStatus, actorUserId: string, now: Date): Promise<DoctorProfile | null> {
    return this.knex.transaction(async (trx) => {
      const current = await trx("doctor_profiles").select("id", "status").where({ clinic_id: clinicId, id: doctorId }).forUpdate().first();
      if (!current) return null;
      if (current.status === status) return this.findWith(trx, clinicId, doctorId);
      if (status === "INACTIVE") {
        const appointments = await trx("appointments")
          .select("branch_id", "planned_start_at", "planned_end_at")
          .where({ clinic_id: clinicId, doctor_id: doctorId })
          .whereNull("outcome")
          .andWhere("planned_end_at", ">", now)
          .orderBy("planned_start_at");
        if (appointments.length) {
          const intervals = appointments.slice(0, 10).map((row) => ({
            branchId: String(row.branch_id),
            startsAt: new Date(row.planned_start_at).toISOString(),
            endsAt: new Date(row.planned_end_at).toISOString(),
          }));
          throw new DoctorFutureAppointmentsConflictError({
            affectedCount: appointments.length,
            affectedIntervals: intervals,
            remainingCount: Math.max(0, appointments.length - intervals.length),
          });
        }
      }
      const [row] = await trx("doctor_profiles").where({ clinic_id: clinicId, id: doctorId }).update({ status }).returning("id");
      await this.audit(trx, clinicId, actorUserId, doctorId, status === "ACTIVE" ? "DOCTOR_REACTIVATED" : "DOCTOR_DEACTIVATED", ["status"]);
      return this.findWith(trx, clinicId, doctorId);
    });
  }

  private base(connection: Knex | Knex.Transaction = this.knex) {
    return connection<DoctorRow>("doctor_profiles").select("doctor_profiles.*", "employees.full_name", "employees.employment_status")
      .join("employees", "employees.id", "doctor_profiles.employee_id");
  }

  private async findWith(connection: Knex | Knex.Transaction, clinicId: string, doctorId: string) {
    const row = await this.base(connection).where({ "doctor_profiles.clinic_id": clinicId, "doctor_profiles.id": doctorId }).first();
    return this.hydrate(row! , connection);
  }

  private async hydrate(row: DoctorRow, connection: Knex | Knex.Transaction = this.knex): Promise<DoctorProfile> {
    const workBranches = await connection("branches").select("branches.id", "branches.name")
      .join("employee_branches", "employee_branches.branch_id", "branches.id")
      .where("employee_branches.employee_id", row.employee_id).orderBy("branches.name");
    return { id: row.id, clinicId: row.clinic_id, employeeId: row.employee_id, specialty: row.specialty, status: row.status,
      employee: { fullName: row.full_name, employmentStatus: row.employment_status, workBranches }, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private async audit(trx: Knex.Transaction, clinicId: string, actorUserId: string, doctorId: string, action: string, changedFields: string[]) {
    await trx("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actorUserId, action, entity_type: "DOCTOR", entity_id: doctorId, metadata: JSON.stringify({ changedFields }) });
  }
}
