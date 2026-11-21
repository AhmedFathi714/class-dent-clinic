import { isIP } from "node:net";

export type ClinicNetworkAccessMode = "RESTRICTED" | "PUBLIC_AUTHENTICATED";

export interface NetworkAccessConfig {
  mode: ClinicNetworkAccessMode;
  allowedIps: ReadonlySet<string>;
  enforcementEnabled: boolean;
}

const VALID_MODES = new Set<ClinicNetworkAccessMode>(["RESTRICTED", "PUBLIC_AUTHENTICATED"]);

export function normalizeIpAddress(value: string | undefined): string {
  if (!value) return "";
  const address = value.trim().toLowerCase();
  if (!address) return "";
  if (address.startsWith("::ffff:")) {
    const mapped = address.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6) return "";
  const hostname = new URL(`http://[${address}]/`).hostname;
  return hostname.slice(1, -1).toLowerCase();
}

export function resolveNetworkAccessConfig(environment: NodeJS.ProcessEnv = process.env): NetworkAccessConfig {
  const selected = environment.CLINIC_NETWORK_ACCESS_MODE?.trim() || "RESTRICTED";
  if (!VALID_MODES.has(selected as ClinicNetworkAccessMode)) {
    throw new Error("CLINIC_NETWORK_ACCESS_MODE must be RESTRICTED or PUBLIC_AUTHENTICATED");
  }

  const rawAllowedIps = String(environment.CLINIC_ACCESS_ALLOWED_IPS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const normalizedAllowedIps = rawAllowedIps.map(normalizeIpAddress);
  if (normalizedAllowedIps.some((value) => !value)) {
    throw new Error("CLINIC_ACCESS_ALLOWED_IPS must contain only valid IP addresses");
  }

  return {
    mode: selected as ClinicNetworkAccessMode,
    allowedIps: new Set(normalizedAllowedIps),
    enforcementEnabled: environment.CLASS_DENT_ENVIRONMENT === "production" || environment.CLINIC_ACCESS_ENFORCEMENT === "true",
  };
}
