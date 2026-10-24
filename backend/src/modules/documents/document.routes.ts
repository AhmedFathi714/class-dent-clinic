import express, { Router } from "express";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { requireAuth } from "../../shared/middleware/auth.middleware";
import { DocumentController } from "./document.controller";
import type { DocumentService } from "./document.service";

export function createDocumentRouter(auth: RequestAuthenticator, service: DocumentService) {
  const router = Router(), controller = new DocumentController(service);
  router.use(requireAuth(auth));
  router.get("/patients/:patientId/attachments", controller.list);
  router.get("/patients/:patientId/agreement-versions", controller.agreementVersions);
  router.post("/patients/:patientId/attachments", express.raw({ type: "application/octet-stream", limit: process.env.PRIVATE_UPLOAD_MAX_BYTES ?? "20mb" }), controller.upload);
  router.get("/attachments/:id/content", controller.download);
  router.post("/attachments/:id/quarantine", controller.quarantine);
  router.post("/patients/:patientId/print-snapshots", controller.printSnapshot);
  return router;
}
