import { Router } from "express";
import { requireAuth, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { InventoryService } from "./application/inventory.service";
import { InventoryController } from "./inventory.controller";
import { rejectDeferredV1Feature } from "../../shared/features/v1-feature-gate";
export function createInventoryRouter(auth: RequestAuthenticator, service: InventoryService) { const router = Router(); const controller = new InventoryController(service); const deferred = rejectDeferredV1Feature("INVENTORY_OPERATIONS"); router.use(requireAuth(auth)); router.get("/items", controller.list); router.post("/items", deferred, controller.createItem); router.get("/movements", deferred, controller.movements); router.post("/movements", deferred, controller.recordMovement); router.post("/counts", deferred, controller.count); router.get("/supply-options", deferred, controller.supplyOptions); router.get("/supply-requests", deferred, controller.supplies); router.post("/supply-requests", deferred, controller.createSupply); router.post("/supply-requests/:id/issue", deferred, controller.issueSupply); router.post("/supply-requests/:id/return", deferred, controller.returnSupply); return router; }

