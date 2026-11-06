import type { NextFunction, Response } from "express";
import { AppError } from "../../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../../shared/middleware/auth.middleware";
import type { TreatmentBillingService } from "./treatment-billing.service";

export class TreatmentBillingController {
  constructor(private readonly service: TreatmentBillingService) {}
  activate = this.handle((req) => this.service.activate(this.context(req), String(req.params.itemId), this.body(req)), 201);
  get = this.handle((req) => this.service.get(this.context(req), String(req.params.itemId)));
  clinicalServices = this.handle((req) => this.service.clinicalServices(this.context(req), String(req.params.patientId), String(req.query.branchId ?? "")));
  activateClinicalService = this.handle((req) => this.service.activateClinicalService(this.context(req), String(req.params.serviceLineId), this.body(req)), 201);
  private handle(work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) { return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(status).json({ success: true, data: await work(req) }); } catch (error) { next(error); } }; }
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(req: AuthenticatedRequest) { if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new AppError("Invalid request body", 400, "TREATMENT_BILLING_INVALID_INPUT"); return req.body as Record<string, unknown>; }
}
