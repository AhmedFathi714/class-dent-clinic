import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/appError";

type AccessEnvironment = NodeJS.ProcessEnv;

function normalizeAddress(value: string | undefined) {
  if (!value) return "";
  const address = value.trim();
  return address.startsWith("::ffff:") ? address.slice(7) : address;
}

export function createClinicAccessMiddleware(environment: AccessEnvironment = process.env) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const production = environment.NODE_ENV === "production";
    const enabled = production || environment.CLINIC_ACCESS_ENFORCEMENT === "true";
    const explicitTestBypass = environment.NODE_ENV === "test" && environment.CLINIC_ACCESS_TEST_BYPASS === "true";
    if (!enabled || explicitTestBypass) return next();

    const allowed = new Set(
      String(environment.CLINIC_ACCESS_ALLOWED_IPS ?? "")
        .split(",")
        .map(normalizeAddress)
        .filter(Boolean),
    );
    if (allowed.size === 0) {
      return next(new AppError("Clinic access controls are not configured", 503, "CLINIC_ACCESS_NOT_CONFIGURED"));
    }

    const requestAddress = normalizeAddress(req.ip || req.socket.remoteAddress);
    if (!allowed.has(requestAddress)) {
      return next(new AppError("Access is only available through the approved clinic network", 403, "CLINIC_ACCESS_DENIED"));
    }
    next();
  };
}
