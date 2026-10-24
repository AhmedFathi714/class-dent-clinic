export type BaseSalaryPreviewData = {
  status: 'PREVIEW_ONLY' | 'UNAVAILABLE'
  postingAllowed: false
  reason?: string
  calculation?: {
    total: string
    daysInMonth: number
    roundingAdjustment: string
    lines: { salaryVersionId: string; monthlyBase: string; eligibleFrom: string; eligibleTo: string; eligibleDays: number; amount: string; roundingAdjustment: string }[]
  }
}

const reasons: Record<string, string> = {
  MISSING_HIRE_DATE: 'سجّل تاريخ التعيين الأول؛ مش هنفترض شهر كامل.',
  EMPLOYMENT_DATES_REQUIRE_REVIEW: 'تواريخ انتهاء الاستحقاق تحتاج مراجعة؛ حالة الموظف وحدها مش تاريخ انتهاء خدمة.',
  NO_SALARY_PERIOD: 'مفيش راتب ساري في الفترة دي.',
  SALARY_HISTORY_REQUIRES_REVIEW: 'راجع تواريخ نسخ الراتب قبل حساب الأساسي.',
}

export function BaseSalaryPreview({ name, preview }: { name: string; preview: BaseSalaryPreviewData }) {
  const calculation = preview.calculation
  return <details className="rounded-xl border border-black/10 bg-white p-3">
    <summary className="cursor-pointer font-bold">{name} — {calculation ? `${calculation.total} EGP` : 'المعاينة غير متاحة'}</summary>
    {!calculation ? <p className="mt-2 text-sm">{reasons[preview.reason ?? ''] ?? 'بيانات الاستحقاق تحتاج مراجعة.'}</p> : <>
      <p className="mt-2 text-xs text-ink-500">أيام الشهر الفعلية: {calculation.daysInMonth}. الحساب بيتجمع بدقة، وبعدها الإجمالي بيتقرب مرة واحدة لأقرب قرش. مفيش خصومات حضور أو إضافي تلقائي.</p>
      {calculation.lines.map(line => <div key={line.salaryVersionId} className="mt-3 border-t border-black/10 pt-2 text-sm">
        <p>{line.eligibleFrom} — {line.eligibleTo}</p>
        <p>أساسي {line.monthlyBase} EGP × {line.eligibleDays} ÷ {calculation.daysInMonth}</p>
        <p>نصيب الفترة بعد توزيع التقريب: <b>{line.amount} EGP</b></p>
        <p className="text-xs text-ink-500">فرق التقريب الموزع: {line.roundingAdjustment} EGP</p>
      </div>)}
      <p className="mt-3 font-bold">إجمالي الأساسي قبل الاعتماد: {calculation.total} EGP</p>
      <p className="mt-1 text-xs text-ink-500">المعاينة لا تخصم دفعات قديمة ولا تعتبر تاريخ الدفع هو شهر الاستحقاق.</p>
    </>}
  </details>
}
