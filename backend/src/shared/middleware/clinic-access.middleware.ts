import type { NextFunction, Request, Response } from "express";
import { normalizeIpAddress, resolveNetworkAccessConfig } from "../config/network-access";
import { AppError } from "../errors/appError";

type AccessEnvironment = NodeJS.ProcessEnv;

export function createClinicAccessMiddleware(environment: AccessEnvironment = process.env) {
  const access = resolveNetworkAccessConfig(environment);
  return (req: Request, _res: Response, next: NextFunction) => {
    const explicitTestBypass = environment.NODE_ENV === "test" && environment.CLINIC_ACCESS_TEST_BYPASS === "true";
    if (!access.enforcementEnabled || explicitTestBypass || access.mode === "PUBLIC_AUTHENTICATED") return next();

    if (access.allowedIps.size === 0) {
      return next(new AppError("Clinic access controls are not configured", 503, "CLINIC_ACCESS_NOT_CONFIGURED"));
    }

    const requestAddress = normalizeIpAddress(req.ip || req.socket.remoteAddress);
    if (!access.allowedIps.has(requestAddress)) {
      return next(new AppError("Access is only available through the approved clinic network", 403, "CLINIC_ACCESS_DENIED"));
    }
    next();
  };
}
