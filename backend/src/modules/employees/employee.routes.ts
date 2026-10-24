import { Router } from "express";
import { requireAuth, requirePermission, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { EmployeeService } from "./application/employee.service";
import { EmployeeController } from "./employee.controller";

export function createEmployeeRouter(authenticator: RequestAuthenticator, service: EmployeeService): Router {
  const router = Router();
  const controller = new EmployeeController(service);
  router.use(requireAuth(authenticator));
  router.get("/", requirePermission("employees.view"), controller.search);
  router.post("/", requirePermission("employees.create"), controller.create);
  router.get("/:id", requirePermission("employees.view"), controller.get);
  router.patch("/:id", requirePermission("employees.update"), controller.update);
  router.post("/:id/deactivate", requirePermission("employees.deactivate"), controller.deactivate);
  router.post("/:id/reactivate", requirePermission("employees.reactivate"), controller.reactivate);
  return router;
}
