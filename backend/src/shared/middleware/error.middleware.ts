import { ErrorRequestHandler } from "express";
import { AppError } from "../errors/appError";
import { logger } from "../Logging/logger";

export const errorMiddleware: ErrorRequestHandler = (err, req, res, _next) => {
  if (isPayloadTooLarge(err)) {
    res.status(413).json({
      success: false,
      error: {
        code: "REQUEST_PAYLOAD_TOO_LARGE",
        message: "Request payload exceeds the configured limit",
      },
    });
    return;
  }

  // Expected application error
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined && {
          details: err.details,
        }),
      },
    });

    return;
  }

  // Unexpected error
  logger.error(
    {
      err,
      method: req.method,
      path: req.path,
    },
    "Unhandled application error",
  );

  res.status(500).json({
    success: false,
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred",
    },
  });
};

function isPayloadTooLarge(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { type?: unknown; status?: unknown; statusCode?: unknown };
  return candidate.type === "entity.too.large" || candidate.status === 413 || candidate.statusCode === 413;
}
