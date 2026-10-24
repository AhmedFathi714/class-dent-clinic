import { describe, expect, it } from "vitest";
import { compareMigrationState } from "./schema-compatibility";

describe("schema compatibility", () => {
  it("accepts an exact tracked/applied migration set", () => {
    expect(compareMigrationState(["002.js", "001.js"], ["001.js", "002.js"])).toEqual({ appliedCount: 2, latestMigration: "002.js" });
  });

  it("fails when reviewed migrations are pending", () => {
    expect(() => compareMigrationState(["001.js", "002.js"], ["001.js"])).toThrow(/1 pending tracked migration/);
  });

  it("fails on schema history that the repository cannot reproduce", () => {
    expect(() => compareMigrationState(["001.js"], ["001.js", "legacy.js"])).toThrow(/missing from the repository/);
  });
});
