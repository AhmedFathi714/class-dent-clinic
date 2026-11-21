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
    const response = await request(testApp({ NODE_ENV: "production", CLASS_DENT_ENVIRONMENT: "production" })).get("/protected");
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("CLINIC_ACCESS_NOT_CONFIGURED");
  });

  it("allows an explicitly approved clinic gateway address", async () => {
    const app = testApp({ NODE_ENV: "production", CLASS_DENT_ENVIRONMENT: "production", CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10" }, true);
    const response = await request(app).get("/protected").set("X-Forwarded-For", "203.0.113.10");
    expect(response.status).toBe(200);
  });

  it("denies valid-looking credentials after network trust is lost", async () => {
    const app = testApp({ NODE_ENV: "production", CLASS_DENT_ENVIRONMENT: "production", CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10" }, true);
    const response = await request(app).get("/protected").set("Authorization", "Bearer stolen-but-valid-looking-token").set("X-Forwarded-For", "198.51.100.9");
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("CLINIC_ACCESS_DENIED");
  });

  it("does not trust a forged forwarded address unless Express trust proxy is explicitly enabled", async () => {
    const app = testApp({ NODE_ENV: "production", CLASS_DENT_ENVIRONMENT: "production", CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10" });
    const response = await request(app).get("/protected").set("X-Forwarded-For", "203.0.113.10");
    expect(response.status).toBe(403);
  });

  it("keeps isolated tests usable only through an explicit test bypass", async () => {
    const response = await request(testApp({ NODE_ENV: "test", CLINIC_ACCESS_ENFORCEMENT: "true", CLINIC_ACCESS_TEST_BYPASS: "true" })).get("/protected");
    expect(response.status).toBe(200);
  });

  it("allows any client network only when PUBLIC_AUTHENTICATED is explicit", async () => {
    const app = testApp({
      NODE_ENV: "production",
      CLASS_DENT_ENVIRONMENT: "production",
      CLINIC_NETWORK_ACCESS_MODE: "PUBLIC_AUTHENTICATED",
    }, true);
    await request(app).get("/protected").set("X-Forwarded-For", "198.51.100.77").expect(200);
    await request(app).get("/protected").set("X-Forwarded-For", "2001:db8::77").expect(200);
  });

  it("uses the explicit Class Dent environment rather than NODE_ENV to enforce restricted access", async () => {
    const app = testApp({
      NODE_ENV: "development",
      CLASS_DENT_ENVIRONMENT: "production",
      CLINIC_NETWORK_ACCESS_MODE: "RESTRICTED",
      CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10",
    }, true);
    const response = await request(app).get("/protected").set("X-Forwarded-For", "198.51.100.9");
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("CLINIC_ACCESS_DENIED");
  });

  it("fails configuration before serving when the mode is invalid", () => {
    expect(() => testApp({
      CLASS_DENT_ENVIRONMENT: "production",
      CLINIC_NETWORK_ACCESS_MODE: "PUBLIC",
      CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10",
    })).toThrow(/CLINIC_NETWORK_ACCESS_MODE/);
  });

  it("matches equivalent IPv6 spellings and IPv4-mapped addresses in restricted mode", async () => {
    const ipv6 = testApp({
      NODE_ENV: "production",
      CLASS_DENT_ENVIRONMENT: "production",
      CLINIC_NETWORK_ACCESS_MODE: "RESTRICTED",
      CLINIC_ACCESS_ALLOWED_IPS: "2001:0db8:0:0:0:0:0:10",
    }, true);
    await request(ipv6).get("/protected").set("X-Forwarded-For", "2001:db8::10").expect(200);

    const mapped = testApp({
      NODE_ENV: "production",
      CLASS_DENT_ENVIRONMENT: "production",
      CLINIC_NETWORK_ACCESS_MODE: "RESTRICTED",
      CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10",
    }, true);
    await request(mapped).get("/protected").set("X-Forwarded-For", "::ffff:203.0.113.10").expect(200);
  });
});
