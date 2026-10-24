import { describe, expect, it } from "vitest";
import { calculateMonthlyBase } from "./payroll-calculation";
import { moneyToCents } from "../../shared/money";

const period = (amount: string, effectiveFrom: string, effectiveTo: string | null = null, id = effectiveFrom) => ({ id, amount, effectiveFrom, effectiveTo });
const calculate = (month: string, hireDate: string, salaryPeriods = [period("6200.00", "2020-01-01")], terminationDate: string | null = null) => calculateMonthlyBase({ month, hireDate, salaryPeriods, terminationDate });

describe("approved actual-calendar-day payroll calculation", () => {
  it("calculates the approved October example", () => {
    const result = calculate("2026-10", "2026-10-16");
    expect(result.total).toBe("3200.00");
    expect(result.lines[0]).toMatchObject({ eligibleDays: 16, exactDenominator: 31 });
  });
  it.each([["2026-02", 28], ["2028-02", 29], ["2026-04", 30], ["2026-10", 31]])("preserves full salary in %s", (month, days) => {
    expect(calculate(month, "2020-01-01")).toMatchObject({ total: "6200.00", daysInMonth: days });
  });
  it("starts at the later of hire date and salary effective date", () => {
    expect(calculate("2026-10", "2026-10-01", [period("6200.00", "2026-10-16")]).total).toBe("3200.00");
  });
  it("respects the inclusive last employment date", () => {
    expect(calculate("2026-10", "2026-10-16", undefined, "2026-10-20").total).toBe("1000.00");
  });
  it("sums rate changes before rounding and reconciles every displayed line", () => {
    const result = calculate("2026-10", "2020-01-01", [period("1.00", "2026-10-01", "2026-10-15"), period("2.00", "2026-10-16")]);
    expect(result.total).toBe("1.52");
    expect(result.lines.reduce((sum, line) => sum + moneyToCents(line.amount), 0n)).toBe(moneyToCents(result.total));
  });
  it("records a nonzero display rounding allocation without changing the exact total", () => {
    const result = calculate("2026-10", "2020-01-01", [period("0.01", "2026-10-01", "2026-10-15"), period("0.01", "2026-10-16", "2026-10-30")]);
    expect(result.total).toBe("0.01");
    expect(result.roundingAdjustment).toBe("0.01");
    expect(result.lines[0].roundingAdjustment).toBe("0.01");
    expect(result.lines.reduce((sum, line) => sum + moneyToCents(line.amount), 0n)).toBe(1n);
  });
  it("rounds half a cent upward only at monthly total", () => {
    expect(calculate("2026-04", "2026-04-16", [period("0.01", "2026-01-01")]).total).toBe("0.01");
  });
  it("never allocates a negative salary line when several half-cent segments round upward", () => {
    const result = calculate("2026-04", "2020-01-01", [period("0.15", "2026-04-01", "2026-04-01"), period("0.15", "2026-04-02", "2026-04-02"), period("0.01", "2026-04-03", "2026-04-03")]);
    expect(result.total).toBe("0.01");
    expect(result.lines.map(line => line.amount)).toEqual(["0.01", "0.00", "0.00"]);
    expect(result.lines.reduce((sum, line) => sum + moneyToCents(line.amount), 0n)).toBe(1n);
  });
  it("rejects overlap and invalid calendar dates rather than guessing", () => {
    expect(() => calculate("2026-10", "2020-01-01", [period("1.00", "2026-10-01"), period("2.00", "2026-10-16")])).toThrow("SALARY_PERIOD_OVERLAP");
    expect(() => calculate("2026-10", "2026-02-30")).toThrow("INVALID_CALENDAR_DATE");
    expect(() => calculate("2026-10", "")).toThrow("INVALID_CALENDAR_DATE");
  });
  it("does not infer salary for uncovered dates or future employees", () => {
    expect(calculate("2026-10", "2026-11-01").total).toBe("0.00");
    expect(calculate("2026-10", "2020-01-01", []).total).toBe("0.00");
  });
  it("does not reinterpret two-digit years as 1900-based years", () => {
    expect(calculate("0099-02", "0099-02-01", [period("28.00", "0099-02-01")])).toMatchObject({ daysInMonth: 28, total: "28.00" });
  });
});
