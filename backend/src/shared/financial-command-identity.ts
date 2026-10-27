import { createHash } from "node:crypto";

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

function stableSerialize(value: CanonicalValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    const values = value.map(stableSerialize).sort();
    return `[${values.join(",")}]`;
  }
  const entries = Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${stableSerialize(child)}`);
  return `{${entries.join(",")}}`;
}

export function financialCommandFingerprint(
  operation: string,
  intent: CanonicalValue,
): string {
  const canonical = stableSerialize({
    domain: "CLASS_DENT_FINANCE",
    version: 1,
    operation,
    intent,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
