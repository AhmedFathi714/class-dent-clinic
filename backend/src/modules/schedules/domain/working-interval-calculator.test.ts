import { describe, expect, it } from "vitest";
import type { ScheduleException, WeeklyInterval } from "../schedule.types";
import { WorkingIntervalCalculator } from "./working-interval-calculator";

const branchA = "10000000-0000-4000-8000-000000000001";
const branchB = "10000000-0000-4000-8000-000000000002";
const calculator = new WorkingIntervalCalculator();
const weekly = (branchId: string, startMinute: number, endMinute: number): WeeklyInterval => ({ id: crypto.randomUUID(), branchId, weekdayIso: 1, startMinute, endMinute });
const exception = (input: Partial<ScheduleException> & Pick<ScheduleException, "exceptionType" | "startsAt" | "endsAt">): ScheduleException => ({
  id: crypto.randomUUID(), doctorId: crypto.randomUUID(), branchId: branchA, status: "ACTIVE", version: 1,
  reason: null, createdAt: new Date(), updatedAt: new Date(), cancelledAt: null, ...input,
});
const calculate = (weeklyIntervals: WeeklyInterval[], exceptions: ScheduleException[] = [], branchId = branchA) => calculator.calculate({
  branchId, localDate: "2026-10-12", timezone: "Africa/Cairo",
  bookingWindow: { id: crypto.randomUUID(), effectiveFrom: "2026-10-11", revision: 1, startMinute: 720, endMinute: 1320 },
  weeklyIntervals, exceptions,
}).map((interval) => [interval.start.toISOString(), interval.end.toISOString()]);

describe("WorkingIntervalCalculator", () => {
  it("merges touching recurring intervals and clips them to the Clinic window", () => {
    expect(calculate([weekly(branchA, 600, 900), weekly(branchA, 900, 1440)])).toEqual([
      ["2026-10-12T09:00:00.000Z", "2026-10-12T19:00:00.000Z"],
    ]);
  });

  it("adds overrides then gives UNAVAILABLE precedence by splitting working time", () => {
    const unavailable = exception({ exceptionType: "UNAVAILABLE", branchId: null, startsAt: new Date("2026-10-12T12:00:00Z"), endsAt: new Date("2026-10-12T14:00:00Z") });
    const override = exception({ exceptionType: "AVAILABLE_OVERRIDE", startsAt: new Date("2026-10-12T10:00:00Z"), endsAt: new Date("2026-10-12T15:00:00Z") });
    expect(calculate([], [override, unavailable])).toEqual([
      ["2026-10-12T10:00:00.000Z", "2026-10-12T12:00:00.000Z"],
      ["2026-10-12T14:00:00.000Z", "2026-10-12T15:00:00.000Z"],
    ]);
  });

  it("applies branch-specific exceptions only to their branch and ignores cancelled exceptions", () => {
    const otherBranchUnavailable = exception({ exceptionType: "UNAVAILABLE", branchId: branchB, startsAt: new Date("2026-10-12T10:00:00Z"), endsAt: new Date("2026-10-12T18:00:00Z") });
    const cancelled = exception({ exceptionType: "UNAVAILABLE", status: "CANCELLED", startsAt: new Date("2026-10-12T10:00:00Z"), endsAt: new Date("2026-10-12T18:00:00Z") });
    expect(calculate([weekly(branchA, 720, 1320)], [otherBranchUnavailable, cancelled])).toEqual([
      ["2026-10-12T09:00:00.000Z", "2026-10-12T19:00:00.000Z"],
    ]);
  });
});
