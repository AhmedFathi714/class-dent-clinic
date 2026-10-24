const MONEY = /^-?(0|[1-9]\d*)(\.\d{1,2})?$/;

export function moneyToCents(value: unknown): bigint {
  const text = String(value ?? "0");
  if (!MONEY.test(text)) throw new Error("Invalid money value");
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ""] = unsigned.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return negative ? -cents : cents;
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
