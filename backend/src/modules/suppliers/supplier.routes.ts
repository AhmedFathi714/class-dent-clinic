import { Router } from "express";
import type { NextFunction, Response } from "express";
import { requireAuth, type AuthenticatedRequest, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { AppError } from "../../shared/errors/appError";
import type { SupplierService } from "./application/supplier.service";
import { SupplierController } from "./supplier.controller";
import { GoodsReceiptService } from "./goods-receipt.service";

export function createSupplierRouter(authenticator: RequestAuthenticator, service: SupplierService) {
  const router = Router();
  const controller = new SupplierController(service);
  const goods = new GoodsReceiptService();
  router.use(requireAuth(authenticator));
  router.get("/", controller.list);
  router.post("/", controller.create);
  router.get("/:id/ledger", controller.ledger);
  router.post("/:id/invoices", controller.invoice);
  router.post("/:id/payments", controller.payment);
  router.get("/:id/payment-commands/:idempotencyKey", controller.verifyPaymentOutcome);
  router.get("/:id/commands/:operationType/:idempotencyKey", controller.verifyCommandOutcome);
  router.post("/:id/payments/:paymentId/allocations", controller.allocatePayment);
  router.post("/:id/payments/:paymentId/allocations/:allocationId/reverse", controller.reverseAllocation);
  router.post("/:id/payments/:paymentId/corrections", controller.correctPayment);
  router.post("/:id/payments/:paymentId/refunds", controller.refundPayment);
  router.get("/:id/goods-receipts", async (request: AuthenticatedRequest, response: Response, next: NextFunction) => {
    try {
      if (!request.auth) throw new AppError("Authentication required", 401, "AUTH_UNAUTHENTICATED");
      response.json({ success: true, data: await goods.list(request.auth, String(request.params.id)) });
    } catch (error) {
      next(error);
    }
  });
  router.post("/:id/goods-receipts", async (request: AuthenticatedRequest, response: Response, next: NextFunction) => {
    try {
      if (!request.auth) throw new AppError("Authentication required", 401, "AUTH_UNAUTHENTICATED");
      response.status(201).json({ success: true, data: await goods.create(request.auth, String(request.params.id), request.body) });
    } catch (error) {
      next(error);
    }
  });
  return router;
}

