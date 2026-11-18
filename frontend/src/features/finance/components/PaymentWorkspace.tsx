import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Dialog, DialogActions } from '../../../shared/components/ui/Dialog'
import { showSuccess } from '../../../shared/lib/notifications'
import { FinancialRecoveryApiError, financialRecoveryApi, type FinancialRecoveryEnvelope } from '../../../shared/api/financialRecoveryApi'
import { financialRecoveryEnvelopeIds, rememberFinancialRecoveryEnvelope, removeFinancialRecoveryEnvelope } from '../../../shared/model/financialRecoveryLocator'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type PatientAccount, type PaymentMethod } from '../../journey/api/journeyApi'
import { allocatePaymentPiastres, formatPaymentPiastres, MAX_PAYMENT_PIASTRES, parsePaymentPiastres, totalPaymentPiastres } from '../model/paymentMoney'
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
  oldestFirstOnly?: boolean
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

function chargeTotal(charges: PatientAccount['outstandingCharges']) {
  return totalPaymentPiastres(charges.map((charge) => charge.remaining))
}

function fullPaymentAmount(maximum: bigint | null) {
  return maximum !== null && maximum <= MAX_PAYMENT_PIASTRES ? formatPaymentPiastres(maximum) : ''
}

function creditApplicationMaximum(targetTotal: bigint | null, accountDue: bigint | null, availableCredit: bigint | null) {
  if (targetTotal === null || accountDue === null || availableCredit === null) return null
  const accountMaximum = availableCredit < accountDue ? availableCredit : accountDue
  return targetTotal < accountMaximum ? targetTotal : accountMaximum
}

export function PaymentWorkspace({ account, branchId, visitId, initialAction = 'PAYMENT', initialChargeId, oldestFirstOnly=false, onClose, onSaved }: Props) {
  const { accessToken, authorizationScopeKey, can, currentUser } = useAuth()
  const client = useQueryClient()
  const liveAuthorizationScope = useRef(authorizationScopeKey)
  const liveFinancialCommandScope = useRef<string | null>(null)
  const mounted = useRef(true)
  const permittedActions = useMemo(() => [
    ...(can('payments.create') ? ((oldestFirstOnly?['PAYMENT']:['PAYMENT', 'INSTALLMENT']) as PaymentAction[]) : []),
    ...(!oldestFirstOnly&&can('patient_credits.create') ? (['PREPAYMENT'] as PaymentAction[]) : []),
    ...(!oldestFirstOnly&&can('patient_credits.apply') ? (['APPLY_CREDIT'] as PaymentAction[]) : []),
  ], [can,oldestFirstOnly])
  const [action, setAction] = useState<PaymentAction>(permittedActions.includes(initialAction) ? initialAction : permittedActions[0] ?? 'PAYMENT')
  const payableCharges = account.outstandingCharges.filter((charge) => charge.payableNow !== false)
  const eligibleCharges = payableCharges.filter((charge) => action !== 'INSTALLMENT' || charge.source === 'AGREEMENT_OBLIGATION')
  const [selected, setSelected] = useState<string[]>(initialChargeId ? [initialChargeId] : [])
  const selectedCharges = oldestFirstOnly?[]:eligibleCharges.filter((charge) => selected.includes(charge.id))
  const targets = selectedCharges.length ? selectedCharges : eligibleCharges
  const targetTotal = chargeTotal(targets)
  const availableCredit = parsePaymentPiastres(account.summary.credit)
  const accountDue = parsePaymentPiastres(account.summary.remaining)
  const maximum = action === 'PREPAYMENT' ? MAX_PAYMENT_PIASTRES : action === 'APPLY_CREDIT' ? creditApplicationMaximum(targetTotal, accountDue, availableCredit) : targetTotal
  const fullAmount = fullPaymentAmount(maximum)
  const [amount, setAmount] = useState(() => {
    if (action === 'APPLY_CREDIT') return fullAmount
    return initialChargeId ? payableCharges.find((charge) => charge.id === initialChargeId)?.remaining ?? '' : fullPaymentAmount(targetTotal)
  })
  const enteredPiastres = parsePaymentPiastres(amount)
  const amountValid = enteredPiastres !== null && enteredPiastres > 0n && enteredPiastres <= MAX_PAYMENT_PIASTRES && maximum !== null && enteredPiastres <= maximum
  const commandAmount = amountValid ? formatPaymentPiastres(enteredPiastres) : null
  const allocations = amountValid && action !== 'PREPAYMENT' ? allocatePaymentPiastres(enteredPiastres, targets, (charge) => charge.remaining) : null
  const sources = amountValid && action === 'APPLY_CREDIT' ? allocatePaymentPiastres(enteredPiastres, account.credits, (credit) => credit.availableAmount) : null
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

  function changeAction(nextAction: PaymentAction) {
    setAction(nextAction)
    setSelected([])
    if (nextAction === 'PREPAYMENT') setAmount('')
    else if (nextAction === 'APPLY_CREDIT') setAmount(fullPaymentAmount(creditApplicationMaximum(chargeTotal(payableCharges), accountDue, availableCredit)))
    else setAmount(fullPaymentAmount(chargeTotal(payableCharges.filter((charge) => nextAction !== 'INSTALLMENT' || charge.source === 'AGREEMENT_OBLIGATION'))))
    setReviewing(false)
  }

  function buildPendingCommand(amount: string): PendingFinancialCommand {
    const operationType = operationForAction(action)
    const chargeAllocations = allocations?.map(({ id, amount }) => ({ chargeId: id, amount }))
    const command = operationType === 'PREPAYMENT'
      ? { patientId: account.patient.id, branchId, amount, method, externalReference: externalReference.trim() || null, administrativeNote: note.trim() || null, idempotencyKey: idempotencyKey.current }
      : operationType === 'CREDIT_APPLICATION'
        ? { patientId: account.patient.id, branchId, amount, sources: sources?.map(({ id, amount }) => ({ creditId: id, amount })), allocations: chargeAllocations, idempotencyKey: idempotencyKey.current }
        : { patientId: account.patient.id, branchId, ...(visitId ? { visitId } : {}), amount, method, externalReference: externalReference.trim() || null, allocations: chargeAllocations, idempotencyKey: idempotencyKey.current }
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
      if(!canReview || commandAmount === null)throw new Error('انتظر التحقق من محاولات التحصيل السابقة وحالة اليومية قبل الحفظ.')
      const requestScope = authorizationScopeKey
      const pending = buildPendingCommand(commandAmount)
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

  const targetsValid = action === 'PREPAYMENT' || (allocations !== null && (action !== 'APPLY_CREDIT' || sources !== null))
  const recoveryReady=recoveries.isSuccess&&!recoveries.isFetching&&!pendingEnvelope
  const cashReady=!isCashOperation||(cashDay.isSuccess&&!cashDay.isFetching&&!cashUnavailable)
  const canReview = Boolean(accessToken&&permittedActions.includes(action)&&branchId && amountValid && targetsValid && cashReady && recoveryReady)

  if (pendingEnvelope && !mutation.isPending) return <Dialog title="حالة العملية غير مؤكدة" onClose={onClose} size="md" busy={verification.isPending||retryRecovery.isPending} footer={<DialogActions><Button variant="secondary" disabled={verification.isPending||retryRecovery.isPending} onClick={onClose}>إغلاق مؤقتًا</Button><Button variant="gold" disabled={verification.isPending||retryRecovery.isPending} icon={<RefreshCw className={`size-4 ${verification.isPending?'animate-spin':''}`}/>} onClick={()=>verification.mutate()}>{verification.isPending?'جاري التحقق…':'التحقق من العملية'}</Button><Button variant="secondary" disabled={!recoveryServerConfirmed||pendingEnvelope.expired||verification.isPending||retryRecovery.isPending} onClick={()=>retryRecovery.mutate()}>{retryRecovery.isPending?'جاري إعادة الإرسال…':'إعادة إرسال نفس العملية'}</Button></DialogActions>}><div className="text-center"><AlertTriangle className="mx-auto size-12 text-amber-600"/><p className="mt-3 text-sm leading-6 text-ink-600">{recoveryServerConfirmed?'تفاصيل المحاولة محفوظة بشكل آمن على السيرفر. راجع النتيجة قبل ما تسجل أي مبلغ تاني.':'الاتصال انقطع قبل تأكيد حفظ المحاولة. احتفظنا برقم استرجاع غير حساس فقط؛ تحقق بعد رجوع الاتصال قبل أي محاولة جديدة.'}</p>{pendingEnvelope.expired&&<p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">انتهت مدة إعادة التنفيذ. التحقق ما زال متاحًا، لكن إعادة الإرسال مقفولة لحماية الحساب من التكرار.</p>}{verification.isSuccess&&(verification.data.verified.outcome as {status?:string}).status==='UNKNOWN'&&<p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">لسه مش قادرين نأكد النتيجة. ما تنشئش عملية جديدة، وجرّب التحقق بعد استقرار الاتصال.</p>}{(verification.isError||retryRecovery.isError)&&<p className="mt-3 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">تعذر التحقق الآن. ما تنشئش عملية جديدة؛ جرّب التحقق بعد استقرار الاتصال.</p>}</div></Dialog>

  if (result) return <Dialog title={result.title} onClose={onClose} size="md" footer={<DialogActions><Button onClick={onClose}>إغلاق</Button></DialogActions>}><div className="text-center"><CheckCircle2 className="mx-auto size-12 text-success"/>{result.reference&&<p className="number-ltr mt-3 text-right font-bold">رقم العملية: {result.reference}</p>}{result.remaining?<p className="mt-2 text-sm text-ink-500">باقي على المريض {result.remaining} جنيه.</p>:<p className="mt-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">تم تسجيل الدفعة، لكن تعذر تحديث باقي الحساب. افتح حساب المريض لعرض أحدث مبلغ.</p>}</div></Dialog>

  return <Dialog title="مساحة الدفع والتحصيل" description={`${account.patient.fullName} · ${account.patient.fileNumber ?? 'بدون رقم ملف'} · ${branchName}`} onClose={onClose} size="xl" busy={mutation.isPending} footer={<DialogActions><Button variant="secondary" disabled={mutation.isPending} onClick={() => reviewing ? setReviewing(false) : onClose()}>{reviewing ? 'رجوع للتعديل' : 'إلغاء'}</Button>{reviewing?<Button variant="gold" disabled={mutation.isPending||!canReview} onClick={()=>mutation.mutate()}>{mutation.isPending?'جاري التسجيل…':'تأكيد وتسجيل العملية'}</Button>:<Button variant="gold" disabled={!canReview} onClick={()=>setReviewing(true)}>مراجعة العملية</Button>}</DialogActions>}>
      {recoveries.isPending&&<p role="status" className="mt-4 text-sm text-ink-500">جاري مراجعة محاولات التحصيل السابقة…</p>}
      {recoveries.isError&&<div role="alert" className="mt-4 text-sm text-danger">تعذر التحقق من المحاولات السابقة؛ لا يمكن تسجيل دفعة جديدة.<Button variant="secondary" size="sm" onClick={()=>void recoveries.refetch()}>إعادة المحاولة</Button></div>}
      {isCashOperation&&cashDay.isError&&<p role="alert" className="mt-4 text-sm text-danger">تعذر التحقق من حالة اليومية. أعد المحاولة قبل التحصيل النقدي.</p>}
      <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">{permittedActions.map((value) => <button key={value} type="button" onClick={() => changeAction(value)} className={`min-h-12 rounded-xl border px-3 text-sm font-bold ${action === value ? 'border-gold-500 bg-gold-50 text-ink-950' : 'border-black/[0.08] bg-white text-ink-500'}`}>{actionLabels[value]}</button>)}</div>
      {!reviewing ? <>
        <section className="mt-5 rounded-2xl border border-black/[0.07] bg-white p-4"><div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4"><Summary label="إجمالي المطلوب" value={account.summary.charges}/><Summary label="المدفوع" value={account.summary.payments}/><Summary label="المتبقي" value={account.summary.remaining}/><Summary label="الرصيد المقدم" value={account.summary.credit}/></div></section>
        {oldestFirstOnly&&<p className="mt-4 text-sm text-ink-600">الدفعة على إجمالي حساب المريض وتتوزع على أقدم الاستحقاقات أولًا؛ قد لا تسدد الزيارة الحالية إذا كان هناك دين أقدم.</p>}
        {action !== 'PREPAYMENT' && !oldestFirstOnly && <section className="mt-5"><div className="flex items-center justify-between"><div><h3 className="font-bold">حدد الاستحقاق</h3><p className="mt-1 text-xs text-ink-500">اختيار واضح يمنع توزيع الدفعة على قسط أو خدمة غير مقصودة.</p></div></div><div className="mt-3 space-y-2">{eligibleCharges.map((charge) => <label key={charge.id} className="flex min-h-16 items-center gap-3 rounded-xl border border-black/[0.08] bg-white p-3"><input type="checkbox" checked={selected.includes(charge.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, charge.id] : current.filter((id) => id !== charge.id))}/><span className="min-w-0 flex-1"><b>{charge.installmentLabel ?? charge.serviceName}</b><span className="mt-1 block text-xs text-ink-500">{charge.agreementNumber ? `اتفاق ${charge.agreementNumber} · قسط ${charge.installmentSequence ?? '—'}${charge.installmentDueDate ? ` · استحقاق ${charge.installmentDueDate}` : ''}` : `${charge.doctorName ?? '—'} · ${new Date(charge.finalizedAt).toLocaleDateString('ar-EG', { timeZone: 'Africa/Cairo' })}`}</span></span><span className="text-left text-xs">المتبقي<br/><b>{charge.remaining} ج.م</b></span></label>)}{!eligibleCharges.length&&<p className="rounded-xl bg-black/[0.035] p-5 text-center text-sm text-ink-500">لا توجد استحقاقات مناسبة لهذه العملية.</p>}</div></section>}
        <div className="mt-5 grid gap-4 sm:grid-cols-2"><label className="text-xs font-bold">المبلغ<input className="field mt-1" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)}/>{action !== 'PREPAYMENT'&&<button type="button" className="mt-2 text-xs font-bold text-gold-700" disabled={!fullAmount} onClick={() => setAmount(fullAmount)}>استخدام كامل المبلغ المتاح</button>}</label>{action !== 'APPLY_CREDIT'&&<label className="text-xs font-bold">طريقة الدفع<select className="field mt-1" value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)}>{Object.entries(methodLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}{action !== 'APPLY_CREDIT'&&method !== 'CASH'&&<label className="text-xs font-bold sm:col-span-2">المرجع الخارجي<input className="field mt-1" value={externalReference} onChange={(event)=>setExternalReference(event.target.value)} placeholder={referenceHints[method]}/></label>}{action === 'PREPAYMENT'&&<label className="text-xs font-bold sm:col-span-2">ملاحظة إدارية — اختيارية<textarea className="field mt-1 min-h-20" value={note} onChange={(event)=>setNote(event.target.value)}/></label>}</div>
        {action !== 'APPLY_CREDIT'&&<p className="mt-3 text-xs text-ink-500">العملية الواحدة تستخدم وسيلة دفع واحدة. تقسيم المبلغ على أكثر من وسيلة يحتاج عمليتين منفصلتين.</p>}
        {cashUnavailable&&<div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4"><p className="font-bold text-amber-900">{cashDayClosed?`اليومية النقدية مغلقة في ${branchName}`:`اليومية النقدية غير مفتوحة في ${branchName}`}</p><p className="mt-1 text-xs text-amber-800">{cashDayClosed?'لا يمكن تسجيل تحصيل نقدي أو إعادة فتح اليومية من هذه الشاشة. بيانات العملية محفوظة؛ اختر وسيلة غير نقدية أو راجع Owner.':'بيانات العملية محفوظة في الشاشة. افتح اليومية أو اختر وسيلة دفع أخرى.'}</p>{!cashDayClosed&&can('cash_day.open')&&<div className="mt-3 flex flex-wrap items-end gap-2"><label className="text-xs font-bold">رصيد الافتتاح<input className="field mt-1 w-40" inputMode="decimal" value={openingCash} onChange={(event)=>setOpeningCash(event.target.value)}/></label><Button size="sm" disabled={openDay.isPending||Number(openingCash)<0} onClick={()=>openDay.mutate()}>فتح اليومية</Button></div>}</div>}
      </> : <section className="mt-6 rounded-2xl border border-gold-400/50 bg-gold-50 p-5"><h3 className="text-lg font-bold">راجع العملية قبل الحفظ</h3><dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2"><Review label="نوع العملية" value={actionLabels[action]}/><Review label="المريض" value={`${account.patient.fullName} · ${account.patient.fileNumber ?? 'بدون رقم ملف'}`}/><Review label="المبلغ اللي هيتسجل" value={commandAmount === null ? '—' : `${commandAmount} ج.م`}/><Review label="طريقة الدفع" value={action === 'APPLY_CREDIT' ? 'من الرصيد المقدم — بدون نقدية جديدة' : methodLabels[method]}/>{action!=='APPLY_CREDIT'&&method!=='CASH'&&<Review label="المرجع الخارجي" value={externalReference.trim()||'لم يُدخل'}/>}<Review label="الاستحقاقات" value={action === 'PREPAYMENT' ? 'رصيد مقدم غير مرتبط بخدمة' : selectedCharges.map((charge)=>charge.installmentLabel??charge.serviceName).join('، ') || 'توزيع على الأقدم'}/></dl></section>}
      {mutation.isError&&!(mutation.error instanceof UnknownFinancialOutcomeError)&&!(mutation.error instanceof StaleFinancialResponseError)&&<p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{mutation.error instanceof FinancialRecoveryApiError ? mutation.error.message : 'تعذر حفظ العملية.'}</p>}
  </Dialog>
}

function Summary({label,value}:{label:string;value:string}){return <div><p className="text-[11px] text-ink-500">{label}</p><b className="mt-1 block">{value} ج.م</b></div>}
function Review({label,value}:{label:string;value:string}){return <div><dt className="text-xs text-ink-500">{label}</dt><dd className="mt-1 font-bold">{value}</dd></div>}
