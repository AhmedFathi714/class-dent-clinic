import { createHash } from "node:crypto";
import { AppError } from "../../../shared/errors/appError";
import { commonPasswordDigests } from "./password-blocklist/common-password-digests";

const MIN_PASSWORD_LENGTH = 15;
const MAX_PASSWORD_LENGTH = 128;
const commonContexts = ["class dent", "class dent clinic", "password", "administrator", "admin", "welcome", "letmein"];

// Used only for full-password blocklist matching, never credential hashing.
function contextKey(value: string): string {
  return value.normalize("NFC").toLowerCase().replace(/[^\p{L}]/gu, "");
}

export function assertPasswordPolicy(password: string, contextStrings: readonly string[] = []): void {
  const normalized = password.normalize("NFC");
  const length = [...normalized].length;
  if (length < MIN_PASSWORD_LENGTH || length > MAX_PASSWORD_LENGTH || /[\uD800-\uDFFF]/u.test(normalized)) {
    throw new AppError("Use a password or passphrase of 15 to 128 characters.", 400, "AUTH_PASSWORD_WEAK");
  }

  const candidate = normalized.toLowerCase().trim();
  const fingerprint = createHash("sha256").update(candidate, "utf8").digest("hex");
  const candidateContext = contextKey(normalized);
  const contexts = [...commonContexts, ...contextStrings.flatMap((value) => [value, value.split("@")[0]!])];
  const matchesContext = candidateContext.length >= 3 && contexts.some((value) => {
    const key = contextKey(value);
    return key.length >= 3 && key === candidateContext;
  });

  if (commonPasswordDigests.has(fingerprint) || matchesContext || /^(.)\1+$/su.test(normalized)) {
    throw new AppError(
      "This password is common, compromised, or based on account details. Choose a different unique passphrase.",
      400,
      "AUTH_PASSWORD_BLOCKED",
    );
  }
}
