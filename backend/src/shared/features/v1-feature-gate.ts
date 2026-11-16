import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/appError";

export type DeferredV1Feature = "COMPENSATION" | "INVENTORY_OPERATIONS" | "AUTOMATED_COMMUNICATIONS";

const deferredFeatures: Record<DeferredV1Feature, { code: string; message: string }> = Object.freeze({
  COMPENSATION: {
    code: "COMPENSATION_DEFERRED",
    message: "Compensation and payroll are outside the active V1 release",
  },
  INVENTORY_OPERATIONS: {
    code: "INVENTORY_OPERATIONS_DEFERRED",
    message: "Inventory operations are outside the active V1 release",
  },
  AUTOMATED_COMMUNICATIONS: {
    code: "AUTOMATED_COMMUNICATIONS_DEFERRED",
    message: "Automated outbound communications are outside the active V1 release",
  },
});

/**
 * V1 release contract: these capabilities are unavailable regardless of role
 * or accidentally assigned permissions. Reactivation requires replacing this
 * guard after the deferred business rules receive their own safety review.
 */
export function assertDeferredV1FeatureUnavailable(feature: DeferredV1Feature): never {
  const definition = deferredFeatures[feature];
  throw new AppError(definition.message, 410, definition.code);
}

export function rejectDeferredV1Feature(feature: DeferredV1Feature) {
  return (_request: Request, _response: Response, next: NextFunction) => {
    try {
      assertDeferredV1FeatureUnavailable(feature);
    } catch (error) {
      next(error);
    }
  };
}
