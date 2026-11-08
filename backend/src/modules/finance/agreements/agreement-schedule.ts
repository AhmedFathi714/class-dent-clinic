import { MONEY_NUMERIC_12_2_MAX_CENTS, centsToMoney, moneyToCents, normalizeMoneyWithin } from '../../../shared/money'

export type PricingMethod = 'FIXED_MONTHLY' | 'AGREED_TOTAL'
export type FinalDueType = 'NONE' | 'FIXED_DATE' | 'MILESTONE'
export type PaymentMode = 'FULL_PAYMENT' | 'DOWN_PAYMENT_INSTALLMENTS'
export type DueBasis = 'CALENDAR_DATE' | 'QUALIFYING_ATTENDANCE'

export interface AgreementScheduleInput {
  pricingMethod: PricingMethod
  paymentMode?: unknown
  dueBasis?: unknown
  agreedTotal?: unknown
  downPaymentAmount?: unknown
  downPaymentPercentage?: unknown
  downPaymentDueDate?: unknown
  firstInstallmentDate?: unknown
  monthlyInstallmentCount?: unknown
  monthlyInstallmentAmount?: unknown
  finalPaymentAmount?: unknown
  finalDueType?: unknown
  finalDueDate?: unknown
  finalMilestoneCode?: unknown
}

export interface ScheduleRow {
  type: 'DOWN_PAYMENT' | 'MONTHLY_INSTALLMENT' | 'FINAL_PAYMENT'
  sequence: number
  label: string
  amount: string
  dueType: 'DATE' | 'MILESTONE' | 'ATTENDANCE'
  dueDate: string | null
  milestoneCode: string | null
}

export interface AgreementCalculation {
  pricingMethod: PricingMethod
  paymentMode: PaymentMode
  dueBasis: DueBasis
  agreedTotal: string
  downPaymentAmount: string
  downPaymentPercentage: string | null
  downPaymentDueDate: string | null
  firstInstallmentDate: string | null
  monthlyInstallmentCount: number
  monthlyInstallmentAmount: string | null
  monthlyAnchorDay: number | null
  finalPaymentAmount: string
  finalDueType: FinalDueType
  finalDueDate: string | null
  finalMilestoneCode: string | null
  rows: ScheduleRow[]
}

export class AgreementScheduleError extends Error {
  constructor(public readonly field: string, message = 'Invalid agreement schedule') { super(message) }
}

export function calculateAgreementSchedule(input: AgreementScheduleInput): AgreementCalculation {
  const paymentMode = oneOf(input.paymentMode, ['FULL_PAYMENT', 'DOWN_PAYMENT_INSTALLMENTS'] as const, 'paymentMode')
  if (paymentMode === 'FULL_PAYMENT') {
    if (input.pricingMethod !== 'AGREED_TOTAL') throw new AgreementScheduleError('pricingMethod')
    const total = positiveMoney(input.agreedTotal, 'agreedTotal')
    const dueDate = dateOnly(input.downPaymentDueDate, 'downPaymentDueDate')
    return {
      pricingMethod: 'AGREED_TOTAL', paymentMode, dueBasis: 'CALENDAR_DATE', agreedTotal: total,
      downPaymentAmount: total, downPaymentPercentage: null, downPaymentDueDate: dueDate,
      firstInstallmentDate: null, monthlyInstallmentCount: 0, monthlyInstallmentAmount: null,
      monthlyAnchorDay: null, finalPaymentAmount: '0.00', finalDueType: 'NONE',
      finalDueDate: null, finalMilestoneCode: null,
      rows: [{ type: 'DOWN_PAYMENT', sequence: 1, label: 'المبلغ الكامل المتفق عليه', amount: total, dueType: 'DATE', dueDate, milestoneCode: null }],
    }
  }
  const dueBasis = oneOf(input.dueBasis, ['CALENDAR_DATE', 'QUALIFYING_ATTENDANCE'] as const, 'dueBasis')
  const count = integer(input.monthlyInstallmentCount, 'monthlyInstallmentCount', 0, 120)
  const finalAmount = nonNegativeMoney(required(input.finalPaymentAmount, 'finalPaymentAmount'), 'finalPaymentAmount')
  const finalDueType = oneOf(input.finalDueType, ['NONE', 'FIXED_DATE', 'MILESTONE'] as const, 'finalDueType')
  if (finalDueType === 'MILESTONE') throw new AgreementScheduleError('finalDueType', 'Milestone final payments are not supported until an authorized case event exists')
  const finalDueDate = finalDueType === 'FIXED_DATE' ? dateOnly(input.finalDueDate, 'finalDueDate') : null
  if (moneyToCents(finalAmount) === 0n && finalDueType !== 'NONE') throw new AgreementScheduleError('finalPaymentAmount')
  if (moneyToCents(finalAmount) > 0n && finalDueType !== 'FIXED_DATE') throw new AgreementScheduleError('finalDueType')

  let total: string
  let down: string
  let percentage: string | null = null
  let monthly: string | null = null
  let monthlyCents: bigint[] = []

  if (input.pricingMethod === 'FIXED_MONTHLY') {
    total = positiveMoney(input.agreedTotal, 'agreedTotal')
    down = nonNegativeMoney(required(input.downPaymentAmount, 'downPaymentAmount'), 'downPaymentAmount')
    if (count < 1) throw new AgreementScheduleError('monthlyInstallmentCount')
    monthly = positiveMoney(input.monthlyInstallmentAmount, 'monthlyInstallmentAmount')
    const scheduledTotal = moneyToCents(down) + BigInt(count) * moneyToCents(monthly) + moneyToCents(finalAmount)
    if (scheduledTotal !== moneyToCents(total)) throw new AgreementScheduleError('agreedTotal', 'Schedule does not equal agreed total')
    monthlyCents = Array.from({ length: count }, () => moneyToCents(monthly!))
  } else if (input.pricingMethod === 'AGREED_TOTAL') {
    total = positiveMoney(input.agreedTotal, 'agreedTotal')
    const hasAmount = input.downPaymentAmount !== undefined && input.downPaymentAmount !== null && input.downPaymentAmount !== ''
    const hasPercentage = input.downPaymentPercentage !== undefined && input.downPaymentPercentage !== null && input.downPaymentPercentage !== ''
    if (hasAmount === hasPercentage) throw new AgreementScheduleError('downPaymentAmount', 'Choose a down-payment amount or percentage, not both')
    if (hasPercentage) {
      percentage = percentageValue(input.downPaymentPercentage)
      const hundredths = moneyToCents(percentage)
      down = centsToMoney((moneyToCents(total) * hundredths + 5000n) / 10000n)
    } else {
      down = nonNegativeMoney(input.downPaymentAmount, 'downPaymentAmount')
    }
    const remaining = moneyToCents(total) - moneyToCents(down) - moneyToCents(finalAmount)
    if (remaining < 0n) throw new AgreementScheduleError('agreedTotal')
    if (count === 0) {
      if (remaining !== 0n) throw new AgreementScheduleError('monthlyInstallmentCount', 'An upfront schedule must be fully represented by down/final payment')
    } else {
      if (remaining <= 0n) throw new AgreementScheduleError('monthlyInstallmentCount')
      const quotient = remaining / BigInt(count)
      const remainder = remaining % BigInt(count)
      if (quotient <= 0n) throw new AgreementScheduleError('monthlyInstallmentCount')
      monthlyCents = Array.from({ length: count }, (_, index) => quotient + (index === count - 1 ? remainder : 0n))
      monthly = centsToMoney(quotient)
    }
  } else {
    throw new AgreementScheduleError('pricingMethod')
  }

  if (moneyToCents(down) + moneyToCents(finalAmount) > moneyToCents(total)) throw new AgreementScheduleError('agreedTotal')
  const downDate = moneyToCents(down) > 0n ? dateOnly(input.downPaymentDueDate, 'downPaymentDueDate') : null
  const firstDate = count > 0 && input.firstInstallmentDate ? dateOnly(input.firstInstallmentDate, 'firstInstallmentDate') : null
  if (count > 0 && dueBasis === 'CALENDAR_DATE' && !firstDate) throw new AgreementScheduleError('firstInstallmentDate')
  const anchor = firstDate ? Number(firstDate.slice(8, 10)) : null
  const rows: ScheduleRow[] = []
  let sequence = 1
  if (moneyToCents(down) > 0n) rows.push({ type: 'DOWN_PAYMENT', sequence: sequence++, label: 'الدفعة المقدمة', amount: down, dueType: 'DATE', dueDate: downDate, milestoneCode: null })
  monthlyCents.forEach((amount, index) => rows.push({
    type: 'MONTHLY_INSTALLMENT', sequence: sequence++, label: `دفعة المتابعة ${index + 1}`,
    amount: centsToMoney(amount),
    dueType: dueBasis === 'QUALIFYING_ATTENDANCE' ? 'ATTENDANCE' : 'DATE',
    dueDate: dueBasis === 'QUALIFYING_ATTENDANCE' ? null : addAnchoredMonths(firstDate!, index, anchor!),
    milestoneCode: null,
  }))
  if (moneyToCents(finalAmount) > 0n) rows.push({ type: 'FINAL_PAYMENT', sequence: sequence++, label: 'الدفعة النهائية', amount: finalAmount, dueType: 'DATE', dueDate: finalDueDate, milestoneCode: null })
  const sum = rows.reduce((value, row) => value + moneyToCents(row.amount), 0n)
  if (sum !== moneyToCents(total)) throw new AgreementScheduleError('agreedTotal', 'Schedule does not equal agreed total')
  if (rows.length === 0) throw new AgreementScheduleError('agreedTotal')
  return { pricingMethod: input.pricingMethod, paymentMode, dueBasis, agreedTotal: total, downPaymentAmount: down, downPaymentPercentage: percentage, downPaymentDueDate: downDate, firstInstallmentDate: firstDate, monthlyInstallmentCount: count, monthlyInstallmentAmount: monthly, monthlyAnchorDay: anchor, finalPaymentAmount: finalAmount, finalDueType, finalDueDate, finalMilestoneCode: null, rows }
}

export function addAnchoredMonths(date: string, months: number, anchorDay = Number(date.slice(8, 10))): string {
  const [year, month] = date.split('-').map(Number)
  const targetIndex = year * 12 + (month - 1) + months
  const targetYear = Math.floor(targetIndex / 12)
  const targetMonth = targetIndex % 12
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(Math.min(anchorDay, lastDay)).padStart(2, '0')}`
}

function dateOnly(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AgreementScheduleError(field)
  const [year, month, day] = value.split('-').map(Number)
  const valid = new Date(Date.UTC(year, month - 1, day))
  if (valid.getUTCFullYear() !== year || valid.getUTCMonth() !== month - 1 || valid.getUTCDate() !== day) throw new AgreementScheduleError(field)
  return value
}

function integer(value: unknown, field: string, min: number, max: number): number {
  const number = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : Number.NaN
  if (!Number.isInteger(number) || number < min || number > max) throw new AgreementScheduleError(field)
  return number
}

function nonNegativeMoney(value: unknown, field: string): string {
  try { const amount = normalizeMoneyWithin(value, MONEY_NUMERIC_12_2_MAX_CENTS); if (moneyToCents(amount) < 0n) throw new Error(); return amount } catch { throw new AgreementScheduleError(field) }
}

function positiveMoney(value: unknown, field: string): string {
  const amount = nonNegativeMoney(value, field)
  if (moneyToCents(amount) <= 0n) throw new AgreementScheduleError(field)
  return amount
}

function percentageValue(value: unknown): string {
  const amount = positiveMoney(value, 'downPaymentPercentage')
  if (moneyToCents(amount) > 10000n) throw new AgreementScheduleError('downPaymentPercentage')
  return amount
}

function oneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) throw new AgreementScheduleError(field)
  return value as T[number]
}

function required(value: unknown, field: string): unknown {
  if (value === undefined || value === null || value === '') throw new AgreementScheduleError(field)
  return value
}
