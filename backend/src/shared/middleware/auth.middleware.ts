import type { NextFunction, Request, Response } from "express";
import type { AuthContext } from "../../modules/auth/auth.types";
import { AppError } from "../errors/appError";

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
  authSessionId?: string;
}

export interface RequestAuthenticator {
  authenticateRequest(accessToken: string): Promise<{ context: AuthContext; sessionId: string }>;
}

export const requireAuth = (authService: RequestAuthenticator) =>
  async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    try {
      const authorization = req.header("authorization");
      if (!authorization?.startsWith("Bearer ")) {
        throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
      }
      const authentication = await authService.authenticateRequest(authorization.slice(7));
      req.auth = authentication.context;
      req.authSessionId = authentication.sessionId;
      next();
    } catch (error) {
      next(error);
    }
  };

export const requirePermission = (permission: string) =>
  (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      next(new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"));
      return;
    }
    if (!req.auth.permissions.includes(permission)) {
      next(new AppError("You do not have permission to perform this action", 403, "AUTH_FORBIDDEN"));
      return;
    }
    next();
  };

export const requireAnyPermission = (permissions: string[]) =>
  (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      next(new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"));
      return;
    }
    if (!permissions.some((permission) => req.auth?.permissions.includes(permission))) {
      next(new AppError("You do not have permission to perform this action", 403, "AUTH_FORBIDDEN"));
      return;
    }
    next();
  };
