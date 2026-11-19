import type { Knex } from "knex";
import { AppError } from "../../../shared/errors/appError";

/** Same canonical role/permission and active user-branch relations as access-token authorization.
 * The clinic lock shares the account-mutation lock; row locks also serialize direct revocation.
 */
export async function lockAccountManagementScope(connection: Knex | Knex.Transaction, input: {
  clinicId: string;
  actorUserId: string;
  permission: string;
  targetUserId?: string;
  targetEmployeeId?: string;
  requestedBranchIds?: string[];
  requireOwner?: boolean;
}): Promise<string[]> {
  const { clinicId, actorUserId } = input;
  const denied = () => new AppError("Account management is outside authorized scope", 403, "AUTH_FORBIDDEN");
  await connection.raw("SELECT pg_advisory_xact_lock(hashtext(?))", [clinicId]);
  const clinic = await connection("clinics").where({ id: clinicId, is_active: true }).forShare().first("id");
  if (!clinic) throw denied();
  let targetUserId = input.targetUserId;
  const employees = await connection("employees").where({ clinic_id: clinicId })
    .andWhere((query) => {
      query.where({ user_id: actorUserId });
      if (targetUserId) query.orWhere({ user_id: targetUserId });
      if (input.targetEmployeeId) query.orWhere({ id: input.targetEmployeeId });
    }).orderBy("id").forUpdate();
  const targetEmployee = employees.find((employee) => input.targetEmployeeId ? employee.id === input.targetEmployeeId : employee.user_id === targetUserId);
  if (input.targetEmployeeId && !targetEmployee) throw new AppError("Employee not found", 404, "EMPLOYEE_NOT_FOUND");
  if (input.targetEmployeeId) targetUserId = targetEmployee?.user_id;
  if (employees.some((employee) => employee.user_id === actorUserId && employee.employment_status !== "ACTIVE")) throw denied();
  const users = await connection("users").where({ clinic_id: clinicId })
    .whereIn("id", [...new Set([actorUserId, ...(targetUserId ? [targetUserId] : [])])].sort()).orderBy("id").forUpdate();
  const actor = users.find((user) => user.id === actorUserId);
  if (!actor || actor.status !== "ACTIVE" || actor.must_change_password || !actor.password_hash) throw denied();
  if (targetUserId && !users.some((user) => user.id === targetUserId)) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
  const permissions = await connection("user_roles as ur")
    .join("roles as r", function () { this.on("r.id", "=", "ur.role_id").andOn("r.clinic_id", "=", "ur.clinic_id"); })
    .join("role_permissions as rp", function () { this.on("rp.role_id", "=", "r.id").andOn("rp.clinic_id", "=", "r.clinic_id"); })
    .join("permissions as p", "p.id", "rp.permission_id")
    .where({ "ur.clinic_id": clinicId, "ur.user_id": actorUserId, "r.is_active": true, "p.is_active": true, "p.code": input.permission })
    .select("r.code").forShare("ur", "r", "rp", "p");
  if (!permissions.length || (input.requireOwner && !permissions.some((role) => role.code === "OWNER"))) throw denied();
  const allowed = await connection("user_branches as ub")
    .join("branches as b", function () { this.on("b.id", "=", "ub.branch_id").andOn("b.clinic_id", "=", "ub.clinic_id"); })
    .where({ "ub.clinic_id": clinicId, "ub.user_id": actorUserId, "b.is_active": true })
    .select("ub.branch_id").orderBy("ub.branch_id").forShare("ub", "b");
  const branchIds = allowed.map((row) => String(row.branch_id));
  if (!branchIds.length) throw denied();
  const required = [...(input.requestedBranchIds ?? [])];
  if (targetUserId) {
    const access = await connection("user_branches").where({ clinic_id: clinicId, user_id: targetUserId }).orderBy("branch_id").forUpdate();
    if (!access.length) throw denied();
    required.push(...access.map((row) => String(row.branch_id)));
  }
  if (targetEmployee) {
    const work = await connection("employee_branches").where({ clinic_id: clinicId, employee_id: targetEmployee.id }).orderBy("branch_id").forUpdate();
    if (!work.length) throw denied();
    required.push(...work.map((row) => String(row.branch_id)));
  }
  if (required.some((branchId) => !branchIds.includes(branchId))) throw denied();
  return branchIds;
}
