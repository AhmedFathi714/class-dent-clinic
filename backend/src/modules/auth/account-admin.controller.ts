import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { AccountAdminService } from "./application/account-admin.service";

export class AccountAdminController {
  constructor(private readonly service: AccountAdminService) {}

  listUsers = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      res.status(200).json({ success: true, data: await this.service.listUsers(this.actor(req)) });
    } catch (error) { next(error); }
  };

  referenceData = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      res.status(200).json({ success: true, data: await this.service.getReferenceData(this.actor(req)) });
    } catch (error) { next(error); }
  };

  listActiveSessions = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const sessions = await this.service.listActiveSessions(this.actor(req), this.userId(req.params.userId));
      res.status(200).json({ success: true, data: sessions });
    } catch (error) { next(error); }
  };

  terminateSession = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      await this.service.terminateSession(
        this.actor(req),
        this.userId(req.params.userId),
        this.userId(req.params.sessionId),
      );
      res.status(204).send();
    } catch (error) { next(error); }
  };

  createUser = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const user = await this.service.createUser(this.actor(req), {
        username: req.body?.username,
        email: req.body?.email,
        displayName: req.body?.displayName,
        phone: req.body?.phone,
        roleIds: req.body?.roleIds,
        branchIds: req.body?.branchIds,
      });
      res.status(201).json({ success: true, data: user });
    } catch (error) { next(error); }
  };

  resendInvitation = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      await this.service.resendInvitation(this.actor(req), this.userId(req.params.userId));
      res.status(204).send();
    } catch (error) { next(error); }
  };

  setAccountStatus = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (typeof req.body?.enabled !== "boolean") {
        throw new AppError("enabled must be a boolean", 400, "AUTH_INVALID_INPUT");
      }
      const user = await this.service.setAccountEnabled(this.actor(req), this.userId(req.params.userId), req.body.enabled);
      res.status(200).json({ success: true, data: user });
    } catch (error) { next(error); }
  };

  setRoles = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const user = await this.service.setRoles(this.actor(req), this.userId(req.params.userId), req.body?.roleIds);
      res.status(200).json({ success: true, data: user });
    } catch (error) { next(error); }
  };

  setBranches = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const user = await this.service.setBranches(this.actor(req), this.userId(req.params.userId), req.body?.branchIds);
      res.status(200).json({ success: true, data: user });
    } catch (error) { next(error); }
  };

  adminRequestPasswordReset = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (req.body && typeof req.body === "object" && Object.keys(req.body).length > 0) {
        throw new AppError("A password reset request does not accept password data", 400, "AUTH_INVALID_INPUT");
      }
      await this.service.adminRequestPasswordReset(this.actor(req), this.userId(req.params.userId));
      res.status(204).send();
    } catch (error) { next(error); }
  };

  private actor(req: AuthenticatedRequest) {
    if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
    return req.auth;
  }

  private userId(value: string | string[]): string {
    return Array.isArray(value) ? value[0] : value;
  }
}
