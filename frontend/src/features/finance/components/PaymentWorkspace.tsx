import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, RefreshCw, X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { showSuccess } from '../../../shared/lib/notifications'
import { FinancialRecoveryApiError, financialRecoveryApi, type FinancialRecoveryEnvelope } from '../../../shared/api/financialRecoveryApi'
import { financialRecoveryEnvelopeIds, rememberFinancialRecoveryEnvelope, removeFinancialRecoveryEnvelope } from '../../../shared/model/financialRecoveryLocator'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type PatientAccount, type PaymentMethod } from '../../journey/api/journeyApi'
import {
  financialCommandIdentity,
  isFinancialResponseCurrent,
  type PendingFinancialCommand,
  type RecoverableFinancialOperation,
} from '../model/paymentRecovery'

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

class UnknownFinancialOutcomeError extends Error { cause?: unknown }
class StaleFinancialResponseError extends Error {}

const operationForAction = (action: PaymentAction): RecoverableFinancialOperation =>
  action === 'PREPAYMENT' ? 'PREPAYMENT' : action === 'APPLY_CREDIT' ? 'CREDIT_APPLICATION' : 'PAYMENT'

export function PaymentWorkspace({ account, branchId, visitId, initialAction = 'PAYMENT', initialChargeId, onClose, onSaved }: Props) {
  const { accessToken, authorizationScopeKey, can, currentUser } = useAuth()
  const client = useQueryClient()
  const liveAuthorizationScope = useRef(authorizationScopeKey)
  const liveFinancialCommandScope = useRef<string | null>(null)
  const mounted = useRef(true)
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
  const [result, setResult] = useState<{ reference?: string; remaining?: string; title: string } | null>(null)
  const [pendingEnvelope, setPendingEnvelope] = useState<FinancialRecoveryEnvelope | null>(null)
  const [recoveryServerConfirmed, setRecoveryServerConfirmed] = useState(false)
  const idempotencyKey = useRef(crypto.randomUUID())
  const businessDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
  const branchName = currentUser?.branches.find((branch) => branch.id === branchId)?.name ?? 'الفرع'
  const isCashOperation = action !== 'APPLY_CREDIT' && method === 'CASH'
  const cashDay = useQuery({
    queryKey: ['daily-summary', businessDate, branchId],
    queryFn: () => journeyApi.dailySummary(accessToken!, businessDate, branchId),
    enabled: Boolean(accessToken && branchId && isCashOperation),
  })
  const recoveries = useQuery({
    queryKey: ['financial-recovery-envelopes', authorizationScopeKey],
    queryFn: () => financialRecoveryApi.restore(accessToken!, financialRecoveryEnvelopeIds(window.sessionStorage)),
    enabled: Boolean(accessToken),
  })
  const cashUnavailable = isCashOperation && cashDay.isSuccess && cashDay.data.cashDay?.status !== 'OPEN'
  const cashDayClosed = cashDay.data?.cashDay?.status === 'CLOSED'

  useLayoutEffect(() => {
    liveAuthorizationScope.current = authorizationScopeKey
  }, [authorizationScopeKey])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useLayoutEffect(() => {
    const pending = recoveries.data?.find((envelope) =>
      envelope.resourceType === 'PATIENT'
      && envelope.resourceId === account.patient.id
      && envelope.branchId === branchId
      && (envelope.status === 'OPEN' || financialRecoveryEnvelopeIds(window.sessionStorage).includes(envelope.id)),
    ) ?? null
    liveFinancialCommandScope.current = pending ? financialCommandIdentity(pending.id) : null
    setPendingEnvelope(pending)
    if (pending) setRecoveryServerConfirmed(true)
  }, [account.patient.id, branchId, recoveries.data])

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

  function buildPendingCommand(): PendingFinancialCommand {
    const operationType = operationForAction(action)
    const command = operationType === 'PREPAYMENT'
      ? { patientId: account.patient.id, branchId, amount, method, externalReference: externalReference.trim() || null, administrativeNote: note.trim() || null, idempotencyKey: idempotencyKey.current }
      : operationType === 'CREDIT_APPLICATION'
        ? { patientId: account.patient.id, branchId, amount, sources: sources(), allocations: allocations(), idempotencyKey: idempotencyKey.current }
        : { patientId: account.patient.id, branchId, ...(visitId ? { visitId } : {}), amount, method, externalReference: externalReference.trim() || null, allocations: allocations(), idempotencyKey: idempotencyKey.current }
    return { operationType, command, createdAt: new Date().toISOString() }
  }

  async function clearPending(envelopeId: string) {
    removeFinancialRecoveryEnvelope(window.sessionStorage, envelopeId)
    setPendingEnvelope(null)
    liveFinancialCommandScope.current = null
    await client.invalidateQueries({ queryKey: ['financial-recovery-envelopes'] })
  }

  const mutation = useMutation({
    mutationFn: async () => {
      const requestScope = authorizationScopeKey
      const pending = buildPendingCommand()
      const recoveryId = crypto.randomUUID()
      let requestCommandIdentity = financialCommandIdentity(recoveryId)
      rememberFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
      setRecoveryServerConfirmed(false)
      setPendingEnvelope({ id: recoveryId, resourceType: 'PATIENT', resourceId: account.patient.id, branchId, operationType: pending.operationType, context: {}, summary: {}, status: 'OPEN', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), expired: false })
      liveFinancialCommandScope.current = requestCommandIdentity
      let serverEnvelope: FinancialRecoveryEnvelope | null = null
      try {
        const envelope = await financialRecoveryApi.create(accessToken!, {
          recoveryId,
          resourceType: 'PATIENT',
          resourceId: account.patient.id,
          operationType: pending.operationType,
          command: pending.command,
        })
        serverEnvelope = envelope
        if (envelope.id !== recoveryId) {
          removeFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
          rememberFinancialRecoveryEnvelope(window.sessionStorage, envelope.id)
          requestCommandIdentity = financialCommandIdentity(envelope.id)
          liveFinancialCommandScope.current = requestCommandIdentity
        }
        setRecoveryServerConfirmed(true)
        setPendingEnvelope(envelope)
        const execution = await financialRecoveryApi.execute(accessToken!, envelope.id)
        if (!mounted.current || !isFinancialResponseCurrent(liveAuthorizationScope.current, liveFinancialCommandScope.current, requestScope, requestCommandIdentity))
          throw new StaleFinancialResponseError('Discarded stale financial response')
        const verification = await financialRecoveryApi.verify(accessToken!, envelope.id).catch(() => null)
        if (!mounted.current || !isFinancialResponseCurrent(liveAuthorizationScope.current, liveFinancialCommandScope.current, requestScope, requestCommandIdentity))
          throw new StaleFinancialResponseError('Discarded stale financial verification')
        return { pending, envelope, execution, verification, requestScope, requestCommandIdentity }
      } catch (error) {
        if (error instanceof StaleFinancialResponseError) throw error
        if (!mounted.current || !isFinancialResponseCurrent(liveAuthorizationScope.current, liveFinancialCommandScope.current, requestScope, requestCommandIdentity))
          throw new StaleFinancialResponseError('Discarded stale financial error')
        if (error instanceof FinancialRecoveryApiError && error.status < 500) {
          await clearPending(recoveryId)
          idempotencyKey.current = crypto.randomUUID()
          throw error
        }
        if (!serverEnvelope) await client.invalidateQueries({ queryKey: ['financial-recovery-envelopes'] }).catch(() => undefined)
        const unknown = new UnknownFinancialOutcomeError('Financial operation outcome is unknown')
        unknown.cause = error
        throw unknown
      }
    },
    onSuccess: async ({ pending, envelope, execution, verification, requestScope, requestCommandIdentity }) => {
      if (!mounted.current || !isFinancialResponseCurrent(liveAuthorizationScope.current, liveFinancialCommandScope.current, requestScope, requestCommandIdentity)) return
      await clearPending(envelope.id)
      const verifiedOutcome = verification?.outcome as { status?: string; account?: PatientAccount; result?: { referenceNumber?: string } } | undefined
      const canonicalAccount = verifiedOutcome?.status === 'RECORDED' ? verifiedOutcome.account : undefined
      if (canonicalAccount) client.setQueriesData({ queryKey: ['patient-account', account.patient.id] }, canonicalAccount)
      const executionOutcome = execution.outcome as { reference_number?: string }
      setResult({
        reference: verifiedOutcome?.result?.referenceNumber ?? executionOutcome.reference_number,
        remaining: canonicalAccount?.summary.remaining,
        title: pending.operationType === 'CREDIT_APPLICATION' ? 'تم خصم المبلغ من رصيد المريض بنجاح.' : pending.operationType === 'PREPAYMENT' ? 'تم تسجيل الدفعة المقدمة بنجاح.' : 'تم تسجيل الدفعة بنجاح.',
      })
      await showSuccess(action === 'APPLY_CREDIT' ? 'تم استخدام الرصيد بدون حركة نقدية جديدة' : 'تم تسجيل العملية المالية')
      onSaved()
    },
  })
  const verification = useMutation({
    mutationFn: async () => {
      if (!pendingEnvelope) throw new Error('No pending financial recovery envelope')
      const requestScope = authorizationScopeKey
      const requestCommandIdentity = financialCommandIdentity(pendingEnvelope.id)
      try {
        const verified = await financialRecoveryApi.verify(accessToken!, pendingEnvelope.id)
        if (!mounted.current || !isFinancialResponseCurrent(liveAuthorizationScope.current, liveFinancialCommandScope.current, requestScope, requestCommandIdentity))
          throw new StaleFinancialResponseError('Discarded stale financial verification')
        return { verified, requestScope, requestCommandIdentity, envelopeId: pendingEnvelope.id }
      } catch (error) {
        if (!mounted.current || !isFinancialResponseCurrent(liveAuthorizationScope.current, liveFinancialCommandScope.current, requestScope, requestCommandIdentity))
          throw new StaleFinancialResponseError('Discarded stale financial verification error')
        throw error
      }
    },
    onSuccess: async ({ verified, requestScope, requestCommandIdentity, envelopeId }) => {
      if (!mounted.current || !isFinancialResponseCurrent(liveAuthorizationScope.current, liveFinancialCommandScope.current, requestScope, requestCommandIdentity)) return
      const outcome = verified.outcome as { status?: string; account?: PatientAccount; result?: { referenceNumber?: string } }
      if (!pendingEnvelope || outcome.status !== 'RECORDED' || !outcome.account) return
      await clearPending(envelopeId)
      client.setQueriesData({ queryKey: ['patient-account', account.patient.id] }, outcome.account)
      setResult({ reference: outcome.result?.referenceNumber, remaining: outcome.account.summary.remaining, title: pendingEnvelope.operationType === 'CREDIT_APPLICATION' ? 'تم خصم المبلغ من رصيد المريض بنجاح.' : pendingEnvelope.operationType === 'PREPAYMENT' ? 'تم تسجيل الدفعة المقدمة بنجاح.' : 'تم تسجيل الدفعة بنجاح.' })
      await showSuccess('تم العثور على العملية المسجلة وتحديث حساب المريض')
      onSaved()
    },
  })
  const retryRecovery = useMutation({
    mutationFn: async () => {
      if (!pendingEnvelope) throw new Error('No pending financial recovery envelope')
      return financialRecoveryApi.execute(accessToken!, pendingEnvelope.id)
    },
    onSuccess: () => verification.mutate(),
  })
  const openDay = useMutation({
    mutationFn: () => journeyApi.openCashDay(accessToken!, { branchId, date: businessDate, openingCash }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['daily-summary'] }); await cashDay.refetch() },
  })

  const maximum = action === 'PREPAYMENT' ? Number.POSITIVE_INFINITY : action === 'APPLY_CREDIT' ? creditMaximum : (selectedCharges.length ? selectedDue : payableTotal)
  const amountValid = Number(amount) > 0 && Number(amount) <= maximum
  const targetsValid = action === 'PREPAYMENT' || (allocations().length > 0 && allocations().reduce((sum, item) => sum + Number(item.amount), 0) === Number(amount))
  const canReview = Boolean(branchId && amountValid && targetsValid && !cashUnavailable)

  if (pendingEnvelope && !mutation.isPending) return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true"><Card className="w-full max-w-lg p-6 text-center"><AlertTriangle className="mx-auto size-12 text-amber-600"/><h2 className="mt-4 text-xl font-bold">حالة العملية غير مؤكدة</h2><p className="mt-3 text-sm leading-6 text-ink-600">{recoveryServerConfirmed?'تفاصيل المحاولة محفوظة بشكل آمن على السيرفر. راجع النتيجة قبل ما تسجل أي مبلغ تاني.':'الاتصال انقطع قبل تأكيد حفظ المحاولة. احتفظنا برقم استرجاع غير حساس فقط؛ تحقق بعد رجوع الاتصال قبل أي محاولة جديدة.'}</p>{pendingEnvelope.expired&&<p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">انتهت مدة إعادة التنفيذ. التحقق ما زال متاحًا، لكن إعادة الإرسال مقفولة لحماية الحساب من التكرار.</p>}{verification.isSuccess&&(verification.data.verified.outcome as {status?:string}).status==='UNKNOWN'&&<p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">لسه مش قادرين نأكد النتيجة. ما تنشئش عملية جديدة، وجرّب التحقق بعد استقرار الاتصال.</p>}{(verification.isError||retryRecovery.isError)&&<p className="mt-3 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">تعذر التحقق الآن. ما تنشئش عملية جديدة؛ جرّب التحقق بعد استقرار الاتصال.</p>}<div className="mt-6 flex flex-wrap justify-center gap-2"><Button variant="secondary" onClick={onClose}>إغلاق مؤقتًا</Button><Button variant="gold" disabled={verification.isPending||retryRecovery.isPending} icon={<RefreshCw className={`size-4 ${verification.isPending?'animate-spin':''}`}/>} onClick={()=>verification.mutate()}>{verification.isPending?'جاري التحقق…':'التحقق من العملية'}</Button><Button variant="secondary" disabled={!recoveryServerConfirmed||pendingEnvelope.expired||verification.isPending||retryRecovery.isPending} onClick={()=>retryRecovery.mutate()}>{retryRecovery.isPending?'جاري إعادة الإرسال…':'إعادة إرسال نفس العملية'}</Button></div></Card></div>

  if (result) return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true"><Card className="w-full max-w-lg p-6 text-center"><CheckCircle2 className="mx-auto size-12 text-success"/><h2 className="mt-4 text-xl font-bold">{result.title}</h2>{result.reference&&<p className="number-ltr mt-3 text-right font-bold">رقم العملية: {result.reference}</p>}{result.remaining?<p className="mt-2 text-sm text-ink-500">باقي على المريض {result.remaining} جنيه.</p>:<p className="mt-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">تم تسجيل الدفعة، لكن تعذر تحديث باقي الحساب. افتح حساب المريض لعرض أحدث مبلغ.</p>}<Button className="mt-6" onClick={onClose}>إغلاق</Button></Card></div>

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
      </> : <section className="mt-6 rounded-2xl border border-gold-400/50 bg-gold-50 p-5"><h3 className="text-lg font-bold">راجع العملية قبل الحفظ</h3><dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2"><Review label="نوع العملية" value={actionLabels[action]}/><Review label="المريض" value={`${account.patient.fullName} · ${account.patient.fileNumber ?? 'بدون رقم ملف'}`}/><Review label="المبلغ اللي هيتسجل" value={`${Number(amount).toFixed(2)} ج.م`}/><Review label="طريقة الدفع" value={action === 'APPLY_CREDIT' ? 'من الرصيد المقدم — بدون نقدية جديدة' : methodLabels[method]}/><Review label="الاستحقاقات" value={action === 'PREPAYMENT' ? 'رصيد مقدم غير مرتبط بخدمة' : selectedCharges.map((charge)=>charge.installmentLabel??charge.serviceName).join('، ') || 'توزيع على الأقدم'}/></dl></section>}
      {mutation.isError&&!(mutation.error instanceof UnknownFinancialOutcomeError)&&!(mutation.error instanceof StaleFinancialResponseError)&&<p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{mutation.error instanceof FinancialRecoveryApiError ? mutation.error.message : 'تعذر حفظ العملية.'}</p>}
      <div className="mt-6 flex justify-end gap-2"><Button variant="secondary" onClick={() => reviewing ? setReviewing(false) : onClose()}>{reviewing ? 'رجوع للتعديل' : 'إلغاء'}</Button>{reviewing?<Button variant="gold" disabled={mutation.isPending} onClick={()=>mutation.mutate()}>{mutation.isPending?'جاري التسجيل…':'تأكيد وتسجيل العملية'}</Button>:<Button variant="gold" disabled={!canReview} onClick={()=>setReviewing(true)}>مراجعة العملية</Button>}</div>
    </Card>
  </div>
}

function Summary({label,value}:{label:string;value:string}){return <div><p className="text-[11px] text-ink-500">{label}</p><b className="mt-1 block">{value} ج.م</b></div>}
function Review({label,value}:{label:string;value:string}){return <div><dt className="text-xs text-ink-500">{label}</dt><dd className="mt-1 font-bold">{value}</dd></div>}
