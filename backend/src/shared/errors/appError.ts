import type { EventOutcome } from "../observability/outcome";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly outcome?: EventOutcome;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    details?: unknown,
    outcome?: EventOutcome,
  ) {
    super(message);

    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.outcome = outcome;
  }
}
