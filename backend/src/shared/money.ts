const MONEY = /^-?(0|[1-9]\d*)(\.\d{1,2})?$/;
const MAX_SAFE_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

export const MONEY_NUMERIC_12_2_MAX_CENTS = 999_999_999_999n;
export const MONEY_NUMERIC_14_2_MAX_CENTS = 99_999_999_999_999n;

export function moneyToCents(value: unknown): bigint {
  const text = moneyScalar(value);
  if (!MONEY.test(text)) throw new Error("Invalid money value");
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ""] = unsigned.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  const signedCents = negative ? -cents : cents;
  if (typeof value === "number" && (signedCents > MAX_SAFE_CENTS || signedCents < -MAX_SAFE_CENTS)) {
    throw new Error("Invalid money value");
  }
  return signedCents;
}

export function centsToMoney(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const digits = absolute.toString().padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function normalizeMoney(value: unknown): string {
  return centsToMoney(moneyToCents(value));
}

export function assertMoneyCentsWithin(value: bigint, maxAbsoluteCents: bigint): bigint {
  if (maxAbsoluteCents < 0n || value > maxAbsoluteCents || value < -maxAbsoluteCents) {
    throw new Error("Invalid money value");
  }
  return value;
}

export function normalizeMoneyWithin(value: unknown, maxAbsoluteCents: bigint): string {
  return centsToMoney(assertMoneyCentsWithin(moneyToCents(value), maxAbsoluteCents));
}

function moneyScalar(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Invalid money value");
  return value.toString();
}
