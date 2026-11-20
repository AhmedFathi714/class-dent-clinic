import { AppError } from "../../../shared/errors/appError";
import { normalizeUsername } from "../../../shared/identity/username-policy";
import type { AuthContext } from "../../auth/auth.types";
import { AuthIdentityConflictError } from "../../auth/contracts/auth-identity-conflict.error";
import { safeEmailDeliveryFailure, type EmailSender } from "../../auth/contracts/email-sender";
import type { OneTimeTokenService } from "../../auth/contracts/one-time-token-service";
import type { SecurityAuditWriter } from "../../auth/contracts/security-audit-writer";
import { assertAllowedRoleCombination } from "../../auth/domain/role-combination-policy";
import type { EmployeeRepository } from "../contracts/employee.repository";
import type { EmployeeUnitOfWork } from "../contracts/employee-unit-of-work";
import {
  EMPLOYMENT_STATUSES,
  type EmployeeCreateFields,
  type EmployeeSearchCriteria,
  type EmployeeUpdateFields,
  type EmploymentStatus,
} from "../employee.types";

export interface CreateEmployeeWithAccountInput {
  fullName?: unknown;
  phone?: unknown;
  dateOfBirth?: unknown;
  hireDate?: unknown;
  jobTitle?: unknown;
  department?: unknown;
  workBranchIds?: unknown;
  email?: unknown;
  username?: unknown;
  roleIds?: unknown;
  accessBranchIds?: unknown;
  onboardingMethod?: unknown;
}

export interface UpdateEmployeeInput {
  fullName?: unknown;
  phone?: unknown;
  dateOfBirth?: unknown;
  hireDate?: unknown;
  jobTitle?: unknown;
  department?: unknown;
  workBranchIds?: unknown;
  expectedVersion?: unknown;
}

export class EmployeeService {
  constructor(
    private readonly repository: EmployeeRepository,
    private readonly unitOfWork: EmployeeUnitOfWork,
    private readonly oneTimeTokens: OneTimeTokenService,
    private readonly emailSender: EmailSender,
    private readonly securityAudit: SecurityAuditWriter,
  ) {}

  search(context: AuthContext, criteria: EmployeeSearchCriteria) {
    return this.repository.search(context.clinic.id, criteria);
  }

  async get(context: AuthContext, employeeId: string) {
    this.assertUuid(employeeId);
    const employee = await this.repository.findById(context.clinic.id, employeeId);
    if (!employee) throw new AppError("Employee was not found", 404, "EMPLOYEE_NOT_FOUND");
    return employee;
  }

  async createWithAccount(context: AuthContext, input: CreateEmployeeWithAccountInput) {
    const employeeFields = this.validateCreate(input);
    const username = this.username(input.username);
    const roleIds = this.idList(input.roleIds, "roleIds");
    const accessBranchIds = this.idList(input.accessBranchIds, "accessBranchIds");
    if (input.onboardingMethod !== undefined && !["INVITATION", "TEMPORARY_PASSWORD"].includes(String(input.onboardingMethod))) throw this.invalid("onboardingMethod");
    const manual = input.onboardingMethod === "TEMPORARY_PASSWORD";
    if (!manual && this.emailSender.deliveryMode === "MANUAL_ONLY") {
      throw new AppError("Email delivery is disabled; use manual onboarding", 409, "AUTH_EMAIL_DELIVERY_DISABLED");
    }
    const email = manual ? this.optionalEmail(input.email) : this.email(input.email);
    if (manual && !context.roles.includes("OWNER")) throw new AppError("Owner authorization is required", 403, "AUTH_FORBIDDEN");
    const clinicId = context.clinic.id;

    let result;
    try {
      result = await this.unitOfWork.execute(async ({ employees, accounts, audit }) => {
        if (!await employees.roleIdsBelongToClinic(clinicId, roleIds)) throw this.invalid("roleIds", "AUTH_INVALID_ROLES");
        assertAllowedRoleCombination(await employees.roleCodesForIds(clinicId, roleIds));
        if (!await employees.branchIdsBelongToClinic(clinicId, employeeFields.workBranchIds)) throw this.invalid("workBranchIds", "EMPLOYEE_BRANCH_ACCESS_INVALID");
        if (!await employees.branchIdsBelongToClinic(clinicId, accessBranchIds)) throw this.invalid("accessBranchIds", "EMPLOYEE_BRANCH_ACCESS_INVALID");
        const owner = await employees.roleIdsIncludeOwner(clinicId, roleIds);
        if (!owner && accessBranchIds.some((branchId) => !employeeFields.workBranchIds.includes(branchId))) {
          throw this.invalid("accessBranchIds", "EMPLOYEE_BRANCH_ACCESS_INVALID");
        }
        await employees.authorizeMutation(clinicId, context.user.id, "employees.create", [...employeeFields.workBranchIds, ...accessBranchIds], undefined, manual);
        const token = manual ? null : this.oneTimeTokens.create();
        const account = await accounts.createInvitedAccount({
          onboardingMethod: manual ? "TEMPORARY_PASSWORD" : "INVITATION",
          clinicId,
          username,
          email,
          displayName: employeeFields.fullName,
          phone: employeeFields.phone ?? undefined,
          roleIds,
          branchIds: accessBranchIds,
          invitation: token ? {
            createdByUserId: context.user.id,
            tokenHash: token.hash,
            expiresAt: this.invitationExpiry(),
            usedAt: null,
          } : undefined,
        });
        const employee = await employees.create(clinicId, context.user.id, account.id, employeeFields);
        await audit.record({ clinicId, actorUserId: context.user.id, employeeId: employee.id, action: "EMPLOYEE_CREATED" });
        await audit.recordAccountCreated(clinicId, context.user.id, account.id);
        return { employee, account, token };
      });
    } catch (error) {
      if (error instanceof AuthIdentityConflictError) throw new AppError("Username or email already exists", 409, "AUTH_USER_EXISTS");
      throw error;
    }

    const deliveryToken = result.token;
    if (!deliveryToken) return { employee: result.employee, account: result.account };

    try {
      await this.emailSender.sendInvitation({ email: result.account.email, name: result.employee.fullName, token: deliveryToken.value });
    } catch (error) {
      await this.securityAudit.record({
        clinicId,
        actorUserId: context.user.id,
        targetUserId: result.account.id,
        action: "INVITATION_DELIVERY_FAILED",
        metadata: {
          deliveryPurpose: "INVITATION",
          deliveryAttempt: "INITIAL",
          ...safeEmailDeliveryFailure(error),
        },
      });
      throw new AppError("Employee was created but the invitation could not be delivered", 503, "AUTH_INVITATION_DELIVERY_FAILED", {
        employeeId: result.employee.id,
        userId: result.account.id,
      });
    }
    await this.securityAudit.record({
      clinicId,
      actorUserId: context.user.id,
      targetUserId: result.account.id,
      action: "INVITATION_SENT",
      metadata: { deliveryPurpose: "INVITATION", deliveryAttempt: "INITIAL" },
    });
    return { employee: result.employee, account: result.account };
  }

  async update(context: AuthContext, employeeId: string, input: UpdateEmployeeInput) {
    this.assertUuid(employeeId);
    const { fields, expectedVersion } = this.validateUpdate(input);
    return this.unitOfWork.execute(async ({ employees, audit }) => {
      await employees.authorizeMutation(context.clinic.id, context.user.id, "employees.update", fields.workBranchIds, employeeId);
      if (fields.workBranchIds) {
        if (!await employees.branchIdsBelongToClinic(context.clinic.id, fields.workBranchIds)) {
          throw this.invalid("workBranchIds", "EMPLOYEE_BRANCH_ACCESS_INVALID");
        }
        const linked = await employees.getLinkedAccessContext(context.clinic.id, employeeId);
        if (!linked) throw new AppError("Employee was not found", 404, "EMPLOYEE_NOT_FOUND");
        if (!linked.isOwner && linked.accessBranchIds.some((branchId) => !fields.workBranchIds!.includes(branchId))) {
          throw this.invalid("workBranchIds", "EMPLOYEE_BRANCH_ACCESS_INVALID");
        }
      }
      const result = await employees.update(context.clinic.id, employeeId, context.user.id, expectedVersion, fields);
      if (!result) throw new AppError("Employee was not found", 404, "EMPLOYEE_NOT_FOUND");
      if ("blockedReason" in result) throw new AppError("Employee was updated by another administrator", 409, "EMPLOYEE_VERSION_CONFLICT");
      await audit.record({
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        employeeId,
        action: "EMPLOYEE_UPDATED",
        changedFields: Object.keys(fields),
      });
      return result.value;
    });
  }

  deactivate(context: AuthContext, employeeId: string) {
    return this.changeEmploymentStatus(context, employeeId, false);
  }

  reactivate(context: AuthContext, employeeId: string) {
    return this.changeEmploymentStatus(context, employeeId, true);
  }

  private async changeEmploymentStatus(context: AuthContext, employeeId: string, active: boolean) {
    this.assertUuid(employeeId);
    return this.unitOfWork.execute(async ({ employees, audit }) => {
      await employees.authorizeMutation(context.clinic.id, context.user.id, active ? "employees.reactivate" : "employees.deactivate", undefined, employeeId);
      const result = active
        ? await employees.reactivate(context.clinic.id, employeeId, context.user.id)
        : await employees.deactivate(context.clinic.id, employeeId, context.user.id, new Date());
      if (!result) throw new AppError("Employee was not found", 404, "EMPLOYEE_NOT_FOUND");
      if ("blockedReason" in result) {
        if (result.blockedReason === "LAST_ACTIVE_OWNER") throw new AppError("The last active Owner cannot be deactivated", 409, "EMPLOYEE_LAST_OWNER_PROTECTED");
        if (result.blockedReason === "FUTURE_APPOINTMENTS") throw new AppError("Doctor has future appointments", 409, "EMPLOYEE_FUTURE_APPOINTMENTS", result.conflictDetails);
        if (result.blockedReason === "ALREADY_INACTIVE") throw new AppError("Employee is already inactive", 409, "EMPLOYEE_ALREADY_INACTIVE");
        if (result.blockedReason === "ALREADY_ACTIVE") throw new AppError("Employee is already active", 409, "EMPLOYEE_ALREADY_ACTIVE");
        throw new AppError("Employee status conflict", 409, "EMPLOYEE_VERSION_CONFLICT");
      }
      if (result.changed !== false) {
        if (active || result.employeeChanged) {
          await audit.record({
            clinicId: context.clinic.id,
            actorUserId: context.user.id,
            employeeId,
            action: active ? "EMPLOYEE_REACTIVATED" : "EMPLOYEE_DEACTIVATED",
          });
        }
        if (!active && result.doctorChanged && result.doctorProfileId) {
          await audit.recordDoctorArchived(context.clinic.id, context.user.id, result.doctorProfileId);
        }
        if (!active && result.accountChanged && result.userId) {
          await audit.recordAccountDisabled(context.clinic.id, context.user.id, result.userId);
        }
      }
      return result.value;
    });
  }

  private validateCreate(input: CreateEmployeeWithAccountInput): EmployeeCreateFields {
    return {
      fullName: this.requiredString(input.fullName, "fullName", 2, 200),
      phone: this.optionalString(input.phone, "phone", 50),
      dateOfBirth: this.date(input.dateOfBirth, "dateOfBirth", true),
      hireDate: this.date(input.hireDate, "hireDate", false),
      jobTitle: this.optionalString(input.jobTitle, "jobTitle", 160),
      department: this.optionalString(input.department, "department", 160),
      workBranchIds: this.idList(input.workBranchIds, "workBranchIds"),
    };
  }

  private validateUpdate(input: UpdateEmployeeInput): { fields: EmployeeUpdateFields; expectedVersion: number } {
    if (!Number.isInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) throw this.invalid("expectedVersion");
    const fields: EmployeeUpdateFields = {};
    if ("fullName" in input) fields.fullName = this.requiredString(input.fullName, "fullName", 2, 200);
    if ("phone" in input) fields.phone = this.optionalString(input.phone, "phone", 50);
    if ("dateOfBirth" in input) fields.dateOfBirth = this.date(input.dateOfBirth, "dateOfBirth", true);
    if ("hireDate" in input) fields.hireDate = this.date(input.hireDate, "hireDate", false);
    if ("jobTitle" in input) fields.jobTitle = this.optionalString(input.jobTitle, "jobTitle", 160);
    if ("department" in input) fields.department = this.optionalString(input.department, "department", 160);
    if ("workBranchIds" in input) fields.workBranchIds = this.idList(input.workBranchIds, "workBranchIds");
    if (Object.keys(fields).length === 0) throw this.invalid("body");
    return { fields, expectedVersion: Number(input.expectedVersion) };
  }

  private requiredString(value: unknown, field: string, min: number, max: number): string {
    if (typeof value !== "string") throw this.invalid(field);
    const clean = value.trim().replace(/\s+/g, " ");
    if (clean.length < min || clean.length > max) throw this.invalid(field);
    return clean;
  }

  private optionalString(value: unknown, field: string, max: number): string | null {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string") throw this.invalid(field);
    const clean = value.trim().replace(/\s+/g, " ");
    if (!clean || clean.length > max) throw this.invalid(field);
    return clean;
  }

  private date(value: unknown, field: string, rejectFuture: boolean): string | null {
    const date = this.optionalString(value, field, 10);
    if (!date) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw this.invalid(field);
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || (rejectFuture && parsed > new Date())) throw this.invalid(field);
    return date;
  }

  private username(value: unknown): string {
    try { return normalizeUsername(value); }
    catch { throw this.invalid("username"); }
  }

  private email(value: unknown): string {
    const email = this.requiredString(value, "email", 3, 255).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw this.invalid("email");
    return email;
  }

  private optionalEmail(value: unknown): string | null {
    if (value === undefined || value === null || value === "") return null;
    return this.email(value);
  }

  private idList(value: unknown, field: string): string[] {
    if (!Array.isArray(value) || value.length === 0 || value.some((id) => typeof id !== "string" || !this.isUuid(id))) throw this.invalid(field);
    return [...new Set(value)];
  }

  private assertUuid(value: string): void {
    if (!this.isUuid(value)) throw this.invalid("id");
  }

  private isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  }

  private invalid(field: string, code = "EMPLOYEE_INVALID_INPUT"): AppError {
    return new AppError(`Invalid ${field}`, 400, code, { field });
  }

  private invitationExpiry(): Date {
    return new Date(Date.now() + Number(process.env.INVITATION_TTL_HOURS ?? 48) * 60 * 60 * 1000);
  }
}

export function parseEmployeeSearch(query: Record<string, unknown>): EmployeeSearchCriteria {
  const page = positiveInteger(query.page, 1, "page");
  const limit = positiveInteger(query.limit, 25, "limit");
  if (limit > 100) throw new AppError("Invalid limit", 400, "EMPLOYEE_INVALID_INPUT", { field: "limit" });
  let status: EmploymentStatus | undefined;
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !EMPLOYMENT_STATUSES.includes(query.status as EmploymentStatus)) {
      throw new AppError("Invalid status", 400, "EMPLOYEE_INVALID_INPUT", { field: "status" });
    }
    status = query.status as EmploymentStatus;
  }
  const branchId = optionalQuery(query.branchId, "branchId");
  if (branchId && !/^[0-9a-f-]{36}$/i.test(branchId)) throw new AppError("Invalid branchId", 400, "EMPLOYEE_INVALID_INPUT", { field: "branchId" });
  return {
    query: optionalQuery(query.search ?? query.q, "search", 200),
    status,
    department: optionalQuery(query.department, "department", 160),
    branchId,
    page,
    limit,
  };
}

function positiveInteger(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new AppError(`Invalid ${field}`, 400, "EMPLOYEE_INVALID_INPUT", { field });
  return number;
}

function optionalQuery(value: unknown, field: string, max = 200): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || value.trim().length > max) throw new AppError(`Invalid ${field}`, 400, "EMPLOYEE_INVALID_INPUT", { field });
  return value.trim() || undefined;
}
