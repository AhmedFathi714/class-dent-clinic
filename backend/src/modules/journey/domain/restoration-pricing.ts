import { centsToMoney, moneyToCents } from "../../../shared/money";

export type RestorationMode = "SINGLE_CROWN" | "BRIDGE";

export function restorationTotal(mode: RestorationMode, unitPrice: string, unitCount: number): string {
  if (!Number.isInteger(unitCount) || (mode === "SINGLE_CROWN" ? unitCount !== 1 : unitCount <= 1)) {
    throw Object.assign(new Error("RESTORATION_UNIT_COUNT_INVALID"), { code: "RESTORATION_UNIT_COUNT_INVALID" });
  }
  return centsToMoney(moneyToCents(unitPrice) * BigInt(unitCount));
}
