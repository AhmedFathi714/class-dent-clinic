import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { AppError } from "../../../shared/errors/appError";

export interface ProtectedEvidence {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

function invalidEvidence() {
  return new AppError("External refund evidence could not be verified", 409, "EXTERNAL_REFUND_EVIDENCE_INVALID");
}

function strictBase64(value: unknown, expectedLength?: number) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw invalidEvidence();
  const decoded = Buffer.from(value, "base64");
  if (decoded.toString("base64") !== value || (expectedLength !== undefined && decoded.length !== expectedLength)) throw invalidEvidence();
  return decoded;
}

function masterKey(environment: NodeJS.ProcessEnv = process.env) {
  const encoded = environment.FINANCE_EVIDENCE_ENCRYPTION_KEY?.trim();
  if (!encoded) throw new AppError("Finance evidence encryption is not configured", 503, "FINANCE_EVIDENCE_PROTECTION_UNAVAILABLE");
  if (encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
    throw new AppError("Finance evidence encryption is not configured", 503, "FINANCE_EVIDENCE_PROTECTION_UNAVAILABLE");
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) throw new AppError("Finance evidence encryption is not configured", 503, "FINANCE_EVIDENCE_PROTECTION_UNAVAILABLE");
  return key;
}

function derivedKey(purpose: "encryption" | "lookup", environment?: NodeJS.ProcessEnv) {
  return createHmac("sha256", masterKey(environment)).update(`class-dent:finance-evidence:v1:${purpose}`, "utf8").digest();
}

export function protectEvidence(payload: Record<string, string>, additionalData: string, environment?: NodeJS.ProcessEnv): ProtectedEvidence {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derivedKey("encryption", environment), iv);
  cipher.setAAD(Buffer.from(additionalData, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    keyVersion: 1,
  };
}

export function recoverEvidence(protectedEvidence: ProtectedEvidence, additionalData: string, environment?: NodeJS.ProcessEnv): Record<string, string> {
  const key = derivedKey("encryption", environment);
  if (protectedEvidence.keyVersion !== 1) throw invalidEvidence();
  const iv = strictBase64(protectedEvidence.iv, 12);
  const authTag = strictBase64(protectedEvidence.authTag, 16);
  const ciphertext = strictBase64(protectedEvidence.ciphertext);
  if (ciphertext.length > 16_384) throw invalidEvidence();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(additionalData, "utf8"));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    const parsed: unknown = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== "string")) throw invalidEvidence();
    return parsed as Record<string, string>;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw invalidEvidence();
  }
}

export function evidenceLookupHash(value: string, scope: string, environment?: NodeJS.ProcessEnv) {
  return createHmac("sha256", derivedKey("lookup", environment)).update(`${scope}\u0000${value}`, "utf8").digest("hex");
}

export function normalizeProviderReference(value: string) {
  return value.trim().replace(/\s+/g, "").toUpperCase();
}

export function maskEvidenceIdentifier(value: string) {
  const normalized = value.trim();
  const tail = normalized.slice(-4);
  return `${"•".repeat(Math.max(4, Math.min(8, normalized.length - tail.length)))}${tail}`;
}
