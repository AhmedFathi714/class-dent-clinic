import { Router } from "express";
import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import { requireAuth, type AuthenticatedRequest, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { BookingWindowService } from "./booking-window.service";
import { SettingsService } from "./settings.service";

export function createSettingsRouter(authenticator: RequestAuthenticator) {
  const router = Router();
  const settings = new SettingsService();
  const bookingWindow = new BookingWindowService();
  const context = (request: AuthenticatedRequest) => {
    if (!request.auth) throw new AppError("Authentication required", 401, "AUTH_UNAUTHENTICATED");
    return request.auth;
  };
  const handler = (fn: (request: AuthenticatedRequest) => Promise<unknown>, status = 200) =>
    async (request: AuthenticatedRequest, response: Response, next: NextFunction) => {
      try {
        response.status(status).json({ success: true, data: await fn(request) });
      } catch (error) {
        next(error);
      }
    };

  router.use(requireAuth(authenticator));
  router.get("/", handler((request) => settings.overview(context(request))));
  router.patch("/clinic", handler((request) => settings.updateClinic(context(request), request.body)));
  router.get("/booking-window", handler((request) => bookingWindow.get(context(request))));
  router.post("/booking-window", handler((request) => bookingWindow.createVersion(context(request), request.body), 201));
  router.post("/expense-categories", handler((request) => settings.createCategory(context(request), request.body), 201));
  router.patch("/expense-categories/:id", handler((request) => settings.updateCategory(context(request), String(request.params.id), request.body)));
  router.post("/expense-categories/:id/status", handler((request) => settings.categoryStatus(context(request), String(request.params.id), Boolean(request.body?.active))));
  router.put("/roles/:id/permissions", handler((request) => settings.setRolePermissions(context(request), String(request.params.id), request.body)));
  router.put("/call-center-assignments", handler((request) => settings.setCallCenterAssignment(context(request), request.body)));
  return router;
}
