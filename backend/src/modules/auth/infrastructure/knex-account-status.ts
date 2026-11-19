import type { Knex } from "knex";
import type { AccountMutationResult, AdminUserSummary, UserStatus } from "../auth.types";

export type AccountStatusMutationResult = AccountMutationResult<AdminUserSummary> | { blockedReason: "EMPLOYEE_INACTIVE" };

export async function setAccountStatus(
  transaction: Knex.Transaction,
  userId: string,
  clinicId: string,
  status: UserStatus,
  now: Date,
  loadSummary: () => Promise<AdminUserSummary>,
): Promise<AccountStatusMutationResult | null> {
  await transaction.raw("SELECT pg_advisory_xact_lock(hashtext(?))", [clinicId]);
  const user = await transaction("users").where({ id: userId, clinic_id: clinicId }).forUpdate().first();
  if (!user) return null;

  const nextStatus: UserStatus = status === "ACTIVE" && !user.password_hash ? "INVITED" : status;
  if (nextStatus === "ACTIVE") {
    const inactiveEmployee = await transaction("employees")
      .select("id")
      .where({ clinic_id: clinicId, user_id: userId, employment_status: "INACTIVE" })
      .first();
    if (inactiveEmployee) return { blockedReason: "EMPLOYEE_INACTIVE" };
  }

  if (user.status === "ACTIVE" && nextStatus !== "ACTIVE" && await wouldRemoveLastActiveOwner(transaction, userId, clinicId)) {
    return { blockedReason: "LAST_ACTIVE_OWNER" };
  }

  await transaction("users").where({ id: userId }).update({
    status: nextStatus,
    failed_login_attempts: nextStatus === "ACTIVE" ? 0 : user.failed_login_attempts,
    locked_at: nextStatus === "LOCKED" ? now : null,
    updated_at: now,
  });
  if (nextStatus !== "ACTIVE") {
    await transaction("auth_sessions").where({ user_id: userId }).whereNull("revoked_at").update({
      revoked_at: now,
      revoked_reason: nextStatus,
    });
  }
  return { value: await loadSummary() };
}

async function wouldRemoveLastActiveOwner(transaction: Knex.Transaction, userId: string, clinicId: string): Promise<boolean> {
  const target = await transaction("users").where({ id: userId, status: "ACTIVE", must_change_password: false }).whereNotNull("password_hash").first("id");
  if (!target) return false;
  const targetIsOwner = await transaction("user_roles")
    .join("roles", "roles.id", "user_roles.role_id")
    .where("user_roles.user_id", userId)
    .andWhere("roles.code", "OWNER")
    .first();
  if (!targetIsOwner) return false;
  const [{ count }] = await transaction("users")
    .join("user_roles", "user_roles.user_id", "users.id")
    .join("roles", "roles.id", "user_roles.role_id")
    .where("users.clinic_id", clinicId)
    .andWhere("users.status", "ACTIVE")
    .andWhere("users.must_change_password", false)
    .whereNotNull("users.password_hash")
    .whereNotExists(transaction("employees").select(transaction.raw("1")).whereRaw("employees.user_id = users.id").andWhere("employees.employment_status", "INACTIVE"))
    .andWhere("roles.code", "OWNER")
    .countDistinct("users.id as count");
  return Number(count) <= 1;
}
