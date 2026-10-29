import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { SupplierService } from "./application/supplier.service";

export class SupplierController {
  constructor(private readonly service: SupplierService) {}

  list = this.handle((request) => this.service.list(this.context(request)));
  create = this.handle((request) => this.service.create(this.context(request), this.body(request)), 201);
  invoice = this.handle((request) => this.service.invoice(this.context(request), String(request.params.id), this.body(request)), 201);
  payment = this.handle((request) => this.service.payment(this.context(request), String(request.params.id), this.body(request)), 201);
  allocatePayment = this.handle((request) => this.service.allocatePayment(
    this.context(request),
    String(request.params.id),
    String(request.params.paymentId),
    this.body(request),
  ), 201);
  reverseAllocation = this.handle((request) => this.service.reverseAllocation(
    this.context(request),
    String(request.params.id),
    String(request.params.paymentId),
    String(request.params.allocationId),
    this.body(request),
  ), 201);
  correctPayment = this.handle((request) => this.service.correctPayment(
    this.context(request),
    String(request.params.id),
    String(request.params.paymentId),
    this.body(request),
  ), 201);
  refundPayment = this.handle((request) => this.service.refundPayment(
    this.context(request),
    String(request.params.id),
    String(request.params.paymentId),
    this.body(request),
  ), 201);
  verifyPaymentOutcome = this.handle((request) => this.service.verifyPaymentOutcome(
    this.context(request),
    String(request.params.id),
    String(request.params.idempotencyKey),
  ));
  verifyCommandOutcome = this.handle((request) => this.service.verifyCommandOutcome(
    this.context(request),
    String(request.params.id),
    String(request.params.operationType),
    String(request.params.idempotencyKey),
  ));
  ledger = this.handle((request) => this.service.ledger(this.context(request), String(request.params.id)));

  private handle(work: (request: AuthenticatedRequest) => Promise<unknown>, status = 200) {
    return async (request: AuthenticatedRequest, response: Response, next: NextFunction) => {
      try {
        response.status(status).json({ success: true, data: await work(request) });
      } catch (error) {
        next(error);
      }
    };
  }

  private context(request: AuthenticatedRequest) {
    if (!request.auth) throw new AppError("Authentication required", 401, "AUTH_UNAUTHENTICATED");
    return request.auth;
  }

  private body(request: AuthenticatedRequest) {
    if (!request.body || typeof request.body !== "object" || Array.isArray(request.body))
      throw new AppError("Invalid body", 400, "SUPPLIER_INVALID_INPUT");
    return request.body as Record<string, unknown>;
  }
}

