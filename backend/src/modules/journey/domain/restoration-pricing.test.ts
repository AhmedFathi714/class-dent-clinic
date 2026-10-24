import { describe, expect, it } from "vitest";
import { restorationTotal } from "./restoration-pricing";

describe("restoration unit pricing", () => {
  it.each([
    ["SINGLE_CROWN", "950.00", 1, "950.00"],
    ["BRIDGE", "950.00", 3, "2850.00"],
    ["BRIDGE", "950.00", 4, "3800.00"],
    ["BRIDGE", "950.00", 5, "4750.00"],
    ["BRIDGE", "1800.00", 4, "7200.00"],
    ["BRIDGE", "2200.00", 4, "8800.00"],
    ["SINGLE_CROWN", "3200.00", 1, "3200.00"],
  ] as const)("calculates %s %s × %s", (mode, unitPrice, count, expected) => {
    expect(restorationTotal(mode, unitPrice, count)).toBe(expected);
  });

  it.each([0, -1, 1, 2.5, Number.NaN])("rejects invalid bridge count %s", (count) => {
    expect(() => restorationTotal("BRIDGE", "950.00", count)).toThrow("RESTORATION_UNIT_COUNT_INVALID");
  });

  it("requires exactly one unit for a single crown", () => {
    expect(() => restorationTotal("SINGLE_CROWN", "950.00", 2)).toThrow("RESTORATION_UNIT_COUNT_INVALID");
  });
});
