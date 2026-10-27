import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus, RefreshCw, UsersRound } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Input } from '../../../shared/components/ui/Input'
import { useDebouncedValue } from '../../../shared/hooks/useDebouncedValue'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi } from '../api/patientApi'
import { PatientFormDialog } from '../components/PatientFormDialog'
import { PatientListSkeleton } from '../components/PatientSkeletons'
import { PatientStatusBadge } from '../components/PatientStatusBadge'
import type { PatientStatus } from '../model/types'
import { TableToolbar } from '../../../shared/components/TableToolbar'
import { patientFileLabel } from '../model/patientFile'

const FILTERS: Array<{ value: PatientStatus | ''; label: string }> = [
  { value: '', label: 'الكل' }, { value: 'ACTIVE', label: 'نشط' }, { value: 'INACTIVE', label: 'غير نشط' },
]

export function PatientsPage() {
  const { accessToken, authorizationScopeKey, can } = useAuth()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebouncedValue(search.trim(), 320)
  const [status, setStatus] = useState<PatientStatus | ''>('')
  const [page, setPage] = useState(1)
  const [createOpen, setCreateOpen] = useState(false)
  useEffect(() => setPage(1), [debouncedSearch, status])
  const query = useQuery({
    queryKey: ['patients', { q: debouncedSearch, status, page }, authorizationScopeKey],
    queryFn: () => patientApi.list(accessToken!, { q: debouncedSearch || undefined, status: status || undefined, page, limit: 15 }),
    enabled: Boolean(accessToken),
  })

  return (
    <div className="page-container">
      <header className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
        <div><p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gold-500"><UsersRound className="size-4" />دليل المرضى</p><h1 className="text-3xl font-bold tracking-tight">المرضى</h1><p className="mt-2 text-sm leading-6 text-ink-500">ابحث عن المريض بالاسم أو رقم الهاتف أو رقم الملف.</p></div>
        {can('patients.create') && <Button variant="gold" onClick={() => setCreateOpen(true)} icon={<Plus className="size-4" />}>تسجيل شخص جديد</Button>}
      </header>

      <section className="mt-7"><TableToolbar active={Boolean(search||status)} onClear={()=>{setSearch('');setStatus('')}}><div className="min-w-56 flex-1"><Input search aria-label="البحث عن مريض" placeholder="الاسم، الهاتف أو رقم الملف" value={search} onChange={(event) => setSearch(event.target.value)} /></div><label className="text-xs font-bold">الحالة<select className="field mt-1 min-w-36" value={status} onChange={event=>setStatus(event.target.value as PatientStatus|'')} >{FILTERS.map(filter=><option key={filter.value||'all'} value={filter.value}>{filter.label}</option>)}</select></label></TableToolbar></section>

      <section className="mt-5">
        {query.isLoading && <PatientListSkeleton />}
        {query.isError && <div className="rounded-2xl border border-danger/15 bg-cream-50 p-8 text-center"><p className="font-bold">تعذر تحميل بيانات المرضى. حاول مرة أخرى.</p><Button variant="secondary" className="mt-4" onClick={() => void query.refetch()} icon={<RefreshCw className="size-4" />}>إعادة المحاولة</Button></div>}
        {query.data && query.data.items.length === 0 && <div className="rounded-2xl border border-dashed border-black/10 bg-cream-50 p-10 text-center"><UsersRound className="mx-auto size-8 text-ink-500/60" /><h2 className="mt-4 text-lg font-bold">{debouncedSearch || status ? 'لم نجد مريضًا مطابقًا لبحثك.' : 'لا يوجد مرضى مسجلون حتى الآن.'}</h2>{(debouncedSearch || status) && <p className="mt-2 text-sm text-ink-500">تأكد من الاسم أو رقم الهاتف أو رقم الملف.</p>}{can('patients.create') && <Button variant="gold" className="mt-5" onClick={() => setCreateOpen(true)} icon={<Plus className="size-4" />}>تسجيل شخص جديد</Button>}</div>}
        {query.data && query.data.items.length > 0 && <div className="overflow-hidden rounded-2xl border border-black/[0.055] bg-cream-50 shadow-soft">{query.data.items.map((patient) => <Link key={patient.id} to={`/patients/${patient.id}`} className="focus-ring grid gap-3 border-b border-black/[0.055] p-5 transition last:border-0 hover:bg-white/65 sm:grid-cols-[1fr_auto_auto] sm:items-center sm:gap-8"><div><h2 className="text-base font-bold">{patient.fullName}</h2><p className="number-ltr mt-1 text-right text-xs font-semibold text-gold-500">{patientFileLabel(patient.fileNumber)}</p></div><p className="number-ltr text-right text-sm font-medium text-ink-700">{patient.phone}</p><PatientStatusBadge status={patient.status} /></Link>)}</div>}
      </section>

      {query.data && query.data.totalPages > 1 && <nav className="mt-5 flex items-center justify-between" aria-label="صفحات المرضى"><Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)} icon={<ChevronRight className="size-4" />}>السابق</Button><span className="text-sm text-ink-500">صفحة {page} من {query.data.totalPages}</span><Button variant="secondary" size="sm" disabled={page >= query.data.totalPages} onClick={() => setPage((current) => current + 1)} icon={<ChevronLeft className="size-4" />}>التالي</Button></nav>}

      {createOpen && <PatientFormDialog mode="create" onClose={() => setCreateOpen(false)} onSaved={(patient) => navigate(`/patients/${patient.id}`)} onOpenExisting={(id) => navigate(`/patients/${id}`)} />}
    </div>
  )
}
