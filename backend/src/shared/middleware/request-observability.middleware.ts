import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { logger } from "../Logging/logger";
import { applicationMetrics } from "../observability/metrics";
import { outcomeForStatus, type EventOutcome } from "../observability/outcome";
import { runWithRequestContext } from "../observability/request-context";

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requestObservabilityMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header("x-request-id")?.trim();
  const requestId = incoming && REQUEST_ID.test(incoming) ? incoming.toLowerCase() : randomUUID();
  const startedAt = process.hrtime.bigint();
  res.setHeader("X-Request-ID", requestId);
  res.locals.requestId = requestId;
  applicationMetrics.requestStarted();

  let recorded = false;
  const record = (connectionClosed: boolean) => {
    if (recorded) return;
    recorded = true;
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const statusCode = connectionClosed && !res.writableEnded ? 499 : res.statusCode;
    const outcome = (res.locals.eventOutcome as EventOutcome | undefined) ?? (statusCode === 499 ? "BUSINESS_REJECTION" : outcomeForStatus(statusCode));
    const route = safeRouteTemplate(req);
    try {
      applicationMetrics.requestFinished({ method: req.method, route, statusCode, outcome, durationMs });
      const fields = { event: "http.request.completed", requestId, method: req.method, route, status: statusCode, duration_ms: Number(durationMs.toFixed(3)), outcome };
      if (outcome === "TECHNICAL_FAILURE") logger.error(fields, "HTTP request failed technically");
      else if (outcome === "BUSINESS_REJECTION") logger.info(fields, "HTTP request rejected by business or access rule");
      else logger.info(fields, "HTTP request completed");
    } catch {
      // Telemetry is deliberately best-effort and cannot fail a completed business request.
    }
  };
  res.once("finish", () => record(false));
  res.once("close", () => record(true));

  runWithRequestContext({ requestId }, next);
}

function safeRouteTemplate(req: Request): string {
  const path = req.route?.path;
  if (typeof path !== "string") return "UNMATCHED";
  const base = req.baseUrl || "";
  return `${base}${path}`.replace(/\/{2,}/g, "/") || "/";
}
