import { Router } from "express";
import { requireAuth, requirePermission, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { PatientController } from "./patient.controller";
import type { PatientService } from "./application/patient.service";

export function createPatientRouter(authenticator: RequestAuthenticator, service: PatientService): Router {
  const router = Router();
  const controller = new PatientController(service);
  const authenticated = requireAuth(authenticator);

  router.use(authenticated);
  router.get("/", requirePermission("patients.search"), controller.search);
  router.post("/", requirePermission("patients.create"), controller.create);
  router.get("/:id/history", requirePermission("patients.view"), controller.history);
  router.get("/:id/medical-safety", requirePermission("patients.view_clinical"), controller.medicalSafety);
  router.put("/:id/medical-safety", requirePermission("clinical.visit.edit"), controller.saveMedicalSafety);
  router.get("/:id/health-intakes", requirePermission("patients.view_clinical"), controller.healthIntakes);
  router.post("/:id/health-intakes", requirePermission("patients.update"), controller.createHealthIntake);
  router.post("/:id/health-intakes/:intakeId/confirm", requirePermission("clinical.visit.edit"), controller.confirmHealthIntake);
  router.get("/:id/dental-chart", requirePermission("patients.view_clinical"), controller.dentalChart);
  router.post("/:id/dental-chart/events", requirePermission("clinical.visit.edit"), controller.addDentalChartEvent);
  router.get("/:id", requirePermission("patients.view"), controller.get);
  router.patch("/:id", requirePermission("patients.update"), controller.update);
  router.post("/:id/deactivate", requirePermission("patients.deactivate"), controller.deactivate);
  router.post("/:id/reactivate", requirePermission("patients.reactivate"), controller.reactivate);

  return router;
}
