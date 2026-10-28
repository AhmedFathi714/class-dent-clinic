import { createHash } from "node:crypto";

const ARABIC_DIACRITICS = /[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const COSMETIC_PUNCTUATION = /[\p{P}\p{S}]+/gu;
const SAFE_ARABIC_VARIANTS = /[أإآٱ]/g;

export function normalizePersonName(value: string): string {
  return value
    .normalize("NFKC")
    .replace(ARABIC_DIACRITICS, "")
    .replace(SAFE_ARABIC_VARIANTS, "ا")
    .replace(/[ىی]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(COSMETIC_PUNCTUATION, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("ar-EG");
}

export function normalizeEgyptianPhone(value: string): string {
  const localizedDigits = value.replace(/[٠-٩۰-۹]/g, (digit) => {
    const arabic = "٠١٢٣٤٥٦٧٨٩".indexOf(digit);
    return String(arabic >= 0 ? arabic : "۰۱۲۳۴۵۶۷۸۹".indexOf(digit));
  });
  let digits = localizedDigits.replace(/\D/g, "");
  if (digits.startsWith("0020")) digits = digits.slice(2);
  if (digits.startsWith("0") && (digits.length === 10 || digits.length === 11)) {
    digits = `20${digits.slice(1)}`;
  }
  if (digits.length < 7 || digits.length > 15) throw new Error("Invalid contact phone");
  return digits;
}

export function contactIdentityKey(fullName: string, phone: string): string {
  const identity = `${normalizePersonName(fullName)}\u0000${normalizeEgyptianPhone(phone)}`;
  return createHash("sha256").update(identity, "utf8").digest("hex");
}
