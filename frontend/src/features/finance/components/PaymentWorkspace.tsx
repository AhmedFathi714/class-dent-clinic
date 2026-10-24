import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { JourneyApiError, journeyApi, type PatientAccount, type PaymentMethod } from '../../journey/api/journeyApi'

export type PaymentAction = 'PAYMENT' | 'INSTALLMENT' | 'PREPAYMENT' | 'APPLY_CREDIT'

interface Props {
  account: PatientAccount
  branchId: string
  visitId?: string
  initialAction?: PaymentAction
  initialChargeId?: string
  onClose: () => void
  onSaved: () => void
}

const actionLabels: Record<PaymentAction, string> = {
  PAYMENT: 'تحصيل مقابل خدمة',
  INSTALLMENT: 'تحصيل قسط تقويم',
  PREPAYMENT: 'استلام دفعة مقدمة',
  APPLY_CREDIT: 'استخدام رصيد مقدم',
}

const methodLabels: Record<PaymentMethod, string> = {
  CASH: 'نقدي', CARD: 'بطاقة', INSTAPAY: 'InstaPay', BANK_TRANSFER: 'تحويل بنكي', ELECTRONIC_WALLET: 'محفظة إلكترونية',
}

const referenceHints: Record<PaymentMethod, string> = {
  CASH: 'لا يحتاج مرجعًا خارجيًا',
  CARD: 'رقم إيصال جهاز POS — اختياري',
  INSTAPAY: 'رقم مرجع InstaPay — اختياري',
  BANK_TRANSFER: 'رقم مرجع التحويل — اختياري',
  ELECTRONIC_WALLET: 'رقم مرجع المحفظة — اختياري',
}

export function PaymentWorkspace({ account, branchId, visitId, initialAction = 'PAYMENT', initialChargeId, onClose, onSaved }: Props) {
  const { accessToken, can, currentUser } = useAuth()
  const client = useQueryClient()
  const permittedActions = useMemo(() => [
    ...(can('payments.create') ? (['PAYMENT', 'INSTALLMENT'] as PaymentAction[]) : []),
    ...(can('patient_credits.create') ? (['PREPAYMENT'] as PaymentAction[]) : []),
    ...(can('patient_credits.apply') ? (['APPLY_CREDIT'] as PaymentAction[]) : []),
  ], [can])
  const [action, setAction] = useState<PaymentAction>(permittedActions.includes(initialAction) ? initialAction : permittedActions[0] ?? 'PAYMENT')
  const payableCharges = account.outstandingCharges.filter((charge) => charge.payableNow !== false)
  const eligibleCharges = payableCharges.filter((charge) => action !== 'INSTALLMENT' || charge.source === 'AGREEMENT_OBLIGATION')
  const [selected, setSelected] = useState<string[]>(initialChargeId ? [initialChargeId] : [])
  const selectedCharges = eligibleCharges.filter((charge) => selected.includes(charge.id))
  const selectedDue = selectedCharges.reduce((sum, charge) => sum + Number(charge.remaining), 0)
  const creditMaximum = Math.min(Number(account.summary.credit), Number(account.summary.remaining))
  const payableTotal = eligibleCharges.reduce((sum, charge) => sum + Number(charge.remaining), 0)
  const [amount, setAmount] = useState(initialChargeId ? payableCharges.find((charge) => charge.id === initialChargeId)?.remaining ?? '' : payableTotal.toFixed(2))
  const [method, setMethod] = useState<PaymentMethod>('CASH')
  const [externalReference, setExternalReference] = useState('')
  const [note, setNote] = useState('')
  const [openingCash, setOpeningCash] = useState('0.00')
  const [reviewing, setReviewing] = useState(false)
  const [result, setResult] = useState<{ reference?: string; remaining: string } | null>(null)
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const businessDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
  const branchName = currentUser?.branches.find((branch) => branch.id === branchId)?.name ?? 'الفرع'
  const isCashOperation = action !== 'APPLY_CREDIT' && method === 'CASH'
  const cashDay = useQuery({
    queryKey: ['daily-summary', businessDate, branchId],
    queryFn: () => journeyApi.dailySummary(accessToken!, businessDate, branchId),
    enabled: Boolean(accessToken && branchId && isCashOperation),
  })
  const cashUnavailable = isCashOperation && cashDay.isSuccess && cashDay.data.cashDay?.status !== 'OPEN'
  const cashDayClosed = cashDay.data?.cashDay?.status === 'CLOSED'

  function allocations() {
    const targets = selectedCharges.length ? selectedCharges : eligibleCharges
    let left = Number(amount)
    return targets.map((charge) => {
      const applied = Math.min(left, Number(charge.remaining))
      left -= applied
      return { chargeId: charge.id, amount: applied.toFixed(2) }
    }).filter((item) => Number(item.amount) > 0)
  }

  function sources() {
    let left = Number(amount)
    return account.credits.filter((credit) => Number(credit.availableAmount) > 0).map((credit) => {
      const applied = Math.min(left, Number(credit.availableAmount))
      left -= applied
      return { creditId: credit.id, amount: applied.toFixed(2) }
    }).filter((item) => Number(item.amount) > 0)
  }

  const mutation = useMutation({
    mutationFn: async () => {
      if (action === 'PREPAYMENT') return journeyApi.receivePrepayment(accessToken!, { patientId: account.patient.id, branchId, amount, method, externalReference: externalReference.trim() || null, administrativeNote: note.trim() || null, idempotencyKey })
      if (action === 'APPLY_CREDIT') return journeyApi.applyPrepayment(accessToken!, { patientId: account.patient.id, branchId, amount, sources: sources(), allocations: allocations(), idempotencyKey })
      return journeyApi.postPayment(accessToken!, { patientId: account.patient.id, branchId, ...(visitId ? { visitId } : {}), amount, method, externalReference: externalReference.trim() || null, allocations: allocations(), idempotencyKey })
    },
    onSuccess: async (row) => {
      const remaining = Math.max(0, Number(account.summary.remaining) - (action === 'PREPAYMENT' ? 0 : Number(amount))).toFixed(2)
      const reference = (row as { reference_number?: string }).reference_number
      setResult({ reference, remaining })
      await showSuccess(action === 'APPLY_CREDIT' ? 'تم استخدام الرصيد بدون حركة نقدية جديدة' : 'تم تسجيل العملية المالية')
      onSaved()
    },
  })
  const openDay = useMutation({
    mutationFn: () => journeyApi.openCashDay(accessToken!, { branchId, date: businessDate, openingCash }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['daily-summary'] }); await cashDay.refetch() },
  })

  const maximum = action === 'PREPAYMENT' ? Number.POSITIVE_INFINITY : action === 'APPLY_CREDIT' ? creditMaximum : (selectedCharges.length ? selectedDue : payableTotal)
  const amountValid = Number(amount) > 0 && Number(amount) <= maximum
  const targetsValid = action === 'PREPAYMENT' || (allocations().length > 0 && allocations().reduce((sum, item) => sum + Number(item.amount), 0) === Number(amount))
  const canReview = Boolean(branchId && amountValid && targetsValid && !cashUnavailable)

  if (result) return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true"><Card className="w-full max-w-lg p-6 text-center"><CheckCircle2 className="mx-auto size-12 text-success"/><h2 className="mt-4 text-xl font-bold">تمت العملية بنجاح</h2>{result.reference&&<p className="number-ltr mt-3 text-right font-bold">رقم العملية: {result.reference}</p>}<p className="mt-2 text-sm text-ink-500">الرصيد المتبقي بعد العملية: {result.remaining} ج.م</p><Button className="mt-6" onClick={onClose}>إغلاق</Button></Card></div>

  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-3" role="dialog" aria-modal="true">
    <Card className="max-h-[94vh] w-full max-w-3xl overflow-y-auto p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3"><div><h2 className="text-xl font-bold">مساحة الدفع والتحصيل</h2><p className="mt-1 text-xs text-ink-500">{account.patient.fullName} · {account.patient.fileNumber ?? 'بدون رقم ملف'} · {branchName}</p></div><Button size="icon" variant="ghost" aria-label="إغلاق" icon={<X className="size-4"/>} onClick={onClose}/></div>
      <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">{permittedActions.map((value) => <button key={value} type="button" onClick={() => { setAction(value); setSelected([]); const next=payableCharges.filter(charge=>value!=='INSTALLMENT'||charge.source==='AGREEMENT_OBLIGATION').reduce((sum,charge)=>sum+Number(charge.remaining),0); setAmount(value === 'PREPAYMENT' ? '' : value === 'APPLY_CREDIT' ? creditMaximum.toFixed(2) : next.toFixed(2)); setReviewing(false) }} className={`min-h-12 rounded-xl border px-3 text-sm font-bold ${action === value ? 'border-gold-500 bg-gold-50 text-ink-950' : 'border-black/[0.08] bg-white text-ink-500'}`}>{actionLabels[value]}</button>)}</div>
      {!reviewing ? <>
        <section className="mt-5 rounded-2xl border border-black/[0.07] bg-white p-4"><div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4"><Summary label="إجمالي المطلوب" value={account.summary.charges}/><Summary label="المدفوع" value={account.summary.payments}/><Summary label="المتبقي" value={account.summary.remaining}/><Summary label="الرصيد المقدم" value={account.summary.credit}/></div></section>
        {action !== 'PREPAYMENT' && <section className="mt-5"><div className="flex items-center justify-between"><div><h3 className="font-bold">حدد الاستحقاق</h3><p className="mt-1 text-xs text-ink-500">اختيار واضح يمنع توزيع الدفعة على قسط أو خدمة غير مقصودة.</p></div></div><div className="mt-3 space-y-2">{eligibleCharges.map((charge) => <label key={charge.id} className="flex min-h-16 items-center gap-3 rounded-xl border border-black/[0.08] bg-white p-3"><input type="checkbox" checked={selected.includes(charge.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, charge.id] : current.filter((id) => id !== charge.id))}/><span className="min-w-0 flex-1"><b>{charge.installmentLabel ?? charge.serviceName}</b><span className="mt-1 block text-xs text-ink-500">{charge.agreementNumber ? `اتفاق ${charge.agreementNumber} · قسط ${charge.installmentSequence ?? '—'}${charge.installmentDueDate ? ` · استحقاق ${charge.installmentDueDate}` : ''}` : `${charge.doctorName ?? '—'} · ${new Date(charge.finalizedAt).toLocaleDateString('ar-EG', { timeZone: 'Africa/Cairo' })}`}</span></span><span className="text-left text-xs">المتبقي<br/><b>{charge.remaining} ج.م</b></span></label>)}{!eligibleCharges.length&&<p className="rounded-xl bg-black/[0.035] p-5 text-center text-sm text-ink-500">لا توجد استحقاقات مناسبة لهذه العملية.</p>}</div></section>}
        <div className="mt-5 grid gap-4 sm:grid-cols-2"><label className="text-xs font-bold">المبلغ<input className="field mt-1" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)}/>{action !== 'PREPAYMENT'&&<button type="button" className="mt-2 text-xs font-bold text-gold-700" onClick={() => setAmount(maximum.toFixed(2))}>استخدام كامل المبلغ المتاح</button>}</label>{action !== 'APPLY_CREDIT'&&<label className="text-xs font-bold">طريقة الدفع<select className="field mt-1" value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)}>{Object.entries(methodLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}{action !== 'APPLY_CREDIT'&&method !== 'CASH'&&<label className="text-xs font-bold sm:col-span-2">المرجع الخارجي<input className="field mt-1" value={externalReference} onChange={(event)=>setExternalReference(event.target.value)} placeholder={referenceHints[method]}/></label>}{action === 'PREPAYMENT'&&<label className="text-xs font-bold sm:col-span-2">ملاحظة إدارية — اختيارية<textarea className="field mt-1 min-h-20" value={note} onChange={(event)=>setNote(event.target.value)}/></label>}</div>
        {action !== 'APPLY_CREDIT'&&<p className="mt-3 text-xs text-ink-500">العملية الواحدة تستخدم وسيلة دفع واحدة. تقسيم المبلغ على أكثر من وسيلة يحتاج عمليتين منفصلتين.</p>}
        {cashUnavailable&&<div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4"><p className="font-bold text-amber-900">{cashDayClosed?`اليومية النقدية مغلقة في ${branchName}`:`اليومية النقدية غير مفتوحة في ${branchName}`}</p><p className="mt-1 text-xs text-amber-800">{cashDayClosed?'لا يمكن تسجيل تحصيل نقدي أو إعادة فتح اليومية من هذه الشاشة. بيانات العملية محفوظة؛ اختر وسيلة غير نقدية أو راجع Owner.':'بيانات العملية محفوظة في الشاشة. افتح اليومية أو اختر وسيلة دفع أخرى.'}</p>{!cashDayClosed&&can('cash_day.open')&&<div className="mt-3 flex flex-wrap items-end gap-2"><label className="text-xs font-bold">رصيد الافتتاح<input className="field mt-1 w-40" inputMode="decimal" value={openingCash} onChange={(event)=>setOpeningCash(event.target.value)}/></label><Button size="sm" disabled={openDay.isPending||Number(openingCash)<0} onClick={()=>openDay.mutate()}>فتح اليومية</Button></div>}</div>}
      </> : <section className="mt-6 rounded-2xl border border-gold-400/50 bg-gold-50 p-5"><h3 className="text-lg font-bold">راجع العملية قبل الحفظ</h3><dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2"><Review label="نوع العملية" value={actionLabels[action]}/><Review label="المريض" value={`${account.patient.fullName} · ${account.patient.fileNumber ?? 'بدون رقم ملف'}`}/><Review label="المبلغ" value={`${Number(amount).toFixed(2)} ج.م`}/><Review label="طريقة الدفع" value={action === 'APPLY_CREDIT' ? 'من الرصيد المقدم — بدون نقدية جديدة' : methodLabels[method]}/><Review label="الاستحقاقات" value={action === 'PREPAYMENT' ? 'رصيد مقدم غير مرتبط بخدمة' : selectedCharges.map((charge)=>charge.installmentLabel??charge.serviceName).join('، ') || 'توزيع على الأقدم'}/><Review label="الرصيد المتوقع" value={`${Math.max(0, Number(account.summary.remaining) - (action === 'PREPAYMENT' ? 0 : Number(amount))).toFixed(2)} ج.م`}/></dl></section>}
      {mutation.isError&&<p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{mutation.error instanceof JourneyApiError ? mutation.error.message : 'تعذر حفظ العملية.'}</p>}
      <div className="mt-6 flex justify-end gap-2"><Button variant="secondary" onClick={() => reviewing ? setReviewing(false) : onClose()}>{reviewing ? 'رجوع للتعديل' : 'إلغاء'}</Button>{reviewing?<Button variant="gold" disabled={mutation.isPending} onClick={()=>mutation.mutate()}>{mutation.isPending?'جاري التسجيل…':'تأكيد وتسجيل العملية'}</Button>:<Button variant="gold" disabled={!canReview} onClick={()=>setReviewing(true)}>مراجعة العملية</Button>}</div>
    </Card>
  </div>
}

function Summary({label,value}:{label:string;value:string}){return <div><p className="text-[11px] text-ink-500">{label}</p><b className="mt-1 block">{value} ج.م</b></div>}
function Review({label,value}:{label:string;value:string}){return <div><dt className="text-xs text-ink-500">{label}</dt><dd className="mt-1 font-bold">{value}</dd></div>}
