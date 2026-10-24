import { centsToMoney, moneyToCents } from "../../shared/money";

export interface SalaryPeriod {
  id: string;
  amount: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

function calendarDay(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("INVALID_CALENDAR_DATE");
  const instant = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== value)
    throw new Error("INVALID_CALENDAR_DATE");
  return instant.getTime() / 86_400_000;
}

const dateFromDay = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const halfUp = (numerator: bigint, denominator: bigint) => (numerator * 2n + denominator) / (2n * denominator);

export function calculateMonthlyBase(input: {
  month: string;
  hireDate: string;
  terminationDate: string | null;
  salaryPeriods: SalaryPeriod[];
}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new Error("INVALID_PAYROLL_MONTH");
  const start = calendarDay(`${input.month}-01`);
  const monthEnd = new Date(start * 86_400_000);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1);
  monthEnd.setUTCDate(0);
  const end = calendarDay(monthEnd.toISOString().slice(0, 10));
  const daysInMonth = end - start + 1;
  const denominator = BigInt(daysInMonth);
  const hire = calendarDay(input.hireDate);
  const termination = input.terminationDate ? calendarDay(input.terminationDate) : null;
  if (termination !== null && termination < hire) throw new Error("INVALID_EMPLOYMENT_PERIOD");
  const periods = input.salaryPeriods.map(period => {
    const from = calendarDay(period.effectiveFrom);
    const to = period.effectiveTo ? calendarDay(period.effectiveTo) : Infinity;
    const cents = moneyToCents(period.amount);
    if (to < from || cents < 0n) throw new Error("INVALID_SALARY_PERIOD");
    return { ...period, from, to, cents };
  }).sort((a, b) => a.from - b.from || a.id.localeCompare(b.id));
  for (let index = 1; index < periods.length; index++) {
    if (periods[index].from <= periods[index - 1].to) throw new Error("SALARY_PERIOD_OVERLAP");
  }
  const eligible = periods.flatMap(period => {
    const from = Math.max(start, hire, period.from);
    const to = Math.min(end, termination ?? end, period.to);
    if (to < from) return [];
    const days = to - from + 1;
    return [{ period, from, to, days, numerator: period.cents * BigInt(days) }];
  });
  // All segments share the month's denominator, so no intermediate money rounding is necessary.
  const totalNumerator = eligible.reduce((sum, row) => sum + row.numerator, 0n);
  const total = halfUp(totalNumerator, denominator);
  const displayRounded = eligible.map(row => halfUp(row.numerator, denominator));
  const difference = total - displayRounded.reduce((sum, value) => sum + value, 0n);
  const allocated = eligible.map(row => row.numerator / denominator);
  let pennies = total - allocated.reduce((sum, value) => sum + value, 0n);
  const remainderOrder = eligible.map((row, index) => ({ index, remainder: row.numerator % denominator }))
    .sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const row of remainderOrder) {
    if (pennies === 0n) break;
    allocated[row.index] += 1n;
    pennies -= 1n;
  }
  const lines = eligible.map((row, index) => {
    // Largest fractional remainder allocation reconciles the display without negative salary lines.
    const adjustment = allocated[index] - displayRounded[index];
    return {
      salaryVersionId: row.period.id, monthlyBase: centsToMoney(row.period.cents),
      eligibleFrom: dateFromDay(row.from), eligibleTo: dateFromDay(row.to), eligibleDays: row.days,
      exactMinorUnitNumerator: row.numerator.toString(), exactDenominator: daysInMonth,
      roundedDisplayAmount: centsToMoney(displayRounded[index]), roundingAdjustment: centsToMoney(adjustment),
      amount: centsToMoney(displayRounded[index] + adjustment),
    };
  });
  return {
    month: input.month, daysInMonth, total: centsToMoney(total), lines,
    roundingPolicy: "MONTH_TOTAL_HALF_UP" as const,
    roundingAllocation: "LARGEST_REMAINDER_CHRONOLOGICAL_TIEBREAK" as const,
    roundingAdjustment: centsToMoney(difference),
  };
}
