import { describe, expect, it } from "vitest";
import {
  MONEY_NUMERIC_12_2_MAX_CENTS,
  MONEY_NUMERIC_14_2_MAX_CENTS,
  assertMoneyCentsWithin,
  centsToMoney,
  moneyToCents,
  normalizeMoney,
  normalizeMoneyWithin,
} from "./money";

describe("exact money", () => {
  it("adds and subtracts EGP minor units without floating-point rounding", () => {
    expect(centsToMoney(moneyToCents("0.10") + moneyToCents("0.20"))).toBe("0.30");
    expect(centsToMoney(moneyToCents("1000.30") - moneyToCents("500.10") - moneyToCents("500.20"))).toBe("0.00");
  });

  it("normalizes fractional and large valid currency without Number conversion", () => {
    expect(normalizeMoney("0.1")).toBe("0.10");
    expect(normalizeMoney("9999999999.99")).toBe("9999999999.99");
  });

  it.each([
    [0, "0.00"],
    [0.1, "0.10"],
    [900, "900.00"],
    [-25.05, "-25.05"],
  ])("accepts the explicit safe numeric scalar %s", (value, expected) => {
    expect(normalizeMoney(value)).toBe(expected);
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

  it.each([
    undefined,
    null,
    false,
    true,
    [],
    [900],
    [900, 100],
    {},
    { amount: "900.00" },
    1.001,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER,
  ])("rejects non-scalar or unsafe financial input %j", (value) => {
    expect(() => moneyToCents(value)).toThrow("Invalid money value");
  });

  it("reconciles aggregates exactly", () => {
    const values = ["1000000000.01", "0.09", "-0.10", "250.55"];
    expect(centsToMoney(values.reduce((sum, value) => sum + moneyToCents(value), 0n))).toBe("1000000250.55");
  });

  it("enforces numeric(12,2) storage bounds without narrowing numeric(14,2)", () => {
    expect(normalizeMoneyWithin("9999999999.99", MONEY_NUMERIC_12_2_MAX_CENTS)).toBe("9999999999.99");
    expect(normalizeMoneyWithin("-9999999999.99", MONEY_NUMERIC_12_2_MAX_CENTS)).toBe("-9999999999.99");
    expect(() => normalizeMoneyWithin("10000000000.00", MONEY_NUMERIC_12_2_MAX_CENTS)).toThrow("Invalid money value");
    expect(() => normalizeMoneyWithin("-10000000000.00", MONEY_NUMERIC_12_2_MAX_CENTS)).toThrow("Invalid money value");

    expect(normalizeMoneyWithin("999999999999.99", MONEY_NUMERIC_14_2_MAX_CENTS)).toBe("999999999999.99");
    expect(normalizeMoneyWithin("10000000000.00", MONEY_NUMERIC_14_2_MAX_CENTS)).toBe("10000000000.00");
    expect(() => normalizeMoneyWithin("1000000000000.00", MONEY_NUMERIC_14_2_MAX_CENTS)).toThrow("Invalid money value");
  });

  it("rejects calculated minor-unit totals beyond their destination precision", () => {
    expect(assertMoneyCentsWithin(999_999_999_999n, MONEY_NUMERIC_12_2_MAX_CENTS)).toBe(999_999_999_999n);
    expect(() => assertMoneyCentsWithin(1_000_000_000_000n, MONEY_NUMERIC_12_2_MAX_CENTS)).toThrow("Invalid money value");
  });
});
