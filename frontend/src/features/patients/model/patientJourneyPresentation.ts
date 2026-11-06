export function visitAmountLabel(lines: Array<{ actualCharge?: string | null }>) {
  if (!lines.length || lines.some((line) => line.actualCharge == null)) return ''
  const total = lines.reduce((sum, line) => sum + Number(line.actualCharge), 0)
  return Number.isFinite(total) ? ` · ${total.toFixed(2)} ج.م` : ''
}
