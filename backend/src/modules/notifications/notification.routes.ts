import { Router } from "express";
import { requireAuth, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { NotificationService } from "./application/notification.service";
import { NotificationController } from "./notification.controller";

export function createNotificationRouter(auth: RequestAuthenticator, service: NotificationService) { const router = Router(); const controller = new NotificationController(service); router.use(requireAuth(auth)); router.get("/", controller.list); router.post("/announcements", controller.create); router.post("/read-all", controller.markAllRead); router.post("/:id/read", controller.markRead); return router; }
