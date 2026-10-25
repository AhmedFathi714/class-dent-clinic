import { ErrorRequestHandler } from "express";
import { AppError } from "../errors/appError";
import { logger } from "../Logging/logger";
import { outcomeForStatus, type EventOutcome } from "../observability/outcome";

export const errorMiddleware: ErrorRequestHandler = (err, req, res, _next) => {
  if (isMalformedJson(err)) {
    const outcome: EventOutcome = "HUMAN_INPUT_ERROR";
    res.locals.eventOutcome = outcome;
    res.status(400).json({
      success: false,
      error: {
        code: "REQUEST_INVALID_JSON",
        message: "Request body is not valid JSON",
        category: outcome,
        ...(res.locals.requestId && { requestId: res.locals.requestId }),
      },
    });
    return;
  }

  if (isPayloadTooLarge(err)) {
    const outcome: EventOutcome = "HUMAN_INPUT_ERROR";
    res.locals.eventOutcome = outcome;
    res.status(413).json({
      success: false,
      error: {
        code: "REQUEST_PAYLOAD_TOO_LARGE",
        message: "Request payload exceeds the configured limit",
        category: outcome,
        ...(res.locals.requestId && { requestId: res.locals.requestId }),
      },
    });
    return;
  }

  // Expected application error
  if (err instanceof AppError) {
    const outcome = err.outcome ?? outcomeForStatus(err.statusCode);
    res.locals.eventOutcome = outcome;
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        category: outcome,
        ...(res.locals.requestId && { requestId: res.locals.requestId }),
        ...(err.details !== undefined && {
          details: err.details,
        }),
      },
    });

    return;
  }

  res.locals.eventOutcome = "TECHNICAL_FAILURE";
  logger.error(
    {
      event: "application.unhandled_error",
      error_type: safeErrorType(err),
      error_code: safeErrorCode(err),
      method: req.method,
    },
    "Unhandled application error",
  );

  res.status(500).json({
    success: false,
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred",
      category: "TECHNICAL_FAILURE",
      ...(res.locals.requestId && { requestId: res.locals.requestId }),
    },
  });
};

function isPayloadTooLarge(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { type?: unknown; status?: unknown; statusCode?: unknown };
  return candidate.type === "entity.too.large" || candidate.status === 413 || candidate.statusCode === 413;
}

function isMalformedJson(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { type?: unknown; status?: unknown; statusCode?: unknown };
  return candidate.type === "entity.parse.failed" && (candidate.status === 400 || candidate.statusCode === 400);
}

function safeErrorType(error: unknown): string {
  if (!error || typeof error !== "object") return "UnknownError";
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : "UnknownError";
}

function safeErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_.-]{1,40}$/i.test(code) ? code : undefined;
}
