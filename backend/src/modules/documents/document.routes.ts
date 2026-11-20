import express, { Router } from "express";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { requireAnyPermission, requireAuth, requirePermission } from "../../shared/middleware/auth.middleware";
import { DocumentController } from "./document.controller";
import type { DocumentService } from "./document.service";

export function createDocumentRouter(auth: RequestAuthenticator, service: DocumentService) {
  const router = Router(), controller = new DocumentController(service);
  router.use(requireAuth(auth));
  router.get("/capabilities", controller.capabilities);
  router.get(
    "/patients/:patientId/attachments",
    requirePermission("patient_documents.list"),
    requireAnyPermission([
      "patient_documents.download_administrative",
      "patient_documents.download_clinical",
    ]),
    controller.list,
  );
  router.get(
    "/patients/:patientId/agreement-versions",
    requirePermission("patient_documents.print_financial"),
    controller.agreementVersions,
  );
  router.get(
    "/patients/:patientId/link-options",
    requireAnyPermission([
      "patient_documents.upload_administrative",
      "patient_documents.upload_clinical",
    ]),
    controller.linkOptions,
  );
  router.get(
    "/patients/:patientId/upload-policy",
    requireAnyPermission([
      "patient_documents.upload_administrative",
      "patient_documents.upload_clinical",
    ]),
    controller.uploadPolicy,
  );
  router.post(
    "/patients/:patientId/attachments",
    requireAnyPermission([
      "patient_documents.upload_administrative",
      "patient_documents.upload_clinical",
    ]),
    express.raw({ type: "application/octet-stream", limit: process.env.PRIVATE_UPLOAD_MAX_BYTES ?? "20mb" }),
    controller.upload,
  );
  router.get(
    "/attachments/:id/content",
    requireAnyPermission([
      "patient_documents.download_administrative",
      "patient_documents.download_clinical",
    ]),
    controller.download,
  );
  router.post(
    "/attachments/:id/quarantine",
    requirePermission("patient_documents.quarantine"),
    requireAnyPermission([
      "patient_documents.download_administrative",
      "patient_documents.download_clinical",
    ]),
    controller.quarantine,
  );
  router.post("/patients/:patientId/print-snapshots", controller.printSnapshot);
  return router;
}
