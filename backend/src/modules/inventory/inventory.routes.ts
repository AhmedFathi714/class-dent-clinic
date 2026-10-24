import { Router } from "express";
import { requireAuth, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { InventoryService } from "./application/inventory.service";
import { InventoryController } from "./inventory.controller";
export function createInventoryRouter(auth: RequestAuthenticator, service: InventoryService) { const router = Router(); const controller = new InventoryController(service); router.use(requireAuth(auth)); router.get("/items", controller.list); router.post("/items", controller.createItem); router.get("/movements", controller.movements); router.post("/movements", controller.recordMovement); router.post("/counts", controller.count); router.get("/supply-options",controller.supplyOptions); router.get("/supply-requests",controller.supplies); router.post("/supply-requests",controller.createSupply); router.post("/supply-requests/:id/issue",controller.issueSupply); router.post("/supply-requests/:id/return",controller.returnSupply); return router; }

