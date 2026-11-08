import { describe, expect, it } from "vitest";
import { applyCashDrawerAdjustment, calculateExpectedCashCents } from "./cash-drawer";

describe("cash drawer invariant", () => {
  it("calculates the authoritative reception drawer balance in exact minor units", () => {
    expect(calculateExpectedCashCents({
      opening: 10_000n,
      cashPayments: 20_000n,
      cashCredits: 3_000n,
      cashMovementIn: 4_000n,
      cashExpenseReversals: 500n,
      cashMovementOutReversals: 600n,
      cashSupplierRefunds: 700n,
      cashExpenses: 8_000n,
      cashRefunds: 1_000n,
      cashPaymentReversals: 2_000n,
      cashMovementOut: 3_000n,
      cashMovementInReversals: 400n,
      cashSupplierPayments: 5_000n,
    })).toBe(19_400n);
  });

  it("applies signed cash movements without floating-point arithmetic", () => {
    expect(applyCashDrawerAdjustment(100_000n, -40_000n)).toBe(60_000n);
    expect(applyCashDrawerAdjustment(100_000n, 25_000n)).toBe(125_000n);
  });
});
