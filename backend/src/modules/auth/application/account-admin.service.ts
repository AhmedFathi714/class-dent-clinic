import { AppError } from "../../../shared/errors/appError";
import type { AdminUserSummary, AuthContext } from "../auth.types";
import type { EmailSender } from "../contracts/email-sender";
import type { AuthRepository } from "../contracts/auth.repository";
import type { OneTimeTokenService } from "../contracts/one-time-token-service";
import type { SecurityAuditWriter } from "../contracts/security-audit-writer";

interface CreateUserInput {
  username: string;
  email: string;
  displayName: string;
  phone?: string;
  roleIds: string[];
  branchIds: string[];
}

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
    const sessions = await this.repository.listActiveSessions(userId, actor.clinic.id, new Date());
    if (!sessions) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    return sessions;
  }

  async terminateSession(actor: AuthContext, userId: string, sessionId: string): Promise<void> {
    if (!await this.repository.revokeUserSession(sessionId, userId, actor.clinic.id, new Date())) {
      throw new AppError("Active session not found", 404, "AUTH_SESSION_NOT_FOUND");
    }
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: "SESSION_TERMINATED",
    });
  }

  async createUser(actor: AuthContext, input: CreateUserInput): Promise<AdminUserSummary> {
    const normalized = this.validateInput(input);
    const clinicId = actor.clinic.id;
    if (await this.repository.userIdentityExists(clinicId, normalized.username, normalized.email)) {
      throw new AppError("Username or email already exists", 409, "AUTH_USER_EXISTS");
    }
    if (!await this.repository.roleIdsBelongToClinic(clinicId, normalized.roleIds)) {
      throw new AppError("One or more roles are invalid", 400, "AUTH_INVALID_ROLES");
    }
    if (!await this.repository.branchIdsBelongToClinic(clinicId, normalized.branchIds)) {
      throw new AppError("One or more branches are invalid", 400, "AUTH_INVALID_BRANCHES");
    }

    const token = this.oneTimeTokens.create();
    const user = await this.repository.createInvitedUser({
      clinicId,
      ...normalized,
      invitation: {
        createdByUserId: actor.user.id,
        tokenHash: token.hash,
        expiresAt: this.invitationExpiry(),
        usedAt: null,
      },
    });

    await this.audit.record({ clinicId, actorUserId: actor.user.id, targetUserId: user.id, action: "USER_CREATED" });

    try {
      await this.emailSender.sendInvitation({ email: user.email, name: user.name, token: token.value });
    } catch {
      throw new AppError("User was created but the invitation could not be delivered", 503, "AUTH_INVITATION_DELIVERY_FAILED");
    }
    await this.audit.record({ clinicId, actorUserId: actor.user.id, targetUserId: user.id, action: "INVITATION_SENT" });
    return user;
  }

  async resendInvitation(actor: AuthContext, userId: string): Promise<void> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.clinicId !== actor.clinic.id) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if (user.status !== "INVITED") throw new AppError("User is not awaiting an invitation", 409, "AUTH_USER_NOT_INVITED");

    const token = this.oneTimeTokens.create();
    await this.repository.createInvitation({
      userId,
      createdByUserId: actor.user.id,
      tokenHash: token.hash,
      expiresAt: this.invitationExpiry(),
      usedAt: null,
    });
    try {
      await this.emailSender.sendInvitation({ email: user.email, name: user.name, token: token.value });
    } catch {
      throw new AppError("Invitation could not be delivered", 503, "AUTH_INVITATION_DELIVERY_FAILED");
    }
    await this.audit.record({ clinicId: actor.clinic.id, actorUserId: actor.user.id, targetUserId: userId, action: "INVITATION_SENT" });
  }

  async setAccountEnabled(actor: AuthContext, userId: string, enabled: boolean): Promise<AdminUserSummary> {
    if (!enabled && actor.user.id === userId) {
      throw new AppError("You cannot disable your own account", 400, "AUTH_CANNOT_DISABLE_SELF");
    }
    const result = await this.repository.setUserStatus(userId, actor.clinic.id, enabled ? "ACTIVE" : "DISABLED", new Date());
    if (!result) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if (result.blockedReason === "LAST_ACTIVE_OWNER") throw new AppError("The last active Owner cannot be disabled", 409, "AUTH_LAST_OWNER_REQUIRED");
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: actor.user.id,
      targetUserId: userId,
      action: enabled ? "ACCOUNT_REACTIVATED" : "ACCOUNT_DISABLED",
    });
    return result.value;
  }

  async setRoles(actor: AuthContext, userId: string, roleIds: string[]) {
    if (!Array.isArray(roleIds) || roleIds.length === 0 || !await this.repository.roleIdsBelongToClinic(actor.clinic.id, roleIds)) {
      throw new AppError("One or more roles are invalid", 400, "AUTH_INVALID_ROLES");
    }
    const result = await this.repository.setUserRoles(userId, actor.clinic.id, [...new Set(roleIds)]);
    if (!result) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if (result.blockedReason === "LAST_ACTIVE_OWNER") throw new AppError("The last active Owner role cannot be removed", 409, "AUTH_LAST_OWNER_REQUIRED");
    await this.audit.record({ clinicId: actor.clinic.id, actorUserId: actor.user.id, targetUserId: userId, action: "ROLES_CHANGED", metadata: { roleIds } });
    return result.value;
  }

  async setBranches(actor: AuthContext, userId: string, branchIds: string[]) {
    if (!Array.isArray(branchIds) || branchIds.length === 0 || !await this.repository.branchIdsBelongToClinic(actor.clinic.id, branchIds)) {
      throw new AppError("One or more branches are invalid", 400, "AUTH_INVALID_BRANCHES");
    }
    const user = await this.repository.setUserBranches(userId, actor.clinic.id, [...new Set(branchIds)]);
    if (!user) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    await this.audit.record({ clinicId: actor.clinic.id, actorUserId: actor.user.id, targetUserId: userId, action: "BRANCH_ACCESS_CHANGED", metadata: { branchIds } });
    return user;
  }

  async adminRequestPasswordReset(actor: AuthContext, userId: string): Promise<void> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.clinicId !== actor.clinic.id) throw new AppError("User not found", 404, "AUTH_USER_NOT_FOUND");
    if (!user.email || !["ACTIVE", "LOCKED"].includes(user.status)) throw new AppError("Password reset is not available for this account", 409, "AUTH_RESET_NOT_AVAILABLE");
    const token = this.oneTimeTokens.create();
    await this.repository.createPasswordReset({
      userId,
      tokenHash: token.hash,
      expiresAt: new Date(Date.now() + Number(process.env.PASSWORD_RESET_TTL_MINUTES ?? 30) * 60_000),
      usedAt: null,
    });
    try {
      await this.emailSender.sendPasswordReset({ email: user.email, name: user.name, token: token.value });
    } catch {
      throw new AppError("Password reset email could not be delivered", 503, "AUTH_RESET_DELIVERY_FAILED");
    }
    await this.audit.record({ clinicId: actor.clinic.id, actorUserId: actor.user.id, targetUserId: userId, action: "PASSWORD_RESET_REQUESTED_BY_ADMIN" });
  }

  private validateInput(input: CreateUserInput): CreateUserInput {
    const username = input.username.trim().toLowerCase();
    const email = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim();
    if (!/^[a-z0-9._-]{3,80}$/.test(username) || !/^\S+@\S+\.\S+$/.test(email) || displayName.length < 2) {
      throw new AppError("Valid username, email and display name are required", 400, "AUTH_INVALID_USER_INPUT");
    }
    if (!Array.isArray(input.roleIds) || !Array.isArray(input.branchIds) || input.roleIds.length === 0 || input.branchIds.length === 0) {
      throw new AppError("At least one role and branch are required", 400, "AUTH_ASSIGNMENTS_REQUIRED");
    }
    return {
      ...input,
      username,
      email,
      displayName,
      phone: input.phone?.trim() || undefined,
      roleIds: [...new Set(input.roleIds)],
      branchIds: [...new Set(input.branchIds)],
    };
  }

  private invitationExpiry(): Date {
    return new Date(Date.now() + Number(process.env.INVITATION_TTL_HOURS ?? 48) * 60 * 60 * 1000);
  }
}
