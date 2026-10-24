import { Router } from "express";
import { requireAnyPermission, requireAuth, requirePermission, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { ScheduleService } from "./application/schedule.service";
import { ScheduleController } from "./schedule.controller";

export function createScheduleRouter(auth: RequestAuthenticator, service: ScheduleService) {
  const router = Router({ mergeParams: true });
  const controller = new ScheduleController(service);
  router.use(requireAuth(auth));
  router.get("/", requireAnyPermission(["doctor_schedules.view", "doctor_schedules.view_own"]), controller.get);
  router.post("/versions", requirePermission("doctor_schedules.manage"), controller.createVersion);
  router.post("/versions/:versionId/cancel", requirePermission("doctor_schedules.manage"), controller.cancelVersion);
  router.post("/exceptions", requirePermission("doctor_schedule_exceptions.manage"), controller.createException);
  router.patch("/exceptions/:exceptionId", requirePermission("doctor_schedule_exceptions.manage"), controller.updateException);
  router.post("/exceptions/:exceptionId/cancel", requirePermission("doctor_schedule_exceptions.manage"), controller.cancelException);
  return router;
}
