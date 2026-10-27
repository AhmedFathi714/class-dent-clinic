import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Plus, RefreshCw, UserRoundSearch } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Input } from '../../../shared/components/ui/Input'
import { useDebouncedValue } from '../../../shared/hooks/useDebouncedValue'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi } from '../api/patientApi'
import { PatientFormDialog } from './PatientFormDialog'
import { PatientStatusBadge } from './PatientStatusBadge'
import { patientFileLabel } from '../model/patientFile'

export function PatientQuickSearch({directoryPath='/patients',contextLabel='استقبال اليوم'}:{directoryPath?:string;contextLabel?:string}={}) {
  const { accessToken, authorizationScopeKey, can } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const returnTo = `${location.pathname}${location.search}`
  const [search, setSearch] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const normalizedSearch = search.trim()
  const debouncedSearch = useDebouncedValue(normalizedSearch, 320)
  const searchEligible = normalizedSearch.length >= 2
  const ready = searchEligible && debouncedSearch === normalizedSearch
  const isDebouncing = searchEligible && debouncedSearch !== normalizedSearch
  const query = useQuery({
    queryKey: ['patients', { q: debouncedSearch, page: 1, source: 'reception-quick-search' }, authorizationScopeKey],
    queryFn: () => patientApi.list(accessToken!, { q: debouncedSearch, page: 1, limit: 5 }),
    enabled: Boolean(accessToken) && ready,
  })

  return <>
    <section aria-labelledby="patient-quick-search-title" className="rounded-2xl border border-black/[0.06] bg-cream-50 p-5 shadow-soft sm:p-6">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end"><div><p className="mb-2 flex items-center gap-2 text-xs font-bold text-gold-500"><UserRoundSearch className="size-4" />بحث سريع</p><h2 id="patient-quick-search-title" className="section-title">ابحث عن مريض</h2><p className="section-description">افتح الملف مباشرة أو أضف مريضًا جديدًا إذا لم يكن مسجلًا.</p></div><Link to={directoryPath} className="focus-ring inline-flex items-center gap-1.5 self-start rounded-lg px-2 py-1 text-xs font-semibold text-gold-500 hover:bg-gold-400/[0.08]">فتح دليل المرضى <ArrowLeft className="size-3.5" /></Link></div>
      <div className="relative z-20 mt-5">
        <Input search aria-label={`البحث عن مريض من ${contextLabel}`} placeholder="ابحث عن مريض بالاسم، رقم الهاتف أو رقم الملف" value={search} onChange={(event) => setSearch(event.target.value)} />
        {normalizedSearch.length === 1 && <p className="mt-1.5 px-1 text-[11px] text-ink-400">اكتب حرفين على الأقل</p>}
        {searchEligible && <div className="absolute inset-x-0 top-[calc(100%+0.5rem)] overflow-hidden rounded-xl border border-black/[0.08] bg-cream-50 shadow-xl" aria-live="polite">
          {(isDebouncing || query.isLoading) && <p className="px-4 py-3 text-xs font-medium text-ink-500">جاري البحث...</p>}
          {!isDebouncing && query.isError && <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><p className="text-sm font-semibold text-ink-700">تعذر البحث عن المرضى. حاول مرة أخرى.</p><Button size="sm" variant="secondary" onClick={() => void query.refetch()} icon={<RefreshCw className="size-3.5" />}>إعادة المحاولة</Button></div>}
          {!isDebouncing && query.data && query.data.items.length > 0 && <div className="scrollbar-subtle max-h-72 divide-y divide-black/[0.06] overflow-y-auto">{query.data.items.map((patient) => <Link key={patient.id} to={`/patients/${patient.id}`} state={{ returnTo }} className="focus-ring flex min-h-16 flex-col justify-center gap-2 px-4 py-3 transition hover:bg-gold-400/[0.055] sm:flex-row sm:items-center sm:justify-between"><div><p className="text-sm font-bold text-ink-950">{patient.fullName}</p><p className="mt-1 text-xs text-ink-500">{patientFileLabel(patient.fileNumber)} · <span className="number-ltr">{patient.phone}</span></p></div><PatientStatusBadge status={patient.status} /></Link>)}</div>}
          {!isDebouncing && query.data && query.data.items.length === 0 && <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"><p className="text-sm font-semibold text-ink-700">لم يتم العثور على مريض مطابق</p>{can('patients.create') && <Button variant="gold" size="sm" onClick={() => setCreateOpen(true)} icon={<Plus className="size-4" />}>تسجيل شخص جديد</Button>}</div>}
        </div>}
      </div>
    </section>
    {createOpen && <PatientFormDialog mode="create" onClose={() => setCreateOpen(false)} onSaved={(patient) => navigate(`/patients/${patient.id}`)} onOpenExisting={(patientId) => navigate(`/patients/${patientId}`)} />}
  </>
}
