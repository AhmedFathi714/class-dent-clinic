import { useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardList, Plus, Save, Stethoscope } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type TreatmentPlanItem, type VisitLine } from '../../journey/api/journeyApi'
import { patientApi, type DentalChartEvent } from '../../patients/api/patientApi'
import { DENTAL_SURFACE_LABELS, type DentalSurface } from '../../../shared/lib/userFacingLabels'
import { showSuccess } from '../../../shared/lib/notifications'
import { clinicalSurfaces, conditionSupportsSurfaces, EMPTY_FINDING_DRAFT } from '../model/dentalChartWorkflow'

const CONDITIONS: Array<{ value: DentalChartEvent['condition']; label: string }> = [
  { value: 'HEALTHY', label: 'سليم' }, { value: 'CARIES', label: 'تسوس' }, { value: 'FILLED', label: 'حشو قائم' },
  { value: 'MISSING', label: 'مفقود' }, { value: 'FRACTURE', label: 'كسر' }, { value: 'CROWN', label: 'تركيبة / تاج' },
  { value: 'ROOT_CANAL', label: 'علاج عصب سابق' }, { value: 'IMPLANT', label: 'زراعة' }, { value: 'OTHER', label: 'أخرى' },
]
const CONDITION_LABELS = Object.fromEntries(CONDITIONS.map((item) => [item.value, item.label])) as Record<DentalChartEvent['condition'], string>
const SURFACES = (Object.entries(DENTAL_SURFACE_LABELS) as Array<[DentalSurface, string]>).map(([value, label]) => ({ value, label }))
type ChartAction = 'condition' | 'plan' | 'performed' | null
type FindingDraft = { condition: DentalChartEvent['condition'] | ''; surfaces: DentalSurface[]; notes: string }

interface DentalChartProps {
  patientId: string
  visitId?: string
  readOnly?: boolean
  onAddToPlan?: (teeth: number[]) => void
  onAddPerformed?: (teeth: number[]) => void
  planEditor?: ReactNode
  performedEditor?: ReactNode
  currentPlanItems?: TreatmentPlanItem[]
  currentPerformedLines?: VisitLine[]
}

export function DentalChart({ patientId, visitId, readOnly = false, onAddToPlan, onAddPerformed, planEditor, performedEditor, currentPlanItems, currentPerformedLines }: DentalChartProps) {
  const { accessToken, authorizationScopeKey, can } = useAuth()
  const client = useQueryClient()
  const [selectedTeeth, setSelectedTeeth] = useState<number[]>([1])
  const [multiSelect, setMultiSelect] = useState(false)
  const [treatmentTooth,setTreatmentTooth] = useState<number|null>(null)
  const [action, setAction] = useState<ChartAction>(null)
  const [draft, setDraft] = useState<FindingDraft>(() => ({ ...EMPTY_FINDING_DRAFT }))
  const selectedTooth = selectedTeeth[0] ?? 1
  const targetTooth = selectedTeeth.length===1 ? selectedTeeth[0] : treatmentTooth!==null&&selectedTeeth.includes(treatmentTooth)?treatmentTooth:null
  const query = useQuery({ queryKey: ['dental-chart', patientId, authorizationScopeKey], queryFn: () => patientApi.dentalChart(accessToken!, patientId), enabled: Boolean(accessToken && can('patients.view_clinical')) })
  const journey = useQuery({ queryKey: ['patient-journey', patientId, authorizationScopeKey], queryFn: () => journeyApi.patientJourney(accessToken!, patientId), enabled: Boolean(accessToken && can('patients.view_clinical')) })
  const byTooth = useMemo(() => new Map(Array.from({ length: 32 }, (_, index) => {
    const toothNumber = index + 1
    return [toothNumber, (query.data ?? []).filter((event) => event.toothNumber === toothNumber)]
  })), [query.data])
  const selectedEvents = byTooth.get(selectedTooth) ?? []
  const findings = selectedEvents.filter((event) => event.eventType === 'FINDING')
  const currentFinding = findings[0]
  const historicalLinkedEvents = selectedEvents.filter((event) => event.eventType !== 'FINDING')
  const activePlan = journey.data?.treatmentPlans.find((plan) => plan.status === 'IN_PROGRESS' || plan.status === 'PROPOSED')
  const planItems = currentPlanItems ?? activePlan?.items ?? []
  const plannedForTooth = planItems.filter((item) => item.toothNumber === selectedTooth && item.executionStatus !== 'SKIPPED')
  const currentVisit = journey.data?.visits.find((item) => item.id === visitId)
  const previousPerformed = (journey.data?.visits ?? []).filter((item) => item.id !== visitId).flatMap((item) => item.serviceLines.filter((line) => line.toothNumbers?.includes(selectedTooth)).map((line) => ({ line, visit: item })))
  const currentPerformed = (currentPerformedLines ?? currentVisit?.serviceLines ?? []).filter((line) => line.toothNumbers?.includes(selectedTooth)).map((line) => ({ line, visit: currentVisit }))
  const performedForTooth = [...currentPerformed, ...previousPerformed]
  const surfaceRelevant = conditionSupportsSurfaces(draft.condition)
  const findingInvalid = !draft.condition || (draft.condition === 'OTHER' && !draft.notes.trim())
  const save = useMutation({
    mutationFn: () => Promise.all(selectedTeeth.map((toothNumber) => patientApi.addDentalChartEvent(accessToken!, patientId, { toothNumber, eventType: 'FINDING', condition: draft.condition as DentalChartEvent['condition'], surfaces: clinicalSurfaces(draft.condition as DentalChartEvent['condition'], draft.surfaces), notes: draft.notes.trim() || null, ...(visitId ? { visitId } : {}) }))),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['dental-chart', patientId] }); setAction(null); setDraft({ ...EMPTY_FINDING_DRAFT }); await showSuccess('تم تسجيل حالة السن وحفظها في التاريخ الإكلينيكي') },
  })

  if (!can('patients.view_clinical')) return null
  return <div data-testid="dental-chart-workspace" style={{ containerName: 'dental-workspace', containerType: 'inline-size' }}>
    <style>{`@container dental-workspace (min-width: 1050px) { .dental-workspace-grid { grid-template-columns: minmax(0, 2fr) minmax(320px, 1fr); } }`}</style>
    <div className="dental-workspace-grid grid gap-5">
      <Card className="min-w-0 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="section-title">خريطة الأسنان</h2><p className="section-description">اختر السن أولًا، ثم نفّذ الإجراء المطلوب فقط.</p></div><Button size="sm" variant={multiSelect ? 'gold' : 'secondary'} onClick={() => { setMultiSelect((current) => !current); setSelectedTeeth((current) => current.length ? [current[0]] : [1]); setAction(null) }}>{multiSelect ? 'إنهاء التحديد المتعدد' : 'اختيار عدة أسنان'}</Button></div>
        {query.isLoading ? <p className="mt-6 text-sm text-ink-500">جاري تحميل خريطة الأسنان…</p> : query.isError ? <p className="mt-6 text-sm text-danger">تعذر تحميل خريطة الأسنان.</p> : <div className="mt-6 overflow-x-auto pb-2"><div className="min-w-[720px] space-y-4" dir="ltr">
          {[[Array.from({ length: 8 }, (_, index) => 16 - index), Array.from({ length: 8 }, (_, index) => 8 - index)], [Array.from({ length: 8 }, (_, index) => 17 + index), Array.from({ length: 8 }, (_, index) => 25 + index)]].map((quadrants, archIndex) => <div key={archIndex} className="grid grid-cols-2 gap-3 border-b border-black/[0.06] pb-3 last:border-0 last:pb-0">{quadrants.map((quadrant, quadrantIndex) => <div key={quadrantIndex} className={`grid grid-cols-4 gap-1 sm:grid-cols-8 ${quadrantIndex === 0 ? 'border-r border-black/10 pr-2' : 'pl-2'}`}>{quadrant.map((tooth) => {
            const finding = byTooth.get(tooth)?.find((event) => event.eventType === 'FINDING')
            return <ToothSvg key={tooth} tooth={tooth} selected={selectedTeeth.includes(tooth)} event={finding} onToggle={() => { setSelectedTeeth((current) => multiSelect ? (current.includes(tooth) ? current.filter((value) => value !== tooth) : [...current, tooth].sort((a, b) => a - b)) : [tooth]); setAction(null) }} />
          })}</div>)}</div>)}
        </div></div>}
        <div className="mt-5 flex flex-wrap gap-4 border-t border-black/[0.07] pt-4 text-xs text-ink-500"><span><i className="ml-1 inline-block size-2 rounded-full bg-warning" />حالة مسجلة</span><span><i className="ml-1 inline-block size-3 rounded border-2 border-gold-500" />محدد حاليًا</span></div>
      </Card>

      <Card className="p-5 sm:p-6">
        <div><p className="text-xs font-bold text-gold-500">{selectedTeeth.length === 1 ? `السن ${selectedTooth}` : selectedTeeth.length ? `${selectedTeeth.length} أسنان محددة` : 'لم يتم اختيار أسنان'}</p><h3 className="mt-1 text-lg font-bold">{selectedTeeth.length === 1 ? (currentFinding ? CONDITION_LABELS[currentFinding.condition] : 'لا توجد حالة مسجلة') : 'إجراء على عدة أسنان'}</h3>{currentFinding && <p className="mt-2 text-xs text-ink-500">آخر فحص: {new Date(currentFinding.recordedAt).toLocaleString('ar-EG')} · {currentFinding.recordedByName || 'مستخدم النظام'}</p>}</div>
        {selectedTeeth.length === 1 && <div className="mt-4 grid gap-3">
          <ClinicalSnapshot title="الحالة الحالية" empty="لم تُسجل حالة لهذا السن">{currentFinding && <><b className="text-sm">{CONDITION_LABELS[currentFinding.condition]}</b>{currentFinding.surfaces.length > 0 && <p className="mt-1 text-xs text-ink-500">الأسطح: {currentFinding.surfaces.map((surface) => DENTAL_SURFACE_LABELS[surface as DentalSurface]).join('، ')}</p>}{currentFinding.notes && <p className="mt-1 whitespace-pre-wrap text-xs">{currentFinding.notes}</p>}</>}</ClinicalSnapshot>
          <ClinicalSnapshot title={`العلاج المخطط${activePlan ? ` · الخطة v${activePlan.version}` : ''}`} empty="لا يوجد علاج مخطط لهذا السن">{plannedForTooth.length > 0 ? plannedForTooth.map((item, index) => <div key={item.id ?? `${item.description}-${index}`} className="border-b border-black/[0.06] pb-2 last:border-0 last:pb-0"><b className="text-sm">{item.description}</b><p className="mt-1 text-xs text-ink-500">{planStatusLabel(item.executionStatus)}{item.surfaces?.length ? ` · ${item.surfaces.map((surface) => DENTAL_SURFACE_LABELS[surface as DentalSurface]).join('، ')}` : ''}</p></div>) : undefined}</ClinicalSnapshot>
          <ClinicalSnapshot title="الإجراءات المنفذة" empty="لا يوجد إجراء منفذ مسجل لهذا السن">{performedForTooth.length > 0 ? performedForTooth.map(({ line, visit }, index) => <div key={line.id ?? `${visit?.id ?? 'draft'}-${line.serviceId}-${index}`} className="border-b border-black/[0.06] pb-2 last:border-0 last:pb-0"><b className="text-sm">{line.serviceName ?? 'خدمة منفذة'}</b><p className="mt-1 text-xs text-ink-500">{visit?.status === 'COMPLETED' ? new Date(visit.endedAt ?? visit.startedAt).toLocaleDateString('ar-EG') : 'مسودة الزيارة الحالية'} · {visit?.doctorName ?? 'الطبيب الحالي'}{line.surfaces?.length ? ` · ${line.surfaces.map((surface) => DENTAL_SURFACE_LABELS[surface as DentalSurface]).join('، ')}` : ''}</p></div>) : undefined}</ClinicalSnapshot>
        </div>}

        {can('clinical.visit.edit') && !readOnly && Boolean(visitId) && selectedTeeth.length > 0 && <div className="mt-5 grid gap-2" role="group" aria-label="اختر الإجراء المطلوب">
          <ActionButton active={action === 'condition'} icon={<Stethoscope className="size-4" />} title="تسجيل حالة السن" description="ملاحظة إكلينيكية مستقلة؛ لا تنشئ علاجًا أو مبلغًا" onClick={() => setAction('condition')} />
          {selectedTeeth.length>1&&<label className="rounded-xl bg-cream-100 p-3 text-sm font-bold">حدد السن اللي هتضيف له العلاج<select className="field mt-2" value={targetTooth??''} onChange={event=>{setTreatmentTooth(event.target.value?Number(event.target.value):null);setAction(null)}}><option value="">اختيار الأسنان وحده لا يضيف علاجًا</option>{selectedTeeth.map(tooth=><option key={tooth} value={tooth}>السن {tooth}</option>)}</select><span className="mt-2 block text-xs font-normal">كل سن له إجراء وسعر معتمد مستقل. الجسر له مسار وحدات التركيبة؛ لا نضرب السعر في عدد الأسنان المحددة.</span></label>}
          {onAddToPlan && <ActionButton disabled={!targetTooth} active={action === 'plan'} icon={<ClipboardList className="size-4" />} title="إضافة علاج للخطة الحالية" description="علاج محدد للسن المختار؛ لا ينشئ استحقاقًا ماليًا" onClick={() => { if (action !== 'plan'&&targetTooth) onAddToPlan([targetTooth]); setAction('plan') }} />}
          {onAddPerformed && <ActionButton disabled={!targetTooth} active={action === 'performed'} icon={<Plus className="size-4" />} title="تسجيل إجراء تم اليوم" description="يُسجل داخل الزيارة الحالية ويستخدم مسار التسعير المعتمد" onClick={() => { if (action !== 'performed'&&targetTooth) onAddPerformed([targetTooth]); setAction('performed') }} />}
        </div>}

        {action === 'condition' && <div className="mt-4 space-y-3 rounded-xl border border-gold-400/25 bg-gold-50/30 p-4">
          <label className="block text-xs font-bold">الحالة الإكلينيكية *<select aria-label="الحالة الإكلينيكية" className="field mt-1" value={draft.condition} onChange={(event) => setDraft((current) => ({ ...current, condition: event.target.value as DentalChartEvent['condition'] | '', surfaces: [] }))}><option value="">اختر الحالة — لا يوجد افتراض تلقائي</option>{CONDITIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
          {surfaceRelevant && <fieldset><legend className="text-xs font-bold">أسطح السن (اختياري حسب الحالة)</legend><div className="mt-2 flex flex-wrap gap-2">{SURFACES.map((surface) => <label key={surface.value} className="flex items-center gap-1.5 rounded-lg border border-black/[0.08] px-2.5 py-2 text-xs"><input type="checkbox" checked={draft.surfaces.includes(surface.value)} onChange={(event) => setDraft((current) => ({ ...current, surfaces: event.target.checked ? [...current.surfaces, surface.value] : current.surfaces.filter((value) => value !== surface.value) }))} />{surface.label}</label>)}</div></fieldset>}
          <label className="block text-xs font-bold">ملاحظات {draft.condition === 'OTHER' && '*'}<textarea aria-label="ملاحظات حالة السن" className="field mt-1 min-h-20" value={draft.notes} onChange={(event) => setDraft((current) => ({ ...current, notes: event.target.value }))} /></label>
          {findingInvalid && draft.condition === 'OTHER' && <p className="text-xs font-bold text-danger">اكتب وصف الحالة عند اختيار «أخرى».</p>}
          {save.isError && <p className="text-xs font-bold text-danger">تعذر حفظ حالة السن. البيانات ما زالت موجودة للمراجعة والمحاولة مرة أخرى.</p>}
          <div className="flex justify-end gap-2"><Button size="sm" variant="secondary" onClick={() => setAction(null)}>إغلاق مع الاحتفاظ بالمسودة</Button><Button size="sm" icon={<Save className="size-3.5" />} disabled={save.isPending || findingInvalid} onClick={() => save.mutate()}>{save.isPending ? 'جاري الحفظ…' : 'حفظ حالة السن'}</Button></div>
        </div>}
        {action === 'plan' && planEditor && <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50/40 p-4">{planEditor}</div>}
        {action === 'performed' && performedEditor && <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">{performedEditor}</div>}
        {findings.length > 1 && <div className="mt-5 border-t border-black/[0.07] pt-4"><p className="mb-3 text-xs font-bold text-ink-500">سجل الحالات السابقة</p><div className="space-y-3">{findings.slice(1).map((event) => <EventHistory key={event.id} event={event} />)}</div></div>}
        {historicalLinkedEvents.length > 0 && <details className="mt-4 text-xs text-ink-500"><summary className="cursor-pointer font-bold">تسجيلات تاريخية قديمة مرتبطة بالخريطة ({historicalLinkedEvents.length})</summary><p className="mt-2">تُعرض للحفاظ على التاريخ فقط. الخطة والإجراءات الحالية تُقرأ من سجلاتها الأصلية أعلاه.</p><div className="mt-3 space-y-3">{historicalLinkedEvents.map((event) => <EventHistory key={event.id} event={event} />)}</div></details>}
      </Card>
    </div>
  </div>
}

function ClinicalSnapshot({ title, empty, children }: { title: string; empty: string; children?: ReactNode }) { return <section className="rounded-xl bg-black/[0.025] p-3"><h4 className="text-xs font-bold text-ink-500">{title}</h4><div className="mt-2 space-y-2">{children ?? <p className="text-sm text-ink-500">{empty}</p>}</div></section> }
function ActionButton({ active, disabled=false, icon, title, description, onClick }: { disabled?:boolean; active: boolean; icon: ReactNode; title: string; description: string; onClick: () => void }) { return <button disabled={disabled} type="button" aria-pressed={active} onClick={onClick} className={`disabled:cursor-not-allowed disabled:opacity-50 focus-ring flex min-h-16 items-start gap-3 rounded-xl border p-3 text-right transition ${active ? 'border-gold-400 bg-gold-400/10' : 'border-black/[0.08] hover:border-gold-400/50 hover:bg-gold-50/40'}`}><span className="mt-0.5 text-gold-700">{icon}</span><span><b className="block text-sm">{title}</b><span className="mt-1 block text-xs font-normal text-ink-500">{description}</span></span></button> }
function EventHistory({ event }: { event: DentalChartEvent }) { return <div className="border-r-2 border-gold-400 pr-3"><div className="flex flex-wrap items-center justify-between gap-2"><b className="text-sm">{CONDITION_LABELS[event.condition]}</b><span className="text-[11px] text-ink-500">{new Date(event.recordedAt).toLocaleString('ar-EG')}</span></div>{event.surfaces.length > 0 && <p className="mt-1 text-xs text-ink-500">الأسطح: {event.surfaces.map((surface) => DENTAL_SURFACE_LABELS[surface as DentalSurface]).join(' · ')}</p>}{event.notes && <p className="mt-1 whitespace-pre-wrap text-sm">{event.notes}</p>}<p className="mt-1 text-[11px] text-ink-500">سجله: {event.recordedByName || 'مستخدم النظام'}</p></div> }
function planStatusLabel(value?: TreatmentPlanItem['executionStatus']) { return value === 'COMPLETED' ? 'مكتمل' : value === 'IN_PROGRESS' ? 'قيد التنفيذ' : 'مخطط' }

function ToothSvg({ tooth, selected, event, onToggle }: { tooth: number; selected: boolean; event?: DentalChartEvent; onToggle: () => void }) {
  const type = toothType(tooth)
  const path = type === 'MOLAR' ? 'M6 8C3 15 5 27 9 33l1 17c1 6 6 6 9 0l2-11 2 11c3 6 8 6 9 0l1-17c4-6 6-18 3-25-4-8-10-5-15-2C16 3 10 0 6 8Z' : type === 'PREMOLAR' ? 'M9 7C5 13 6 25 10 32l2 18c1 6 7 6 9 0l2-13 2 13c2 6 8 6 9 0l-1-18c4-7 5-19 0-25-5-6-9-2-12 0-3-2-7-6-12 0Z' : type === 'CANINE' ? 'M12 8C7 15 7 26 11 32l5 19c1 5 8 5 9 0l5-19c4-6 4-17 0-24-5-8-13-8-18 0Z' : 'M11 7C7 13 8 26 12 32l4 18c1 6 8 6 10 0l4-18c4-6 5-19 1-25-5-6-15-6-20 0Z'
  return <button type="button" aria-pressed={selected} aria-label={`السن رقم ${tooth}${event ? `: ${CONDITION_LABELS[event.condition]}` : ''}`} onClick={onToggle} className={`focus-ring min-h-16 rounded-xl p-1 transition ${selected ? 'bg-gold-400/20 ring-2 ring-gold-500' : 'hover:bg-gold-400/10'}`}><svg viewBox="0 0 42 58" className="h-auto w-full" aria-hidden="true"><path d={path} fill={event ? '#fff7df' : '#fcfaf5'} stroke={selected ? '#c9a45c' : event ? '#d59b2b' : '#b7b1a5'} strokeWidth={selected ? 2.5 : 1.5} /><text x="21" y="26" textAnchor="middle" fontSize="11" fontWeight="700" fill="#171717">{tooth}</text>{event && <circle cx="32" cy="12" r="3.5" fill="#d59b2b" />}</svg></button>
}
function toothType(tooth: number) { if ([1, 2, 3, 14, 15, 16, 17, 18, 19, 30, 31, 32].includes(tooth)) return 'MOLAR'; if ([4, 5, 12, 13, 20, 21, 28, 29].includes(tooth)) return 'PREMOLAR'; if ([6, 11, 22, 27].includes(tooth)) return 'CANINE'; return 'INCISOR' }
