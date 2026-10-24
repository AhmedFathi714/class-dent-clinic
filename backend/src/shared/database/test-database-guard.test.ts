import { describe, expect, it } from "vitest";

const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as {
  assertSafeTestDatabase: (environment: Record<string, string>) => string;
};

const safe = {
  NODE_ENV: "test",
  RUN_DB_INTEGRATION: "true",
  ALLOW_TEST_DB_RESET: "true",
  DB_NAME: "class_dent_fixture_test",
  TEST_DATABASE_NAME: "class_dent_fixture_test",
};

describe("test database safety guard", () => {
  it("allows an explicitly named isolated _test database", () => {
    expect(assertSafeTestDatabase(safe)).toBe("class_dent_fixture_test");
  });

  it("rejects a development environment", () => {
    expect(() => assertSafeTestDatabase({ ...safe, NODE_ENV: "development" }))
      .toThrow("Refusing destructive database test setup");
  });

  it("rejects a development database name even in the test environment", () => {
    expect(() => assertSafeTestDatabase({ ...safe, DB_NAME: "class_dent", TEST_DATABASE_NAME: "class_dent" }))
      .toThrow("Refusing destructive database test setup");
  });

  it("rejects a safe database when destructive reset opt-in is missing", () => {
    expect(() => assertSafeTestDatabase({ ...safe, ALLOW_TEST_DB_RESET: "false" }))
      .toThrow("Refusing destructive database test setup");
  });

  it("rejects RUN_DB_INTEGRATION alone", () => {
    expect(() => assertSafeTestDatabase({ RUN_DB_INTEGRATION: "true" }))
      .toThrow("Refusing destructive database test setup");
  });

  it.each(["class_dent", "class_dent_production", "class_dent_prod", "class_dent_production_test", "class_dent_dev_test"])(
    "rejects production-like database name %s regardless of the opt-in flags",
    (databaseName) => {
      expect(() => assertSafeTestDatabase({ ...safe, DB_NAME: databaseName, TEST_DATABASE_NAME: databaseName }))
        .toThrow("Refusing destructive database test setup");
    },
  );

  it("rejects a mismatched explicit test database identity", () => {
    expect(() => assertSafeTestDatabase({ ...safe, TEST_DATABASE_NAME: "other_test" }))
      .toThrow("Refusing destructive database test setup");
  });
});
