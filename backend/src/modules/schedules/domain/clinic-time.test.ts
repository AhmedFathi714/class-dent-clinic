import { describe, expect, it } from "vitest";
import { localDateAt, zonedLocalDateTimeToUtc } from "./clinic-time";

describe("Clinic time", () => {
  it("uses Africa/Cairo offsets for winter and daylight-saving dates", () => {
    expect(zonedLocalDateTimeToUtc("2026-01-15T12:00", "Africa/Cairo").toISOString()).toBe("2026-01-15T10:00:00.000Z");
    expect(zonedLocalDateTimeToUtc("2026-07-15T12:00", "Africa/Cairo").toISOString()).toBe("2026-07-15T09:00:00.000Z");
  });

  it("round-trips the Clinic local date across a UTC day boundary", () => {
    const instant = zonedLocalDateTimeToUtc("2026-10-11T00:30", "Africa/Cairo");
    expect(localDateAt(instant, "Africa/Cairo")).toBe("2026-10-11");
  });

  it("rejects local wall-clock times skipped by daylight-saving transitions", () => {
    expect(() => zonedLocalDateTimeToUtc("2026-04-24T00:30", "Africa/Cairo")).toThrow("NONEXISTENT_LOCAL_DATE_TIME");
  });
});
