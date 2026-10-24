import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { ScheduleService } from "./application/schedule.service";

export class ScheduleController {
  constructor(private readonly service: ScheduleService) {}

  get = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const date = typeof req.query.date === "string" ? req.query.date : undefined;
      res.json({ success: true, data: await this.service.getSchedule(this.context(req), String(req.params.doctorId), date) });
    } catch (error) { next(error); }
  };

  createVersion = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["expectedCurrentRevision", "effectiveFrom", "intervals"]);
      res.status(201).json({ success: true, data: await this.service.createVersion(this.context(req), String(req.params.doctorId), body) });
    } catch (error) { next(error); }
  };

  cancelVersion = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["expectedCurrentRevision"]);
      res.json({ success: true, data: await this.service.cancelVersion(this.context(req), String(req.params.doctorId), String(req.params.versionId), body) });
    } catch (error) { next(error); }
  };

  createException = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["branchId", "exceptionType", "startsLocal", "endsLocal", "reason"]);
      res.status(201).json({ success: true, data: await this.service.createException(this.context(req), String(req.params.doctorId), body) });
    } catch (error) { next(error); }
  };

  updateException = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["expectedVersion", "branchId", "exceptionType", "startsLocal", "endsLocal", "reason"]);
      res.json({ success: true, data: await this.service.updateException(this.context(req), String(req.params.doctorId), String(req.params.exceptionId), body) });
    } catch (error) { next(error); }
  };

  cancelException = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["expectedVersion"]);
      res.json({ success: true, data: await this.service.cancelException(this.context(req), String(req.params.doctorId), String(req.params.exceptionId), body) });
    } catch (error) { next(error); }
  };

  private context(req: AuthenticatedRequest) {
    if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
    return req.auth;
  }

  private body(value: unknown, allowed: string[]) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new AppError("Invalid body", 400, "SCHEDULE_INTERVAL_INVALID");
    const body = value as Record<string, unknown>;
    const unsupported = Object.keys(body).filter((key) => !allowed.includes(key));
    if (unsupported.length) throw new AppError("Unsupported fields", 400, "SCHEDULE_INTERVAL_INVALID", { fields: unsupported });
    return body;
  }
}
