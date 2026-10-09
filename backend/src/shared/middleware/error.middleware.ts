import { ErrorRequestHandler } from "express";
import { AppError } from "../errors/appError";
import { logger } from "../Logging/logger";

export const errorMiddleware: ErrorRequestHandler = (err, req, res, _next) => {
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
