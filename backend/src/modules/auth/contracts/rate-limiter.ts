export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(input: {
    action: string;
    key: string;
    limit: number;
    windowMs: number;
  }): Promise<RateLimitResult>;
}
