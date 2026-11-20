import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../shared/middleware/not-found.middleware";
import { runWithRequestContext } from "../../shared/observability/request-context";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { AccountAdminService } from "../auth/application/account-admin.service";
import type { AuthContext } from "../auth/auth.types";
import { EmailDeliveryError, type EmailSender } from "../auth/contracts/email-sender";
import type { OneTimeTokenService } from "../auth/contracts/one-time-token-service";
import type { SecurityAuditEvent, SecurityAuditWriter } from "../auth/contracts/security-audit-writer";
import { KnexAuthRepository } from "../auth/infrastructure/knex-auth.repository";
import { KnexAccountProvisioner } from "../auth/infrastructure/knex-account-provisioner";
import { EmployeeService } from "./application/employee.service";
import { createEmployeeRouter } from "./employee.routes";
import { KnexEmployeeRepository } from "./infrastructure/knex-employee.repository";
import { KnexEmployeeUnitOfWork } from "./infrastructure/knex-employee-unit-of-work";
import { PostgresEmployeeAuditWriter } from "./infrastructure/postgres-employee-audit-writer";
import { KnexJourneyRepository } from "../journey/infrastructure/knex-journey.repository";

const runDatabaseTests = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (runDatabaseTests) assertSafeTestDatabase();

class TestTokens implements OneTimeTokenService {
  private sequence = 0;
  create() { const value = `employee-test-token-${++this.sequence}`; return { value, hash: this.hash(value) }; }
  hash(value: string) { return `employee-test-hash-${value}`; }
}

class TestEmail implements EmailSender {
  deliveryMode: "MANUAL_ONLY" | "SMTP" = "SMTP";
  invitations: Array<{ email: string; name: string; token: string }> = [];
  fail = false;
  async sendInvitation(input: { email: string; name: string; token: string }) {
    if (this.fail) throw new EmailDeliveryError("CONNECTION", true);
    this.invitations.push(input);
  }
  async sendPasswordReset() {}
  async sendPasswordChanged() {}
}

class TestSecurityAudit implements SecurityAuditWriter {
  events: SecurityAuditEvent[] = [];
  async record(event: SecurityAuditEvent) { this.events.push(event); }
}

describe.skipIf(!runDatabaseTests)("Employee PostgreSQL integration", () => {
  const clinicA = randomUUID();
  const clinicB = randomUUID();
  const branchA = randomUUID();
  const branchA2 = randomUUID();
  const branchB = randomUUID();
  const ownerRole = randomUUID();
  const receptionRole = randomUUID();
  const financeViewerRole = randomUUID();
  const actorUserId = randomUUID();
  const actorEmployeeId = randomUUID();
  const tokens = new TestTokens();
  const email = new TestEmail();
  const securityAudit = new TestSecurityAudit();
  const repository = new KnexEmployeeRepository(db);
  const service = new EmployeeService(repository, new KnexEmployeeUnitOfWork(db), tokens, email, securityAudit);
  let createdEmployeeId: string;
  let createdUserId: string;

  const ownerContext = (permissions = ["employees.view", "employees.create", "employees.update", "employees.deactivate", "employees.reactivate"]): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: actorUserId, username: "employee.test.owner", email: "employee.test.owner@example.invalid", name: "Test Owner", initials: "T", status: "ACTIVE" },
    clinic: { id: clinicA, name: "Employee Test Clinic" },
    branches: [{ id: branchA, name: "Branch A" }, { id: branchA2, name: "Branch A2" }],
    roles: ["OWNER"],
    permissions,
  });

  const validInput = (suffix: string) => ({
    fullName: `موظف اختبار ${suffix}`,
    phone: `0109000${suffix.padStart(4, "0")}`,
    dateOfBirth: "1990-01-01",
    hireDate: "2026-01-01",
    jobTitle: "Receptionist",
    department: "Reception",
    workBranchIds: [branchA],
    email: `employee.${suffix}@example.invalid`,
    username: `employee.${suffix}`,
    roleIds: [receptionRole],
    accessBranchIds: [branchA],
  });

  beforeAll(async () => {
    await db("clinics").insert([
      { id: clinicA, name: "Employee Test Clinic", code: `EMP_A_${clinicA.slice(0, 8)}` },
      { id: clinicB, name: "Employee Other Clinic", code: `EMP_B_${clinicB.slice(0, 8)}` },
    ]);
    await db("branches").insert([
      { id: branchA, clinic_id: clinicA, name: "Branch A", code: "A" },
      { id: branchA2, clinic_id: clinicA, name: "Branch A2", code: "A2" },
      { id: branchB, clinic_id: clinicB, name: "Branch B", code: "B" },
    ]);
    await db("roles").insert([
      { id: ownerRole, clinic_id: clinicA, code: "OWNER", name: "Owner" },
      { id: receptionRole, clinic_id: clinicA, code: "RECEPTION", name: "Reception" },
      { id: financeViewerRole, clinic_id: clinicA, code: "FINANCE_VIEWER", name: "Finance Viewer" },
    ]);
    const canonicalPermissionIds = await db("permissions").where({ is_active: true }).whereNot({ code: "finance.viewer.read" }).pluck("id");
    await db("role_permissions").insert(canonicalPermissionIds.map((permissionId) => ({ clinic_id: clinicA, role_id: ownerRole, permission_id: permissionId })));
    await db("users").insert({
      id: actorUserId,
      clinic_id: clinicA,
      username: "employee.test.owner",
      email: "employee.test.owner@example.invalid",
      display_name: "Test Owner",
      password_hash: "test-hash",
      status: "ACTIVE",
    });
    await db("user_roles").insert({ clinic_id: clinicA, user_id: actorUserId, role_id: ownerRole });
    await db("user_branches").insert([{ clinic_id: clinicA, user_id: actorUserId, branch_id: branchA }, { clinic_id: clinicA, user_id: actorUserId, branch_id: branchA2 }]);
    await db("employees").insert({
      id: actorEmployeeId,
      clinic_id: clinicA,
      user_id: actorUserId,
      full_name: "Test Owner",
      employment_status: "ACTIVE",
      created_by: actorUserId,
      updated_by: actorUserId,
    });
    await db("employee_branches").insert({ clinic_id: clinicA, employee_id: actorEmployeeId, branch_id: branchA });
  });

  afterAll(async () => {
    await db("security_audit_events").where({ clinic_id: clinicA }).delete();
    await db("audit_logs").where({ clinic_id: clinicA }).delete();
    const userIds = await db("users").select("id").where({ clinic_id: clinicA });
    const ids = userIds.map((row) => row.id);
    if (ids.length) {
      await db("auth_sessions").whereIn("user_id", ids).delete();
      await db("auth_invitations").whereIn("user_id", ids).delete();
      await db("password_reset_tokens").whereIn("user_id", ids).delete();
    }
    await db("employee_branches").where({ clinic_id: clinicA }).delete();
    await db("employees").where({ clinic_id: clinicA }).delete();
    await db("user_roles").where({ clinic_id: clinicA }).delete();
    await db("user_branches").where({ clinic_id: clinicA }).delete();
    await db("users").where({ clinic_id: clinicA }).delete();
    await db("role_permissions").where({ clinic_id: clinicA }).delete();
    await db("roles").where({ clinic_id: clinicA }).delete();
    await db("branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("clinics").whereIn("id", [clinicA, clinicB]).delete();
    await db.destroy();
  });

  it("creates Employee, User, assignments, invitation and transactional audit together", async () => {
    const result = await service.createWithAccount(ownerContext(), validInput("101"));
    createdEmployeeId = result.employee.id;
    createdUserId = result.account.id;
    expect(result.employee).toMatchObject({ employmentStatus: "ACTIVE", version: 1, userId: createdUserId });
    expect(result.account.status).toBe("INVITED");
    expect(email.invitations).toHaveLength(1);
    expect(await db("auth_invitations").where({ user_id: createdUserId }).first()).toBeTruthy();
    expect(await db("employee_branches").where({ employee_id: createdEmployeeId, branch_id: branchA }).first()).toBeTruthy();
    expect(await db("user_branches").where({ user_id: createdUserId, branch_id: branchA }).first()).toBeTruthy();
    expect(await db("audit_logs").where({ entity_id: createdEmployeeId, action: "EMPLOYEE_CREATED" }).first()).toBeTruthy();
  });

  it("creates a manual internal login identity without fabricating an email address", async () => {
    const result = await service.createWithAccount(ownerContext(), {
      ...validInput("manual-no-email"),
      email: "",
      onboardingMethod: "TEMPORARY_PASSWORD",
    });
    expect(result.account).toMatchObject({ email: "", onboardingMethod: "TEMPORARY_PASSWORD" });
    expect((await db("users").where({ id: result.account.id }).first()).email).toBeNull();
    expect(await db("auth_invitations").where({ user_id: result.account.id }).first()).toBeUndefined();
  });

  it("rejects invitation onboarding before writes when delivery mode is MANUAL_ONLY", async () => {
    const before = {
      users: Number((await db("users").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
      employees: Number((await db("employees").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
      invitations: Number((await db("auth_invitations").count<{ count: string }[]>({ count: "user_id" }).first())?.count),
    };
    email.deliveryMode = "MANUAL_ONLY";
    try {
      await expect(service.createWithAccount(ownerContext(), {
        ...validInput("manual-mode-invite"),
        onboardingMethod: "INVITATION",
      })).rejects.toMatchObject({ statusCode: 409, code: "AUTH_EMAIL_DELIVERY_DISABLED" });
      expect({
        users: Number((await db("users").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
        employees: Number((await db("employees").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
        invitations: Number((await db("auth_invitations").count<{ count: string }[]>({ count: "user_id" }).first())?.count),
      }).toEqual(before);
    } finally {
      email.deliveryMode = "SMTP";
    }
  });

  it("rolls back Employee when email or username conflicts", async () => {
    const before = Number((await db("employees").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count);
    await expect(service.createWithAccount(ownerContext(), { ...validInput("102"), email: "employee.101@example.invalid" }))
      .rejects.toMatchObject({ statusCode: 409, code: "AUTH_USER_EXISTS" });
    await expect(service.createWithAccount(ownerContext(), { ...validInput("103"), username: "employee.101" }))
      .rejects.toMatchObject({ statusCode: 409, code: "AUTH_USER_EXISTS" });
    const after = Number((await db("employees").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count);
    expect(after).toBe(before);
  });

  it("rejects a lowercase employee username that collides with a mixed-case Owner with zero side effects", async () => {
    await db("users").where({ id: actorUserId }).update({ username: "Mixed.Owner" });
    const before = {
      users: Number((await db("users").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
      employees: Number((await db("employees").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
      userBranches: Number((await db("user_branches").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "user_id" }).first())?.count),
      employeeBranches: Number((await db("employee_branches").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "employee_id" }).first())?.count),
      invitations: Number((await db("auth_invitations").count<{ count: string }[]>({ count: "user_id" }).first())?.count),
      audit: Number((await db("audit_logs").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
      emails: email.invitations.length,
    };
    try {
      await expect(service.createWithAccount(ownerContext(), {
        ...validInput("mixed-owner-collision"),
        username: "mixed.owner",
      })).rejects.toMatchObject({ statusCode: 409, code: "AUTH_USER_EXISTS" });
      expect({
        users: Number((await db("users").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
        employees: Number((await db("employees").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
        userBranches: Number((await db("user_branches").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "user_id" }).first())?.count),
        employeeBranches: Number((await db("employee_branches").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "employee_id" }).first())?.count),
        invitations: Number((await db("auth_invitations").count<{ count: string }[]>({ count: "user_id" }).first())?.count),
        audit: Number((await db("audit_logs").where({ clinic_id: clinicA }).count<{ count: string }[]>({ count: "id" }).first())?.count),
        emails: email.invitations.length,
      }).toEqual(before);
    } finally {
      await db("users").where({ id: actorUserId }).update({ username: "employee.test.owner" });
    }
  });

  it("allows only one of two concurrent case-variant account creations", async () => {
    const username = `employee.concurrent.${randomUUID()}`;
    const attempts = await Promise.allSettled([
      service.createWithAccount(ownerContext(), { ...validInput("concurrent-a"), username: username.toUpperCase() }),
      service.createWithAccount(ownerContext(), { ...validInput("concurrent-b"), username }),
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = attempts.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected?.reason).toMatchObject({ statusCode: 409, code: "AUTH_USER_EXISTS" });
    expect(await db("users").whereRaw("lower(username) = ?", [username])).toHaveLength(1);
    expect(await db("employees").whereIn("full_name", ["موظف اختبار concurrent-a", "موظف اختبار concurrent-b"])).toHaveLength(1);
  });

  it("rejects cross-clinic branches and non-Owner access outside work branches", async () => {
    await expect(service.createWithAccount(ownerContext(), { ...validInput("104"), workBranchIds: [branchB], accessBranchIds: [branchB] }))
      .rejects.toMatchObject({ code: "EMPLOYEE_BRANCH_ACCESS_INVALID" });
    await expect(service.createWithAccount(ownerContext(), { ...validInput("105"), accessBranchIds: [branchA2] }))
      .rejects.toMatchObject({ code: "EMPLOYEE_BRANCH_ACCESS_INVALID" });
  });

  it("rejects an invited account that combines FINANCE_VIEWER with another role", async () => {
    await expect(service.createWithAccount(ownerContext(), {
      ...validInput("finance-mixed"),
      roleIds: [financeViewerRole, receptionRole],
    })).rejects.toMatchObject({
      statusCode: 409,
      code: "AUTH_FINANCE_VIEWER_ROLE_EXCLUSIVE",
    });
    expect(await db("users").where({ clinic_id: clinicA, username: "employee.finance-mixed" }).first()).toBeUndefined();
    expect(await db("employees").where({ clinic_id: clinicA, full_name: "موظف اختبار finance-mixed" }).first()).toBeUndefined();
  });

  it("enforces unique User links and cross-clinic relationships in PostgreSQL", async () => {
    await expect(db("employees").insert({
      id: randomUUID(), clinic_id: clinicA, user_id: createdUserId, full_name: "Duplicate Link", employment_status: "ACTIVE",
    })).rejects.toMatchObject({ code: "23505", constraint: "employees_user_unique" });
    const otherUserId = randomUUID();
    await db("users").insert({
      id: otherUserId,
      clinic_id: clinicB,
      username: "employee.cross.clinic",
      email: "employee.cross.clinic@example.invalid",
      display_name: "Cross Clinic",
      password_hash: null,
      status: "INVITED",
    });
    await expect(db("employees").insert({
      id: randomUUID(), clinic_id: clinicA, user_id: otherUserId, full_name: "Cross Clinic", employment_status: "ACTIVE",
    })).rejects.toMatchObject({ code: "23503", constraint: "employees_user_fk" });
    await expect(db("employee_branches").insert({
      clinic_id: clinicA, employee_id: createdEmployeeId, branch_id: branchB,
    })).rejects.toMatchObject({ code: "23503", constraint: "employee_branches_branch_fk" });
    await db("users").where({ id: otherUserId }).delete();
  });

  it("updates owned fields, mirrors legacy identity and rejects a stale version", async () => {
    const updated = await service.update(ownerContext(), createdEmployeeId, {
      expectedVersion: 1,
      fullName: "موظف اختبار محدث",
      phone: "01099998888",
      workBranchIds: [branchA, branchA2],
    });
    expect(updated.version).toBe(2);
    const user = await db("users").select("display_name", "phone").where({ id: createdUserId }).first();
    expect(user).toEqual({ display_name: "موظف اختبار محدث", phone: "01099998888" });
    await expect(service.update(ownerContext(), createdEmployeeId, { expectedVersion: 1, department: "Other" }))
      .rejects.toMatchObject({ code: "EMPLOYEE_VERSION_CONFLICT" });
  });

  it("keeps reads clinic scoped and never projects secrets or compensation", async () => {
    await expect(service.get({ ...ownerContext(), clinic: { id: clinicB, name: "Other" } }, createdEmployeeId))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(service.deactivate({ ...ownerContext(), clinic: { id: clinicB, name: "Other" }, branches: [{ id: branchB, name: "Branch B" }] }, createdEmployeeId))
      .rejects.toMatchObject({ statusCode: 404 });
    const employee = await service.get(ownerContext(), createdEmployeeId);
    expect(employee.account).toMatchObject({ id: createdUserId, username: "employee.101" });
    const { mustChangePassword, temporaryPasswordExpiresAt, ...accountWithoutOnboardingState } = employee.account!;
    expect(mustChangePassword).toBe(false);
    expect(temporaryPasswordExpiresAt).toBeNull();
    // Only these two explicit non-secret state fields may contain "password" in their names.
    expect(JSON.stringify({ ...employee, account: accountWithoutOnboardingState })).not.toMatch(/password|token|salary/i);
  });

  it("commits provisioning before invitation delivery and leaves resendable INVITED state", async () => {
    email.fail = true;
    await expect(service.createWithAccount(ownerContext(), validInput("106")))
      .rejects.toMatchObject({ statusCode: 503, code: "AUTH_INVITATION_DELIVERY_FAILED" });
    email.fail = false;
    const user = await db("users").select("id", "status").where({ username: "employee.106", clinic_id: clinicA }).first();
    expect(user?.status).toBe("INVITED");
    expect(await db("employees").where({ user_id: user.id }).first()).toBeTruthy();
    expect(await db("auth_invitations").where({ user_id: user.id }).whereNull("used_at").first()).toBeTruthy();
    expect(securityAudit.events.find((event) => event.targetUserId === user.id && event.action === "INVITATION_DELIVERY_FAILED")).toMatchObject({
      actorUserId,
      metadata: {
        deliveryPurpose: "INVITATION",
        deliveryAttempt: "INITIAL",
        failureClass: "CONNECTION",
        retryable: true,
      },
    });
  });

  it("deactivation disables the linked account, revokes sessions, and reactivation does not enable login", async () => {
    await db("users").where({ id: createdUserId }).update({ status: "ACTIVE", password_hash: "test-hash" });
    await db("auth_sessions").insert({
      id: randomUUID(), user_id: createdUserId,
      expires_at: new Date(Date.now() + 60_000), last_active_at: new Date(),
    });
    const inactive = await service.deactivate(ownerContext(), createdEmployeeId);
    expect(inactive.employmentStatus).toBe("INACTIVE");
    expect((await db("users").select("status").where({ id: createdUserId }).first()).status).toBe("DISABLED");
    expect(await db("auth_sessions").where({ user_id: createdUserId }).whereNull("revoked_at").first()).toBeUndefined();
    const blocked = await new KnexAuthRepository().setUserStatus(createdUserId, clinicA, "ACTIVE", new Date(), actorUserId);
    expect(blocked).toEqual({ blockedReason: "EMPLOYEE_INACTIVE" });
    const active = await service.reactivate(ownerContext(), createdEmployeeId);
    expect(active.employmentStatus).toBe("ACTIVE");
    expect((await db("users").select("status").where({ id: createdUserId }).first()).status).toBe("DISABLED");
  });

  it("protects the last active Owner through the shared Auth rule", async () => {
    await expect(service.deactivate(ownerContext(), actorEmployeeId))
      .rejects.toMatchObject({ statusCode: 409, code: "EMPLOYEE_LAST_OWNER_PROTECTED" });
  });

  it("does not deactivate a doctor while future appointments exist", async () => {
    const doctorId = randomUUID(); const patientId = randomUUID(); const appointmentId = randomUUID();
    await db("doctor_profiles").insert({ id: doctorId, clinic_id: clinicA, employee_id: createdEmployeeId, status: "ACTIVE" });
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `EMP-${patientId.slice(0,6)}`, full_name: "Employee Safety Fixture", phone: "01000000002", normalized_phone: "201000000002", status: "ACTIVE", created_by: actorUserId });
    await db("appointments").insert({ id: appointmentId, clinic_id: clinicA, branch_id: branchA, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date("2030-01-01T10:00:00.000Z"), planned_end_at: new Date("2030-01-01T10:30:00.000Z"), planned_duration_minutes: 30, source: "RECEPTION", purpose: "DENTAL_EXAM", idempotency_key: `employee-safety-${appointmentId}`, created_by: actorUserId });
    await expect(service.deactivate(ownerContext(), createdEmployeeId)).rejects.toMatchObject({ statusCode: 409, code: "EMPLOYEE_FUTURE_APPOINTMENTS" });
    await db("appointments").where({ id: appointmentId }).delete(); await db("patients").where({ id: patientId }).delete(); await db("doctor_profiles").where({ id: doctorId }).delete();
  });

  it("rolls back all archival state when its transactional audit cannot be written", async () => {
    const doctorId = randomUUID();
    const sessionId = randomUUID();
    await db("users").where({ id: createdUserId }).update({ status: "ACTIVE" });
    await db("doctor_profiles").insert({ id: doctorId, clinic_id: clinicA, employee_id: createdEmployeeId, status: "ACTIVE" });
    await db("auth_sessions").insert({ id: sessionId, user_id: createdUserId, expires_at: new Date(Date.now() + 60_000), last_active_at: new Date() });
    const failingService = new EmployeeService(repository, {
      execute: (work) => db.transaction((trx) => {
        class FailingDoctorAudit extends PostgresEmployeeAuditWriter {
          async recordDoctorArchived(): Promise<void> { throw new Error("synthetic audit outage"); }
        }
        return work({ employees: new KnexEmployeeRepository(trx), accounts: new KnexAccountProvisioner(trx), audit: new FailingDoctorAudit(trx) });
      }),
    }, tokens, email, securityAudit);

    await expect(failingService.deactivate(ownerContext(), createdEmployeeId)).rejects.toThrow("synthetic audit outage");
    expect((await db("employees").select("employment_status").where({ id: createdEmployeeId }).first()).employment_status).toBe("ACTIVE");
    expect((await db("users").select("status").where({ id: createdUserId }).first()).status).toBe("ACTIVE");
    expect((await db("doctor_profiles").select("status").where({ id: doctorId }).first()).status).toBe("ACTIVE");
    expect(await db("auth_sessions").where({ id: sessionId }).whereNull("revoked_at").first()).toBeTruthy();

    await db("auth_sessions").where({ id: sessionId }).delete();
    await db("doctor_profiles").where({ id: doctorId }).delete();
    await db("users").where({ id: createdUserId }).update({ status: "DISABLED" });
  });

  it("archives a doctor atomically, preserves history, leaves unrelated doctors unchanged, and is idempotent", async () => {
    const doctorId = randomUUID();
    const other = await service.createWithAccount(ownerContext(), {
      ...validInput("archive-other"),
      fullName: "Unrelated Synthetic Doctor",
      username: "doctor.archive.other",
      email: "doctor.archive.other@example.invalid",
    });
    const otherDoctorId = randomUUID();
    const patientId = randomUUID();
    const historicalAppointmentId = randomUUID();
    await db("doctor_profiles").insert([
      { id: doctorId, clinic_id: clinicA, employee_id: createdEmployeeId, status: "ACTIVE" },
      { id: otherDoctorId, clinic_id: clinicA, employee_id: other.employee.id, status: "ACTIVE" },
    ]);
    await db("patients").insert({ id: patientId, clinic_id: clinicA, file_number: `ARCH-${patientId.slice(0, 6)}`, full_name: "Archival History Fixture", phone: "01000000003", normalized_phone: "201000000003", status: "ACTIVE", created_by: actorUserId });
    await db("appointments").insert({
      id: historicalAppointmentId,
      clinic_id: clinicA,
      branch_id: branchA,
      patient_id: patientId,
      doctor_id: doctorId,
      planned_start_at: new Date("2020-01-01T10:00:00.000Z"),
      planned_end_at: new Date("2020-01-01T10:30:00.000Z"),
      planned_duration_minutes: 30,
      source: "RECEPTION",
      purpose: "DENTAL_EXAM",
      journey_state: "COMPLETED",
      idempotency_key: `archive-history-${historicalAppointmentId}`,
      created_by: actorUserId,
    });
    await db("auth_sessions").insert({ id: randomUUID(), user_id: createdUserId, expires_at: new Date(Date.now() + 60_000), last_active_at: new Date() });

    const archivalRequestId = randomUUID();
    const archived = await runWithRequestContext({ requestId: archivalRequestId }, () => service.deactivate(ownerContext(), createdEmployeeId));
    expect(archived.employmentStatus).toBe("INACTIVE");
    expect((await db("doctor_profiles").select("status").where({ id: doctorId }).first()).status).toBe("INACTIVE");
    expect((await db("doctor_profiles").select("status").where({ id: otherDoctorId }).first()).status).toBe("ACTIVE");
    expect(await new KnexJourneyRepository(db).lockBookableDoctor(clinicA, doctorId, branchA)).toBe(false);
    expect(await new KnexJourneyRepository(db).lockBookableDoctor(clinicA, otherDoctorId, branchA)).toBe(true);
    expect(await db("appointments").where({ id: historicalAppointmentId }).first()).toBeTruthy();
    expect(await db("auth_sessions").where({ user_id: createdUserId }).whereNull("revoked_at").first()).toBeUndefined();
    const doctorAudit = await db("audit_logs").where({ entity_id: doctorId, action: "DOCTOR_DEACTIVATED" }).first();
    expect(doctorAudit).toBeTruthy();
    expect(doctorAudit.metadata).toMatchObject({ requestId: archivalRequestId });
    expect(await db("security_audit_events").where({ target_user_id: createdUserId, action: "ACCOUNT_DISABLED" }).first()).toBeTruthy();

    const auditCount = Number((await db("audit_logs").whereIn("entity_id", [createdEmployeeId, doctorId]).count<{ count: string }[]>({ count: "id" }).first())?.count ?? 0);
    const repeated = await service.deactivate(ownerContext(), createdEmployeeId);
    expect(repeated.employmentStatus).toBe("INACTIVE");
    expect(Number((await db("audit_logs").whereIn("entity_id", [createdEmployeeId, doctorId]).count<{ count: string }[]>({ count: "id" }).first())?.count ?? 0)).toBe(auditCount);

    await db("appointments").where({ id: historicalAppointmentId }).delete();
    await db("patients").where({ id: patientId }).delete();
    await db("doctor_profiles").whereIn("id", [doctorId, otherDoctorId]).delete();
  });

  it("prevents Auth branch changes from exceeding employee work branches", async () => {
    const target = await db("users").select("id").where({ username: "employee.106", clinic_id: clinicA }).first();
    const admin = new AccountAdminService(new KnexAuthRepository(), tokens, email, securityAudit);
    await expect(admin.setBranches(ownerContext(), target.id, [branchA2]))
      .rejects.toMatchObject({ statusCode: 409, code: "EMPLOYEE_BRANCH_ACCESS_INVALID" });
    expect(await db("user_branches").where({ user_id: target.id, branch_id: branchA2 }).first()).toBeUndefined();
  });

  it("enforces route permissions and exposes no DELETE endpoint", async () => {
    class Authenticator implements RequestAuthenticator {
      async authenticateRequest(token: string) {
        if (token === "allowed") return { context: ownerContext(), sessionId: "allowed" };
        if (token === "limited") return { context: ownerContext([]), sessionId: "limited" };
        throw new Error("invalid token");
      }
    }
    const app = express();
    app.use(express.json());
    app.use("/api/employees", createEmployeeRouter(new Authenticator(), service));
    app.use(notFoundMiddleware);
    app.use(errorMiddleware);
    expect((await request(app).get("/api/employees")).status).toBe(401);
    expect((await request(app).get("/api/employees").set("Authorization", "Bearer limited")).status).toBe(403);
    expect((await request(app).get("/api/employees").set("Authorization", "Bearer allowed")).status).toBe(200);
    expect((await request(app).delete(`/api/employees/${createdEmployeeId}`).set("Authorization", "Bearer allowed")).status).toBe(404);
  });

  it("stores employee audit metadata without employee PII values", async () => {
    const rows = await db("audit_logs").select("action", "metadata").where({ entity_id: createdEmployeeId });
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain("01099998888");
    expect(serialized).not.toContain("موظف اختبار محدث");
    expect(rows.map((row) => row.action)).toEqual(expect.arrayContaining(["EMPLOYEE_CREATED", "EMPLOYEE_UPDATED", "EMPLOYEE_DEACTIVATED", "EMPLOYEE_REACTIVATED"]));
  });

  it("serializes concurrent Owner archival and always preserves one active Owner", async () => {
    const second = await service.createWithAccount(ownerContext(), {
      ...validInput("second-owner"),
      workBranchIds: [branchA, branchA2],
      accessBranchIds: [branchA, branchA2],
      fullName: "Second Owner Fixture",
      username: "owner.second.fixture",
      email: "owner.second.fixture@example.invalid",
      roleIds: [ownerRole],
    });
    await db("users").where({ id: second.account.id }).update({ status: "ACTIVE", password_hash: "synthetic-test-hash" });
    const secondContext: AuthContext = {
      ...ownerContext(),
      user: { ...ownerContext().user, id: second.account.id, username: "owner.second.fixture", email: "owner.second.fixture@example.invalid", name: "Second Owner Fixture" },
    };
    const authRepository = new KnexAuthRepository();
    const [firstOwnerAuth, secondOwnerAuth, canonicalPermissions] = await Promise.all([
      authRepository.getAuthContext(actorUserId),
      authRepository.getAuthContext(second.account.id),
      db("permissions").where({ is_active: true }).whereNot({ code: "finance.viewer.read" }).orderBy("code").pluck("code"),
    ]);
    expect(firstOwnerAuth?.permissions).toEqual(canonicalPermissions);
    expect(secondOwnerAuth?.permissions).toEqual(canonicalPermissions);
    expect(secondOwnerAuth?.permissions).toEqual(firstOwnerAuth?.permissions);

    const outcomes = await Promise.allSettled([
      service.deactivate(secondContext, actorEmployeeId),
      service.deactivate(ownerContext(), second.employee.id),
    ]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);
    // The losing request now fails live authorization after its actor is deactivated.
    expect(outcomes.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "AUTH_FORBIDDEN" } });
    const survivor = await db("users").where({clinic_id: clinicA, status: "ACTIVE"}).whereIn("id", [actorUserId, second.account.id]).first("id");
    await expect(service.deactivate(survivor.id === actorUserId ? ownerContext() : secondContext, survivor.id === actorUserId ? actorEmployeeId : second.employee.id))
      .rejects.toMatchObject({code: "EMPLOYEE_LAST_OWNER_PROTECTED"});
    const activeOwners = await db("users as account")
      .join("user_roles", "user_roles.user_id", "account.id")
      .join("roles", "roles.id", "user_roles.role_id")
      .where({ "account.clinic_id": clinicA, "account.status": "ACTIVE", "roles.code": "OWNER" })
      .countDistinct<{ count: string }[]>("account.id as count")
      .first();
    expect(Number(activeOwners?.count)).toBe(1);
  });
});
