import type { Knex } from "knex";
import type { EventOutcome } from "./outcome";
import { applicationVersion } from "./release";

const HTTP_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5] as const;
const DB_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5] as const;

type Histogram = { count: number; sum: number; buckets: number[] };

const httpRequests = new Map<string, number>();
const httpDurations = new Map<string, Histogram>();
const databaseQueries = new Map<string, number>();
const databaseDurations = new Map<string, Histogram>();
const databaseSlowQueries = new Map<string, number>();
let activeHttpRequests = 0;
let databaseAvailable = 0;

const increment = (values: Map<string, number>, key: string) => values.set(key, (values.get(key) ?? 0) + 1);
const observe = (values: Map<string, Histogram>, key: string, seconds: number, buckets: readonly number[]) => {
  const histogram = values.get(key) ?? { count: 0, sum: 0, buckets: buckets.map(() => 0) };
  histogram.count += 1;
  histogram.sum += seconds;
  buckets.forEach((bucket, index) => { if (seconds <= bucket) histogram.buckets[index] += 1; });
  values.set(key, histogram);
};

const safeLabel = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const labels = (input: Record<string, string>) => `{${Object.entries(input).map(([key, value]) => `${key}="${safeLabel(value)}"`).join(",")}}`;
const split = (key: string) => key.split("\u001f");
const number = (value: number) => Number.isFinite(value) ? String(value) : "0";

export const applicationMetrics = {
  requestStarted() { activeHttpRequests += 1; },
  requestFinished(input: { method: string; route: string; statusCode: number; outcome: EventOutcome; durationMs: number }) {
    activeHttpRequests = Math.max(0, activeHttpRequests - 1);
    const key = [input.method, input.route, `${Math.floor(input.statusCode / 100)}xx`, input.outcome].join("\u001f");
    increment(httpRequests, key);
    observe(httpDurations, key, input.durationMs / 1_000, HTTP_BUCKETS);
  },
  databaseQuery(input: { operation: string; outcome: "SUCCESS" | "BUSINESS_REJECTION" | "TECHNICAL_FAILURE"; durationMs: number; slow: boolean }) {
    const key = [input.operation, input.outcome].join("\u001f");
    increment(databaseQueries, key);
    observe(databaseDurations, key, input.durationMs / 1_000, DB_BUCKETS);
    if (input.slow) increment(databaseSlowQueries, input.operation);
  },
  databaseReadiness(available: boolean) { databaseAvailable = available ? 1 : 0; },
  render(knex: Knex): string {
    const lines = [
      "# HELP class_dent_http_requests_total Completed HTTP requests by bounded route and outcome.",
      "# TYPE class_dent_http_requests_total counter",
    ];
    for (const [key, value] of httpRequests) {
      const [method, route, statusClass, outcome] = split(key);
      lines.push(`class_dent_http_requests_total${labels({ method, route, status_class: statusClass, outcome, release: applicationVersion })} ${value}`);
    }
    lines.push("# HELP class_dent_http_request_duration_seconds HTTP request duration.", "# TYPE class_dent_http_request_duration_seconds histogram");
    for (const [key, value] of httpDurations) {
      const [method, route, statusClass, outcome] = split(key);
      const base = { method, route, status_class: statusClass, outcome, release: applicationVersion };
      HTTP_BUCKETS.forEach((bucket, index) => lines.push(`class_dent_http_request_duration_seconds_bucket${labels({ ...base, le: String(bucket) })} ${value.buckets[index]}`));
      lines.push(`class_dent_http_request_duration_seconds_bucket${labels({ ...base, le: "+Inf" })} ${value.count}`);
      lines.push(`class_dent_http_request_duration_seconds_sum${labels(base)} ${number(value.sum)}`);
      lines.push(`class_dent_http_request_duration_seconds_count${labels(base)} ${value.count}`);
    }
    lines.push("# HELP class_dent_http_active_requests Current in-flight HTTP requests.", "# TYPE class_dent_http_active_requests gauge", `class_dent_http_active_requests ${activeHttpRequests}`);
    lines.push("# HELP class_dent_database_queries_total Database operations by safe operation class and outcome.", "# TYPE class_dent_database_queries_total counter");
    for (const [key, value] of databaseQueries) {
      const [operation, outcome] = split(key);
      lines.push(`class_dent_database_queries_total${labels({ operation, outcome, release: applicationVersion })} ${value}`);
    }
    lines.push("# HELP class_dent_database_query_duration_seconds Database operation duration without SQL text.", "# TYPE class_dent_database_query_duration_seconds histogram");
    for (const [key, value] of databaseDurations) {
      const [operation, outcome] = split(key);
      const base = { operation, outcome, release: applicationVersion };
      DB_BUCKETS.forEach((bucket, index) => lines.push(`class_dent_database_query_duration_seconds_bucket${labels({ ...base, le: String(bucket) })} ${value.buckets[index]}`));
      lines.push(`class_dent_database_query_duration_seconds_bucket${labels({ ...base, le: "+Inf" })} ${value.count}`);
      lines.push(`class_dent_database_query_duration_seconds_sum${labels(base)} ${number(value.sum)}`);
      lines.push(`class_dent_database_query_duration_seconds_count${labels(base)} ${value.count}`);
    }
    lines.push("# HELP class_dent_database_slow_queries_total Database operations exceeding the configured threshold.", "# TYPE class_dent_database_slow_queries_total counter");
    for (const [operation, value] of databaseSlowQueries) lines.push(`class_dent_database_slow_queries_total${labels({ operation, release: applicationVersion })} ${value}`);
    lines.push("# HELP class_dent_database_available Last database readiness result.", "# TYPE class_dent_database_available gauge", `class_dent_database_available ${databaseAvailable}`);

    const pool = (knex.client as unknown as { pool?: { numUsed?: () => number; numFree?: () => number; numPendingAcquires?: () => number } }).pool;
    const poolValues = {
      used: pool?.numUsed?.() ?? 0,
      free: pool?.numFree?.() ?? 0,
      pending: pool?.numPendingAcquires?.() ?? 0,
    };
    lines.push("# HELP class_dent_database_pool_connections Database pool state.", "# TYPE class_dent_database_pool_connections gauge");
    for (const [state, value] of Object.entries(poolValues)) lines.push(`class_dent_database_pool_connections${labels({ state })} ${value}`);
    return `${lines.join("\n")}\n`;
  },
  resetForTests() {
    httpRequests.clear(); httpDurations.clear(); databaseQueries.clear(); databaseDurations.clear(); databaseSlowQueries.clear();
    activeHttpRequests = 0; databaseAvailable = 0;
  },
};
