import type { NextFunction, Request, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { AuthService } from "./application/auth.service";

const REFRESH_COOKIE = "class_dent_refresh";

function readCookie(req: Request, name: string): string | undefined {
  const cookies = req.header("cookie")?.split(";") ?? [];
  for (const cookie of cookies) {
    const [key, ...value] = cookie.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return undefined;
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api/auth",
  };
}

function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, {
    ...cookieOptions(),
    maxAge: Number(process.env.JWT_REFRESH_TTL_DAYS ?? 7) * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
}

function publicSession(session: Awaited<ReturnType<AuthService["login"]>>) {
  const { refreshToken: _refreshToken, ...response } = session;
  return response;
}

function sessionClient(req: Request) {
  return {
    userAgent: req.get("user-agent") ?? null,
    ipAddress: req.ip ?? null,
  };
}

export class AuthController {
  constructor(private readonly service: AuthService) {}

  issueTemporaryCredential = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
    try {
      if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      this.assertAllowedFields(req.body, ["identityVerified", "handoffConfirmed", "reason"]);
      const data = await this.service.issueTemporaryCredential(req.auth, String(req.params.userId), req.body);
      res.status(200).json({ success: true, data });
    } catch (error) { next(error); }
  };

  login = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const identifier = this.requiredString(req.body?.identifier, "Username/email is required");
      const password = this.password(req.body?.password);
      const session = await this.service.login(identifier, password, sessionClient(req));
      setRefreshCookie(res, session.refreshToken);
      res.status(200).json({ success: true, data: publicSession(session) });
    } catch (error) { next(error); }
  };

  acceptInvitation = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await this.service.acceptInvitation(
        this.requiredString(req.body?.token, "Invitation token is required"),
        this.password(req.body?.password),
      );
      res.status(204).send();
    } catch (error) { next(error); }
  };

  requestForgotPassword = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await this.service.requestForgotPassword(this.requiredString(req.body?.email, "Email is required").toLowerCase());
      res.status(202).json({
        success: true,
        data: { message: "If the account exists, password reset instructions will be sent" },
      });
    } catch (error) { next(error); }
  };

  completePasswordReset = async (req: Request, res: Response, next: NextFunction) => {
    try {
      await this.service.completePasswordReset(
        this.requiredString(req.body?.token, "Reset token is required"),
        this.password(req.body?.password),
      );
      clearRefreshCookie(res);
      res.status(204).send();
    } catch (error) { next(error); }
  };

  changeOwnPassword = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      this.assertAllowedFields(req.body, ["currentPassword", "newPassword"]);
      await this.service.changeOwnPassword(
        req.auth,
        this.password(req.body?.currentPassword),
        this.password(req.body?.newPassword),
      );
      clearRefreshCookie(res);
      res.status(204).send();
    } catch (error) { next(error); }
  };

  refresh = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const refreshToken = readCookie(req, REFRESH_COOKIE);
      if (!refreshToken) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      const session = await this.service.refresh(refreshToken, sessionClient(req));
      setRefreshCookie(res, session.refreshToken);
      res.status(200).json({ success: true, data: publicSession(session) });
    } catch (error) { next(error); }
  };

  logout = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.authSessionId) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      await this.service.logoutCurrentSession(req.authSessionId);
      clearRefreshCookie(res);
      res.status(204).send();
    } catch (error) { next(error); }
  };

  me = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      res.status(200).json({ success: true, data: req.auth });
    } catch (error) { next(error); }
  };

  status = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authorization = req.header("authorization");
      if (!authorization?.startsWith("Bearer ")) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      const token = authorization.slice("Bearer ".length).trim();
      if (!token) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      res.setHeader("Cache-Control", "private, no-store, max-age=0");
      res.status(200).json({ success: true, data: await this.service.authorizationStatus(token) });
    } catch (error) { next(error); }
  };

  private password(value: unknown): string {
    if (typeof value !== "string" || !value || value.length > 1024) throw new AppError("Password is required", 400, "AUTH_INVALID_INPUT");
    return value;
  }

  private requiredString(value: unknown, message: string): string {
    if (typeof value !== "string" || !value.trim()) throw new AppError(message, 400, "AUTH_INVALID_INPUT");
    return value.trim();
  }

  private assertAllowedFields(body: unknown, allowedFields: string[]): void {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError("Request body is invalid", 400, "AUTH_INVALID_INPUT");
    }
    const unexpectedFields = Object.keys(body).filter((field) => !allowedFields.includes(field));
    if (unexpectedFields.length > 0) {
      throw new AppError("Request contains unsupported fields", 400, "AUTH_INVALID_INPUT");
    }
  }
}
