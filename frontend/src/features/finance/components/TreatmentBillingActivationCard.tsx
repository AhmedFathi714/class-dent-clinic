import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type CatalogService, type TreatmentPlan, type TreatmentPlanItem } from '../../journey/api/journeyApi'
import { canonicalCatalogPrice } from '../model/treatmentBillingPricing'

type Candidate = { plan: TreatmentPlan; item: TreatmentPlanItem; service: CatalogService }

export function TreatmentBillingActivationCard({ plans, branchId, onSaved }: { plans: TreatmentPlan[]; branchId: string; onSaved: () => void }) {
  const { accessToken, currentUser } = useAuth()
  const [candidate, setCandidate] = useState<Candidate | null>(null)
  const services = useQuery({ queryKey: ['services-active'], queryFn: () => journeyApi.services(accessToken!), enabled: Boolean(accessToken) })
  const isOwner = currentUser?.roles.includes('OWNER') ?? false
  const eligible = plans
    .filter((plan) => ['PROPOSED', 'IN_PROGRESS'].includes(plan.status))
    .flatMap((plan) => plan.items.map((item) => ({ plan, item, service: services.data?.find(value=>value.id===item.serviceId) })))
    .filter((candidate):candidate is Candidate => Boolean(candidate.service)&&(candidate.item.financialActivationType ?? candidate.plan.financialActivationType) === 'ORDINARY_TREATMENT' && Boolean(candidate.item.id) && Boolean(candidate.item.serviceId) && candidate.item.approvalStatus !== 'DECLINED' && !candidate.item.billingUnit && !['COMPLETED', 'SKIPPED'].includes(candidate.item.executionStatus ?? 'PLANNED'))
  if (!eligible.length) return null
  return <>
    <Card className="mt-5 overflow-hidden">
      <div className="border-b border-black/[0.06] p-4"><h2 className="font-bold">علاجات في انتظار قبول المريض وشروط السداد</h2><p className="mt-1 text-xs text-ink-500">الطبيب يحدد العلاج إكلينيكيًا، والنظام يستخدم سعر الكتالوج المعتمد. الاستقبال يوثق قبول المريض هنا؛ والاستثناء السعري للمالك فقط بسبب مُسجل.</p></div>
      {eligible.map(({ plan, item, service }) => {const price=canonicalCatalogPrice(item,service,service.restoration?.mode==='BRIDGE'?2:1);const needsOwner=!price;const legacyEstimate=legacyEstimatedPrice(item);return <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.05] p-4"><div><b>{item.description}</b><p className="mt-1 text-xs text-ink-500">د. {plan.doctorName} · Plan v{plan.version} · {price?`سعر الكتالوج المعتمد حاليًا ${price} ج.م`:'لا يوجد سعر كتالوج معتمد — يلزم اعتماد المالك'}</p>{needsOwner&&legacyEstimate&&<p className="mt-1 text-xs text-danger">تقدير قديم غير معتمد: {legacyEstimate} ج.م — لا يُستخدم تلقائيًا للتحصيل</p>}</div><Button size="sm" variant={needsOwner?'secondary':'gold'} disabled={!branchId||(needsOwner&&!isOwner)} onClick={() => setCandidate({ plan, item, service })}>{needsOwner&&!isOwner?'يتطلب اعتماد المالك':needsOwner?'اعتماد السعر وتسجيل القبول':'تسجيل القبول وشروط السداد'}</Button></div>})}
    </Card>
    {candidate && <ActivationDialog candidate={candidate} branchId={branchId} onClose={() => setCandidate(null)} onSaved={() => { setCandidate(null); onSaved() }} />}
  </>
}

function ActivationDialog({ candidate, branchId, onClose, onSaved }: { candidate: Candidate; branchId: string; onClose: () => void; onSaved: () => void }) {
  const { accessToken, currentUser } = useAuth()
  const isOwner = currentUser?.roles.includes('OWNER') ?? false
  const service = candidate.service
  const initialUnitCount=service.restoration?.mode === 'BRIDGE' ? 2 : 1
  const [agreedTotal, setAgreedTotal] = useState(canonicalCatalogPrice(candidate.item,service,initialUnitCount) ?? '')
  const [mode, setMode] = useState<'FULL_UPFRONT' | 'DOWN_COMPLETION' | 'DOWN_DATE'>('FULL_UPFRONT')
  const [down, setDown] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [reference, setReference] = useState('')
  const [overrideReason, setOverrideReason] = useState('')
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [prostheticUnitCount, setProstheticUnitCount] = useState(initialUnitCount)
  const canonicalPrice = canonicalCatalogPrice(candidate.item,service,prostheticUnitCount)
  const legacyEstimate = legacyEstimatedPrice(candidate.item)
  const priceChanged = !canonicalPrice || Number(agreedTotal) !== Number(canonicalPrice)
  const remainder = (Number(agreedTotal || 0) - Number(down || 0)).toFixed(2)
  const terms = mode === 'FULL_UPFRONT'
    ? [{ label: `${candidate.item.description} — كامل قبل العلاج`, amount: agreedTotal, triggerType: 'UPFRONT' }]
    : [{ label: `${candidate.item.description} — مقدم قبل العلاج`, amount: down, triggerType: 'UPFRONT' }, { label: `${candidate.item.description} — المتبقي`, amount: remainder, triggerType: mode === 'DOWN_DATE' ? 'FIXED_DATE' : 'PLAN_ITEM_COMPLETION', ...(mode === 'DOWN_DATE' ? { dueDate } : {}) }]
  const restoration = restorationInput(service, prostheticUnitCount)
  const mutation = useMutation({ mutationFn: () => journeyApi.activateTreatmentBilling(accessToken!, candidate.item.id!, { branchId, expectedPlanVersion: candidate.plan.version, agreedTotal, acceptanceMethod: 'IN_PERSON_ADMINISTRATIVE_RECORD', acceptanceReference: reference || null, idempotencyKey, terms, restoration, ...(priceChanged ? { priceOverrideReason: overrideReason } : {}) }), onSuccess: async () => { await showSuccess('تم تسجيل قبول المريض وتفعيل شروط السداد'); onSaved() } })
  const validRestoration = !service?.restoration || (Number.isInteger(prostheticUnitCount) && (service.restoration.mode === 'SINGLE_CROWN' ? prostheticUnitCount === 1 : prostheticUnitCount >= 2))
  const valid = Boolean(service) && validRestoration && Number(agreedTotal) > 0 && (!priceChanged || (isOwner && Boolean(overrideReason.trim()))) && (mode === 'FULL_UPFRONT' || (Number(down) > 0 && Number(down) < Number(agreedTotal) && (mode !== 'DOWN_DATE' || Boolean(dueDate))))
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true"><Card className="max-h-[92vh] w-full max-w-xl overflow-y-auto p-5"><h2 className="text-lg font-bold">تسجيل قبول المريض وشروط السداد</h2><p className="mt-1 text-xs text-ink-500">{candidate.item.description} · Plan v{candidate.plan.version}. الحفظ ينشئ الاستحقاق الأول فقط بعد نجاح العملية.</p>
    {service.restoration && <label className="mt-4 block text-xs font-bold">عدد وحدات {service.restoration.mode === 'BRIDGE' ? 'الجسر' : 'الطربوش'}<input className="field mt-1" type="number" min={service.restoration.mode === 'BRIDGE' ? 2 : 1} readOnly={service.restoration.mode === 'SINGLE_CROWN'} value={prostheticUnitCount} onChange={(event) => {const count=Number(event.target.value);setProstheticUnitCount(count);if(service.restoration?.unitPrice)setAgreedTotal((Number(service.restoration.unitPrice)*count).toFixed(2))}} /></label>}
    {!canonicalPrice&&legacyEstimate&&<p className="mt-4 rounded-xl bg-danger/5 p-3 text-xs text-danger">التقدير القديم {legacyEstimate} ج.م مرجع تاريخي غير معتمد، ولن يُستخدم كسعر للتحصيل. أدخل المالك السعر المعتمد للحالة وسبب الاعتماد.</p>}
    <label className="mt-4 block text-xs font-bold">{canonicalPrice?'السعر المعتمد حاليًا من الكتالوج':'المبلغ الذي سيعتمده المالك للحالة'}<input className="field mt-1" inputMode="decimal" readOnly={!isOwner} value={agreedTotal} onChange={(event) => setAgreedTotal(event.target.value)} /></label>
    {isOwner && priceChanged && <label className="mt-3 block text-xs font-bold text-danger">سبب استثناء السعر *<textarea className="field mt-1 min-h-20" value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} /></label>}
    <fieldset className="mt-4"><legend className="text-xs font-bold">طريقة السداد التي قبلها المريض</legend><div className="mt-2 grid gap-2"><Option checked={mode === 'FULL_UPFRONT'} set={() => setMode('FULL_UPFRONT')} label="كامل المبلغ قبل العلاج"/><Option checked={mode === 'DOWN_COMPLETION'} set={() => setMode('DOWN_COMPLETION')} label="مقدم والباقي عند إتمام البند"/><Option checked={mode === 'DOWN_DATE'} set={() => setMode('DOWN_DATE')} label="مقدم والباقي في تاريخ متفق عليه"/></div></fieldset>
    {mode !== 'FULL_UPFRONT' && <div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-xs font-bold">المقدم<input className="field mt-1" inputMode="decimal" value={down} onChange={(event) => setDown(event.target.value)} /></label>{mode === 'DOWN_DATE' && <label className="text-xs font-bold">تاريخ الاستحقاق<input className="field mt-1" type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></label>}</div>}
    <label className="mt-3 block text-xs font-bold">مرجع القبول — اختياري<input className="field mt-1" value={reference} onChange={(event) => setReference(event.target.value)} /></label>
    <div className="mt-4 rounded-xl bg-black/[0.035] p-3 text-xs">{terms.map((term, index) => <p key={index}>{index + 1}. {term.label}: {term.amount || '—'} ج.م</p>)}</div>
    {mutation.isError && <p className="mt-3 text-sm text-danger">{mutation.error.message}</p>}
    <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>إلغاء</Button><Button variant="gold" disabled={!valid || mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? 'جاري التفعيل…' : 'تأكيد القبول والتفعيل'}</Button></div>
  </Card></div>
}

function Option({ checked, set, label }: { checked: boolean; set: () => void; label: string }) { return <label className="rounded-xl border p-3 text-sm"><input className="ml-2" type="radio" checked={checked} onChange={set}/>{label}</label> }
function restorationInput(service: CatalogService | undefined, prostheticUnitCount: number) { return service?.restoration ? { mode: service.restoration.mode, materialCode: service.restoration.materialCode, priceVersionId: service.restoration.priceVersionId, prostheticUnitCount } : null }
function legacyEstimatedPrice(item:TreatmentPlanItem){return item.estimatedCost&&Number(item.estimatedCost)>0?Number(item.estimatedCost).toFixed(2):null}
