import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { ServiceCatalogService } from "./application/service-catalog.service";
import type { ServiceStatus } from "./service.types";
export class ServiceController {
  constructor(private readonly service: ServiceCatalogService) {}
  list = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { const raw = req.query.status; if (raw !== undefined && !["ACTIVE", "INACTIVE", "ALL"].includes(String(raw))) throw new AppError("Invalid status", 400, "SERVICE_INVALID_INPUT"); res.json({ success: true, data: await this.service.list(this.context(req), raw === "ALL" ? null : raw as ServiceStatus | undefined) }); } catch (e) { next(e); } };
  get = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.get(this.context(req), String(req.params.id)) }); } catch (e) { next(e); } };
  create = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(201).json({ success: true, data: await this.service.create(this.context(req), this.body(req.body, ["name", "category", "referencePrice", "defaultDurationMinutes"])) }); } catch (e) { next(e); } };
  update = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.update(this.context(req), String(req.params.id), this.body(req.body, ["name", "category", "referencePrice", "defaultDurationMinutes"])) }); } catch (e) { next(e); } };
  deactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.deactivate(this.context(req), String(req.params.id)) }); } catch (e) { next(e); } };
  reactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.reactivate(this.context(req), String(req.params.id)) }); } catch (e) { next(e); } };
  restorationRates = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.restorationRateHistory(this.context(req)) }); } catch (e) { next(e); } };
  createRestorationRate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(201).json({ success: true, data: await this.service.createRestorationRateVersion(this.context(req), String(req.params.materialCode), this.body(req.body, ["expectedCurrentRevision", "unitPrice"])) }); } catch (e) { next(e); } };
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(value: unknown, allowed: string[]) { if (!value || typeof value !== "object" || Array.isArray(value)) throw new AppError("Invalid body", 400, "SERVICE_INVALID_INPUT"); const body = value as Record<string, unknown>; const bad = Object.keys(body).filter((key) => !allowed.includes(key)); if (bad.length) throw new AppError("Unsupported fields", 400, "SERVICE_INVALID_INPUT", { fields: bad }); return body; }
}
