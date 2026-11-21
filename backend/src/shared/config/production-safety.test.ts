import { describe, expect, it } from "vitest";
import { assertProductionSafety, resolveServerHost } from "./production-safety";

const productionEnvironment = () => ({
  NODE_ENV: "production",
  CLASS_DENT_ENVIRONMENT: "production",
  HOST: "127.0.0.1",
  TRUST_PROXY: "true",
  AUTH_APP_URL: "https://clinic.example.invalid",
  AUTH_EMAIL_DELIVERY_MODE: "MANUAL_ONLY",
  CLINIC_NETWORK_ACCESS_MODE: "RESTRICTED",
  CLINIC_ACCESS_ALLOWED_IPS: "203.0.113.10",
  PRIVATE_STORAGE_ROOT: "/srv/class-dent/private",
  APP_VERSION: "synthetic-release-sha",
});

describe("production startup safety", () => {
  it("rejects destructive test flags and the unimplemented live gateway", () => {
    expect(() => assertProductionSafety({ ...productionEnvironment(), ALLOW_TEST_DB_RESET: "true" })).toThrow(/unsafe test flags/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), ALLOW_UNSCANNED_DOCUMENT_UPLOADS: "true" })).toThrow(/unsafe test flags/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), PAYMENT_GATEWAY_ENABLED: "true" })).toThrow(/provider adapter/);
  });

  it("requires explicit persistent private storage in production", () => {
    expect(() => assertProductionSafety({ ...productionEnvironment(), PRIVATE_STORAGE_ROOT: "" })).toThrow(/PRIVATE_STORAGE_ROOT/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), PRIVATE_STORAGE_ROOT: "relative/private" })).toThrow(/absolute/);
    expect(() => assertProductionSafety(productionEnvironment())).not.toThrow();
  });

  it("requires loopback binding, one trusted proxy, HTTPS and a valid clinic allowlist", () => {
    expect(() => assertProductionSafety({ ...productionEnvironment(), HOST: "0.0.0.0" })).toThrow(/loopback/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), TRUST_PROXY: "false" })).toThrow(/TRUST_PROXY/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), AUTH_APP_URL: "http://clinic.example.invalid" })).toThrow(/HTTPS/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), CLINIC_ACCESS_ALLOWED_IPS: "" })).toThrow(/CLINIC_ACCESS_ALLOWED_IPS/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), CLINIC_ACCESS_ALLOWED_IPS: "not-an-ip" })).toThrow(/valid IP/);
    expect(resolveServerHost(productionEnvironment())).toBe("127.0.0.1");
  });

  it("keeps a missing network mode restricted but permits an explicit public-authenticated mode without an allowlist", () => {
    const { CLINIC_NETWORK_ACCESS_MODE: _mode, ...legacyRestricted } = productionEnvironment();
    expect(() => assertProductionSafety(legacyRestricted)).not.toThrow();
    expect(() => assertProductionSafety({ ...legacyRestricted, CLINIC_ACCESS_ALLOWED_IPS: "" })).toThrow(/CLINIC_ACCESS_ALLOWED_IPS/);
    expect(() => assertProductionSafety({
      ...productionEnvironment(),
      CLINIC_NETWORK_ACCESS_MODE: "PUBLIC_AUTHENTICATED",
      CLINIC_ACCESS_ALLOWED_IPS: "",
    })).not.toThrow();
  });

  it("rejects invalid network modes and invalid retained rollback allowlists", () => {
    expect(() => assertProductionSafety({ ...productionEnvironment(), CLINIC_NETWORK_ACCESS_MODE: "PUBLIC" })).toThrow(/CLINIC_NETWORK_ACCESS_MODE/);
    expect(() => assertProductionSafety({
      ...productionEnvironment(),
      CLINIC_NETWORK_ACCESS_MODE: "PUBLIC_AUTHENTICATED",
      CLINIC_ACCESS_ALLOWED_IPS: "not-an-ip",
    })).toThrow(/valid IP/);
  });

  it("requires explicit production identity and email mode", () => {
    expect(() => assertProductionSafety({ ...productionEnvironment(), CLASS_DENT_ENVIRONMENT: "development" })).toThrow(/CLASS_DENT_ENVIRONMENT/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), AUTH_EMAIL_DELIVERY_MODE: "" })).toThrow(/AUTH_EMAIL_DELIVERY_MODE/);
    expect(() => assertProductionSafety({ ...productionEnvironment(), APP_VERSION: "" })).toThrow(/APP_VERSION/);
  });
});
