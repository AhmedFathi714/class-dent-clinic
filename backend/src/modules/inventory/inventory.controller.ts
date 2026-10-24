import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { InventoryService } from "./application/inventory.service";
export class InventoryController {
  constructor(private readonly service: InventoryService) {}
  list = this.handle((req) => this.service.list(this.context(req)));
  supplies = this.handle((req) => this.service.supplies(this.context(req)));
  supplyOptions = this.handle((req) => this.service.supplyOptions(this.context(req)));
  createSupply = this.handle((req) => this.service.createSupply(this.context(req),this.body(req)),201);
  issueSupply = this.handle((req) => this.service.fulfillSupply(this.context(req),String(req.params.id),this.body(req)));
  returnSupply = this.handle((req) => this.service.fulfillSupply(this.context(req),String(req.params.id),this.body(req),true));
  movements = this.handle((req) => this.service.movements(this.context(req), req.query as Record<string, unknown>));
  createItem = this.handle((req) => this.service.createItem(this.context(req), this.body(req)), 201);
  recordMovement = this.handle((req) => this.service.recordMovement(this.context(req), this.body(req)), 201);
  count = this.handle((req) => this.service.count(this.context(req), this.body(req)), 201);
  private handle(work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) { return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(status).json({ success: true, data: await work(req) }); } catch (error) { next(error); } }; }
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(req: AuthenticatedRequest) { if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new AppError("Invalid request body", 400, "INVENTORY_INVALID_INPUT"); return req.body as Record<string, unknown>; }
}

