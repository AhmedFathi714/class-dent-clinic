import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { configureTrustedProxy, isTrustedReverseProxy } from "./trusted-proxy";

function ipApp(environment: NodeJS.ProcessEnv) {
  const app = express();
  configureTrustedProxy(app, environment);
  app.get("/ip", (req, res) => res.json({ ip: req.ip }));
  return app;
}

describe("trusted reverse proxy", () => {
  it("trusts only the first loopback hop", () => {
    expect(isTrustedReverseProxy("127.0.0.1", 0)).toBe(true);
    expect(isTrustedReverseProxy("::1", 0)).toBe(true);
    expect(isTrustedReverseProxy("::ffff:127.0.0.1", 0)).toBe(true);
    expect(isTrustedReverseProxy("127.0.0.1", 1)).toBe(false);
    expect(isTrustedReverseProxy("203.0.113.10", 0)).toBe(false);
  });

  it("uses the closest forwarded client and ignores an earlier spoofed address", async () => {
    const response = await request(ipApp({ TRUST_PROXY: "true" }))
      .get("/ip")
      .set("X-Forwarded-For", "192.0.2.200, 198.51.100.25")
      .expect(200);
    expect(response.body.ip).toBe("198.51.100.25");
  });

  it("preserves an IPv6 client and ignores forwarded headers when proxy trust is disabled", async () => {
    const ipv6 = await request(ipApp({ TRUST_PROXY: "true" }))
      .get("/ip")
      .set("X-Forwarded-For", "2001:db8::25")
      .expect(200);
    expect(ipv6.body.ip).toBe("2001:db8::25");

    const untrusted = await request(ipApp({ TRUST_PROXY: "false" }))
      .get("/ip")
      .set("X-Forwarded-For", "198.51.100.25")
      .expect(200);
    expect(untrusted.body.ip).not.toBe("198.51.100.25");
  });
});
