import "dotenv/config";
import knex from "knex";
import { logger } from "../Logging/logger";
import { applicationMetrics } from "../observability/metrics";

export const db = knex({
  client: "pg",
  connection: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? 5432),
    user: process.env.DB_USER,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
  },
  pool: {
    min: Number(process.env.DB_POOL_MIN ?? 2),
    max: Number(process.env.DB_POOL_MAX ?? 10),
  },
});

type QueryEvent = { __knexQueryUid?: string; method?: string };
const queryStartedAt = new Map<string, bigint>();
const slowQueryThresholdMs = positiveNumber(process.env.DB_SLOW_QUERY_MS, 500);

db.on("query", (query: QueryEvent) => {
  try {
    if (query.__knexQueryUid) queryStartedAt.set(query.__knexQueryUid, process.hrtime.bigint());
  } catch {
    // Database telemetry must never affect query execution.
  }
});

db.on("query-response", (_response: unknown, query: QueryEvent) => {
  try { recordQuery(query, "SUCCESS"); } catch { /* best-effort telemetry */ }
});

db.on("query-error", (error: unknown, query: QueryEvent) => {
  try {
    const errorClass = databaseErrorClass(error);
    const outcome = errorClass === "23" ? "BUSINESS_REJECTION" : "TECHNICAL_FAILURE";
    const durationMs = recordQuery(query, outcome);
    const fields = {
      event: "database.query.failed",
      operation: safeOperation(query.method),
      duration_ms: Number(durationMs.toFixed(3)),
      database_error_class: errorClass,
      outcome,
    };
    if (outcome === "TECHNICAL_FAILURE") logger.error(fields, "Database operation failed technically");
    else logger.info(fields, "Database constraint rejected an operation");
  } catch {
    // Database telemetry must never replace the original database error.
  }
});

function recordQuery(query: QueryEvent, outcome: "SUCCESS" | "BUSINESS_REJECTION" | "TECHNICAL_FAILURE"): number {
  const key = query.__knexQueryUid;
  const startedAt = key ? queryStartedAt.get(key) : undefined;
  if (key) queryStartedAt.delete(key);
  const durationMs = startedAt ? Number(process.hrtime.bigint() - startedAt) / 1_000_000 : 0;
  const operation = safeOperation(query.method);
  const slow = outcome === "SUCCESS" && durationMs >= slowQueryThresholdMs;
  applicationMetrics.databaseQuery({ operation, outcome, durationMs, slow });
  if (slow) logger.warn({ event: "database.query.slow", operation, duration_ms: Number(durationMs.toFixed(3)) }, "Slow database operation");
  return durationMs;
}

function safeOperation(method: string | undefined): string {
  return method && ["select", "insert", "update", "del", "delete", "raw", "first", "pluck", "counter"].includes(method)
    ? method
    : "other";
}

function databaseErrorClass(error: unknown): string {
  if (!error || typeof error !== "object") return "UNKNOWN";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code.slice(0, 2) : "UNKNOWN";
}

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
