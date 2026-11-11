import { Router } from "express";
import { requireAuth, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { FinanceService } from "./application/finance.service";
import { FinanceController } from "./finance.controller";

export function createFinanceRouter(auth: RequestAuthenticator, service: FinanceService) {
  const router = Router(); const controller = new FinanceController(service); router.use(requireAuth(auth));
  router.get('/collections', controller.collectionOverview);
  router.post('/treatment-terms/recognize-fixed-date', controller.recognizeFixedDateTerms);
  router.get("/patient-accounts/:patientId", controller.patientAccount);
  router.get("/patient-accounts/:patientId/events", controller.patientAccountEvents);
  router.get("/transactions/search", controller.searchTransactions);
  router.post("/commands/verify", controller.verifyCommandOutcome);
  router.post("/payments", controller.postPayment);
  router.post("/prepayments", controller.receivePrepayment);
  router.post("/prepayment-applications", controller.applyPrepayment);
  router.post("/prepayment-refunds", controller.refundUnusedPrepayment);
  router.post("/payments/:id/reverse", controller.reversePayment);
  router.post("/payments/:id/external-reference-corrections", controller.correctPaymentExternalReference);
  router.post("/adjustments", controller.createAdjustment);
  router.post("/refunds", controller.createRefund);
  router.get("/requests", controller.listFinanceRequests);
  router.post("/requests", controller.createFinanceRequest);
  router.post("/requests/:id/reject", controller.rejectFinanceRequest);
  router.post("/requests/:id/approve", controller.approveFinanceRequest);
  router.post("/requests/:id/external-settlements", controller.recordExternalRefundSettlement);
  router.post("/requests/:id/external-settlements/reconcile", controller.reconcileExternalRefundSettlement);
  router.post("/requests/:id/execute", controller.executeFinanceRequest);
  return router;
}

