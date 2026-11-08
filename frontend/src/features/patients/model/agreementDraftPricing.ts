export interface AgreementDraftPricingFields {
  paymentMode: 'FULL_PAYMENT' | 'DOWN_PAYMENT_INSTALLMENTS'
  total: string
  down: string
  downDate: string
  count: string
  monthly: string
  finalAmount: string
  finalDate: string
}

export type AgreementDraftPricingValidation =
  | { valid: true }
  | { valid: false; field: keyof AgreementDraftPricingFields; message: string }

export function validateAgreementDraftPricing(fields: AgreementDraftPricingFields): AgreementDraftPricingValidation {
  const total = cents(fields.total)
  if (total === null || total <= 0n) return invalid('total', 'اكتب إجمالي اتفاق صحيح وأكبر من صفر.')
  if (!dateOnly(fields.downDate)) {
    if (fields.paymentMode === 'FULL_PAYMENT') return invalid('downDate', 'حدد تاريخ استحقاق السداد الكامل.')
  }
  if (fields.paymentMode === 'FULL_PAYMENT') return { valid: true }

  const down = cents(fields.down)
  if (down === null || down < 0n) return invalid('down', 'اكتب الدفعة المقدمة صراحة، واكتب 0 لو مفيش دفعة مقدمة.')
  if (down > 0n && !dateOnly(fields.downDate)) return invalid('downDate', 'حدد تاريخ استحقاق الدفعة المقدمة.')
  if (!/^\d+$/.test(fields.count.trim())) return invalid('count', 'اكتب عدد الأقساط كرقم صحيح.')
  const count = Number(fields.count)
  if (!Number.isInteger(count) || count < 1 || count > 120) return invalid('count', 'عدد الأقساط لازم يكون من 1 إلى 120.')
  const monthly = cents(fields.monthly)
  if (monthly === null || monthly <= 0n) return invalid('monthly', 'اكتب قيمة قسط صحيحة وأكبر من صفر.')
  const finalAmount = cents(fields.finalAmount)
  if (finalAmount === null || finalAmount < 0n) return invalid('finalAmount', 'اكتب الدفعة النهائية صراحة، واكتب 0 لو مفيش دفعة نهائية.')
  if (finalAmount > 0n && !dateOnly(fields.finalDate)) return invalid('finalDate', 'حدد تاريخ استحقاق الدفعة النهائية.')
  if (down + BigInt(count) * monthly + finalAmount !== total) return invalid('total', 'إجمالي الاتفاق لازم يساوي الدفعة المقدمة + الأقساط + الدفعة النهائية بالضبط.')
  return { valid: true }
}

function cents(value: string): bigint | null {
  const text = value.trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
}

function dateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const candidate = new Date(Date.UTC(year, month - 1, day))
  return candidate.getUTCFullYear() === year && candidate.getUTCMonth() === month - 1 && candidate.getUTCDate() === day
}

function invalid(field: keyof AgreementDraftPricingFields, message: string): AgreementDraftPricingValidation {
  return { valid: false, field, message }
}
