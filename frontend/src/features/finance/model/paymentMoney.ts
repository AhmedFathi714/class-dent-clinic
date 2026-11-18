export const MAX_PAYMENT_PIASTRES = 999_999_999_999n

export function parsePaymentPiastres(value: string): bigint | null {
  const decimal = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value)
  if (!decimal || decimal[0] !== value) return null
  const [, whole, fraction = ''] = decimal
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
}

export function formatPaymentPiastres(piastres: bigint): string {
  const digits = piastres.toString().padStart(3, '0')
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`
}

export function totalPaymentPiastres(amounts: readonly string[]): bigint | null {
  let total = 0n
  for (const amount of amounts) {
    const piastres = parsePaymentPiastres(amount)
    if (piastres === null) return null
    total += piastres
  }
  return total
}

export function allocatePaymentPiastres<T extends { id: string }>(
  amount: bigint,
  sources: readonly T[],
  availableAmount: (source: T) => string,
): { id: string; amount: string }[] | null {
  if (amount <= 0n) return null
  let remaining = amount
  const allocations: { id: string; amount: string }[] = []
  for (const source of sources) {
    const available = parsePaymentPiastres(availableAmount(source))
    if (available === null) return null
    const applied = available < remaining ? available : remaining
    if (applied > 0n) allocations.push({ id: source.id, amount: formatPaymentPiastres(applied) })
    remaining -= applied
  }
  return remaining === 0n ? allocations : null
}
