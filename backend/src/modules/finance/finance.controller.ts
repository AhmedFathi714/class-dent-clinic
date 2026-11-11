import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { FinanceService } from "./application/finance.service";

export class FinanceController {
  constructor(private readonly service: FinanceService) {}
  patientAccount = this.handle((req) => this.service.patientAccount(this.context(req), String(req.params.patientId)));
  collectionOverview = this.handle((req) => this.service.collectionOverview(this.context(req)));
  recognizeFixedDateTerms = this.handle((req) => this.service.recognizeFixedDateTerms(this.context(req), this.body(req)));
  patientAccountEvents = this.handle((req) => this.service.patientAccountEvents(this.context(req), String(req.params.patientId), req.query as Record<string, unknown>));
  searchTransactions = this.handle((req) => this.service.searchTransactions(this.context(req), req.query as Record<string,unknown>));
  verifyCommandOutcome = this.handle((req) => this.service.verifyCommandOutcome(this.context(req), this.body(req)));
  postPayment = this.handle((req) => this.service.postPayment(this.context(req), this.body(req)), 201);
  receivePrepayment = this.handle((req) => this.service.receivePrepayment(this.context(req), this.body(req)), 201);
  applyPrepayment = this.handle((req) => this.service.applyPrepayment(this.context(req), this.body(req)), 201);
  refundUnusedPrepayment = this.handle((req) => this.service.refundUnusedPrepayment(this.context(req), this.body(req)), 201);
  reversePayment = this.handle((req) => this.service.reversePayment(this.context(req), String(req.params.id), this.body(req)), 201);
  correctPaymentExternalReference = this.handle((req) => this.service.correctPaymentExternalReference(this.context(req), String(req.params.id), this.body(req)), 201);
  createAdjustment = this.handle((req) => this.service.createAdjustment(this.context(req), this.body(req)), 201);
  createRefund = this.handle((req) => this.service.createRefund(this.context(req), this.body(req)), 201);
  listFinanceRequests = this.handle((req) => this.service.listFinanceRequests(this.context(req), req.query as Record<string, unknown>));
  createFinanceRequest = this.handle((req) => this.service.createFinanceRequest(this.context(req), this.body(req)), 201);
  rejectFinanceRequest = this.handle((req) => this.service.rejectFinanceRequest(this.context(req), String(req.params.id), this.body(req)));
  approveFinanceRequest = this.handle((req) => this.service.approveFinanceRequest(this.context(req), String(req.params.id), this.body(req)));
  recordExternalRefundSettlement = this.handle((req) => this.service.recordExternalRefundSettlement(this.context(req), String(req.params.id), this.body(req)), 201);
  reconcileExternalRefundSettlement = this.handle((req) => this.service.reconcileExternalRefundSettlement(this.context(req), String(req.params.id), this.body(req)), 201);
  executeFinanceRequest = this.handle((req) => this.service.executeFinanceRequest(this.context(req), String(req.params.id), this.body(req)));
  private handle(work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) { return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(status).json({ success: true, data: await work(req) }); } catch (error) { next(error); } }; }
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(req: AuthenticatedRequest) { if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new AppError("Invalid request body", 400, "FINANCE_INVALID_INPUT"); return req.body as Record<string, unknown>; }
}

