import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../errors/appError";
import { logger } from "../Logging/logger";
import { applicationMetrics } from "../observability/metrics";
import { errorMiddleware } from "./error.middleware";
import { requestObservabilityMiddleware } from "./request-observability.middleware";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe("request observability", () => {
  afterEach(() => applicationMetrics.resetForTests());

  const application = () => {
    const app = express();
    app.use(requestObservabilityMiddleware);
    app.use(express.json());
    app.get("/ok", (_req, res) => res.status(200).json({ success: true }));
    app.post("/invalid", (_req, _res, next) => next(new AppError("Invalid phone", 400, "PATIENT_INVALID_PHONE")));
    app.get("/database-failure", (_req, _res, next) => next(Object.assign(new Error("private patient value"), { code: "ECONNREFUSED" })));
    app.use(errorMiddleware);
    return app;
  };

  it("returns one traceable request id for success and expected errors", async () => {
    const supplied = "c15920b2-8bd8-4dea-bb72-dda90608f592";
    const success = await request(application()).get("/ok").set("x-request-id", supplied);
    expect(success.headers["x-request-id"]).toBe(supplied);

    const invalid = await request(application()).post("/invalid").send({ phone: "bad" }).set("x-request-id", supplied);
    expect(invalid.headers["x-request-id"]).toBe(supplied);
    expect(invalid.body.error).toMatchObject({ category: "HUMAN_INPUT_ERROR", requestId: supplied });
  });

  it("rejects malformed correlation input and keeps concurrent requests distinct", async () => {
    const [first, second] = await Promise.all([
      request(application()).get("/ok").set("x-request-id", "bad-forged-value"),
      request(application()).get("/ok"),
    ]);
    expect(first.headers["x-request-id"]).toMatch(UUID);
    expect(second.headers["x-request-id"]).toMatch(UUID);
    expect(first.headers["x-request-id"]).not.toBe(second.headers["x-request-id"]);
  });

  it("classifies an unexpected dependency failure safely without leaking its message", async () => {
    const log = vi.spyOn(logger, "error");
    const response = await request(application()).get("/database-failure");
    expect(response.status).toBe(500);
    expect(response.body.error).toMatchObject({ code: "INTERNAL_SERVER_ERROR", category: "TECHNICAL_FAILURE" });
    expect(JSON.stringify(response.body)).not.toContain("private patient value");
    expect(response.body.error.requestId).toBe(response.headers["x-request-id"]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private patient value");
    log.mockRestore();
  });

  it("does not place request bodies or synthetic PII in technical logs", async () => {
    const log = vi.spyOn(logger, "info");
    const syntheticPii = "Synthetic Patient 01099999999 diagnosis-value token-value";
    await request(application()).post("/invalid").send({ patient: syntheticPii, authorization: "Bearer synthetic" });
    expect(JSON.stringify(log.mock.calls)).not.toContain(syntheticPii);
    expect(JSON.stringify(log.mock.calls)).not.toContain("Bearer synthetic");
    log.mockRestore();
  });

  it("treats malformed JSON as correctable input and keeps its request id", async () => {
    const response = await request(application()).post("/invalid").set("content-type", "application/json").send('{"broken":');
    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({ code: "REQUEST_INVALID_JSON", category: "HUMAN_INPUT_ERROR", requestId: response.headers["x-request-id"] });
  });
});
