import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/appError";

export function requireInternalMetricsToken(environment: NodeJS.ProcessEnv = process.env) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const configured = environment.INTERNAL_METRICS_TOKEN;
    if (!configured) return next(new AppError("Route not found", 404, "ROUTE_NOT_FOUND"));
    if (configured.length < 32) return next(new AppError("Internal metrics are not safely configured", 503, "INTERNAL_METRICS_MISCONFIGURED"));
    const provided = req.header("x-internal-metrics-token");
    if (!provided || !sameSecret(configured, provided)) return next(new AppError("Internal metrics authentication failed", 401, "INTERNAL_METRICS_UNAUTHENTICATED"));
    next();
  };
}

function sameSecret(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);
  return expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer);
}
