import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../errors/appError";
import { requireInternalMetricsToken } from "./internal-metrics.middleware";

describe("internal metrics protection", () => {
  const run = (environment: NodeJS.ProcessEnv, token?: string) => {
    const next = vi.fn();
    const req = { header: vi.fn(() => token) } as unknown as Request;
    requireInternalMetricsToken(environment)(req, {} as Response, next as NextFunction);
    return next.mock.calls[0]?.[0] as AppError | undefined;
  };

  it("hides the endpoint when no internal token is configured", () => {
    expect(run({})).toMatchObject({ statusCode: 404, code: "ROUTE_NOT_FOUND" });
  });

  it("rejects a wrong token and accepts an exact token", () => {
    const secret = "synthetic-metrics-secret-32-characters";
    expect(run({ INTERNAL_METRICS_TOKEN: secret }, "wrong")).toMatchObject({ statusCode: 401 });
    expect(run({ INTERNAL_METRICS_TOKEN: secret }, secret)).toBeUndefined();
  });

  it("fails safely when the configured credential is weak", () => {
    expect(run({ INTERNAL_METRICS_TOKEN: "short" }, "short")).toMatchObject({ statusCode: 503, code: "INTERNAL_METRICS_MISCONFIGURED" });
  });
});
