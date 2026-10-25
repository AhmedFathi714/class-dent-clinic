import type { Knex } from "knex";
import { afterEach, describe, expect, it } from "vitest";
import { applicationMetrics } from "./metrics";

describe("application metrics privacy", () => {
  afterEach(() => applicationMetrics.resetForTests());

  it("exports bounded labels without request or business identifiers", () => {
    applicationMetrics.requestStarted();
    applicationMetrics.requestFinished({ method: "GET", route: "/api/patients/:id", statusCode: 409, outcome: "BUSINESS_REJECTION", durationMs: 12 });
    const fakeKnex = { client: { pool: { numUsed: () => 1, numFree: () => 2, numPendingAcquires: () => 0 } } } as unknown as Knex;
    const output = applicationMetrics.render(fakeKnex);
    expect(output).toContain('route="/api/patients/:id"');
    expect(output).toContain('outcome="BUSINESS_REJECTION"');
    expect(output).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}/i);
    expect(output).not.toContain("patient name");
    expect(output).not.toContain("phone");
  });
});
