import { describe, expect, it } from "vitest";
import { assertProductionSafety } from "./production-safety";

describe("production startup safety", () => {
  it("rejects destructive test flags and the unimplemented live gateway", () => {
    expect(() => assertProductionSafety({ NODE_ENV: "production", PRIVATE_STORAGE_ROOT: "/srv/class-dent/private", ALLOW_TEST_DB_RESET: "true" })).toThrow(/unsafe test flags/);
    expect(() => assertProductionSafety({ NODE_ENV: "production", PRIVATE_STORAGE_ROOT: "/srv/class-dent/private", ALLOW_UNSCANNED_DOCUMENT_UPLOADS: "true" })).toThrow(/unsafe test flags/);
    expect(() => assertProductionSafety({ NODE_ENV: "production", PRIVATE_STORAGE_ROOT: "/srv/class-dent/private", PAYMENT_GATEWAY_ENABLED: "true" })).toThrow(/provider adapter/);
  });

  it("requires explicit persistent private storage in production", () => {
    expect(() => assertProductionSafety({ NODE_ENV: "production" })).toThrow(/PRIVATE_STORAGE_ROOT/);
    expect(() => assertProductionSafety({ NODE_ENV: "production", PRIVATE_STORAGE_ROOT: "/srv/class-dent/private" })).not.toThrow();
  });
});
