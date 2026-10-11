import { createHash } from "node:crypto";
import { db } from "../../../shared/database/knex";
import type { RateLimiter, RateLimitResult } from "../contracts/rate-limiter";

export class PostgresRateLimiter implements RateLimiter {
  async consume(input: { action: string; key: string; limit: number; windowMs: number }): Promise<RateLimitResult> {
    const keyHash = createHash("sha256").update(input.key).digest("hex");
    const now = new Date();
    const windowExpiresAt = new Date(now.getTime() + input.windowMs);

    return db.transaction(async (transaction) => {
      await transaction("auth_rate_limits")
        .insert({
          action: input.action,
          key_hash: keyHash,
          attempts: 0,
          window_started_at: now,
          window_expires_at: windowExpiresAt,
        })
        .onConflict(["action", "key_hash"])
        .ignore();

      const row = await transaction("auth_rate_limits")
        .where({ action: input.action, key_hash: keyHash })
        .forUpdate()
        .first();

      if (new Date(row.window_expires_at).getTime() <= now.getTime()) {
        await transaction("auth_rate_limits")
          .where({ action: input.action, key_hash: keyHash })
          .update({
            attempts: 1,
            window_started_at: now,
            window_expires_at: windowExpiresAt,
            blocked_until: null,
          });
        return { allowed: true, retryAfterSeconds: 0 };
      }

      const attempts = Number(row.attempts);
      if (attempts >= input.limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((new Date(row.window_expires_at).getTime() - now.getTime()) / 1000));
        await transaction("auth_rate_limits")
          .where({ action: input.action, key_hash: keyHash })
          .update({ blocked_until: row.window_expires_at });
        return { allowed: false, retryAfterSeconds };
      }

      await transaction("auth_rate_limits")
        .where({ action: input.action, key_hash: keyHash })
        .increment("attempts", 1);
      return { allowed: true, retryAfterSeconds: 0 };
    });
  }
}
