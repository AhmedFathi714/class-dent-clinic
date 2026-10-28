import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageCircle, Phone, Plus, RefreshCw, Search, ShieldCheck, UserRoundCheck, X } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Input } from '../../../shared/components/ui/Input'
import { useDebouncedValue } from '../../../shared/hooks/useDebouncedValue'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi } from '../../patients/api/patientApi'
import { crmApi, CrmApiError, type Lead, type LeadOutcome, type LeadStatus } from '../api/crmApi'
import { followUpTiming, formatLeadDate, leadChannelLabel, leadOutcomeLabel, leadStatusLabel } from '../model/leadPresentation'

const statusClass: Record<LeadStatus, string> = {
  NEW: 'bg-indigo-50 text-indigo-700', ACTIVE: 'bg-gold-400/15 text-gold-700',
  CONVERTED: 'bg-success/10 text-success', CLOSED: 'bg-black/[0.06] text-ink-600',
}

const contactRestrictionLabel: Record<Exclude<Lead['contactRestrictionReason'], null>, string> = {
  IDENTITY_UNVERIFIED: 'الهوية تحتاج تأكيدًا',
  IDENTITY_AMBIGUOUS: 'الرقم مرتبط بطلب عدم تواصل — مراجعة Owner مطلوبة',
  DO_NOT_CONTACT: 'ممنوع التواصل',
}

export function CallCenterLeadsPage() {
  const { accessToken, authorizationScopeKey, can } = useAuth()
  const navigate = useNavigate()
  const client = useQueryClient()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<LeadStatus | ''>('')
  const [followUp, setFollowUp] = useState<'UPCOMING' | 'OVERDUE' | ''>('')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const debounced = useDebouncedValue(search.trim(), 300)
  const list = useQuery({
    queryKey: ['crm-leads', debounced, status, followUp, page, authorizationScopeKey],
    queryFn: () => crmApi.list(accessToken!, { search: debounced || undefined, status: status || undefined, followUp: followUp || undefined, page }),
    enabled: Boolean(accessToken),
  })
  const recognition = useQuery({
    queryKey: ['crm-recognition', debounced, authorizationScopeKey],
    queryFn: () => crmApi.recognize(accessToken!, { query: debounced }),
    enabled: Boolean(accessToken && debounced.length >= 2),
  })
  const refresh = async () => client.invalidateQueries({ queryKey: ['crm-leads'] })

  return <div className="page-container">
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-3xl font-bold text-ink-950">العملاء المحتملون</h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-500">سجل التواصل قبل إنشاء ملف مريض. الحجز، الحضور والدفع يظلوا خطوات مستقلة.</p>
      </div>
      {can('leads.create') && <Button variant="gold" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>عميل محتمل جديد</Button>}
    </header>

    <Card className="mt-5 p-4">
      <div className="grid gap-3 lg:grid-cols-[minmax(220px,1fr)_180px_180px_auto] lg:items-end">
        <Input search label="بحث سريع" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} placeholder="الاسم أو رقم الهاتف" />
        <label className="block text-sm font-medium text-ink-700">الحالة<select className="field mt-2" value={status} onChange={(event) => { setStatus(event.target.value as LeadStatus | ''); setPage(1) }}><option value="">كل الحالات</option>{Object.entries(leadStatusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="block text-sm font-medium text-ink-700">المتابعة<select className="field mt-2" value={followUp} onChange={(event) => { setFollowUp(event.target.value as typeof followUp); setPage(1) }}><option value="">الكل</option><option value="OVERDUE">متأخرة</option><option value="UPCOMING">قادمة</option></select></label>
        <Button variant="secondary" icon={<RefreshCw className="size-4" />} onClick={() => void list.refetch()}>تحديث</Button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink-500"><span>متابعات العملاء المحتملين هنا.</span><Link className="font-bold text-gold-700 underline-offset-4 hover:underline" to="/call-center/followups">فتح متابعات المرضى وطلبات الأطباء</Link></div>
    </Card>

    {debounced.length >= 2 && recognition.data && <Card className="mt-4 p-4" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold">التعرّف على الشخص</h2><p className="mt-1 text-xs text-ink-500">نتائج المرضى والعملاء المصرح بها في فروعك. أكّد الهوية قبل التواصل أو الحجز.</p></div>{recognition.data.requiresIdentityConfirmation && <span className="rounded-full bg-warning/10 px-3 py-1 text-xs font-bold text-warning">رقم مشترك — تأكيد الهوية مطلوب</span>}</div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{recognition.data.items.slice(0, 6).map((item) => <button type="button" key={`${item.kind}-${item.id}`} className="focus-ring min-h-20 min-w-0 rounded-xl border border-black/[0.07] bg-white p-3 text-right hover:border-gold-400/60" onClick={() => item.kind === 'LEAD' ? setSelectedId(item.id) : navigate(`/patients/${item.id}`)}><span className="block truncate font-bold">{item.fullName}</span><span className="mt-1 block text-xs text-ink-500"><bdi dir="ltr">{item.phone}</bdi> · {item.displayReference ?? (item.kind === 'PATIENT' ? 'ملف لم يصدر بعد' : 'عميل محتمل')}</span>{item.dateOfBirth && <span className="mt-1 block text-xs text-ink-500">تاريخ الميلاد: <bdi dir="ltr">{item.dateOfBirth}</bdi></span>}{item.contactRestricted && <span className="mt-2 block text-xs font-bold text-danger">التواصل الصادر متوقف لحين المراجعة</span>}</button>)}</div>
    </Card>}

    <div className="mt-5 grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      <section className="min-w-0 space-y-3" aria-label="قائمة العملاء المحتملين">
        {list.isLoading && <Card className="p-10 text-center text-sm text-ink-500">جاري تحميل العملاء المحتملين…</Card>}
        {list.isError && <Card className="p-8 text-center"><p className="text-sm font-bold text-danger">تعذر تحميل القائمة.</p><Button className="mt-3" variant="secondary" onClick={() => void list.refetch()}>إعادة المحاولة</Button></Card>}
        {list.data?.items.map((lead) => <LeadRow key={lead.id} lead={lead} selected={selectedId === lead.id} onSelect={() => setSelectedId(lead.id)} />)}
        {list.data && list.data.items.length === 0 && <Card className="p-10 text-center"><Search className="mx-auto size-6 text-ink-400" /><p className="mt-3 font-bold">لا توجد نتائج مطابقة</p><p className="mt-1 text-sm text-ink-500">غيّر البحث أو سجّل عميلًا محتملًا جديدًا.</p></Card>}
        {list.data && list.data.totalPages > 1 && <nav className="flex items-center justify-between rounded-2xl border border-black/[0.055] bg-cream-50 p-3" aria-label="صفحات العملاء المحتملين"><Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => { setSelectedId(null); setPage((current) => current - 1) }}>السابق</Button><span className="text-sm font-bold text-ink-600">صفحة {page} من {list.data.totalPages}</span><Button size="sm" variant="secondary" disabled={page >= list.data.totalPages} onClick={() => { setSelectedId(null); setPage((current) => current + 1) }}>التالي</Button></nav>}
      </section>
      <aside className="min-w-0 xl:sticky xl:top-5 xl:self-start">
        {selectedId ? <LeadDetails leadId={selectedId} onChanged={refresh} onClose={() => setSelectedId(null)} /> : <Card className="p-8 text-center text-sm text-ink-500"><UserRoundCheck className="mx-auto size-7 text-gold-500" /><p className="mt-3 font-bold text-ink-700">اختر عميلًا لعرض سجل التواصل والإجراءات</p></Card>}
      </aside>
    </div>
    {creating && <CreateLeadPanel onClose={() => setCreating(false)} onCreated={async (lead) => { setCreating(false); await refresh(); setSelectedId(lead.id) }} />}
  </div>
}

function LeadRow({ lead, selected, onSelect }: { lead: Lead; selected: boolean; onSelect: () => void }) {
  const timing = followUpTiming(lead.nextFollowUpAt)
  return <button type="button" onClick={onSelect} className={`focus-ring w-full rounded-2xl border bg-cream-50 p-4 text-right shadow-soft transition ${selected ? 'border-gold-400' : 'border-black/[0.055] hover:border-gold-400/50'}`}>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><p className="truncate font-bold text-ink-950">{lead.fullName}</p><p className="mt-1 text-sm text-ink-500"><bdi dir="ltr">{lead.phone}</bdi> · {lead.acquisitionSource}</p></div>
      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${statusClass[lead.status]}`}>{leadStatusLabel[lead.status]}</span>
    </div>
    <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-ink-500">
      <span>آخر تحديث: {formatLeadDate(lead.updatedAt)}</span>
      <span>المسؤول: {lead.assignedEmployeeName ?? 'غير مسند'}</span>
      {lead.latestOutcome && <span>آخر نتيجة: {leadOutcomeLabel[lead.latestOutcome]}</span>}
      {timing !== 'NONE' && <span className={timing === 'OVERDUE' ? 'font-bold text-danger' : 'font-bold text-gold-700'}>{timing === 'OVERDUE' ? 'متابعة متأخرة' : 'متابعة قادمة'} · {formatLeadDate(lead.nextFollowUpAt)}</span>}
      {lead.followUpReason && <span className="basis-full">السبب: {lead.followUpReason}</span>}
    </div>
  </button>
}

function LeadDetails({ leadId, onChanged, onClose }: { leadId: string; onChanged: () => Promise<unknown>; onClose: () => void }) {
  const { accessToken, authorizationScopeKey, can, currentUser } = useAuth()
  const navigate = useNavigate()
  const client = useQueryClient()
  const [showContact, setShowContact] = useState(false)
  const [showConvert, setShowConvert] = useState(false)
  const [showClose, setShowClose] = useState(false)
  const [showRestore, setShowRestore] = useState(false)
  const detail = useQuery({ queryKey: ['crm-lead', leadId, authorizationScopeKey], queryFn: () => crmApi.get(accessToken!, leadId), enabled: Boolean(accessToken) })
  const assignees = useQuery({ queryKey: ['crm-lead-assignees', authorizationScopeKey], queryFn: () => crmApi.assignees(accessToken!), enabled: Boolean(accessToken && can('leads.update')) })
  const closeMutation = useMutation({ mutationFn: ({ reason, version }: { reason: string; version: number }) => crmApi.close(accessToken!, leadId, reason, version), onSuccess: async () => { await client.invalidateQueries({ queryKey: ['crm-lead', leadId] }); await onChanged() } })
  const reopenMutation = useMutation({ mutationFn: (version: number) => crmApi.reopen(accessToken!, leadId, version), onSuccess: async () => { await client.invalidateQueries({ queryKey: ['crm-lead', leadId] }); await onChanged() } })
  const assignMutation = useMutation({ mutationFn: ({ employeeId, version }: { employeeId: string | null; version: number }) => crmApi.update(accessToken!, leadId, { assignedEmployeeId: employeeId, expectedVersion: version }), onSuccess: async () => { await client.invalidateQueries({ queryKey: ['crm-lead', leadId] }); await onChanged() } })
  if (detail.isLoading) return <Card className="p-8 text-center text-sm text-ink-500">جاري تحميل التفاصيل…</Card>
  if (detail.isError || !detail.data) return <Card className="p-8 text-center"><p className="text-sm font-bold text-danger">تعذر تحميل التفاصيل أو لم تعد مصرحًا بها.</p><Button className="mt-3" variant="secondary" onClick={() => void detail.refetch()}>إعادة المحاولة</Button></Card>
  const lead = detail.data.lead
  return <Card className="overflow-hidden">
    <div className="border-b border-black/[0.06] p-5"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h2 className="break-words text-xl font-bold">{lead.fullName}</h2><p className="mt-1 text-sm text-ink-500"><bdi dir="ltr">{lead.phone}</bdi>{lead.secondaryPhone && <> · <bdi dir="ltr">{lead.secondaryPhone}</bdi></>}</p></div><Button size="icon" variant="ghost" icon={<X className="size-4" />} aria-label="إغلاق التفاصيل" onClick={onClose} /></div>
      <div className="mt-4 flex flex-wrap gap-2"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${statusClass[lead.status]}`}>{leadStatusLabel[lead.status]}</span>{lead.contactRestricted && lead.contactRestrictionReason && <span className="rounded-full bg-danger/10 px-2.5 py-1 text-xs font-bold text-danger">{contactRestrictionLabel[lead.contactRestrictionReason]}</span>}</div>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm"><dt className="text-ink-500">المصدر</dt><dd>{lead.acquisitionSource}</dd><dt className="text-ink-500">المتابعة القادمة</dt><dd>{formatLeadDate(lead.nextFollowUpAt)}</dd>{lead.closedReason && <><dt className="text-ink-500">سبب الإغلاق</dt><dd>{lead.closedReason}</dd></>}</dl>
      {can('leads.update') && <label className="mt-4 block text-sm font-medium text-ink-700">المسؤول عن المتابعة<select className="field mt-2" value={lead.assignedEmployeeId ?? ''} disabled={assignMutation.isPending} onChange={(event) => assignMutation.mutate({ employeeId: event.target.value || null, version: lead.version })}><option value="">غير مسند</option>{assignees.data?.filter((employee) => employee.branchIds.includes(lead.branchId)).map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}</select></label>}
      {assignMutation.isError && <ErrorMessage error={assignMutation.error} />}
    </div>
    <div className="flex flex-wrap gap-2 p-4">
      {can('leads.communicate') && ['NEW', 'ACTIVE'].includes(lead.status) && <Button size="sm" variant="gold" icon={<Phone className="size-4" />} onClick={() => setShowContact(true)}>تسجيل تواصل</Button>}
      {can('leads.convert') && ['NEW', 'ACTIVE'].includes(lead.status) && !lead.contactRestricted && <Button size="sm" variant="gold" icon={<UserRoundCheck className="size-4" />} onClick={() => navigate('/call-center/booking', { state: { patient: { id: lead.id, fullName: lead.fullName, fileNumber: null, phone: lead.phone }, lead: { id: lead.id, version: lead.version, mode: 'CREATE_NEW' } } })}>حجز وتحويل تلقائي</Button>}
      {can('leads.convert') && ['NEW', 'ACTIVE'].includes(lead.status) && <Button size="sm" variant="secondary" icon={<UserRoundCheck className="size-4" />} onClick={() => setShowConvert(true)}>تحويل لمريض</Button>}
      {lead.status === 'CONVERTED' && lead.patientId && <><Button size="sm" variant="secondary" onClick={() => navigate(`/patients/${lead.patientId}`)}>فتح ملف المريض</Button><Button size="sm" variant="gold" onClick={() => navigate('/call-center/booking', { state: { patient: { id: lead.patientId, fullName: lead.fullName, fileNumber: null, phone: lead.phone }, lead: { id: lead.id, version: lead.version, mode: 'EXISTING' } } })}>حجز موعد</Button></>}
      {lead.contactRestricted && currentUser?.roles.includes('OWNER') && <Button size="sm" variant="secondary" icon={<ShieldCheck className="size-4" />} onClick={() => setShowRestore(true)}>توثيق موافقة جديدة</Button>}
      {can('leads.close') && ['NEW', 'ACTIVE'].includes(lead.status) && <Button size="sm" variant="danger" disabled={closeMutation.isPending} onClick={() => setShowClose(true)}>إغلاق المتابعة</Button>}
      {can('leads.reopen') && lead.status === 'CLOSED' && !lead.contactRestricted && <Button size="sm" variant="secondary" disabled={reopenMutation.isPending} onClick={() => reopenMutation.mutate(lead.version)}>إعادة فتح المتابعة</Button>}
    </div>
    <section className="border-t border-black/[0.06] p-5"><h3 className="font-bold">سجل التواصل</h3><div className="mt-3 space-y-3">{detail.data.communications.map((item) => <div key={item.id} className="rounded-xl bg-white p-3 text-sm"><div className="flex flex-wrap justify-between gap-2"><b>{leadOutcomeLabel[item.outcome]}</b><span className="text-xs text-ink-500">{item.direction === 'INBOUND' ? 'وارد' : 'صادر'} · {leadChannelLabel[item.channel]} · {formatLeadDate(item.occurredAt)}</span></div>{item.note && <p className="mt-2 break-words text-ink-600">{item.note}</p>}{item.nextFollowUpAt && <p className="mt-2 text-xs font-bold text-gold-700">المتابعة: {formatLeadDate(item.nextFollowUpAt)}</p>}</div>)}{detail.data.communications.length === 0 && <p className="rounded-xl bg-white p-4 text-center text-sm text-ink-500">لم يتم تسجيل تواصل بعد.</p>}</div></section>
    {showContact && <ContactPanel lead={lead} onClose={() => setShowContact(false)} onSaved={async () => { setShowContact(false); await detail.refetch(); await onChanged() }} />}
    {showConvert && <ConvertPanel lead={lead} onClose={() => setShowConvert(false)} onConverted={async (patient) => { setShowConvert(false); await detail.refetch(); await onChanged(); navigate('/call-center/booking', { state: { patient, lead: { id: lead.id, version: lead.version + 1, mode: 'EXISTING' } } }) }} />}
    {showRestore && <RestoreConsentPanel lead={lead} onClose={() => setShowRestore(false)} onSaved={async () => { setShowRestore(false); await detail.refetch(); await onChanged() }} />}
    {showClose && <CloseLeadPanel pending={closeMutation.isPending} error={closeMutation.error} onClose={() => setShowClose(false)} onConfirm={(reason) => closeMutation.mutate({ reason, version: lead.version }, { onSuccess: () => setShowClose(false) })} />}
  </Card>
}

function CloseLeadPanel({ pending, error, onClose, onConfirm }: { pending: boolean; error: Error | null; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  return <Panel title="إغلاق متابعة العميل" subtitle="سيبقى سجل التواصل محفوظًا، ويمكن إعادة فتح المتابعة لاحقًا ما لم يطلب العميل إيقاف التواصل." onClose={onClose}>
    <label className="block text-sm font-medium text-ink-700">سبب الإغلاق<textarea autoFocus className="field mt-2 min-h-28" required minLength={2} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
    {error && <ErrorMessage error={error} />}
    <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>إلغاء</Button><Button variant="danger" disabled={pending || reason.trim().length < 2} onClick={() => onConfirm(reason.trim())}>{pending ? 'جاري الإغلاق…' : 'تأكيد الإغلاق'}</Button></div>
  </Panel>
}

function CreateLeadPanel({ onClose, onCreated }: { onClose: () => void; onCreated: (lead: Lead) => Promise<void> }) {
  const { accessToken, currentUser, authorizationScopeKey } = useAuth()
  const [form, setForm] = useState({ fullName: '', phone: '', acquisitionSource: '', acquisitionNote: '', branchId: currentUser!.branches[0]?.id ?? '', assignedEmployeeId: '', identityConfirmed: false })
  const [duplicates, setDuplicates] = useState<string[]>([])
  const [createdLead, setCreatedLead] = useState<Lead | null>(null)
  const [key] = useState(() => crypto.randomUUID())
  const assignees = useQuery({ queryKey: ['crm-lead-assignees', authorizationScopeKey], queryFn: () => crmApi.assignees(accessToken!), enabled: Boolean(accessToken) })
  const mutation = useMutation({ mutationFn: () => crmApi.create(accessToken!, { ...form, assignedEmployeeId: form.assignedEmployeeId || undefined, idempotencyKey: key }), onSuccess: async (result) => { const matches = result.duplicateCandidates.map((candidate) => `${candidate.type === 'PATIENT' ? 'مريض' : 'عميل محتمل'}: ${candidate.fullName} · ${candidate.phone}`); setDuplicates(matches); if (matches.length > 0) setCreatedLead(result.lead); else await onCreated(result.lead) } })
  return <Panel title="عميل محتمل جديد" subtitle="لن يتم إنشاء ملف مريض أو حجز أو مديونية من هذه الخطوة." onClose={onClose}>
    <form onSubmit={(event) => { event.preventDefault(); if (!createdLead) mutation.mutate() }}><fieldset disabled={Boolean(createdLead)}><div className="grid gap-4 sm:grid-cols-2"><Input label="الاسم الكامل" required minLength={2} maxLength={200} value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} /><Input label="رقم الهاتف" required inputMode="tel" minLength={7} maxLength={50} value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /><label className="block text-sm font-medium text-ink-700">الفرع<select className="field mt-2" required value={form.branchId} onChange={(event) => setForm({ ...form, branchId: event.target.value, assignedEmployeeId: '' })}>{currentUser?.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label><label className="block text-sm font-medium text-ink-700">المسؤول عن المتابعة<select className="field mt-2" value={form.assignedEmployeeId} onChange={(event) => setForm({ ...form, assignedEmployeeId: event.target.value })}><option value="">غير مسند</option>{assignees.data?.filter((employee) => employee.branchIds.includes(form.branchId)).map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}</select></label><Input label="مصدر التواصل" required minLength={2} maxLength={120} placeholder="Instagram، إحالة، إعلان…" value={form.acquisitionSource} onChange={(event) => setForm({ ...form, acquisitionSource: event.target.value })} /><Input label="ملاحظة المصدر" maxLength={1000} value={form.acquisitionNote} onChange={(event) => setForm({ ...form, acquisitionNote: event.target.value })} /></div><label className="mt-4 flex items-start gap-3 rounded-xl border border-gold-400/30 bg-gold-400/[0.06] p-3 text-sm"><input className="mt-1 size-4" type="checkbox" checked={form.identityConfirmed} onChange={(event) => setForm({ ...form, identityConfirmed: event.target.checked })} /><span><b>تم تأكيد أن البيانات تخص الشخص المقصود</b><span className="mt-1 block text-xs text-ink-500">تشابه الاسم أو الهاتف مجرد اقتراح للمراجعة، ولا يدمج الأشخاص أو يلغي منع التواصل.</span></span></label></fieldset>{duplicates.length > 0 && <div className="mt-4 rounded-xl bg-warning/10 p-3 text-sm"><b>تم حفظ العميل، ووجدنا نتائج مشابهة للمراجعة قبل التحويل:</b>{duplicates.map((item) => <p key={item} className="mt-1">{item}</p>)}</div>}{mutation.isError && <ErrorMessage error={mutation.error} />}<div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>{createdLead ? 'إغلاق' : 'إلغاء'}</Button>{createdLead ? <Button variant="gold" onClick={() => void onCreated(createdLead)}>راجعت النتائج — فتح السجل</Button> : <Button type="submit" variant="gold" disabled={mutation.isPending || !form.branchId || !form.identityConfirmed}>{mutation.isPending ? 'جاري الحفظ…' : 'حفظ العميل المحتمل'}</Button>}</div></form>
  </Panel>
}

function ContactPanel({ lead, onClose, onSaved }: { lead: Lead; onClose: () => void; onSaved: () => Promise<void> }) {
  const { accessToken } = useAuth()
  const [direction, setDirection] = useState<'INBOUND' | 'OUTBOUND'>(lead.contactRestricted ? 'INBOUND' : 'OUTBOUND')
  const [channel, setChannel] = useState<'CALL' | 'WHATSAPP'>('CALL')
  const [outcome, setOutcome] = useState<Exclude<LeadOutcome, 'BOOKED'>>('NO_ANSWER')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [followUpAt, setFollowUpAt] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const mutation = useMutation({ mutationFn: () => crmApi.communicate(accessToken!, lead.id, { direction, channel, outcome, reason: reason || undefined, note: note || undefined, nextFollowUpAt: outcome === 'FOLLOW_UP_REQUIRED' ? new Date(followUpAt).toISOString() : undefined, idempotencyKey: key, expectedVersion: lead.version }), onSuccess: onSaved })
  const outcomes: Array<{ value: Exclude<LeadOutcome, 'BOOKED'>; label: string }> = [{ value: 'NO_ANSWER', label: 'لم يرد' }, { value: 'NO_BOOKING', label: 'لم يتم الحجز' }, { value: 'FOLLOW_UP_REQUIRED', label: 'متابعة لاحقة' }, { value: 'DO_NOT_CONTACT', label: 'لا يرغب في التواصل' }]
  return <Panel title="تسجيل نتيجة التواصل" subtitle="النتيجة تُضاف للتاريخ ولا تستبدل المحاولات السابقة." onClose={onClose}>
    <fieldset><legend className="text-sm font-bold">اتجاه التواصل</legend><div className="mt-2 grid grid-cols-2 gap-2">{([{ value: 'INBOUND', label: 'اتصال وارد' }, { value: 'OUTBOUND', label: 'اتصال صادر' }] as const).map((item) => <button type="button" key={item.value} disabled={item.value === 'OUTBOUND' && lead.contactRestricted} className={`focus-ring min-h-11 rounded-xl border text-sm font-bold disabled:cursor-not-allowed disabled:opacity-45 ${direction === item.value ? 'border-gold-500 bg-gold-400/10' : 'border-black/10'}`} onClick={() => setDirection(item.value)}>{item.label}</button>)}</div>{lead.contactRestricted && <p className="mt-2 text-xs font-bold text-danger">الاتصال الصادر متوقف. يمكن تسجيل اتصال وارد، لكنه لا يُعيد الموافقة تلقائيًا.</p>}</fieldset>
    <div className="mt-4 grid grid-cols-2 gap-2">{(['CALL', 'WHATSAPP'] as const).map((value) => <button type="button" key={value} className={`focus-ring min-h-11 rounded-xl border text-sm font-bold ${channel === value ? 'border-gold-500 bg-gold-400/10' : 'border-black/10'}`} onClick={() => setChannel(value)}>{value === 'CALL' ? <Phone className="ml-2 inline size-4" /> : <MessageCircle className="ml-2 inline size-4" />}{leadChannelLabel[value]}</button>)}</div>
    <fieldset className="mt-4"><legend className="text-sm font-bold">النتيجة</legend><div className="mt-2 grid gap-2 sm:grid-cols-2">{outcomes.map((item) => <button type="button" key={item.value} className={`focus-ring min-h-11 rounded-xl border px-3 text-sm font-bold ${outcome === item.value ? 'border-gold-500 bg-gold-400/10' : 'border-black/10'}`} onClick={() => setOutcome(item.value)}>{item.label}</button>)}</div></fieldset>
    {(outcome === 'FOLLOW_UP_REQUIRED' || outcome === 'DO_NOT_CONTACT') && <Input className="mt-1" label={outcome === 'FOLLOW_UP_REQUIRED' ? 'سبب المتابعة' : 'سبب إيقاف التواصل'} required value={reason} onChange={(event) => setReason(event.target.value)} />}
    {outcome === 'FOLLOW_UP_REQUIRED' && <Input className="mt-1" label="موعد المتابعة" type="datetime-local" required value={followUpAt} onChange={(event) => setFollowUpAt(event.target.value)} />}
    <label className="mt-4 block text-sm font-medium text-ink-700">ملاحظة<textarea className="field mt-2 min-h-24" maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    {mutation.isError && <ErrorMessage error={mutation.error} />}<div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>إلغاء</Button><Button variant="gold" disabled={mutation.isPending || (outcome === 'FOLLOW_UP_REQUIRED' && (!reason.trim() || !followUpAt)) || (outcome === 'DO_NOT_CONTACT' && !reason.trim())} onClick={() => mutation.mutate()}>{mutation.isPending ? 'جاري الحفظ…' : 'حفظ المحاولة'}</Button></div>
  </Panel>
}

function RestoreConsentPanel({ lead, onClose, onSaved }: { lead: Lead; onClose: () => void; onSaved: () => Promise<void> }) {
  const { accessToken } = useAuth()
  const [form, setForm] = useState({ channel: 'ALL', reason: '', consentProviderName: lead.fullName, providerRelationship: 'نفس الشخص', contactPurpose: '', verificationMethod: '' })
  const [key] = useState(() => crypto.randomUUID())
  const mutation = useMutation({ mutationFn: () => crmApi.restoreContactConsent(accessToken!, lead.id, { ...form, idempotencyKey: key, expectedVersion: lead.version }), onSuccess: onSaved })
  const ready = Object.values(form).every((value) => value.trim().length >= 2)
  return <Panel title="توثيق موافقة جديدة للتواصل" subtitle="إجراء Owner حساس. الاتصال الوارد وحده لا يزيل الحظر." onClose={onClose}>
    <label className="block text-sm font-medium text-ink-700">القناة<select className="field mt-2" value={form.channel} onChange={(event) => setForm({ ...form, channel: event.target.value })}><option value="ALL">كل القنوات</option><option value="CALL">المكالمات فقط</option><option value="WHATSAPP">WhatsApp فقط</option></select></label>
    <div className="mt-3 grid gap-3 sm:grid-cols-2"><Input label="مقدم الموافقة" required maxLength={200} value={form.consentProviderName} onChange={(event) => setForm({ ...form, consentProviderName: event.target.value })} /><Input label="صفته" required maxLength={120} value={form.providerRelationship} onChange={(event) => setForm({ ...form, providerRelationship: event.target.value })} /><Input label="غرض التواصل" required maxLength={240} value={form.contactPurpose} onChange={(event) => setForm({ ...form, contactPurpose: event.target.value })} /><Input label="طريقة التحقق" required maxLength={240} value={form.verificationMethod} onChange={(event) => setForm({ ...form, verificationMethod: event.target.value })} /></div>
    <label className="mt-3 block text-sm font-medium text-ink-700">سبب إعادة الموافقة<textarea className="field mt-2 min-h-24" required maxLength={1000} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></label>
    {mutation.isError && <ErrorMessage error={mutation.error} />}
    <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>إلغاء</Button><Button variant="gold" disabled={mutation.isPending || !ready} onClick={() => mutation.mutate()}>{mutation.isPending ? 'جاري التوثيق…' : 'توثيق الموافقة'}</Button></div>
  </Panel>
}

function ConvertPanel({ lead, onClose, onConverted }: { lead: Lead; onClose: () => void; onConverted: (patient: { id: string; fullName: string; fileNumber: string | null; phone: string }) => Promise<void> }) {
  const { accessToken } = useAuth()
  const [search, setSearch] = useState(lead.phone)
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null)
  const [confirmDuplicate, setConfirmDuplicate] = useState(false)
  const debounced = useDebouncedValue(search.trim(), 250)
  const patients = useQuery({ queryKey: ['crm-conversion-patients', debounced], queryFn: () => patientApi.list(accessToken!, { q: debounced, page: 1, limit: 6, status: 'ACTIVE' }), enabled: debounced.length >= 2 })
  const mutation = useMutation({ mutationFn: () => crmApi.convert(accessToken!, lead.id, selectedPatientId ? { mode: 'EXISTING', patientId: selectedPatientId, expectedVersion: lead.version } : { mode: 'CREATE_NEW', allowPossibleDuplicate: confirmDuplicate, expectedVersion: lead.version }), onSuccess: (result) => onConverted(result.patient), onError: (error) => { if (error instanceof CrmApiError && error.code === 'POSSIBLE_PATIENT_DUPLICATE') setConfirmDuplicate(true) } })
  return <Panel title="تحويل لمريض" subtitle="راجع النتائج قبل إنشاء هوية جديدة. رقم الملف يصدر فقط عند أول Check-in مؤهل." onClose={onClose}>
    <Input search label="ابحث عن مريض موجود" value={search} onChange={(event) => { setSearch(event.target.value); setSelectedPatientId(null) }} placeholder="الاسم أو رقم الهاتف" />
    <div className="mt-3 space-y-2">{patients.data?.items.map((patient) => <button type="button" key={patient.id} onClick={() => setSelectedPatientId(patient.id)} className={`focus-ring min-h-12 w-full rounded-xl border p-3 text-right text-sm ${selectedPatientId === patient.id ? 'border-gold-500 bg-gold-400/10' : 'border-black/10'}`}><b>{patient.fullName}</b><span className="mr-2 text-ink-500"><bdi dir="ltr">{patient.phone}</bdi>{patient.fileNumber ? ` · ${patient.fileNumber}` : ''}</span></button>)}</div>
    {confirmDuplicate && !selectedPatientId && <p className="mt-3 rounded-xl bg-warning/10 p-3 text-sm font-bold text-warning">يوجد مريض مشابه. راجع النتائج، أو اضغط مرة أخرى لتأكيد إنشاء هوية جديدة منفصلة.</p>}
    {mutation.isError && !(mutation.error instanceof CrmApiError && mutation.error.code === 'POSSIBLE_PATIENT_DUPLICATE') && <ErrorMessage error={mutation.error} />}
    <div className="mt-5 flex flex-wrap justify-end gap-2"><Button variant="secondary" onClick={onClose}>إلغاء</Button><Button variant="gold" disabled={mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? 'جاري التحويل…' : selectedPatientId ? 'ربط بالمريض المختار' : confirmDuplicate ? 'تأكيد إنشاء مريض جديد' : 'إنشاء مريض جديد'}</Button></div>
  </Panel>
}

function Panel({ title, subtitle, onClose, children }: { title: string; subtitle: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-3" role="dialog" aria-modal="true"><Card className="max-h-[94dvh] w-full max-w-xl overflow-y-auto p-5"><div className="flex items-start justify-between gap-3"><div><h2 className="text-xl font-bold">{title}</h2><p className="mt-1 text-sm text-ink-500">{subtitle}</p></div><Button size="icon" variant="ghost" icon={<X className="size-4" />} aria-label="إغلاق" onClick={onClose} /></div><div className="mt-5">{children}</div></Card></div>
}

function ErrorMessage({ error }: { error: Error }) {
  const message = error instanceof CrmApiError && error.code === 'LEAD_VERSION_CONFLICT'
    ? 'تم تعديل السجل من شاشة أخرى. أغلق النافذة وحدّث الصفحة.'
    : error instanceof CrmApiError && error.code === 'LEAD_CONTACT_IDENTITY_AMBIGUOUS'
      ? 'نفس الرقم مرتبط بطلب سابق بعدم التواصل. يلزم Owner لمراجعة الهوية وتوثيق موافقة مستقلة قبل أي اتصال صادر.'
      : 'تعذر تنفيذ العملية. راجع البيانات وحاول مرة أخرى.'
  return <p role="alert" className="mt-3 rounded-xl bg-danger/[0.07] p-3 text-sm font-bold text-danger">{message}</p>
}
