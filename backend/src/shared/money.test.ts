import { describe, expect, it } from "vitest";
import { centsToMoney, moneyToCents, normalizeMoney } from "./money";

describe("exact money", () => {
  it("adds and subtracts EGP minor units without floating-point rounding", () => {
    expect(centsToMoney(moneyToCents("0.10") + moneyToCents("0.20"))).toBe("0.30");
    expect(centsToMoney(moneyToCents("1000.30") - moneyToCents("500.10") - moneyToCents("500.20"))).toBe("0.00");
  });

  it("normalizes fractional and large valid currency without Number conversion", () => {
    expect(normalizeMoney("0.1")).toBe("0.10");
    expect(normalizeMoney("9999999999.99")).toBe("9999999999.99");
  });

  it("preserves permitted negative adjustments as exact minor units", () => {
    expect(moneyToCents("-25.05")).toBe(-2505n);
    expect(centsToMoney(moneyToCents("100.00") + moneyToCents("-25.05"))).toBe("74.95");
  });

  it("rejects implicit rounding and invalid currency values", () => {
    for (const value of ["1.005", "1e3", "NaN", "", " 1.00", "1,000.00"]) {
      expect(() => moneyToCents(value)).toThrow("Invalid money value");
    }
  });

  it("reconciles aggregates exactly", () => {
    const values = ["1000000000.01", "0.09", "-0.10", "250.55"];
    expect(centsToMoney(values.reduce((sum, value) => sum + moneyToCents(value), 0n))).toBe("1000000250.55");
  });
});
