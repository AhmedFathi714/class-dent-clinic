import { AppError } from "../../../shared/errors/appError";
import type {
  AuthContext,
  AuthSession,
  RefreshSessionRecord,
  SessionClientInfo,
} from "../auth.types";
import { safeEmailDeliveryFailure, type EmailSender } from "../contracts/email-sender";
import type { AuthRepository } from "../contracts/auth.repository";
import type { OneTimeTokenService } from "../contracts/one-time-token-service";
import type { PasswordHasher } from "../contracts/password-hasher";
import type { SecurityAuditWriter } from "../contracts/security-audit-writer";
import type {
  CreatedRefreshToken,
  TokenService,
} from "../contracts/token-service";
import { assertAllowedAuthorizationScope } from "../domain/role-combination-policy";

const MAXIMUM_LOGIN_ATTEMPTS = 5;

export class AuthService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokenService: TokenService,
    private readonly oneTimeTokens: OneTimeTokenService,
    private readonly emailSender: EmailSender,
    private readonly audit: SecurityAuditWriter,
  ) {}

  async login(
    identifier: string,
    password: string,
    client: SessionClientInfo,
  ): Promise<AuthSession> {
    const user = await this.repository.findUserByIdentifier(identifier);
    if (!user || !user.passwordHash || user.status === "INVITED")
      throw this.invalidCredentials();
    if (user.status === "LOCKED")
      throw new AppError("Account is locked", 423, "AUTH_ACCOUNT_LOCKED");
    if (user.status === "DISABLED")
      throw new AppError("Account is disabled", 403, "AUTH_ACCOUNT_DISABLED");

    const passwordMatches = await this.passwordHasher.compare(
      password,
      user.passwordHash,
    );
    if (!passwordMatches) {
      const status = await this.repository.recordFailedLogin(
        user.id,
        MAXIMUM_LOGIN_ATTEMPTS,
        new Date(),
      );
      if (status === "LOCKED")
        throw new AppError("Account is locked", 423, "AUTH_ACCOUNT_LOCKED");
      throw this.invalidCredentials();
    }

    await this.repository.clearFailedLogins(user.id, new Date());
    return this.createNewSession(await this.loadActiveContext(user.id), client);
  }

  async acceptInvitation(token: string, password: string): Promise<void> {
    this.assertStrongPassword(password);
    const passwordHash = await this.passwordHasher.hash(password);
    const userId = await this.repository.acceptInvitation(
      this.oneTimeTokens.hash(token),
      passwordHash,
      new Date(),
    );
    if (!userId)
      throw new AppError(
        "Invitation is invalid or expired",
        400,
        "AUTH_INVITATION_INVALID",
      );
    const user = await this.repository.findUserById(userId);
    if (user)
      await this.audit.record({
        clinicId: user.clinicId,
        actorUserId: userId,
        targetUserId: userId,
        action: "INVITATION_ACCEPTED",
      });
  }

  async requestForgotPassword(email: string): Promise<void> {
    const user = await this.repository.findUserByEmail(email);
    if (!user || !user.email || !["ACTIVE", "LOCKED"].includes(user.status))
      return;

    const token = this.oneTimeTokens.create();
    await this.repository.createPasswordReset({
      userId: user.id,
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
      const failure = safeEmailDeliveryFailure(error);
      await this.audit.record({
        clinicId: user.clinicId,
        actorUserId: null,
        targetUserId: user.id,
        action: "PASSWORD_RESET_DELIVERY_FAILED",
        metadata: {
          deliveryPurpose: "PASSWORD_RESET",
          deliveryAttempt: "SELF_SERVICE",
          ...failure,
        },
      });
      // The public response stays identical so delivery failures cannot become an account-enumeration signal.
    }
  }

  async completePasswordReset(token: string, password: string): Promise<void> {
    this.assertStrongPassword(password);
    const passwordHash = await this.passwordHasher.hash(password);
    const userId = await this.repository.completePasswordReset(
      this.oneTimeTokens.hash(token),
      passwordHash,
      new Date(),
    );
    if (!userId)
      throw new AppError(
        "Reset token is invalid or expired",
        400,
        "AUTH_RESET_INVALID",
      );
    const user = await this.repository.findUserById(userId);
    if (user) {
      await this.audit.record({
        clinicId: user.clinicId,
        actorUserId: userId,
        targetUserId: userId,
        action: "PASSWORD_RESET_COMPLETED",
      });
      await this.sendPasswordChangedNotice(user.email, user.name);
    }
  }

  async changeOwnPassword(
    actor: AuthContext,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    this.assertStrongPassword(newPassword);
    const userId = actor.user.id;
    const user = await this.repository.findUserById(userId);
    if (!user || user.status !== "ACTIVE" || !user.passwordHash)
      throw this.unauthenticated();
    if (
      !(await this.passwordHasher.compare(currentPassword, user.passwordHash))
    )
      throw this.invalidCredentials();
    if (await this.passwordHasher.compare(newPassword, user.passwordHash)) {
      throw new AppError(
        "New password must be different",
        400,
        "AUTH_PASSWORD_UNCHANGED",
      );
    }
    await this.repository.changeOwnPassword(
      userId,
      await this.passwordHasher.hash(newPassword),
      new Date(),
    );
    await this.audit.record({
      clinicId: actor.clinic.id,
      actorUserId: userId,
      targetUserId: userId,
      action: "PASSWORD_CHANGED",
    });
    await this.sendPasswordChangedNotice(user.email, user.name);
  }

  async refresh(
    refreshToken: string,
    client: SessionClientInfo,
  ): Promise<AuthSession> {
    const tokenPayload = this.tokenService.verifyRefreshToken(refreshToken);
    const currentSession = await this.repository.findRefreshSession(
      tokenPayload.sessionId,
    );
    const now = new Date();
    if (
      !currentSession ||
      currentSession.userId !== tokenPayload.userId ||
      currentSession.revokedAt ||
      currentSession.expiresAt.getTime() <= now.getTime()
    )
      throw this.unauthenticated();

    const context = await this.loadActiveContext(tokenPayload.userId);
    const nextRefreshToken = this.tokenService.createRefreshToken(
      tokenPayload.userId,
    );
    const nextSession = this.toRefreshSession(
      tokenPayload.userId,
      nextRefreshToken,
      client,
    );
    if (
      !(await this.repository.rotateRefreshSession(
        currentSession.id,
        nextSession,
        now,
      ))
    )
      throw this.unauthenticated();

    return {
      ...context,
      accessToken: this.tokenService.createAccessToken(
        tokenPayload.userId,
        nextSession.id,
      ),
      refreshToken: nextRefreshToken.token,
    };
  }

  async logoutCurrentSession(sessionId: string): Promise<void> {
    if (!(await this.repository.revokeRefreshSession(sessionId, new Date())))
      throw this.unauthenticated();
  }

  async authenticateAccessToken(accessToken: string): Promise<AuthContext> {
    return (await this.authenticateRequest(accessToken)).context;
  }

  async authorizationStatus(accessToken: string): Promise<AuthContext> {
    const { userId, sessionId } = this.tokenService.verifyAccessToken(accessToken);
    const context = await this.repository.getAuthorizationStatus(userId, sessionId, new Date());
    if (!context || !context.isActive) throw this.unauthenticated();
    assertAllowedAuthorizationScope(context.roles, context.permissions, 403);
    const { isActive: _isActive, ...safeContext } = context;
    return safeContext;
  }

  async authenticateRequest(
    accessToken: string,
  ): Promise<{ context: AuthContext; sessionId: string }> {
    const { userId, sessionId } =
      this.tokenService.verifyAccessToken(accessToken);
    if (
      !(await this.repository.touchRefreshSession(
        sessionId,
        userId,
        new Date(),
      ))
    )
      throw this.unauthenticated();
    return { context: await this.loadActiveContext(userId), sessionId };
  }

  private async createNewSession(
    context: AuthContext,
    client: SessionClientInfo,
  ): Promise<AuthSession> {
    const userId = context.user.id;
    const refreshToken = this.tokenService.createRefreshToken(userId);
    const session = this.toRefreshSession(userId, refreshToken, client);
    await this.repository.createRefreshSession(session);
    return {
      ...context,
      accessToken: this.tokenService.createAccessToken(userId, session.id),
      refreshToken: refreshToken.token,
    };
  }

  private toRefreshSession(
    userId: string,
    token: CreatedRefreshToken,
    client: SessionClientInfo,
  ): RefreshSessionRecord {
    const now = new Date();
    return {
      id: token.sessionId,
      userId,
      expiresAt: token.expiresAt,
      revokedAt: null,
      revokedReason: null,
      userAgent: client.userAgent,
      ipAddress: client.ipAddress,
      lastActiveAt: now,
      createdAt: now,
    };
  }

  private async loadActiveContext(userId: string): Promise<AuthContext> {
    const context = await this.repository.getAuthContext(userId);
    if (!context || !context.isActive) throw this.unauthenticated();
    assertAllowedAuthorizationScope(context.roles, context.permissions, 403);
    const { isActive: _isActive, ...safeContext } = context;
    return safeContext;
  }

  private assertStrongPassword(password: string): void {
    if (
      password.length < 10 ||
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password) ||
      !/\d/.test(password)
    ) {
      throw new AppError(
        "Password must be at least 10 characters and include upper-case, lower-case and a number",
        400,
        "AUTH_PASSWORD_WEAK",
      );
    }
  }

  private invalidCredentials(): AppError {
    return new AppError(
      "Invalid username/email or password",
      401,
      "AUTH_INVALID_CREDENTIALS",
    );
  }

  private unauthenticated(): AppError {
    return new AppError(
      "Authentication is required",
      401,
      "AUTH_UNAUTHENTICATED",
    );
  }

  private async sendPasswordChangedNotice(
    email: string,
    name: string,
  ): Promise<void> {
    try {
      await this.emailSender.sendPasswordChanged({ email, name });
    } catch {
      // A notification outage must not roll back a completed credential rotation.
    }
  }
}
