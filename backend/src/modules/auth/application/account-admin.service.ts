import { AppError } from "../../../shared/errors/appError";
import type { AdminUserSummary, AuthContext } from "../auth.types";
import { safeEmailDeliveryFailure, type EmailSender } from "../contracts/email-sender";
import type { AuthRepository } from "../contracts/auth.repository";
import type { OneTimeTokenService } from "../contracts/one-time-token-service";
import type { SecurityAuditWriter } from "../contracts/security-audit-writer";
import { AuthIdentityConflictError } from "../contracts/auth-identity-conflict.error";
import { assertAllowedRoleCombination } from "../domain/role-combination-policy";

export class AccountAdminService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly oneTimeTokens: OneTimeTokenService,
    private readonly emailSender: EmailSender,
    private readonly audit: SecurityAuditWriter,
  ) {}

  listUsers(actor: AuthContext) {
    return this.repository.listAdminUsers(actor.clinic.id);
  }

  getReferenceData(actor: AuthContext) {
    return this.repository.getAccountReferenceData(actor.clinic.id);
  }

  async listActiveSessions(actor: AuthContext, userId: string) {
    const sessions = await this.repository.listActiveSessions(
      userId,
      actor.clinic.id,
      new Date(),
    );
    if (!sessions)
      throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    return sessions;
  }

  async terminateSession(
    actor: AuthContext,
    userId: string,
    sessionId: string,
  ): Promise<void> {
    if (
      !(await this.repository.revokeUserSession(
        sessionId,
        userId,
        actor.clinic.id,
        new Date(),
      ))
    ) {
      throw new AppError(
        "Active session not found",
        404,
        "AUTH_SESSION_NOT_FOUND",
      );
    }
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "SESSION_TERMINATED",
    });
  }

  async resendInvitation(actor: AuthContext, userId: string): Promise<void> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.clinicId !== actor.clinic.id)
      throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if (user.status !== "INVITED")
      throw new AppError(
        "User is not awaiting an invitation",
        409,
        "AUTH_USER_NOT_INVITED",
      );

    const token = this.oneTimeTokens.create();
    await this.repository.createInvitation({
      userId,
      createdByUserId: actor.user.id,
      tokenHash: token.hash,
      expiresAt: this.invitationExpiry(),
      usedAt: null,
    });
    try {
      await this.emailSender.sendInvitation({
        email: user.email,
        name: user.name,
        token: token.value,
      });
    } catch (error) {
      await this.recordDeliveryFailure(actor, userId, "INVITATION", "RESEND", error);
      throw new AppError(
        "Invitation could not be delivered",
        503,
        "AUTH_INVITATION_DELIVERY_FAILED",
      );
    }
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "INVITATION_RESENT",
      metadata: { deliveryPurpose: "INVITATION", deliveryAttempt: "RESEND" },
    });
  }

  async correctInvitedIdentity(
    actor: AuthContext,
    userId: string,
    input: { username?: unknown; email?: unknown },
  ): Promise<AdminUserSummary> {
    if (input.username === undefined && input.email === undefined)
      throw new AppError("Account identity is unchanged", 400, "AUTH_IDENTITY_UNCHANGED");
    const username = input.username === undefined ? undefined : this.username(input.username);
    const email = input.email === undefined ? undefined : this.email(input.email);

    const token = this.oneTimeTokens.create();
    let result;
    try {
      result = await this.repository.correctInvitedIdentity({
        userId,
        clinicId: actor.clinic.id,
        username,
        email,
        createdByUserId: actor.user.id,
        invitation: {
          tokenHash: token.hash,
          expiresAt: this.invitationExpiry(),
          usedAt: null,
        },
        now: new Date(),
      });
    } catch (error) {
      if (error instanceof AuthIdentityConflictError)
        throw new AppError("Username or email already exists", 409, "AUTH_USER_EXISTS");
      throw error;
    }
    if (!result)
      throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if ("blockedReason" in result) {
      if (result.blockedReason === "UNCHANGED")
        throw new AppError("Account identity is unchanged", 400, "AUTH_IDENTITY_UNCHANGED");
      throw new AppError(
        "Only invited accounts can have their identity corrected",
        409,
        "AUTH_IDENTITY_CORRECTION_NOT_AVAILABLE",
      );
    }

    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "INVITED_ACCOUNT_IDENTITY_CORRECTED",
      metadata: { changedFields: result.changedFields },
    });
    try {
      await this.emailSender.sendInvitation({
        email: result.value.email,
        name: result.value.name,
        token: token.value,
      });
    } catch (error) {
      await this.recordDeliveryFailure(actor, userId, "INVITATION", "IDENTITY_CORRECTION", error);
      throw new AppError(
        "Account identity was corrected but the invitation could not be delivered",
        503,
        "AUTH_INVITATION_DELIVERY_FAILED",
      );
    }
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "INVITATION_RESENT",
      metadata: { deliveryPurpose: "INVITATION", deliveryAttempt: "IDENTITY_CORRECTION" },
    });
    return result.value;
  }

  async setAccountEnabled(
    actor: AuthContext,
    userId: string,
    enabled: boolean,
  ): Promise<AdminUserSummary> {
    if (!enabled && actor.user.id === userId) {
      throw new AppError(
        "You cannot disable your own account",
        400,
        "AUTH_CANNOT_DISABLE_SELF",
      );
    }
    const result = await this.repository.setUserStatus(
      userId,
      actor.clinic.id,
      enabled ? "ACTIVE" : "DISABLED",
      new Date(),
    );
    if (!result)
      throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if ("blockedReason" in result) {
      if (result.blockedReason === "LAST_ACTIVE_OWNER")
        throw new AppError(
          "The last active Owner cannot be disabled",
          409,
          "AUTH_LAST_OWNER_REQUIRED",
        );
      throw new AppError(
        "Reactivate the employee before enabling this account",
        409,
        "AUTH_EMPLOYEE_INACTIVE",
      );
    }
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: enabled ? "ACCOUNT_REACTIVATED" : "ACCOUNT_DISABLED",
    });
    return result.value;
  }

  async setRoles(actor: AuthContext, userId: string, roleIds: string[]) {
    if (
      !Array.isArray(roleIds) ||
      roleIds.length === 0 ||
      !(await this.repository.roleIdsBelongToClinic(actor.clinic.id, roleIds))
    ) {
      throw new AppError(
        "One or more roles are invalid",
        400,
        "AUTH_INVALID_ROLES",
      );
    }
    const reference = await this.repository.getAccountReferenceData(actor.clinic.id);
    const requested = new Set(roleIds);
    assertAllowedRoleCombination(
      reference.roles.filter((role) => requested.has(role.id)).map((role) => role.code),
    );
    const result = await this.repository.setUserRoles(userId, actor.clinic.id, [
      ...new Set(roleIds),
    ]);
    if (!result)
      throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if ("blockedReason" in result) {
      if (result.blockedReason === "LAST_ACTIVE_OWNER")
        throw new AppError(
          "The last active Owner role cannot be removed",
          409,
          "AUTH_LAST_OWNER_REQUIRED",
        );
      throw new AppError(
        "Account access branches must remain within employee work branches",
        409,
        "EMPLOYEE_BRANCH_ACCESS_INVALID",
      );
    }
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "ROLES_CHANGED",
      metadata: { roleIds },
    });
    return result.value;
  }

  async setBranches(actor: AuthContext, userId: string, branchIds: string[]) {
    if (
      !Array.isArray(branchIds) ||
      branchIds.length === 0 ||
      !(await this.repository.branchIdsBelongToClinic(
        actor.clinic.id,
        branchIds,
      ))
    ) {
      throw new AppError(
        "One or more branches are invalid",
        400,
        "AUTH_INVALID_BRANCHES",
      );
    }
    const result = await this.repository.setUserBranches(
      userId,
      actor.clinic.id,
      [...new Set(branchIds)],
    );
    if (!result)
      throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if ("blockedReason" in result)
      throw new AppError(
        "Account access branches must remain within employee work branches",
        409,
        "EMPLOYEE_BRANCH_ACCESS_INVALID",
      );
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "BRANCH_ACCESS_CHANGED",
      metadata: { branchIds },
    });
    return result.value;
  }

  async adminRequestPasswordReset(
    actor: AuthContext,
    userId: string,
  ): Promise<void> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.clinicId !== actor.clinic.id)
      throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if (!user.email || !["ACTIVE", "LOCKED"].includes(user.status))
      throw new AppError(
        "Password reset is not available for this account",
        409,
        "AUTH_RESET_NOT_AVAILABLE",
      );
    const token = this.oneTimeTokens.create();
    await this.repository.createPasswordReset({
      userId,
      tokenHash: token.hash,
      expiresAt: new Date(
        Date.now() +
          Number(process.env.PASSWORD_RESET_TTL_MINUTES ?? 30) * 60_000,
      ),
      usedAt: null,
    });
    try {
      await this.emailSender.sendPasswordReset({
        email: user.email,
        name: user.name,
        token: token.value,
      });
    } catch (error) {
      await this.recordDeliveryFailure(actor, userId, "PASSWORD_RESET", "ADMIN", error);
      throw new AppError(
        "Password reset email could not be delivered",
        503,
        "AUTH_RESET_DELIVERY_FAILED",
      );
    }
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "PASSWORD_RESET_REQUESTED_BY_ADMIN",
    });
  }

  private invitationExpiry(): Date {
    return new Date(
      Date.now() +
        Number(process.env.INVITATION_TTL_HOURS ?? 48) * 60 * 60 * 1000,
    );
  }

  private async recordDeliveryFailure(
    actor: AuthContext,
    targetUserId: string,
    deliveryPurpose: "INVITATION" | "PASSWORD_RESET",
    deliveryAttempt: "RESEND" | "IDENTITY_CORRECTION" | "ADMIN",
    error: unknown,
  ): Promise<void> {
    const failure = safeEmailDeliveryFailure(error);
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId,
      action: deliveryPurpose === "INVITATION" ? "INVITATION_DELIVERY_FAILED" : "PASSWORD_RESET_DELIVERY_FAILED",
      metadata: { deliveryPurpose, deliveryAttempt, ...failure },
    });
  }

  private username(value: unknown): string {
    if (typeof value !== "string") throw this.invalidIdentity("username");
    const username = value.trim().toLowerCase();
    if (username.length < 3 || username.length > 80 || !/^[a-z0-9._-]+$/.test(username)) {
      throw this.invalidIdentity("username");
    }
    return username;
  }

  private email(value: unknown): string {
    if (typeof value !== "string") throw this.invalidIdentity("email");
    const email = value.trim().toLowerCase();
    if (email.length < 3 || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw this.invalidIdentity("email");
    }
    return email;
  }

  private invalidIdentity(field: "username" | "email") {
    return new AppError(`Invalid ${field}`, 400, "AUTH_INVALID_INPUT", { field });
  }
}
