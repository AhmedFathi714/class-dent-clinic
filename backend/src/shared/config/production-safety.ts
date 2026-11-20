import { isIP } from "node:net";
import { isAbsolute } from "node:path";

export function assertProductionSafety(environment: NodeJS.ProcessEnv = process.env) {
  if (environment.NODE_ENV !== "production") return;
  const unsafe = ["ALLOW_TEST_DB_RESET", "RUN_DB_INTEGRATION", "ALLOW_DISPOSABLE_DB_VERIFICATION", "ALLOW_UNSCANNED_DOCUMENT_UPLOADS"].filter((name) => environment[name] === "true");
  if (unsafe.length) throw new Error(`Production startup rejected unsafe test flags: ${unsafe.join(", ")}`);
  if (environment.PAYMENT_GATEWAY_ENABLED === "true") throw new Error("Production payment gateway activation is unavailable until an approved provider adapter is implemented");
  if (!environment.PRIVATE_STORAGE_ROOT) throw new Error("Production PRIVATE_STORAGE_ROOT must be an explicit persistent private path");
  if (!isAbsolute(environment.PRIVATE_STORAGE_ROOT)) throw new Error("Production PRIVATE_STORAGE_ROOT must be an absolute private path");
  if (environment.CLASS_DENT_ENVIRONMENT !== "production") throw new Error("Production CLASS_DENT_ENVIRONMENT must be production");
  if (!environment.APP_VERSION?.trim()) throw new Error("Production APP_VERSION must identify the reviewed release");
  if (environment.HOST !== "127.0.0.1" && environment.HOST !== "::1") throw new Error("Production backend HOST must be a loopback address");
  if (environment.TRUST_PROXY !== "true") throw new Error("Production TRUST_PROXY must be true for the single local reverse proxy");
  let publicUrl: URL;
  try { publicUrl = new URL(environment.AUTH_APP_URL ?? ""); } catch { throw new Error("Production AUTH_APP_URL must be a valid HTTPS URL"); }
  if (publicUrl.protocol !== "https:") throw new Error("Production AUTH_APP_URL must use HTTPS");
  if (!environment.AUTH_EMAIL_DELIVERY_MODE || !["MANUAL_ONLY", "SMTP"].includes(environment.AUTH_EMAIL_DELIVERY_MODE)) {
    throw new Error("Production AUTH_EMAIL_DELIVERY_MODE must be MANUAL_ONLY or SMTP");
  }
  const allowedIps = String(environment.CLINIC_ACCESS_ALLOWED_IPS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  if (!allowedIps.length) throw new Error("Production CLINIC_ACCESS_ALLOWED_IPS must be configured");
  if (allowedIps.some((value) => isIP(value.startsWith("::ffff:") ? value.slice(7) : value) === 0)) {
    throw new Error("Production CLINIC_ACCESS_ALLOWED_IPS must contain only valid IP addresses");
  }
}

export function resolveServerHost(environment: NodeJS.ProcessEnv = process.env): string {
  return environment.HOST?.trim() || (environment.NODE_ENV === "production" ? "127.0.0.1" : "0.0.0.0");
}
