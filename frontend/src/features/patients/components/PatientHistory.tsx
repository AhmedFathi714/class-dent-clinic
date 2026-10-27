import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Clock3 } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi } from '../api/patientApi'
import { FIELD_LABELS, formatArabicDateTime, GENDER_LABELS, HISTORY_LABELS } from '../model/patientPresentation'

function displayValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'غير مسجل'
  if (field === 'gender' && (value === 'male' || value === 'female')) return GENDER_LABELS[value]
  return String(value)
}

export function PatientHistory({ patientId }: { patientId: string }) {
  const { accessToken, authorizationScopeKey } = useAuth()
  const [page, setPage] = useState(1)
  const query = useQuery({
    queryKey: ['patient-history', patientId, page, authorizationScopeKey],
    queryFn: () => patientApi.history(accessToken!, patientId, page, 10),
    enabled: Boolean(accessToken),
  })

  if (query.isLoading) return <div className="space-y-3">{Array.from({ length: 3 }, (_, index) => <div key={index} className="h-28 animate-pulse rounded-2xl bg-black/[0.045]" />)}</div>
  if (query.isError) return <div className="rounded-2xl bg-danger/[0.06] p-5 text-sm text-danger">تعذر تحميل السجل الإداري. حاول مرة أخرى.</div>
  if (!query.data?.items.length) return <div className="rounded-2xl border border-dashed border-black/10 p-8 text-center"><Clock3 className="mx-auto size-6 text-ink-500" /><p className="mt-3 font-semibold">لا توجد أحداث إدارية مسجلة.</p></div>

  return (
    <div>
      <ol className="space-y-3">
        {query.data.items.map((item) => (
          <li key={item.id} className="relative rounded-2xl border border-black/[0.06] bg-white/55 p-5 pr-11 before:absolute before:right-5 before:top-6 before:size-2.5 before:rounded-full before:bg-gold-400">
            <h3 className="font-bold text-ink-950">{HISTORY_LABELS[item.type]}</h3>
            <p className="mt-1 text-sm text-ink-500">بواسطة {item.actor?.displayName ?? 'مستخدم غير متاح'}</p>
            <time className="number-ltr mt-1 block text-right text-xs text-ink-500">{formatArabicDateTime(item.occurredAt)}</time>
            {item.changes.length > 0 && <div className="mt-4 space-y-3 rounded-xl bg-ink-950/[0.025] p-4">{item.changes.map((change) => <div key={change.field} className="text-sm"><p className="font-semibold">{FIELD_LABELS[change.field] ?? 'بيانات المريض'}</p><p className="mt-1 text-xs leading-6 text-ink-500"><span>من: {displayValue(change.field, change.from)}</span><span className="mx-2 text-gold-500">←</span><span>إلى: {displayValue(change.field, change.to)}</span></p></div>)}</div>}
            {item.reason && <div className="mt-4 rounded-xl bg-warning/[0.07] px-4 py-3 text-sm"><span className="font-semibold">السبب:</span> {item.reason}</div>}
          </li>
        ))}
      </ol>
      {query.data.totalPages > 1 && <div className="mt-5 flex items-center justify-between"><Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>الأحدث</Button><span className="text-xs text-ink-500">صفحة {page} من {query.data.totalPages}</span><Button variant="secondary" size="sm" disabled={page >= query.data.totalPages} onClick={() => setPage((current) => current + 1)}>الأقدم</Button></div>}
    </div>
  )
}
