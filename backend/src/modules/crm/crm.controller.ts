import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { CrmService } from "./application/crm.service";

export class CrmController {
  constructor(private readonly service: CrmService) {}

  list = this.handle((req) => this.service.list(this.context(req), req.query));
  get = this.handle((req) => this.service.get(this.context(req), String(req.params.id)));
  assignees = this.handle((req) => this.service.assignees(this.context(req)));
  recognize = this.handle((req) => this.service.recognize(this.context(req), req.query));
  create = this.handle((req) => this.service.create(this.context(req), this.body(req.body, [
    "branchId", "fullName", "phone", "secondaryPhone", "email", "acquisitionSource", "acquisitionNote", "assignedEmployeeId", "identityConfirmed", "idempotencyKey",
  ])), 201);
  update = this.handle((req) => this.service.update(this.context(req), String(req.params.id), this.body(req.body, [
    "fullName", "phone", "secondaryPhone", "email", "acquisitionSource", "acquisitionNote", "assignedEmployeeId", "expectedVersion",
  ])));
  communicate = this.handle((req) => this.service.communicate(this.context(req), String(req.params.id), this.body(req.body, [
    "channel", "direction", "outcome", "reason", "note", "nextFollowUpAt", "appointmentId", "idempotencyKey", "expectedVersion",
  ])), 201);
  close = this.handle((req) => this.service.close(this.context(req), String(req.params.id), this.body(req.body, ["reason", "expectedVersion"])));
  reopen = this.handle((req) => this.service.reopen(this.context(req), String(req.params.id), this.body(req.body, ["expectedVersion"])));
  convert = this.handle((req) => this.service.convert(this.context(req), String(req.params.id), this.body(req.body, [
    "mode", "patientId", "allowPossibleDuplicate", "expectedVersion",
  ])));
  bookLead = this.handle((req) => this.service.bookLead(this.context(req), String(req.params.id), this.body(req.body, [
    "mode", "patientId", "allowPossibleDuplicate", "expectedVersion", "channel", "note", "idempotencyKey",
    "branchId", "doctorId", "startsLocal", "source", "purpose", "serviceId", "durationMinutes",
    "followUpTaskId", "waitlistRequestId", "patientAgreed", "slotExceptionId",
  ])), 201);
  restoreContactConsent = this.handle((req) => this.service.restoreContactConsent(this.context(req), String(req.params.id), this.body(req.body, [
    "channel", "reason", "consentProviderName", "providerRelationship", "contactPurpose", "verificationMethod", "idempotencyKey", "expectedVersion",
  ])));

  private handle(work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) {
    return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try { res.status(status).json({ success: true, data: await work(req) }); } catch (error) { next(error); }
    };
  }

  private context(req: AuthenticatedRequest) {
    if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
    return req.auth;
  }

  private body(value: unknown, allowed: string[]): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new AppError("Request body is invalid", 400, "LEAD_INVALID_INPUT");
    const input = value as Record<string, unknown>;
    const unexpected = Object.keys(input).filter((field) => !allowed.includes(field));
    if (unexpected.length > 0) throw new AppError("Request contains unsupported Lead fields", 400, "LEAD_INVALID_INPUT", { fields: unexpected });
    return input;
  }
}
