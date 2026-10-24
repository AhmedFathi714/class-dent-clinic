const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATE_TIME_PATTERN = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;

function partsAt(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
}

function offsetAt(instant: Date, timeZone: string): number {
  const parts = partsAt(instant, timeZone);
  const representedAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return representedAsUtc - instant.getTime();
}

export function assertLocalDate(value: string): string {
  if (!DATE_PATTERN.test(value)) throw new Error("INVALID_LOCAL_DATE");
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error("INVALID_LOCAL_DATE");
  return value;
}

export function addLocalDays(value: string, days: number): string {
  const parsed = new Date(`${assertLocalDate(value)}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

export function localDateAt(instant: Date, timeZone: string): string {
  const parts = partsAt(instant, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function isoWeekday(localDate: string): number {
  const day = new Date(`${assertLocalDate(localDate)}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

export function localMinuteToDateTime(localDate: string, minute: number): string {
  if (!Number.isInteger(minute) || minute < 0 || minute > 1440) throw new Error("INVALID_LOCAL_TIME");
  const date = minute === 1440 ? addLocalDays(localDate, 1) : assertLocalDate(localDate);
  const normalized = minute === 1440 ? 0 : minute;
  return `${date}T${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

export function zonedLocalDateTimeToUtc(value: string, timeZone: string): Date {
  const match = LOCAL_DATE_TIME_PATTERN.exec(value);
  if (!match) throw new Error("INVALID_LOCAL_DATE_TIME");
  assertLocalDate(match[1]);
  const hour = Number(match[2]); const minute = Number(match[3]);
  if (hour > 23 || minute > 59) throw new Error("INVALID_LOCAL_DATE_TIME");
  const expected = { year: match[1].slice(0, 4), month: match[1].slice(5, 7), day: match[1].slice(8, 10), hour: match[2], minute: match[3] };
  const naive = Date.UTC(Number(expected.year), Number(expected.month) - 1, Number(expected.day), hour, minute);
  const sampleDeltas = [-36, -12, 0, 12, 36];
  const offsets = new Set(sampleDeltas.map((hours) => offsetAt(new Date(naive + hours * 3_600_000), timeZone)));
  const matches: Date[] = [];
  for (const offset of offsets) {
    const candidate = new Date(naive - offset);
    const actual = partsAt(candidate, timeZone);
    if (actual.year === expected.year && actual.month === expected.month && actual.day === expected.day && actual.hour === expected.hour && actual.minute === expected.minute) matches.push(candidate);
  }
  if (matches.length !== 1) throw new Error(matches.length ? "AMBIGUOUS_LOCAL_DATE_TIME" : "NONEXISTENT_LOCAL_DATE_TIME");
  return matches[0];
}

export function localDayUtcRange(localDate: string, timeZone: string) {
  return {
    start: zonedLocalDateTimeToUtc(`${assertLocalDate(localDate)}T00:00`, timeZone),
    end: zonedLocalDateTimeToUtc(`${addLocalDays(localDate, 1)}T00:00`, timeZone),
  };
}
