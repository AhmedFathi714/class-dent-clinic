import { Router } from "express";
import type { RequestAuthenticator } from "../../../shared/middleware/auth.middleware";
import { requireAuth } from "../../../shared/middleware/auth.middleware";
import { TreatmentBillingController } from "./treatment-billing.controller";
import { TreatmentBillingService } from "./treatment-billing.service";

export function createTreatmentBillingRouter(auth: RequestAuthenticator) {
  const router = Router();
  const controller = new TreatmentBillingController(new TreatmentBillingService());
  router.use(requireAuth(auth));
  router.get("/items/:itemId", controller.get);
  router.post("/items/:itemId/activate", controller.activate);
  return router;
}
