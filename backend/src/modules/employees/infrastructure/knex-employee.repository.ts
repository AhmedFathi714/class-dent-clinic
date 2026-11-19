import { canResendInvitation } from "../../auth/infrastructure/knex-invitation-eligibility";
import { lockAccountManagementScope } from "../../auth/infrastructure/knex-account-management-scope";
import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type { AdminUserSummary } from "../../auth/auth.types";
import { setAccountStatus } from "../../auth/infrastructure/knex-account-status";
import type { EmployeeRepository } from "../contracts/employee.repository";
import type {
  Employee,
  EmployeeCreateFields,
  EmployeeMutationResult,
  EmployeePage,
  EmployeeSearchCriteria,
  EmployeeUpdateFields,
} from "../employee.types";

type EmployeeRow = {
  id: string;
  clinic_id: string;
  user_id: string | null;
  full_name: string;
  phone: string | null;
  date_of_birth: string | Date | null;
  hire_date: string | Date | null;
  job_title: string | null;
  department: string | null;
  employment_status: "ACTIVE" | "INACTIVE";
  version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
};

const dateOnly = (value: string | Date | null): string | null => {
  if (!value) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
};

export class KnexEmployeeRepository implements EmployeeRepository {
  constructor(private readonly connection: Knex | Knex.Transaction = db) {}

  async authorizeMutation(clinicId: string, actorUserId: string, permission: string, requestedBranchIds?: string[], targetEmployeeId?: string, requireOwner?: boolean): Promise<void> {
    await lockAccountManagementScope(this.connection, { clinicId, actorUserId, permission, requestedBranchIds, targetEmployeeId, requireOwner });
  }

  async search(clinicId: string, criteria: EmployeeSearchCriteria): Promise<EmployeePage> {
    const base = this.connection<EmployeeRow>("employees").where("employees.clinic_id", clinicId);
    if (criteria.status) base.andWhere("employees.employment_status", criteria.status);
    if (criteria.department) base.andWhere("employees.department", criteria.department);
    if (criteria.branchId) {
      base.whereExists(this.connection("employee_branches")
        .select(this.connection.raw("1"))
        .whereRaw("employee_branches.employee_id = employees.id")
        .andWhere("employee_branches.branch_id", criteria.branchId));
    }
    if (criteria.query) {
      const like = `%${criteria.query}%`;
      base.leftJoin("users", "users.id", "employees.user_id")
        .andWhere((builder) => builder.whereILike("employees.full_name", like)
          .orWhereILike("employees.phone", like)
          .orWhereILike("users.username", like)
          .orWhereILike("users.email", like));
    }

    const countRow = await base.clone().clearSelect().clearOrder().countDistinct<{ count: string }[]>("employees.id as count").first();
    const rows = await base.clone().select("employees.*").distinct().orderBy("employees.full_name")
      .offset((criteria.page - 1) * criteria.limit).limit(criteria.limit);
    const items = await Promise.all(rows.map((row) => this.hydrate(row)));
    const total = Number(countRow?.count ?? 0);
    return { items, page: criteria.page, limit: criteria.limit, total, totalPages: total ? Math.ceil(total / criteria.limit) : 0 };
  }

  async findById(clinicId: string, employeeId: string): Promise<Employee | null> {
    const row = await this.connection<EmployeeRow>("employees").where({ clinic_id: clinicId, id: employeeId }).first();
    return row ? this.hydrate(row) : null;
  }

  async roleIdsBelongToClinic(clinicId: string, roleIds: string[]): Promise<boolean> {
    if (roleIds.length === 0) return false;
    const [{ count }] = await this.connection("roles").where({ clinic_id: clinicId, is_active: true })
      .whereIn("id", [...new Set(roleIds)]).countDistinct("id as count");
    return Number(count) === new Set(roleIds).size;
  }

  async roleCodesForIds(clinicId: string, roleIds: string[]): Promise<string[]> {
    const rows = await this.connection("roles")
      .select("code")
      .where({ clinic_id: clinicId, is_active: true })
      .whereIn("id", [...new Set(roleIds)])
      .orderBy("code");
    return rows.map((row) => String(row.code));
  }

  async branchIdsBelongToClinic(clinicId: string, branchIds: string[]): Promise<boolean> {
    if (branchIds.length === 0) return false;
    const [{ count }] = await this.connection("branches").where({ clinic_id: clinicId, is_active: true })
      .whereIn("id", [...new Set(branchIds)]).countDistinct("id as count");
    return Number(count) === new Set(branchIds).size;
  }

  async roleIdsIncludeOwner(clinicId: string, roleIds: string[]): Promise<boolean> {
    return Boolean(await this.connection("roles").select("id").where({ clinic_id: clinicId, code: "OWNER" }).whereIn("id", roleIds).first());
  }

  async getLinkedAccessContext(clinicId: string, employeeId: string): Promise<{ accessBranchIds: string[]; isOwner: boolean } | null> {
    const employee = await this.connection("employees").select("user_id").where({ clinic_id: clinicId, id: employeeId }).first();
    if (!employee) return null;
    if (!employee.user_id) return { accessBranchIds: [], isOwner: false };
    const branches = await this.connection("user_branches").select("branch_id").where({ user_id: employee.user_id });
    const owner = await this.connection("user_roles").join("roles", "roles.id", "user_roles.role_id")
      .where("user_roles.user_id", employee.user_id).andWhere("roles.code", "OWNER").first();
    return { accessBranchIds: branches.map((row) => String(row.branch_id)), isOwner: Boolean(owner) };
  }

  async create(clinicId: string, actorUserId: string, userId: string, input: EmployeeCreateFields): Promise<Employee> {
    const [row] = await this.connection<EmployeeRow>("employees").insert({
      clinic_id: clinicId,
      user_id: userId,
      full_name: input.fullName,
      phone: input.phone,
      date_of_birth: input.dateOfBirth,
      hire_date: input.hireDate,
      job_title: input.jobTitle,
      department: input.department,
      employment_status: "ACTIVE",
      version: 1,
      created_by: actorUserId,
      updated_by: actorUserId,
    }).returning("*");
    await this.connection("employee_branches").insert(input.workBranchIds.map((branchId) => ({
      clinic_id: clinicId,
      employee_id: row.id,
      branch_id: branchId,
    })));
    return this.hydrate(row);
  }

  async update(
    clinicId: string,
    employeeId: string,
    actorUserId: string,
    expectedVersion: number,
    input: EmployeeUpdateFields,
  ): Promise<EmployeeMutationResult | null> {
    const columns: Record<string, unknown> = { updated_by: actorUserId, version: expectedVersion + 1 };
    const mapping: Array<[keyof EmployeeUpdateFields, string]> = [
      ["fullName", "full_name"], ["phone", "phone"], ["dateOfBirth", "date_of_birth"],
      ["hireDate", "hire_date"], ["jobTitle", "job_title"], ["department", "department"],
    ];
    for (const [property, column] of mapping) {
      if (Object.prototype.hasOwnProperty.call(input, property)) columns[column] = input[property];
    }
    const [row] = await this.connection<EmployeeRow>("employees")
      .where({ clinic_id: clinicId, id: employeeId, version: expectedVersion })
      .update(columns).returning("*");
    if (!row) {
      const exists = await this.connection("employees").select("id").where({ clinic_id: clinicId, id: employeeId }).first();
      return exists ? { blockedReason: "VERSION_CONFLICT" } : null;
    }
    if (input.workBranchIds) {
      await this.connection("employee_branches").where({ employee_id: employeeId }).delete();
      await this.connection("employee_branches").insert(input.workBranchIds.map((branchId) => ({
        clinic_id: clinicId, employee_id: employeeId, branch_id: branchId,
      })));
    }
    if (row.user_id && (Object.prototype.hasOwnProperty.call(input, "fullName") || Object.prototype.hasOwnProperty.call(input, "phone"))) {
      const userColumns: Record<string, unknown> = {};
      if (Object.prototype.hasOwnProperty.call(input, "fullName")) userColumns.display_name = input.fullName;
      if (Object.prototype.hasOwnProperty.call(input, "phone")) userColumns.phone = input.phone;
      await this.connection("users").where({ id: row.user_id, clinic_id: clinicId }).update(userColumns);
    }
    return { value: await this.hydrate(row) };
  }

  async deactivate(clinicId: string, employeeId: string, actorUserId: string, now: Date): Promise<EmployeeMutationResult | null> {
    const employee = await this.connection<EmployeeRow>("employees").where({ clinic_id: clinicId, id: employeeId }).forUpdate().first();
    if (!employee) return null;
    const doctor = await this.connection("doctor_profiles").where({ clinic_id: clinicId, employee_id: employeeId }).forUpdate().first();
    if (doctor) {
      const appointments = await this.connection("appointments")
        .select("appointments.branch_id", "appointments.planned_start_at", "appointments.planned_end_at")
        .where({ "appointments.clinic_id": clinicId, "appointments.doctor_id": doctor.id })
        .whereNull("appointments.outcome")
        .andWhere("appointments.planned_end_at", ">", now)
        .orderBy("appointments.planned_start_at");
      if (appointments.length) {
        const intervals = appointments.slice(0, 10).map((row) => ({
          branchId: String(row.branch_id),
          startsAt: new Date(row.planned_start_at).toISOString(),
          endsAt: new Date(row.planned_end_at).toISOString(),
        }));
        return {
          blockedReason: "FUTURE_APPOINTMENTS",
          conflictDetails: { affectedCount: appointments.length, affectedIntervals: intervals, remainingCount: Math.max(0, appointments.length - intervals.length) },
        };
      }
    }

    let accountChanged = false;
    if (employee.user_id) {
      const account = await this.connection("users").select("status").where({ id: employee.user_id, clinic_id: clinicId }).first();
      const activeSession = await this.connection("auth_sessions").select("id").where({ user_id: employee.user_id }).whereNull("revoked_at").first();
      accountChanged = account?.status !== "DISABLED" || Boolean(activeSession);
      const accountResult = await setAccountStatus(
        this.connection as Knex.Transaction,
        employee.user_id,
        clinicId,
        "DISABLED",
        now,
        () => this.loadAccount(employee.user_id!, clinicId),
      );
      if (accountResult && "blockedReason" in accountResult) {
        return { blockedReason: accountResult.blockedReason === "LAST_ACTIVE_OWNER" ? "LAST_ACTIVE_OWNER" : "VERSION_CONFLICT" };
      }
    }
    const employeeChanged = employee.employment_status !== "INACTIVE";
    const [updated] = employeeChanged
      ? await this.connection<EmployeeRow>("employees").where({ clinic_id: clinicId, id: employeeId }).update({
          employment_status: "INACTIVE",
          updated_by: actorUserId,
          version: employee.version + 1,
        }).returning("*")
      : [employee];
    const doctorChanged = Boolean(doctor && doctor.status !== "INACTIVE");
    if (doctorChanged) {
      await this.connection("doctor_profiles").where({ clinic_id: clinicId, id: doctor.id }).update({ status: "INACTIVE" });
    }
    return {
      value: await this.hydrate(updated),
      changed: employeeChanged || doctorChanged || accountChanged,
      employeeChanged,
      doctorProfileId: doctor?.id,
      doctorChanged,
      userId: employee.user_id ?? undefined,
      accountChanged,
    };
  }

  async hasFutureDoctorAppointments(clinicId: string, employeeId: string, now: Date): Promise<boolean> {
    const row = await this.connection("appointments")
      .select("appointments.id")
      .join("doctor_profiles", function joinDoctor() { this.on("doctor_profiles.id", "=", "appointments.doctor_id").andOn("doctor_profiles.clinic_id", "=", "appointments.clinic_id"); })
      .where({ "appointments.clinic_id": clinicId, "doctor_profiles.employee_id": employeeId })
      .whereNull("appointments.outcome").andWhere("appointments.planned_start_at", ">=", now).first();
    return Boolean(row);
  }

  async reactivate(clinicId: string, employeeId: string, actorUserId: string): Promise<EmployeeMutationResult | null> {
    const employee = await this.connection<EmployeeRow>("employees").where({ clinic_id: clinicId, id: employeeId }).forUpdate().first();
    if (!employee) return null;
    if (employee.employment_status === "ACTIVE") return { blockedReason: "ALREADY_ACTIVE" };
    const [updated] = await this.connection<EmployeeRow>("employees").where({ id: employeeId }).update({
      employment_status: "ACTIVE",
      updated_by: actorUserId,
      version: employee.version + 1,
    }).returning("*");
    return { value: await this.hydrate(updated) };
  }

  private async hydrate(row: EmployeeRow): Promise<Employee> {
    const workBranches = await this.connection("branches").select("branches.id", "branches.name")
      .join("employee_branches", "employee_branches.branch_id", "branches.id")
      .where("employee_branches.employee_id", row.id).orderBy("branches.name");
    const account = row.user_id ? await this.loadAccount(row.user_id, row.clinic_id) : null;
    return {
      id: row.id,
      clinicId: row.clinic_id,
      userId: row.user_id,
      fullName: row.full_name,
      phone: row.phone,
      dateOfBirth: dateOnly(row.date_of_birth),
      hireDate: dateOnly(row.hire_date),
      jobTitle: row.job_title,
      department: row.department,
      employmentStatus: row.employment_status,
      version: Number(row.version),
      workBranches,
      account,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private async loadAccount(userId: string, clinicId: string): Promise<AdminUserSummary> {
    const user = await this.connection("users").select("id", "username", "email", "display_name", "status", "must_change_password", "temporary_password_expires_at", "onboarding_method")
      .where({ id: userId, clinic_id: clinicId }).first();
    const roles = await this.connection("roles").select("roles.id", "roles.code").join("user_roles", "roles.id", "user_roles.role_id")
      .where("user_roles.user_id", userId).orderBy("roles.code");
    const branches = await this.connection("branches").select("branches.id", "branches.name").join("user_branches", "branches.id", "user_branches.branch_id")
      .where("user_branches.user_id", userId).orderBy("branches.name");
    return { canResendInvitation: await canResendInvitation(this.connection, user), id: String(user.id), username: String(user.username), email: String(user.email ?? ""), name: String(user.display_name), status: user.status, mustChangePassword: Boolean(user.must_change_password),
        onboardingMethod: user.onboarding_method ?? null, temporaryPasswordExpiresAt: user.temporary_password_expires_at?.toISOString() ?? null, roles, branches };
  }
}
