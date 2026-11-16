import { Router } from "express";
import type { NextFunction, Response } from "express";
import { requireAuth, type AuthenticatedRequest, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { AppError } from "../../shared/errors/appError";
import { rejectDeferredV1Feature } from "../../shared/features/v1-feature-gate";
import { CompensationService } from "./compensation.service";

export function createCompensationRouter(auth: RequestAuthenticator) {
  const router = Router(); const service = new CompensationService(); router.use(requireAuth(auth));
  router.use(rejectDeferredV1Feature("COMPENSATION"));
  const context = (request: AuthenticatedRequest) => { if (!request.auth) throw new AppError("Authentication required", 401, "AUTH_UNAUTHENTICATED"); return request.auth; };
  router.get("/monthly", async (request: AuthenticatedRequest, response: Response, next: NextFunction) => { try { response.json({ success: true, data: await service.monthly(context(request), request.query.month) }); } catch (error) { next(error); } });
  router.get("/", async (request: AuthenticatedRequest, response: Response, next: NextFunction) => { try { response.json({ success: true, data: await service.list(context(request)) }); } catch (error) { next(error); } });
  router.post("/", async (request: AuthenticatedRequest, response: Response, next: NextFunction) => { try { response.status(201).json({ success: true, data: await service.create(context(request), request.body) }); } catch (error) { next(error); } });
  router.post("/adjustments", async (request: AuthenticatedRequest, response: Response, next: NextFunction) => { try { response.status(201).json({ success: true, data: await service.createAdjustment(context(request), request.body) }); } catch (error) { next(error); } });
  return router;
}
