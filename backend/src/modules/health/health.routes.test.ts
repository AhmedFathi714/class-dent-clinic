import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../app";
import { db } from "../../shared/database/knex";

describe("health and internal diagnostics", () => {
  const previousToken = process.env.INTERNAL_METRICS_TOKEN;
  const token = "synthetic-internal-metrics-token-32-chars";

  beforeAll(() => { process.env.INTERNAL_METRICS_TOKEN = token; });
  afterAll(async () => {
    if (previousToken === undefined) delete process.env.INTERNAL_METRICS_TOKEN;
    else process.env.INTERNAL_METRICS_TOKEN = previousToken;
    await db.destroy();
  });

  it("exposes liveness with release identity and correlation", async () => {
    const response = await request(app).get("/api/health");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: "ok" });
    expect(response.body.version).toEqual(expect.any(String));
    expect(response.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("protects the bounded Prometheus-compatible metrics projection", async () => {
    expect((await request(app).get("/api/internal/metrics")).status).toBe(401);
    const response = await request(app).get("/api/internal/metrics").set("x-internal-metrics-token", token);
    expect(response.status).toBe(200);
    expect(response.text).toContain("class_dent_http_requests_total");
    expect(response.text).not.toContain(token);
  });
});
