import { Router } from "express";
import { requireAuth, requirePermission, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { DoctorService } from "./application/doctor.service";
import { DoctorController } from "./doctor.controller";
export function createDoctorRouter(auth: RequestAuthenticator, service: DoctorService) { const router = Router(); const c = new DoctorController(service); router.use(requireAuth(auth)); router.get("/", requirePermission("doctors.view"), c.list); router.post("/", requirePermission("doctors.manage"), c.create); router.get("/:id", requirePermission("doctors.view"), c.get); router.patch("/:id", requirePermission("doctors.manage"), c.update); router.post("/:id/deactivate", requirePermission("doctors.manage"), c.deactivate); router.post("/:id/reactivate", requirePermission("doctors.manage"), c.reactivate); return router; }
