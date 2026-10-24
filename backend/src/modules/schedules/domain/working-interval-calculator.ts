import { isoWeekday, localMinuteToDateTime, zonedLocalDateTimeToUtc } from "./clinic-time";
import type { BookingWindow, ScheduleException, WeeklyInterval, WorkingInterval } from "../schedule.types";

export interface WorkingIntervalInput {
  branchId: string;
  localDate: string;
  timezone: string;
  bookingWindow: BookingWindow;
  weeklyIntervals: WeeklyInterval[];
  exceptions: ScheduleException[];
}

const intersect = (left: WorkingInterval, right: WorkingInterval): WorkingInterval | null => {
  const start = new Date(Math.max(left.start.getTime(), right.start.getTime()));
  const end = new Date(Math.min(left.end.getTime(), right.end.getTime()));
  return start < end ? { start, end } : null;
};

function normalize(intervals: WorkingInterval[]): WorkingInterval[] {
  const sorted = intervals.filter((interval) => interval.start < interval.end).sort((a, b) => a.start.getTime() - b.start.getTime());
  const result: WorkingInterval[] = [];
  for (const interval of sorted) {
    const last = result.at(-1);
    if (last && interval.start <= last.end) last.end = new Date(Math.max(last.end.getTime(), interval.end.getTime()));
    else result.push({ start: new Date(interval.start), end: new Date(interval.end) });
  }
  return result;
}

function subtract(base: WorkingInterval[], unavailable: WorkingInterval[]): WorkingInterval[] {
  let result = normalize(base);
  for (const blocked of normalize(unavailable)) {
    result = result.flatMap((interval) => {
      const overlap = intersect(interval, blocked);
      if (!overlap) return [interval];
      const pieces: WorkingInterval[] = [];
      if (interval.start < overlap.start) pieces.push({ start: interval.start, end: overlap.start });
      if (overlap.end < interval.end) pieces.push({ start: overlap.end, end: interval.end });
      return pieces;
    });
  }
  return normalize(result);
}

export class WorkingIntervalCalculator {
  calculate(input: WorkingIntervalInput): WorkingInterval[] {
    const window: WorkingInterval = {
      start: zonedLocalDateTimeToUtc(localMinuteToDateTime(input.localDate, input.bookingWindow.startMinute), input.timezone),
      end: zonedLocalDateTimeToUtc(localMinuteToDateTime(input.localDate, input.bookingWindow.endMinute), input.timezone),
    };
    const weekday = isoWeekday(input.localDate);
    const weekly = input.weeklyIntervals.filter((interval) => interval.branchId === input.branchId && interval.weekdayIso === weekday).map((interval) => ({
      start: zonedLocalDateTimeToUtc(localMinuteToDateTime(input.localDate, interval.startMinute), input.timezone),
      end: zonedLocalDateTimeToUtc(localMinuteToDateTime(input.localDate, interval.endMinute), input.timezone),
    }));
    const overrides = input.exceptions.filter((exception) => exception.status === "ACTIVE" && exception.exceptionType === "AVAILABLE_OVERRIDE" && exception.branchId === input.branchId)
      .map((exception) => ({ start: exception.startsAt, end: exception.endsAt }));
    const unavailable = input.exceptions.filter((exception) => exception.status === "ACTIVE" && exception.exceptionType === "UNAVAILABLE" && (exception.branchId === null || exception.branchId === input.branchId))
      .map((exception) => ({ start: exception.startsAt, end: exception.endsAt }));
    const insideWindow = normalize([...weekly, ...overrides]).map((interval) => intersect(interval, window)).filter((interval): interval is WorkingInterval => Boolean(interval));
    return subtract(insideWindow, unavailable);
  }
}
