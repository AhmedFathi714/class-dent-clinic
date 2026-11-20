import { canResendInvitation } from "./knex-invitation-eligibility";
import { lockAccountManagementScope } from "./knex-account-management-scope";
import { AppError } from "../../../shared/errors/appError";
import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type {
  AccountMutationResult,
  AccountReferenceData,
  ActiveSessionSummary,
  AdminUserSummary,
  AuthContext,
  IssueTemporaryCredentialInput,
  AuthUserRecord,
  CorrectInvitedIdentityInput,
  InvitedIdentityCorrectionResult,
  OneTimeTokenRecord,
  RefreshSessionRecord,
  UserStatus,
} from "../auth.types";
import type { AuthRepository } from "../contracts/auth.repository";
import { AuthIdentityConflictError } from "../contracts/auth-identity-conflict.error";
import { setAccountStatus } from "./knex-account-status";
import { normalizeUsername } from "../../../shared/identity/username-policy";

interface UserRow {
  id: string;
  clinic_id: string;
  username: string;
  email: string | null;
  display_name: string;
  password_hash: string | null;
  status: UserStatus;
  must_change_password: boolean;
  temporary_password_expires_at: Date | null;
  failed_login_attempts: number;
  onboarding_method: "INVITATION" | "TEMPORARY_PASSWORD" | null;
}

export class KnexAuthRepository implements AuthRepository {
  async findUserByIdentifier(identifier: string): Promise<AuthUserRecord | null> {
    const normalized = identifier.trim().toLowerCase();
    const row = await db<UserRow>("users")
      .whereRaw("LOWER(username) = ? OR LOWER(COALESCE(email, '')) = ?", [normalized, normalized])
      .first();
    return row ? this.mapUser(row) : null;
  }

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const row = await db<UserRow>("users")
      .whereRaw("LOWER(email) = ?", [email.trim().toLowerCase()])
      .first();
    return row ? this.mapUser(row) : null;
  }

  async findUserById(userId: string): Promise<AuthUserRecord | null> {
    const row = await db<UserRow>("users").where({ id: userId }).first();
    return row ? this.mapUser(row) : null;
  }

  async findUserForCredentialToken(kind: "INVITATION" | "RESET", tokenHash: string): Promise<AuthUserRecord | null> {
    const table = kind === "INVITATION" ? "auth_invitations" : "password_reset_tokens";
    const row = await db(table).join("users", "users.id", `${table}.user_id`)
      .select("users.*").where(`${table}.token_hash`, tokenHash).whereNull(`${table}.used_at`).first();
    return row ? this.mapUser(row) : null;
  }

  async getAuthContext(userId: string): Promise<(AuthContext & { isActive: boolean }) | null> {
    const user = await db<UserRow>("users").where({ id: userId }).first();
    if (!user) return null;

    const clinic = await db("clinics").select("id", "name").where({ id: user.clinic_id, is_active: true }).first();
    if (!clinic) return null;

    const inactiveEmployee = await db("employees").where({ user_id: userId, employment_status: "INACTIVE" }).first("id");
    const [branches, roleRows, permissionRows] = await Promise.all([
      db("branches")
        .select("branches.id", "branches.name")
        .join("user_branches", "branches.id", "user_branches.branch_id")
        .where("user_branches.user_id", userId)
        .andWhere("branches.is_active", true)
        .orderByRaw("CASE WHEN branches.code = 'MAIN' THEN 0 ELSE 1 END")
        .orderBy("branches.name"),
      db("roles")
        .select("roles.code")
        .join("user_roles", "roles.id", "user_roles.role_id")
        .where("user_roles.user_id", userId)
        .andWhere("roles.is_active", true)
        .orderBy("roles.code"),
      db("permissions")
        .distinct("permissions.code")
        .join("role_permissions", "permissions.id", "role_permissions.permission_id")
        .join("roles", "role_permissions.role_id", "roles.id")
        .join("user_roles", "roles.id", "user_roles.role_id")
        .where("user_roles.user_id", userId)
        .andWhere("roles.is_active", true)
        .andWhere("permissions.is_active", true)
        .orderBy("permissions.code"),
    ]);

    return {
      user: {
        id: user.id,
        username: user.username,
        email: user.email ?? "",
        name: user.display_name,
        initials: user.display_name.trim().charAt(0),
        status: user.status,
        mustChangePassword: user.must_change_password,
        temporaryPasswordExpiresAt: user.temporary_password_expires_at?.toISOString() ?? null,
      },
      clinic,
      branches,
      roles: roleRows.map((row) => row.code),
      permissions: permissionRows.map((row) => row.code),
      isActive: user.status === "ACTIVE" && !inactiveEmployee,
    };
  }

  async getAuthorizationStatus(userId: string, sessionId: string, now: Date): Promise<(AuthContext & { isActive: boolean }) | null> {
    const result = await db.raw(`
      SELECT
        users.id,
        users.username,
        users.email,
        users.display_name,
        users.status,
        users.must_change_password,
        users.temporary_password_expires_at,
        clinics.id AS clinic_id,
        clinics.name AS clinic_name,
        COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object('id', branch.id, 'name', branch.name)
            ORDER BY CASE WHEN branch.code = 'MAIN' THEN 0 ELSE 1 END, branch.name
          )
          FROM user_branches
          JOIN branches AS branch ON branch.id = user_branches.branch_id AND branch.is_active = TRUE
          WHERE user_branches.user_id = users.id
        ), '[]'::jsonb) AS branches,
        COALESCE((
          SELECT jsonb_agg(role.code ORDER BY role.code)
          FROM user_roles
          JOIN roles AS role ON role.id = user_roles.role_id AND role.is_active = TRUE
          WHERE user_roles.user_id = users.id
        ), '[]'::jsonb) AS roles,
        COALESCE((
          SELECT jsonb_agg(permission.code ORDER BY permission.code)
          FROM (
            SELECT DISTINCT permissions.code
            FROM user_roles
            JOIN roles ON roles.id = user_roles.role_id AND roles.is_active = TRUE
            JOIN role_permissions ON role_permissions.role_id = roles.id
            JOIN permissions ON permissions.id = role_permissions.permission_id AND permissions.is_active = TRUE
            WHERE user_roles.user_id = users.id
          ) AS permission
        ), '[]'::jsonb) AS permissions
      FROM users
      JOIN clinics ON clinics.id = users.clinic_id AND clinics.is_active = TRUE
      JOIN auth_sessions ON auth_sessions.id = ?
        AND auth_sessions.user_id = users.id
        AND auth_sessions.revoked_at IS NULL
        AND auth_sessions.expires_at > ?
      WHERE users.id = ?
        AND NOT EXISTS (SELECT 1 FROM employees WHERE employees.user_id = users.id AND employees.employment_status = 'INACTIVE')
      LIMIT 1
    `, [sessionId, now, userId]);
    const row = result.rows?.[0];
    if (!row) return null;
    return {
      user: {
        id: row.id,
        username: row.username,
        email: row.email ?? "",
        name: row.display_name,
        initials: String(row.display_name).trim().charAt(0),
        status: row.status,
        mustChangePassword: row.must_change_password,
        temporaryPasswordExpiresAt: row.temporary_password_expires_at?.toISOString() ?? null,
      },
      clinic: { id: row.clinic_id, name: row.clinic_name },
      branches: row.branches ?? [],
      roles: row.roles ?? [],
      permissions: row.permissions ?? [],
      isActive: row.status === "ACTIVE",
    };
  }

  async createRefreshSession(session: RefreshSessionRecord, expectedPasswordHash: string): Promise<boolean> {
    return db.transaction(async (transaction) => {
      const user = await transaction<UserRow>("users").where({ id: session.userId }).forUpdate().first();
      if (!user || user.password_hash !== expectedPasswordHash || !await this.hasUsableCredential(transaction, user, new Date())) return false;
      await transaction("auth_sessions").insert(this.toSessionRow(session));
      return true;
    });
  }

  async findRefreshSession(sessionId: string): Promise<RefreshSessionRecord | null> {
    const row = await db("auth_sessions").where({ id: sessionId }).first();
    return row ? this.mapSession(row) : null;
  }

  async rotateRefreshSession(currentSessionId: string, nextSession: RefreshSessionRecord, revokedAt: Date): Promise<boolean> {
    return db.transaction(async (transaction) => {
      const user = await transaction<UserRow>("users").where({ id: nextSession.userId }).forUpdate().first();
      if (!user || !await this.hasUsableCredential(transaction, user, revokedAt)) return false;
      const revokedCount = await transaction("auth_sessions")
        .where({ id: currentSessionId })
        .whereNull("revoked_at")
        .andWhere("expires_at", ">", revokedAt)
        .update({ revoked_at: revokedAt, revoked_reason: "ROTATED" });
      if (revokedCount !== 1) return false;
      await transaction("auth_sessions").insert(this.toSessionRow(nextSession));
      return true;
    });
  }

  async revokeRefreshSession(sessionId: string, revokedAt: Date): Promise<boolean> {
    const count = await db("auth_sessions")
      .where({ id: sessionId })
      .whereNull("revoked_at")
      .update({ revoked_at: revokedAt, revoked_reason: "LOGOUT" });
    return count === 1;
  }

  async revokeAllRefreshSessions(userId: string, revokedAt: Date, reason: string): Promise<number> {
    return db("auth_sessions")
      .where({ user_id: userId })
      .whereNull("revoked_at")
      .update({ revoked_at: revokedAt, revoked_reason: reason });
  }

  async touchRefreshSession(sessionId: string, userId: string, now: Date): Promise<boolean> {
    const count = await db("auth_sessions")
      .where({ id: sessionId, user_id: userId })
      .whereNull("revoked_at")
      .andWhere("expires_at", ">", now)
      .update({ last_active_at: now });
    return count === 1;
  }

  async recordFailedLogin(userId: string, maximumAttempts: number, now: Date): Promise<UserStatus> {
    return db.transaction(async (transaction) => {
      const user = await transaction<UserRow>("users").where({ id: userId }).forUpdate().first();
      if (!user) return "DISABLED";
      const attempts = Number(user.failed_login_attempts) + 1;
      const shouldLock = attempts >= maximumAttempts && user.status === "ACTIVE";
      await transaction("users").where({ id: userId }).update({
        failed_login_attempts: attempts,
        status: shouldLock ? "LOCKED" : user.status,
        locked_at: shouldLock ? now : null,
        updated_at: now,
      });
      return shouldLock ? "LOCKED" : user.status;
    });
  }

  async clearFailedLogins(userId: string, now: Date): Promise<void> {
    await db("users").where({ id: userId }).update({
      failed_login_attempts: 0,
      locked_at: null,
      last_login_at: now,
      updated_at: now,
    });
  }

  async listAdminUsers(clinicId: string): Promise<AdminUserSummary[]> {
    const rows = await db("users")
      .select("id")
      .where({ clinic_id: clinicId })
      .orderBy("display_name");
    return Promise.all(rows.map((row) => this.findAdminUserById(String(row.id), clinicId, db)));
  }

  async listActiveSessions(userId: string, clinicId: string, now: Date): Promise<ActiveSessionSummary[] | null> {
    const user = await db("users").select("id").where({ id: userId, clinic_id: clinicId }).first();
    if (!user) return null;
    const rows = await db("auth_sessions")
      .select("id", "user_agent", "created_at", "last_active_at", "expires_at")
      .where({ user_id: userId })
      .whereNull("revoked_at")
      .andWhere("expires_at", ">", now)
      .orderBy("last_active_at", "desc");
    return rows.map((row) => {
      const client = this.describeClient(row.user_agent ? String(row.user_agent) : null);
      return {
        id: String(row.id),
        ...client,
        createdAt: new Date(String(row.created_at)),
        lastActiveAt: new Date(String(row.last_active_at)),
        expiresAt: new Date(String(row.expires_at)),
      };
    });
  }

  async revokeUserSession(sessionId: string, userId: string, clinicId: string, revokedAt: Date, actorUserId: string): Promise<boolean> {
    return db.transaction(async (transaction) => {
      await lockAccountManagementScope(transaction, {clinicId, actorUserId, targetUserId: userId, permission: "users.manage"});
      const count = await transaction("auth_sessions").where({id: sessionId, user_id: userId}).whereNull("revoked_at")
        .update({revoked_at: revokedAt, revoked_reason: "OWNER_TERMINATED"});
      if (count === 1) await this.recordAdminMutation(transaction, clinicId, actorUserId, userId, "SESSION_TERMINATED");
      return count === 1;
    });
  }

  async getAccountReferenceData(clinicId: string, actorUserId: string): Promise<AccountReferenceData> {
    return db.transaction(async (transaction) => {
      const branchIds = await lockAccountManagementScope(transaction, {clinicId, actorUserId, permission: "users.manage"});
      const roles = await transaction("roles").select("id", "code", "name").where({clinic_id: clinicId, is_active: true}).orderBy("name");
      const branches = await transaction("branches").select("id", "name").where({clinic_id: clinicId, is_active: true})
        .whereIn("id", branchIds).orderBy("name");
      return {roles, branches};
    });
  }

  async roleIdsBelongToClinic(clinicId: string, roleIds: string[]): Promise<boolean> {
    if (roleIds.length === 0) return false;
    const [{ count }] = await db("roles")
      .where({ clinic_id: clinicId, is_active: true })
      .whereIn("id", [...new Set(roleIds)])
      .countDistinct("id as count");
    return Number(count) === new Set(roleIds).size;
  }

  async branchIdsBelongToClinic(clinicId: string, branchIds: string[]): Promise<boolean> {
    if (branchIds.length === 0) return false;
    const [{ count }] = await db("branches")
      .where({ clinic_id: clinicId, is_active: true })
      .whereIn("id", [...new Set(branchIds)])
      .countDistinct("id as count");
    return Number(count) === new Set(branchIds).size;
  }

  async userIdentityExists(_clinicId: string, username: string, email: string): Promise<boolean> {
    const canonicalUsername = normalizeUsername(username);
    const row = await db("users")
      .select("id")
      .where((builder) => builder
        .whereRaw("LOWER(username) = ?", [canonicalUsername])
        .orWhereRaw("LOWER(email) = ?", [email.toLowerCase()]))
      .first();
    return Boolean(row);
  }

  async correctInvitedIdentity(input: CorrectInvitedIdentityInput): Promise<InvitedIdentityCorrectionResult | null> {
    try {
      return await db.transaction(async (transaction) => {
        await lockAccountManagementScope(transaction, { clinicId: input.clinicId, actorUserId: input.createdByUserId, targetUserId: input.userId, permission: "users.manage" });
        if (!await transaction("employees").where({clinic_id: input.clinicId, user_id: input.userId}).first("id")) return null;
        const user = await transaction<UserRow>("users").where({id: input.userId, clinic_id: input.clinicId}).first();
        if (!user) return null;
        if (user.status !== "INVITED" && !(user.status === "ACTIVE" && user.must_change_password)) return { blockedReason: "NOT_INVITED" } as const;

        const username = input.username === undefined ? user.username : normalizeUsername(input.username);
        const email = input.email ?? String(user.email ?? "");
        const changedFields: Array<"username" | "email"> = [];
        if (username !== user.username) changedFields.push("username");
        if (email !== String(user.email ?? "")) changedFields.push("email");
        if (changedFields.length === 0) return { blockedReason: "UNCHANGED" } as const;

        const conflictingIdentity = await transaction("users")
          .select("id")
          .whereNot({ id: input.userId })
          .andWhere((builder) => builder
            .whereRaw("LOWER(username) = ?", [username])
            .orWhereRaw("LOWER(email) = ?", [email]))
          .first();
        if (conflictingIdentity) throw new AuthIdentityConflictError();

        await transaction("users").where({ id: input.userId }).update({
          username,
          email,
          updated_at: input.now,
        });
        if (changedFields.includes("email")) {
          await transaction("auth_invitations").where({user_id: input.userId}).whereNull("used_at").update({used_at: input.now});
          await transaction("password_reset_tokens").where({user_id: input.userId}).whereNull("used_at").update({used_at: input.now});
        }
        await this.recordAdminMutation(transaction, input.clinicId, input.createdByUserId, input.userId, "INVITED_ACCOUNT_IDENTITY_CORRECTED", {changedFields});
        return {
          value: await this.findAdminUserById(input.userId, input.clinicId, transaction),
          changedFields,
        };
      });
    } catch (error) {
      if (error instanceof AppError && ["AUTH_FORBIDDEN", "AUTH_USER_NOT_FOUND"].includes(error.code)) return null;
      const constraint = typeof error === "object" && error !== null && "constraint" in error
        ? String(error.constraint)
        : "";
      const code = typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "";
      if (code === "23505" && [
        "users_email_global_unique_idx",
        "users_clinic_email_unique_idx",
        "users_clinic_username_unique",
        "users_username_global_unique_idx",
      ].includes(constraint)) {
        throw new AuthIdentityConflictError();
      }
      throw error;
    }
  }

  async createInvitation(record: OneTimeTokenRecord & { createdByUserId: string }): Promise<AuthUserRecord> {
    return db.transaction(async (transaction) => {
      const reference = await transaction("users").where({id: record.userId}).first("clinic_id");
      if (!reference) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
      await lockAccountManagementScope(transaction, {clinicId: reference.clinic_id, actorUserId: record.createdByUserId, targetUserId: record.userId, permission: "users.manage"});
      const user = await transaction<UserRow>("users").where({id: record.userId}).first();
      if (!user || !await canResendInvitation(transaction, user))
        throw new AppError("Email invitation was not selected for this account", 409, "AUTH_INVITATION_NOT_AVAILABLE");
      if (user.onboarding_method === null) await transaction("users").where({id: user.id}).update({onboarding_method: "INVITATION"});
      const now = new Date();
      await transaction("auth_invitations").where({ user_id: record.userId }).whereNull("used_at").update({ used_at: now });
      await transaction("auth_invitations").insert({
        user_id: record.userId,
        created_by_user_id: record.createdByUserId,
        token_hash: record.tokenHash,
        expires_at: record.expiresAt,
        used_at: null,
      });
      await this.recordAdminMutation(transaction, reference.clinic_id, record.createdByUserId, record.userId, "INVITATION_REISSUE_REQUESTED");
      return this.mapUser({...user, onboarding_method: "INVITATION"});
    });
  }

  async acceptInvitation(tokenHash: string, passwordHash: string, now: Date): Promise<string | null> {
    return db.transaction(async (transaction) => {
      const reference = await transaction("auth_invitations").where({ token_hash: tokenHash }).first("user_id");
      if (!reference) return null;
      const user = await transaction<UserRow>("users").where({ id: reference.user_id }).forUpdate().first();
      if (!user || user.status !== "INVITED") return null;
      const inactive = await transaction("employees").where({ user_id: user.id, employment_status: "INACTIVE" }).first("id");
      if (inactive) return null;
      const invitation = await transaction("auth_invitations").where({ token_hash: tokenHash }).forUpdate().first();
      if (!invitation || invitation.used_at || new Date(invitation.expires_at) <= now) return null;

      await transaction("auth_invitations").where({ id: invitation.id }).update({ used_at: now });
      await transaction("users").where({ id: invitation.user_id }).update({
        password_hash: passwordHash,
        password_changed_at: now,
        status: "ACTIVE",
        failed_login_attempts: 0,
        locked_at: null,
        updated_at: now,
      });
      return invitation.user_id;
    });
  }

  async createPasswordReset(record: OneTimeTokenRecord, actor?: { clinicId: string; actorUserId: string }): Promise<boolean> {
    return db.transaction(async (transaction) => {
      if (actor) await lockAccountManagementScope(transaction, {...actor, targetUserId: record.userId, permission: "users.manage"});
      const user = await transaction<UserRow>("users").where({ id: record.userId }).forUpdate().first();
      if (!user || user.must_change_password || !["ACTIVE", "LOCKED"].includes(user.status)) return false;
      const now = new Date();
      await transaction("password_reset_tokens").where({ user_id: record.userId }).whereNull("used_at").update({ used_at: now });
      await transaction("password_reset_tokens").insert({
        user_id: record.userId, token_hash: record.tokenHash, expires_at: record.expiresAt, used_at: null,
      });
      if (actor) await this.recordAdminMutation(transaction, actor.clinicId, actor.actorUserId, record.userId, "PASSWORD_RESET_REQUESTED_BY_ADMIN");
      return true;
    });
  }

  async completePasswordReset(tokenHash: string, passwordHash: string, now: Date): Promise<string | null> {
    return db.transaction(async (transaction) => {
      const reference = await transaction("password_reset_tokens").where({ token_hash: tokenHash }).first("user_id");
      if (!reference) return null;
      const user = await transaction<UserRow>("users").where({ id: reference.user_id }).forUpdate().first();
      if (!user || user.must_change_password || !["ACTIVE", "LOCKED"].includes(user.status)) return null;
      const inactive = await transaction("employees").where({ user_id: user.id, employment_status: "INACTIVE" }).first("id");
      if (inactive) return null;
      const reset = await transaction("password_reset_tokens").where({ token_hash: tokenHash }).forUpdate().first();
      if (!reset || reset.used_at || new Date(reset.expires_at) <= now) return null;

      await transaction("password_reset_tokens").where({ user_id: reset.user_id }).whereNull("used_at").update({ used_at: now });
      await transaction("users").where({ id: reset.user_id }).update({
        password_hash: passwordHash,
        password_changed_at: now,
        status: "ACTIVE",
        failed_login_attempts: 0,
        locked_at: null,
        updated_at: now,
      });
      await transaction("auth_sessions").where({ user_id: reset.user_id }).whereNull("revoked_at").update({
        revoked_at: now,
        revoked_reason: "PASSWORD_RESET",
      });
      return reset.user_id;
    });
  }

  async changeOwnPassword(userId: string, passwordHash: string, now: Date, expectedPasswordHash: string): Promise<boolean> {
    return db.transaction(async (transaction) => {
      const user = await transaction<UserRow>("users").where({ id: userId }).forUpdate().first();
      if (!user || user.password_hash !== expectedPasswordHash || !await this.hasUsableCredential(transaction, user, now)) return false;
      await transaction("users").where({ id: userId }).update({
        password_hash: passwordHash,
        password_changed_at: now,
        must_change_password: false,
        temporary_password_expires_at: null,
        failed_login_attempts: 0,
        updated_at: now,
      });
      await this.invalidateCredentials(transaction, userId, now, "PASSWORD_CHANGED");
      await transaction("security_audit_events").insert({
        clinic_id: user.clinic_id, actor_user_id: userId, target_user_id: userId,
        action: "PASSWORD_CHANGED", metadata: JSON.stringify({ completedOnboarding: user.must_change_password }),
      });
      return true;
    });
  }

  async issueTemporaryCredential(input: IssueTemporaryCredentialInput): Promise<void> {
    await db.transaction(async (transaction) => {
      await lockAccountManagementScope(transaction, {clinicId: input.clinicId, actorUserId: input.actorUserId, targetUserId: input.userId, permission: "users.manage", requireOwner: true});
      await this.lockClinicAccountChanges(transaction, input.clinicId);
      const employee = await transaction("employees").where({ clinic_id: input.clinicId, user_id: input.userId }).forUpdate().first();
      if (!employee) throw new AppError("Employee account not found", 404, "AUTH_USER_NOT_FOUND");
      const users = await transaction<UserRow>("users").where({ clinic_id: input.clinicId })
        .whereIn("id", [input.actorUserId, input.userId].sort()).orderBy("id").forUpdate();
      const actor = users.find((user) => user.id === input.actorUserId);
      const target = users.find((user) => user.id === input.userId);
      const owner = await transaction("user_roles").join("roles", "roles.id", "user_roles.role_id")
        .where({ "user_roles.user_id": input.actorUserId, "roles.clinic_id": input.clinicId, "roles.code": "OWNER", "roles.is_active": true }).first();
      if (!actor || !target || !owner || actor.must_change_password || !await this.hasUsableCredential(transaction, actor, input.now) ||
        !await this.canManageInvitedIdentity(transaction, input.clinicId, actor.id, target.id, String(employee.id)))
        throw new AppError("Owner authorization is required", 403, "AUTH_FORBIDDEN");
      if (actor.id === target.id) throw new AppError("Cannot issue your own credential", 409, "AUTH_CANNOT_ISSUE_SELF");
      if (employee.employment_status !== "ACTIVE") throw new AppError("Employee is inactive", 409, "AUTH_EMPLOYEE_INACTIVE");
      const completedAccountReset = target.status !== "INVITED" && !target.must_change_password;
      if (target.status === "DISABLED" || (completedAccountReset && !input.allowCompletedAccount))
        throw new AppError("Temporary credential is not available for this account", 409, "AUTH_TEMPORARY_CREDENTIAL_NOT_AVAILABLE");
      if (await this.wouldRemoveLastActiveOwner(transaction, target.id, input.clinicId))
        throw new AppError("A usable Owner account must remain", 409, "AUTH_LAST_OWNER_REQUIRED");
      await transaction("users").where({ id: target.id }).update({
        password_hash: input.passwordHash, status: "ACTIVE", must_change_password: true, onboarding_method: "TEMPORARY_PASSWORD",
        temporary_password_expires_at: input.expiresAt, password_changed_at: input.now,
        failed_login_attempts: 0, locked_at: null, updated_at: input.now,
      });
      await this.invalidateCredentials(transaction, target.id, input.now, "TEMPORARY_CREDENTIAL_ISSUED");
      await transaction("security_audit_events").insert({
        clinic_id: input.clinicId, actor_user_id: actor.id, target_user_id: target.id,
        action: "TEMPORARY_CREDENTIAL_ISSUED",
        metadata: JSON.stringify({ identityVerified: true, handoffConfirmed: true, reason: input.reason, expiresAt: input.expiresAt.toISOString(), reissued: target.must_change_password, completedAccountReset }),
      });
    });
  }

  private async hasUsableCredential(transaction: Knex.Transaction, user: UserRow, now: Date): Promise<boolean> {
    if (user.status !== "ACTIVE" || !user.password_hash || (user.must_change_password && (!user.temporary_password_expires_at || user.temporary_password_expires_at.getTime() <= Math.max(now.getTime(), Date.now())))) return false;
    const inactive = await transaction("employees").where({ user_id: user.id, employment_status: "INACTIVE" }).first("id");
    const clinic = await transaction("clinics").where({ id: user.clinic_id, is_active: true }).first("id");
    return !inactive && Boolean(clinic);
  }

  private async invalidateCredentials(transaction: Knex.Transaction, userId: string, now: Date, reason: string): Promise<void> {
    await transaction("auth_sessions").where({ user_id: userId }).whereNull("revoked_at").update({ revoked_at: now, revoked_reason: reason });
    await transaction("auth_invitations").where({ user_id: userId }).whereNull("used_at").update({ used_at: now });
    await transaction("password_reset_tokens").where({ user_id: userId }).whereNull("used_at").update({ used_at: now });
  }

  async setUserStatus(userId: string, clinicId: string, status: UserStatus, now: Date, actorUserId: string): Promise<AccountMutationResult<AdminUserSummary> | null> {
    return db.transaction(async (transaction) => {
      await lockAccountManagementScope(transaction, {clinicId, actorUserId, targetUserId: userId, permission: "users.manage"});
      const result = await setAccountStatus(
        transaction,
        userId,
        clinicId,
        status,
        now,
        () => this.findAdminUserById(userId, clinicId, transaction),
      );
      if (result && !("blockedReason" in result)) await this.recordAdminMutation(transaction, clinicId, actorUserId, userId, status === "DISABLED" ? "ACCOUNT_DISABLED" : "ACCOUNT_REACTIVATED");
      return result;
    });
  }

  async setUserRoles(userId: string, clinicId: string, roleIds: string[], actorUserId: string): Promise<AccountMutationResult<AdminUserSummary> | null> {
    return db.transaction(async (transaction) => {
      await lockAccountManagementScope(transaction, {clinicId, actorUserId, targetUserId: userId, permission: "users.manage"});
      await this.lockClinicAccountChanges(transaction, clinicId);
      const user = await transaction<UserRow>("users").where({ id: userId, clinic_id: clinicId }).forUpdate().first();
      if (!user) return null;
      const ownerRole = await transaction("roles").select("id").where({ clinic_id: clinicId, code: "OWNER" }).first();
      const currentlyOwner = ownerRole
        ? Boolean(await transaction("user_roles").where({ user_id: userId, role_id: ownerRole.id }).first())
        : false;
      const remainsOwner = ownerRole ? roleIds.includes(String(ownerRole.id)) : false;
      if (user.status === "ACTIVE" && currentlyOwner && !remainsOwner && await this.wouldRemoveLastActiveOwner(transaction, userId, clinicId)) {
        return { blockedReason: "LAST_ACTIVE_OWNER" };
      }
      if (!remainsOwner && !await this.accessBranchesFitEmployeeWork(transaction, userId, clinicId)) {
        return { blockedReason: "BRANCH_ACCESS_OUTSIDE_WORK" };
      }
      await transaction("user_roles").where({ user_id: userId }).delete();
      await transaction("user_roles").insert(roleIds.map((roleId) => ({ clinic_id: clinicId, user_id: userId, role_id: roleId })));
      await this.recordAdminMutation(transaction, clinicId, actorUserId, userId, "ROLES_CHANGED", {roleIds});
      return { value: await this.findAdminUserById(userId, clinicId, transaction) };
    });
  }

  async setUserBranches(userId: string, clinicId: string, branchIds: string[], actorUserId: string): Promise<AccountMutationResult<AdminUserSummary> | null> {
    return db.transaction(async (transaction) => {
      await lockAccountManagementScope(transaction, {clinicId, actorUserId, targetUserId: userId, permission: "users.manage", requestedBranchIds: branchIds});
      await this.lockClinicAccountChanges(transaction, clinicId);
      const user = await transaction<UserRow>("users").where({ id: userId, clinic_id: clinicId }).forUpdate().first();
      if (!user) return null;
      const owner = await transaction("user_roles").join("roles", "roles.id", "user_roles.role_id")
        .where("user_roles.user_id", userId).andWhere("roles.code", "OWNER").first();
      if (!owner && !await this.requestedBranchesFitEmployeeWork(transaction, userId, clinicId, branchIds)) {
        return { blockedReason: "BRANCH_ACCESS_OUTSIDE_WORK" };
      }
      await transaction("user_branches").where({ user_id: userId }).delete();
      await transaction("user_branches").insert(branchIds.map((branchId) => ({ clinic_id: clinicId, user_id: userId, branch_id: branchId })));
      await this.recordAdminMutation(transaction, clinicId, actorUserId, userId, "BRANCH_ACCESS_CHANGED", {branchIds});
      return { value: await this.findAdminUserById(userId, clinicId, transaction) };
    });
  }

  private async accessBranchesFitEmployeeWork(transaction: Knex.Transaction, userId: string, clinicId: string): Promise<boolean> {
    const branchRows = await transaction("user_branches").select("branch_id").where({ user_id: userId });
    return this.requestedBranchesFitEmployeeWork(transaction, userId, clinicId, branchRows.map((row) => String(row.branch_id)));
  }

  private async requestedBranchesFitEmployeeWork(
    transaction: Knex.Transaction,
    userId: string,
    clinicId: string,
    branchIds: string[],
  ): Promise<boolean> {
    const employee = await transaction("employees").select("id").where({ clinic_id: clinicId, user_id: userId }).first();
    if (!employee) return false;
    const [{ count }] = await transaction("employee_branches").where({ employee_id: employee.id })
      .whereIn("branch_id", branchIds).countDistinct("branch_id as count");
    return Number(count) === new Set(branchIds).size;
  }

  private async wouldRemoveLastActiveOwner(transaction: Knex.Transaction, userId: string, clinicId: string): Promise<boolean> {
    const target = await transaction("users").where({ id: userId, status: "ACTIVE", must_change_password: false }).first("id");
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

  private async lockClinicAccountChanges(transaction: Knex.Transaction, clinicId: string): Promise<void> {
    // Serializing security mutations per clinic closes the race where two Owners could remove each other concurrently.
    await transaction.raw("SELECT pg_advisory_xact_lock(hashtext(?))", [clinicId]);
  }

  private async canManageInvitedIdentity(
    transaction: Knex.Transaction,
    clinicId: string,
    actorUserId: string,
    targetUserId: string,
    targetEmployeeId: string,
  ): Promise<boolean> {
    const permission = await transaction("user_roles as user_role")
      .join("roles as role", function joinRole() {
        this.on("role.id", "=", "user_role.role_id")
          .andOn("role.clinic_id", "=", "user_role.clinic_id");
      })
      .join("role_permissions as role_permission", function joinRolePermission() {
        this.on("role_permission.role_id", "=", "role.id")
          .andOn("role_permission.clinic_id", "=", "role.clinic_id");
      })
      .join("permissions as permission", "permission.id", "role_permission.permission_id")
      .where({
        "user_role.clinic_id": clinicId,
        "user_role.user_id": actorUserId,
        "role.is_active": true,
        "permission.code": "users.manage",
        "permission.is_active": true,
      })
      .forUpdate(["user_role", "role", "role_permission", "permission"])
      .first("permission.id");
    if (!permission) return false;

    const targetUserBranches = await transaction("user_branches")
      .select("branch_id").where({ clinic_id: clinicId, user_id: targetUserId });
    const targetEmployeeBranches = await transaction("employee_branches")
      .select("branch_id").where({ clinic_id: clinicId, employee_id: targetEmployeeId });
    const actorBranches = await transaction("user_branches")
      .select("branch_id").where({ clinic_id: clinicId, user_id: actorUserId });
    const activeBranches = await transaction("branches")
      .select("id").where({ clinic_id: clinicId, is_active: true });
    if (targetUserBranches.length === 0 || targetEmployeeBranches.length === 0 || actorBranches.length === 0) return false;

    const activeBranchIds = new Set(activeBranches.map((row) => String(row.id)));
    const targetBranchIds = new Set([
      ...targetUserBranches.map((row) => String(row.branch_id)),
      ...targetEmployeeBranches.map((row) => String(row.branch_id)),
    ]);
    if ([...targetBranchIds].some((branchId) => !activeBranchIds.has(branchId))) return false;
    const actorBranchIds = new Set(actorBranches.map((row) => String(row.branch_id)));
    return [...targetBranchIds].every((branchId) => actorBranchIds.has(branchId));
  }

  private async recordAdminMutation(transaction: Knex.Transaction, clinicId: string, actorUserId: string, userId: string, action: string, metadata: Record<string, unknown> = {}): Promise<void> {
    await transaction("security_audit_events").insert({clinic_id: clinicId, actor_user_id: actorUserId, target_user_id: userId, action, metadata: JSON.stringify(metadata)});
  }

  private async findAdminUserById(userId: string, clinicId: string, connection: Knex | Knex.Transaction): Promise<AdminUserSummary> {
    const user = await connection("users")
      .select("id", "username", "email", "display_name", "status", "must_change_password", "temporary_password_expires_at", "onboarding_method")
      .where({ id: userId, clinic_id: clinicId })
      .first();
    const [roles, branches] = await Promise.all([
      connection("roles")
        .select("roles.id", "roles.code")
        .join("user_roles", "roles.id", "user_roles.role_id")
        .where("user_roles.user_id", userId)
        .orderBy("roles.code"),
      connection("branches")
        .select("branches.id", "branches.name")
        .join("user_branches", "branches.id", "user_branches.branch_id")
        .where("user_branches.user_id", userId)
        .orderByRaw("CASE WHEN branches.code = 'MAIN' THEN 0 ELSE 1 END")
        .orderBy("branches.name"),
    ]);
    return { ...this.mapAdminUser(user), canResendInvitation: await canResendInvitation(connection, user), roles, branches };
  }

  private toSessionRow(session: RefreshSessionRecord) {
    return {
      id: session.id,
      user_id: session.userId,
      expires_at: session.expiresAt,
      revoked_at: session.revokedAt,
      revoked_reason: session.revokedReason,
      user_agent: session.userAgent,
      ip_address: session.ipAddress,
      last_active_at: session.lastActiveAt,
      created_at: session.createdAt,
    };
  }

  private mapSession(row: Record<string, unknown>): RefreshSessionRecord {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      expiresAt: new Date(String(row.expires_at)),
      revokedAt: row.revoked_at ? new Date(String(row.revoked_at)) : null,
      revokedReason: row.revoked_reason ? String(row.revoked_reason) : null,
      userAgent: row.user_agent ? String(row.user_agent) : null,
      ipAddress: row.ip_address ? String(row.ip_address) : null,
      lastActiveAt: new Date(String(row.last_active_at ?? row.created_at)),
      createdAt: new Date(String(row.created_at)),
    };
  }

  private describeClient(userAgent: string | null): { device: string; browser: string } {
    if (!userAgent) return { device: "جهاز غير معروف", browser: "متصفح غير معروف" };
    const device = /iPhone/i.test(userAgent) ? "iPhone"
      : /iPad/i.test(userAgent) ? "iPad"
        : /Android/i.test(userAgent) ? "Android"
          : /Mac OS X|Macintosh/i.test(userAgent) ? "Mac"
            : /Windows/i.test(userAgent) ? "Windows PC"
              : /Linux/i.test(userAgent) ? "Linux"
                : "جهاز غير معروف";
    const browser = /Edg\//i.test(userAgent) ? "Edge"
      : /Firefox\//i.test(userAgent) ? "Firefox"
        : /Chrome\//i.test(userAgent) ? "Chrome"
          : /Safari\//i.test(userAgent) ? "Safari"
            : "متصفح غير معروف";
    return { device, browser };
  }

  private mapUser(row: UserRow): AuthUserRecord {
    return {
      id: row.id,
      clinicId: row.clinic_id,
      username: row.username,
      email: row.email ?? "",
      name: row.display_name,
      initials: row.display_name.trim().charAt(0),
      passwordHash: row.password_hash,
      status: row.status,
      onboardingMethod: row.onboarding_method ?? null,
      mustChangePassword: row.must_change_password,
      temporaryPasswordExpiresAt: row.temporary_password_expires_at?.toISOString() ?? null,
      failedLoginAttempts: Number(row.failed_login_attempts),
    };
  }

  private mapAdminUser(row: Record<string, unknown>): AdminUserSummary {
    return {
      id: String(row.id),
      username: String(row.username),
      email: String(row.email ?? ""),
      name: String(row.display_name),
      status: row.status as UserStatus,
      onboardingMethod: row.onboarding_method as AdminUserSummary["onboardingMethod"] ?? null,
      mustChangePassword: Boolean(row.must_change_password),
      temporaryPasswordExpiresAt: row.temporary_password_expires_at ? new Date(String(row.temporary_password_expires_at)).toISOString() : null,
      roles: [],
      branches: [],
    };
  }
}
