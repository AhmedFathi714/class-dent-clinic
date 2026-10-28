import { Router } from "express";
import { requireAuth, requirePermission, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { CrmService } from "./application/crm.service";
import { CrmController } from "./crm.controller";

export function createCrmRouter(authenticator: RequestAuthenticator, service: CrmService): Router {
  const router = Router();
  const controller = new CrmController(service);
  router.use(requireAuth(authenticator));
  router.get("/leads", requirePermission("leads.view"), controller.list);
  router.get("/lead-assignees", requirePermission("leads.view"), controller.assignees);
  router.get("/recognition", requirePermission("leads.view"), controller.recognize);
  router.post("/leads", requirePermission("leads.create"), controller.create);
  router.get("/leads/:id", requirePermission("leads.view"), controller.get);
  router.patch("/leads/:id", requirePermission("leads.update"), controller.update);
  router.post("/leads/:id/communications", requirePermission("leads.communicate"), controller.communicate);
  router.post("/leads/:id/close", requirePermission("leads.close"), controller.close);
  router.post("/leads/:id/reopen", requirePermission("leads.reopen"), controller.reopen);
  router.post("/leads/:id/convert", requirePermission("leads.convert"), controller.convert);
  router.post("/leads/:id/book", requirePermission("appointments.create"), controller.bookLead);
  router.post("/leads/:id/contact-consent/restore", requirePermission("leads.update"), controller.restoreContactConsent);
  return router;
}
