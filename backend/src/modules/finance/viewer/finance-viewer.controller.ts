import type { NextFunction, Response } from "express";
import { AppError } from "../../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../../shared/middleware/auth.middleware";
import type { FinanceViewerService } from "./finance-viewer.service";

export class FinanceViewerController {
  constructor(private readonly service: FinanceViewerService) {}

  overview = this.handle((request) => this.service.overview(this.context(request), request.query as Record<string, unknown>));
  transactions = this.handle((request) => this.service.transactions(this.context(request), request.query as Record<string, unknown>));

  private handle(work: (request: AuthenticatedRequest) => Promise<unknown>) {
    return async (request: AuthenticatedRequest, response: Response, next: NextFunction) => {
      try {
        response.json({ success: true, data: await work(request) });
      } catch (error) {
        next(error);
      }
    };
  }

  private context(request: AuthenticatedRequest) {
    if (!request.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
    return request.auth;
  }
}
