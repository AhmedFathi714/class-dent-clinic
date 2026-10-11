import type { NextFunction, Request, Response } from "express";
import { AppError } from "../../../shared/errors/appError";
import type { RateLimiter } from "../contracts/rate-limiter";

interface RateLimitOptions {
  action: string;
  limit: number;
  windowMs: number;
  key?: (request: Request) => string;
}

export const authRateLimit = (rateLimiter: RateLimiter, options: RateLimitOptions) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const key = options.key?.(req) ?? req.ip ?? "unknown";
      const result = await rateLimiter.consume({ ...options, key });
      if (!result.allowed) {
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
        throw new AppError("Too many requests", 429, "AUTH_RATE_LIMITED");
      }
      next();
    } catch (error) {
      next(error);
    }
  };
