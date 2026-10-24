import { describe, expect, it } from "vitest";
import { resolveRuntimeEnvironment } from "./runtime-environment";

describe("runtime environment selection", () => {
  it("requires an explicit non-test environment", () => {
    expect(() => resolveRuntimeEnvironment({ DB_NAME: "class_dent" })).toThrow(/CLASS_DENT_ENVIRONMENT/);
  });

  it("keeps Development and Human UAT identities separate", () => {
    expect(resolveRuntimeEnvironment({ CLASS_DENT_ENVIRONMENT: "development", DB_NAME: "Class-Dent-clinic" })).toBe("development");
    expect(resolveRuntimeEnvironment({ CLASS_DENT_ENVIRONMENT: "human-uat", DB_NAME: "class_dent_v1_human_uat" })).toBe("human-uat");
    expect(() => resolveRuntimeEnvironment({ CLASS_DENT_ENVIRONMENT: "human-uat", DB_NAME: "Class-Dent-clinic" })).toThrow(/approved Human UAT/);
    expect(() => resolveRuntimeEnvironment({ CLASS_DENT_ENVIRONMENT: "development", DB_NAME: "class_dent_v1_human_uat" })).toThrow(/must not target/);
  });

  it("requires a disposable database identity for test runtime", () => {
    expect(resolveRuntimeEnvironment({ NODE_ENV: "test", DB_NAME: "class_dent_suite_test" })).toBe("test");
    expect(() => resolveRuntimeEnvironment({ NODE_ENV: "test", DB_NAME: "Class-Dent-clinic" })).toThrow(/ending in _test/);
  });

  it("does not allow production labels to disagree", () => {
    expect(resolveRuntimeEnvironment({ NODE_ENV: "production", CLASS_DENT_ENVIRONMENT: "production" })).toBe("production");
    expect(() => resolveRuntimeEnvironment({ NODE_ENV: "production", CLASS_DENT_ENVIRONMENT: "development" })).toThrow(/requires CLASS_DENT_ENVIRONMENT/);
    expect(() => resolveRuntimeEnvironment({ NODE_ENV: "development", CLASS_DENT_ENVIRONMENT: "production" })).toThrow(/requires NODE_ENV/);
  });
});
