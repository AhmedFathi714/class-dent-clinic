import type { Knex } from "knex";
import type { AdminUserSummary, CreateInvitedUserInput } from "../auth.types";
import type { AccountProvisioner } from "../contracts/account-provisioner";
import { AuthIdentityConflictError } from "../contracts/auth-identity-conflict.error";
import { normalizeUsername } from "../../../shared/identity/username-policy";

export class KnexAccountProvisioner implements AccountProvisioner {
  constructor(private readonly connection: Knex | Knex.Transaction) {}

  async createInvitedAccount(input: CreateInvitedUserInput): Promise<AdminUserSummary> {
    try {
      const username = normalizeUsername(input.username);
      const [user] = await this.connection("users").insert({
        clinic_id: input.clinicId,
        username,
        email: input.email,
        display_name: input.displayName,
        phone: input.phone ?? null,
        password_hash: null,
        status: "INVITED",
        onboarding_method: input.onboardingMethod ?? (input.invitation ? "INVITATION" : null),
      }).returning(["id", "username", "email", "display_name", "status"]);

      await this.connection("user_roles").insert(input.roleIds.map((roleId) => ({
        clinic_id: input.clinicId,
        user_id: user.id,
        role_id: roleId,
      })));
      await this.connection("user_branches").insert(input.branchIds.map((branchId) => ({
        clinic_id: input.clinicId,
        user_id: user.id,
        branch_id: branchId,
      })));
      if (input.invitation) await this.connection("auth_invitations").insert({
        user_id: user.id,
        created_by_user_id: input.invitation.createdByUserId,
        token_hash: input.invitation.tokenHash,
        expires_at: input.invitation.expiresAt,
        used_at: null,
      });

      const roles = await this.connection("roles")
        .select("roles.id", "roles.code")
        .join("user_roles", "roles.id", "user_roles.role_id")
        .where("user_roles.user_id", user.id)
        .orderBy("roles.code");
      const branches = await this.connection("branches")
        .select("branches.id", "branches.name")
        .join("user_branches", "branches.id", "user_branches.branch_id")
        .where("user_branches.user_id", user.id)
        .orderBy("branches.name");
      return {
        id: String(user.id),
        username: String(user.username),
        email: String(user.email ?? ""),
        name: String(user.display_name),
        status: user.status,
        onboardingMethod: input.onboardingMethod ?? (input.invitation ? "INVITATION" : null),
        canResendInvitation: input.onboardingMethod === "INVITATION" || Boolean(input.invitation),
        mustChangePassword: false,
        temporaryPasswordExpiresAt: null,
        roles,
        branches,
      };
    } catch (error) {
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
}
