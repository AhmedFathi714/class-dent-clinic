import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { DoctorService } from "./application/doctor.service";

export class DoctorController {
  constructor(private readonly service: DoctorService) {}
  list = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { const activeOnly = req.query.activeOnly !== "false"; res.json({ success: true, data: await this.service.list(this.context(req), activeOnly, typeof req.query.employeeId === "string" ? req.query.employeeId : undefined) }); } catch (e) { next(e); } };
  get = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.get(this.context(req), String(req.params.id)) }); } catch (e) { next(e); } };
  create = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(201).json({ success: true, data: await this.service.create(this.context(req), this.body(req.body, ["employeeId", "specialty"])) }); } catch (e) { next(e); } };
  update = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.update(this.context(req), String(req.params.id), this.body(req.body, ["specialty"])) }); } catch (e) { next(e); } };
  deactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.deactivate(this.context(req), String(req.params.id)) }); } catch (e) { next(e); } };
  reactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.reactivate(this.context(req), String(req.params.id)) }); } catch (e) { next(e); } };
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(value: unknown, allowed: string[]) { if (!value || typeof value !== "object" || Array.isArray(value)) throw new AppError("Invalid body", 400, "DOCTOR_INVALID_INPUT"); const body = value as Record<string, unknown>; const bad = Object.keys(body).filter((key) => !allowed.includes(key)); if (bad.length) throw new AppError("Unsupported fields", 400, "DOCTOR_INVALID_INPUT", { fields: bad }); return body; }
}
