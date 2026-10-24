import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { NotificationService } from "./application/notification.service";

export class NotificationController {
  constructor(private readonly service: NotificationService) {}
  list = this.handle((req) => this.service.list(this.context(req)));
  create = this.handle((req) => this.service.create(this.context(req), this.body(req)), 201);
  markRead = this.handle((req) => this.service.markRead(this.context(req), String(req.params.id), req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>).signature : undefined));
  markAllRead = this.handle((req) => this.service.markAllRead(this.context(req)));
  private handle(work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) { return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(status).json({ success: true, data: await work(req) }); } catch (error) { next(error); } }; }
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(req: AuthenticatedRequest) { if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new AppError("Invalid body", 400, "NOTIFICATION_INVALID_INPUT"); return req.body as Record<string, unknown>; }
}
