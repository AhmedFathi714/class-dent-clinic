import { Router } from "express";
import {
  requireAuth,
  requirePermission,
  type RequestAuthenticator,
} from "../../../shared/middleware/auth.middleware";
import { FinanceViewerController } from "./finance-viewer.controller";
import type { FinanceViewerService } from "./finance-viewer.service";

export function createFinanceViewerRouter(auth: RequestAuthenticator, service: FinanceViewerService) {
  const router = Router();
  const controller = new FinanceViewerController(service);
  router.use(requireAuth(auth));
  router.use(requirePermission("finance.viewer.read"));
  router.get("/overview", controller.overview);
  router.get("/transactions", controller.transactions);
  return router;
}
