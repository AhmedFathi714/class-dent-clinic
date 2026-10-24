import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { errorMiddleware } from "./error.middleware";
import { createClinicAccessMiddleware } from "./clinic-access.middleware";

function testApp(environment: NodeJS.ProcessEnv, trustProxy = false) {
  const app = express();
  if (trustProxy) app.set("trust proxy", 1);
  app.use(createClinicAccessMiddleware(environment));
  app.get("/protected", (_req, res) => res.json({ ok: true }));
  app.use(errorMiddleware);
  return app;
}

describe("clinic-only access gate", () => {
  it("fails closed in production when the trusted access path is not configured", async () => {
    const response = await request(testApp({ NODE_ENV: "production" })).get("/protected");
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("CLINIC_ACCESS_NOT_CONFIGURED");
  });

  it("allows an explicitly approved clinic gateway address", async () => {
    const app = testApp({ NODE_ENV: "production", CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10" }, true);
    const response = await request(app).get("/protected").set("X-Forwarded-For", "203.0.113.10");
    expect(response.status).toBe(200);
  });

  it("denies valid-looking credentials after network trust is lost", async () => {
    const app = testApp({ NODE_ENV: "production", CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10" }, true);
    const response = await request(app).get("/protected").set("Authorization", "Bearer stolen-but-valid-looking-token").set("X-Forwarded-For", "198.51.100.9");
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("CLINIC_ACCESS_DENIED");
  });

  it("does not trust a forged forwarded address unless Express trust proxy is explicitly enabled", async () => {
    const app = testApp({ NODE_ENV: "production", CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10" });
    const response = await request(app).get("/protected").set("X-Forwarded-For", "203.0.113.10");
    expect(response.status).toBe(403);
  });

  it("keeps isolated tests usable only through an explicit test bypass", async () => {
    const response = await request(testApp({ NODE_ENV: "test", CLINIC_ACCESS_ENFORCEMENT: "true", CLINIC_ACCESS_TEST_BYPASS: "true" })).get("/protected");
    expect(response.status).toBe(200);
  });
});
