import type { Application } from "express";
import { normalizeIpAddress } from "./network-access";

export function isTrustedReverseProxy(address: string, hop: number): boolean {
  if (hop !== 0) return false;
  const normalized = normalizeIpAddress(address);
  return normalized === "::1" || normalized === "::ffff:7f00:1" || normalized.startsWith("127.");
}

export function configureTrustedProxy(
  app: Pick<Application, "set">,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  app.set("trust proxy", environment.TRUST_PROXY === "true" ? isTrustedReverseProxy : false);
}
