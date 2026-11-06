import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Banknote, FilePlus2, PackageCheck, Plus, RefreshCw, Truck, WalletCards } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Dialog as SharedDialog } from '../../../shared/components/ui/Dialog'
import { showSuccess } from '../../../shared/lib/notifications'
import { FinancialRecoveryApiError, financialRecoveryApi, type FinancialRecoveryEnvelope } from '../../../shared/api/financialRecoveryApi'
import { financialRecoveryEnvelopeIds, rememberFinancialRecoveryEnvelope, removeFinancialRecoveryEnvelope } from '../../../shared/model/financialRecoveryLocator'
import { useAuth } from '../../auth/hooks/useAuth'
import { inventoryApi } from '../../inventory/api/inventoryApi'
import {
  SupplierApiError,
  supplierApi,
  type Supplier,
  type SupplierLedger,
  type SupplierPayment,
} from '../api/supplierApi'
import {
  createSupplierPaymentCorrectionDraft,
  hasMaterialSupplierPaymentCorrection,
  supplierPaymentAmountsEqual,
  type PendingSupplierAction,
  type PendingSupplierPayment,
  type SupplierActionKind,
  type SupplierPaymentMethod,
} from '../model/supplierFinancialCommand'

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
const money = (value: string) => `${value} ج.م`
const methodLabel: Record<SupplierPaymentMethod, string> = {
  CASH: 'نقدي',
  CARD: 'بطاقة',
  INSTAPAY: 'InstaPay',
  BANK_TRANSFER: 'تحويل بنكي',
  ELECTRONIC_WALLET: 'محفظة إلكترونية',
}
type Dialog = 'supplier' | 'invoice' | 'payment' | 'goods' | null
type PaymentAction = { mode: 'allocate' | 'correct' | 'refund'; payment: SupplierPayment } | { mode: 'reverse'; payment: SupplierPayment; allocation: SupplierPayment['allocations'][number] }

export function SuppliersPage() {
  const { accessToken, can, currentUser } = useAuth()
  const client = useQueryClient()
  const [selected, setSelected] = useState<Supplier | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [paymentAction, setPaymentAction] = useState<PaymentAction | null>(null)
  const branches = useMemo(() => currentUser?.branches ?? [], [currentUser?.branches])
  const [branchId, setBranchId] = useState('')
  useEffect(() => {
    if (branches.length === 1 && !branchId) setBranchId(branches[0].id)
    if (branchId && !branches.some((branch) => branch.id === branchId)) setBranchId('')
  }, [branchId, branches])
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => supplierApi.list(accessToken!), enabled: Boolean(accessToken) })
  const ledger = useQuery({ queryKey: ['supplier-ledger', selected?.id], queryFn: () => supplierApi.ledger(accessToken!, selected!.id), enabled: Boolean(accessToken && selected) })

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['suppliers'] }),
      client.invalidateQueries({ queryKey: ['supplier-ledger'] }),
      client.invalidateQueries({ queryKey: ['inventory-items'] }),
      client.invalidateQueries({ queryKey: ['daily-summary'] }),
      client.invalidateQueries({ queryKey: ['reports'] }),
    ])
  }

  return <div className="page-container">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gold-600"><Truck className="size-4" />حسابات الموردين</p>
        <h1 className="text-3xl font-bold">الموردون والمدفوعات</h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-500">الفاتورة تثبت الالتزام، والدفعة تثبت خروج المال، والاستلام الفعلي وحده يغيّر المخزون.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-52 text-xs font-bold">الفرع المالي<select aria-label="الفرع المالي" className="field mt-1.5" value={branchId} onChange={(event) => { setBranchId(event.target.value); setDialog(null) }}><option value="">اختر الفرع قبل التسجيل</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
        {can('suppliers.manage') && <Button icon={<Plus className="size-4" />} onClick={() => setDialog('supplier')}>مورد جديد</Button>}
      </div>
    </header>

    <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(17rem,0.8fr)_minmax(0,1.5fr)]">
      <Card className="overflow-hidden">
        <h2 className="border-b border-black/[0.06] p-4 font-bold">قائمة الموردين</h2>
        {suppliers.isLoading && <p className="p-6 text-sm text-ink-500">جاري تحميل الموردين…</p>}
        {suppliers.data?.map((supplier) => <button
          key={supplier.id}
          onClick={() => setSelected(supplier)}
          className={`block min-h-20 w-full border-b border-black/[0.05] p-4 text-right transition hover:bg-black/[0.025] ${selected?.id === supplier.id ? 'bg-gold-50' : ''}`}
        >
          <span className="flex items-start justify-between gap-3"><b>{supplier.name}</b><b className="whitespace-nowrap">{money(supplier.outstanding)}</b></span>
          <span className="mt-1 block text-xs text-ink-500">غير مربوط: {money(supplier.unallocated)}</span>
          {supplier.hasLegacyUnreconciled && <span className="mt-2 inline-flex rounded-full bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-800">سجلات قديمة تحتاج مراجعة</span>}
        </button>)}
      </Card>

      <Card className="overflow-hidden">
        {selected ? <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] p-4">
            <div><h2 className="font-bold">حساب {selected.name}</h2><p className="mt-1 text-xs text-ink-500">متبقي على الفواتير {money(selected.outstanding)} · مدفوع ولسه مش مربوط {money(selected.unallocated)}</p></div>
            <div className="flex flex-wrap gap-2">
              {can('supplier_invoices.create') && <Button size="sm" disabled={!branchId} variant="secondary" icon={<FilePlus2 className="size-4" />} onClick={() => setDialog('invoice')}>فاتورة</Button>}
              {can('supplier_payments.create') && <Button size="sm" disabled={!branchId} icon={<WalletCards className="size-4" />} onClick={() => setDialog('payment')}>دفعة</Button>}
              {can('goods_receipts.create') && <Button size="sm" disabled={!branchId} variant="gold" icon={<PackageCheck className="size-4" />} onClick={() => setDialog('goods')}>استلام بضاعة</Button>}
            </div>
          </div>
          <SupplierLedgerView ledger={ledger.data} loading={ledger.isLoading} canMutate={can('supplier_payments.create')} branchName={(id) => branches.find((branch) => branch.id === id)?.name ?? 'فرع قديم غير محدد'} onAction={setPaymentAction} />
        </> : <p className="p-12 text-center text-sm text-ink-500">اختر موردًا لعرض الفواتير والمدفوعات.</p>}
      </Card>
    </div>

    {dialog === 'supplier' && <SupplierDialog close={() => setDialog(null)} saved={refresh} />}
    {selected && branchId && dialog === 'invoice' && <InvoiceDialog supplier={selected} branchId={branchId} close={() => setDialog(null)} saved={refresh} />}
    {selected && branchId && dialog === 'payment' && <PaymentDialog supplier={selected} branchId={branchId} ledger={ledger.data} close={() => setDialog(null)} saved={refresh} />}
    {selected && branchId && dialog === 'goods' && <GoodsDialog supplier={selected} branchId={branchId} close={() => setDialog(null)} saved={refresh} />}
    {selected && paymentAction && <PaymentActionDialog supplier={selected} suppliers={suppliers.data ?? []} action={paymentAction} ledger={ledger.data} close={() => setPaymentAction(null)} saved={refresh} />}
  </div>
}

function SupplierLedgerView({ ledger, loading, canMutate, branchName, onAction }: { ledger?: SupplierLedger; loading: boolean; canMutate: boolean; branchName: (id: string | null) => string; onAction: (action: PaymentAction) => void }) {
  if (loading) return <p className="p-6 text-sm text-ink-500">جاري تحميل الحساب…</p>
  if (!ledger) return <p className="p-6 text-sm text-danger">تعذر تحميل حساب المورد.</p>
  return <div className="grid gap-0 xl:grid-cols-2">
    <section className="border-b border-black/[0.06] xl:border-b-0 xl:border-l">
      <h3 className="bg-cream-100 px-4 py-3 text-sm font-bold">الفواتير</h3>
      {!ledger.invoices.length && <p className="p-5 text-sm text-ink-500">لا توجد فواتير.</p>}
      {ledger.invoices.map((invoice) => <div key={invoice.id} className="border-t border-black/[0.05] p-4 text-sm">
        <div className="flex justify-between gap-3"><b>{invoice.invoiceNumber}</b><b>{money(invoice.outstandingAmount)} متبقي</b></div>
        <p className="mt-1 text-xs text-ink-500">{branchName(invoice.branchId)} · الإجمالي {money(invoice.amount)} · المربوط {money(invoice.allocatedAmount)} · {invoice.invoiceDate}</p>
        {invoice.recordOrigin === 'LEGACY_UNRECONCILED' && <LegacyBadge />}
      </div>)}
    </section>
    <section>
      <h3 className="bg-cream-100 px-4 py-3 text-sm font-bold">المدفوعات</h3>
      {!ledger.payments.length && <p className="p-5 text-sm text-ink-500">لا توجد مدفوعات.</p>}
      {ledger.payments.map((payment) => <div key={payment.id} className="border-t border-black/[0.05] p-4 text-sm">
        <div className="flex justify-between gap-3"><b>{money(payment.amount)} · {methodLabel[payment.method]}</b><span className="text-xs text-ink-500">{payment.paymentDate ?? 'تاريخ قديم غير محسوم'}</span></div>
        <p className="mt-1 text-xs text-ink-500">{branchName(payment.branchId)} · مربوط {money(payment.allocatedAmount)} · غير مربوط {money(payment.unallocatedAmount)} · مرتجع {money(payment.refundedAmount)}</p>
        {payment.recordOrigin === 'LEGACY_UNRECONCILED' ? <LegacyBadge /> : canMutate && !payment.reversed && <div className="mt-3 flex flex-wrap gap-2">
          {Number(payment.unallocatedAmount) > 0 && <Button size="sm" variant="secondary" onClick={() => onAction({ mode: 'allocate', payment })}>ربط بفواتير</Button>}
          {payment.allocations.map((allocation) => <Button key={allocation.id} size="sm" variant="ghost" onClick={() => onAction({ mode: 'reverse', payment, allocation })}>فك ربط {allocation.invoiceNumber}</Button>)}
          <Button size="sm" variant="secondary" onClick={() => onAction({ mode: 'correct', payment })}>تصحيح الدفعة</Button>
          {Number(payment.unallocatedAmount) > 0 && <Button size="sm" variant="secondary" onClick={() => onAction({ mode: 'refund', payment })}>تسجيل مبلغ مرتجع</Button>}
        </div>}
        {payment.reversed && <span className="mt-2 inline-flex rounded-full bg-black/[0.06] px-2 py-1 text-[11px] font-bold">تم عكس القيد بتصحيح مستقل</span>}
      </div>)}
    </section>
  </div>
}

function LegacyBadge() {
  return <span className="mt-2 inline-flex rounded-full bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-800">قديم وغير داخل في كاش الفرع</span>
}

function SupplierDialog({ close, saved }: { close: () => void; saved: () => Promise<void> }) {
  const { accessToken } = useAuth()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [contact, setContact] = useState('')
  return <Modal title="مورد جديد" close={close}><Form save={async () => {
    await supplierApi.create(accessToken!, { name, phone: phone || undefined, contactName: contact || undefined })
    await saved(); close()
  }}><Field label="اسم المورد" value={name} set={setName} /><Field label="الهاتف (اختياري)" value={phone} set={setPhone} /><Field label="مسؤول التواصل (اختياري)" value={contact} set={setContact} /></Form></Modal>
}

function InvoiceDialog({ supplier, branchId, close, saved }: { supplier: Supplier; branchId: string; close: () => void; saved: () => Promise<void> }) {
  const { accessToken } = useAuth()
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [date, setDate] = useState(today())
  const [key] = useState(() => crypto.randomUUID())
  return <Modal title={`فاتورة · ${supplier.name}`} close={close}>
    <Notice>تسجيل الفاتورة لا يخصم من الكاش ولا يغيّر المخزون.</Notice>
    <Form save={async () => { await supplierApi.invoice(accessToken!, supplier.id, { branchId, invoiceNumber: reference, invoiceDate: date, amount, idempotencyKey: key }); await saved(); await showSuccess('تم تسجيل فاتورة المورد'); close() }}>
      <Field label="رقم الفاتورة" value={reference} set={setReference} />
      <Field label="تاريخ الفاتورة" type="date" value={date} set={setDate} />
      <Field label="إجمالي الفاتورة" type="number" value={amount} set={setAmount} />
    </Form>
  </Modal>
}

function PaymentDialog({ supplier, branchId, ledger, close, saved }: { supplier: Supplier; branchId: string; ledger?: SupplierLedger; close: () => void; saved: () => Promise<void> }) {
  const { accessToken, authorizationScopeKey } = useAuth()
  const client = useQueryClient()
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [date, setDate] = useState(today())
  const [method, setMethod] = useState<SupplierPaymentMethod>('BANK_TRANSFER')
  const [allocationAmounts, setAllocationAmounts] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<FinancialRecoveryEnvelope | null>(null)
  const [recoveryServerConfirmed, setRecoveryServerConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const invoices = ledger?.invoices.filter((invoice) => invoice.branchId === branchId && invoice.recordOrigin === 'ERP_V1' && Number(invoice.outstandingAmount) > 0) ?? []
  const duplicateRisk = Boolean(ledger?.payments.some((payment) =>
    !payment.reversed &&
    payment.branchId === branchId &&
    payment.method === method &&
    payment.paymentDate === date &&
    Number(payment.amount) === Number(amount),
  ))
  const [duplicateRiskAcknowledged, setDuplicateRiskAcknowledged] = useState(false)
  const recoveries = useQuery({
    queryKey: ['financial-recovery-envelopes', authorizationScopeKey],
    queryFn: () => financialRecoveryApi.restore(accessToken!, financialRecoveryEnvelopeIds(window.sessionStorage)),
    enabled: Boolean(accessToken),
  })
  useEffect(() => {
    const recovery = recoveries.data?.find((envelope) => envelope.resourceType === 'SUPPLIER'
      && envelope.resourceId === supplier.id
      && envelope.branchId === branchId
      && envelope.operationType === 'SUPPLIER_PAYMENT'
      && (envelope.status === 'OPEN' || financialRecoveryEnvelopeIds(window.sessionStorage).includes(envelope.id))) ?? null
    setPending(recovery)
    if (recovery) setRecoveryServerConfirmed(true)
  }, [branchId, recoveries.data, supplier.id])
  useEffect(() => { setDuplicateRiskAcknowledged(false) }, [amount, date, method, reference])

  function command(): PendingSupplierPayment {
    return {
      createdAt: new Date().toISOString(),
      command: {
        branchId,
        amount,
        method,
        paymentDate: date,
        externalReference: reference.trim(),
        duplicateRiskAcknowledged,
        allocations: invoices.map((invoice) => ({ invoiceId: invoice.id, amount: allocationAmounts[invoice.id] ?? '' })).filter((row) => Number(row.amount) > 0),
        idempotencyKey: crypto.randomUUID(),
      },
    }
  }

  async function clearPending(envelopeId: string) {
    removeFinancialRecoveryEnvelope(window.sessionStorage, envelopeId)
    setPending(null)
    await client.invalidateQueries({ queryKey: ['financial-recovery-envelopes'] })
  }

  async function submitPending(value: PendingSupplierPayment) {
    setBusy(true); setError('')
    const recoveryId = crypto.randomUUID()
    let envelope: FinancialRecoveryEnvelope | null = null
    rememberFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
    setRecoveryServerConfirmed(false)
    setPending({ id: recoveryId, resourceType: 'SUPPLIER', resourceId: supplier.id, branchId, operationType: 'SUPPLIER_PAYMENT', context: {}, summary: {}, status: 'OPEN', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), expired: false })
    try {
      envelope = await financialRecoveryApi.create(accessToken!, { recoveryId, resourceType: 'SUPPLIER', resourceId: supplier.id, operationType: 'SUPPLIER_PAYMENT', command: value.command })
      if (envelope.id !== recoveryId) {
        removeFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
        rememberFinancialRecoveryEnvelope(window.sessionStorage, envelope.id)
      }
      setRecoveryServerConfirmed(true); setPending(envelope)
      await financialRecoveryApi.execute(accessToken!, envelope.id)
      await clearPending(envelope.id)
      await saved(); await showSuccess('تم تسجيل دفعة المورد'); close()
    } catch (cause) {
      if ((cause instanceof FinancialRecoveryApiError || cause instanceof SupplierApiError) && cause.status < 500) {
        await clearPending(recoveryId)
        setError(cause.code === 'SUPPLIER_PAYMENT_DUPLICATE_REVIEW_REQUIRED'
          ? 'في دفعة مشابهة مسجلة. راجع المرجع وفعّل تأكيد المراجعة قبل المحاولة.'
          : cause.message)
      } else {
        if (!envelope) await client.invalidateQueries({ queryKey: ['financial-recovery-envelopes'] }).catch(() => undefined)
        setError('نتيجة العملية غير مؤكدة. لا تسجل دفعة جديدة؛ استخدم «التحقق من العملية».')
      }
    } finally { setBusy(false) }
  }

  async function verify() {
    if (!pending) return
    setBusy(true); setError('')
    try {
      const verified = await financialRecoveryApi.verify(accessToken!, pending.id)
      if ((verified.outcome as { status?: string }).status === 'COMMITTED') {
        await clearPending(pending.id)
        await saved(); await showSuccess('تم العثور على الدفعة المسجلة'); close()
      } else setError('العملية لم تظهر كعملية مسجلة. أعد إرسال نفس العملية فقط، بنفس رقمها الحالي.')
    } catch { setError('تعذر التحقق الآن. لا تنشئ دفعة جديدة.') } finally { setBusy(false) }
  }

  async function retry() {
    if (!pending) return
    setBusy(true); setError('')
    try {
      await financialRecoveryApi.execute(accessToken!, pending.id)
      await clearPending(pending.id)
      await saved(); await showSuccess('تم تسجيل دفعة المورد'); close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذر إعادة إرسال نفس العملية.')
    } finally { setBusy(false) }
  }

  return <Modal title={`دفعة · ${supplier.name}`} close={close}>
    {pending ? <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">
      <div className="flex items-center gap-2 font-bold text-amber-900"><AlertTriangle className="size-5" />عملية غير مؤكدة</div>
      <p>المبلغ {money(String(pending.summary.amount ?? '0.00'))} · {methodLabel[String(pending.summary.method) as SupplierPaymentMethod] ?? 'وسيلة مسجلة'} · {String(pending.summary.date ?? '—')}</p>
      <p className="text-xs text-amber-900">{recoveryServerConfirmed ? 'المحاولة الأصلية محفوظة على السيرفر. تحقق أولًا، أو أعد إرسال نفس العملية بنفس الهوية.' : 'الاتصال انقطع قبل تأكيد الحفظ. احتفظنا برقم استرجاع غير حساس فقط؛ تحقق بعد رجوع الاتصال.'}</p>
      {pending.expired && <p className="text-xs font-bold text-amber-900">انتهت مدة إعادة التنفيذ؛ التحقق فقط متاح.</p>}
      <div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy} icon={<RefreshCw className="size-4" />} onClick={verify}>التحقق من العملية</Button><Button size="sm" variant="secondary" disabled={busy || !recoveryServerConfirmed || pending.expired} onClick={retry}>إعادة إرسال نفس العملية</Button></div>
      {error && <p className="text-danger">{error}</p>}
    </div> : <form onSubmit={(event) => { event.preventDefault(); void submitPending(command()) }} className="space-y-4">
      <Notice>{method === 'CASH' ? 'الدفع النقدي سيخصم كامل المبلغ مرة واحدة من كاش يوم الدفع.' : 'الدفع الإلكتروني يُسجل على المورد ولا يغيّر الكاش الفعلي.'}</Notice>
      <Field label="دفعت كام؟" type="number" value={amount} set={setAmount} />
      <Field label="تاريخ الدفع" type="date" value={date} set={setDate} />
      <SelectMethod value={method} set={setMethod} />
      <Field label={method === 'CASH' ? 'رقم إيصال المورد أو سند الصرف' : 'مرجع العملية البنكية أو الإلكترونية'} value={reference} set={setReference} />
      {duplicateRisk && <label className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-950"><input className="mt-1 size-4" type="checkbox" checked={duplicateRiskAcknowledged} onChange={(event) => setDuplicateRiskAcknowledged(event.target.checked)} /><span><b className="block">تنبيه: توجد دفعة مشابهة</b>تأكد إن المرجع يخص عملية مستقلة فعلًا. اختلاف المرجع وحده لا يثبت إن الدفع حصل مرتين.</span></label>}
      {invoices.length > 0 && <fieldset className="space-y-2 rounded-xl border border-black/[0.08] p-3"><legend className="px-1 text-sm font-bold">اربط الدفعة بالفواتير (اختياري)</legend>{invoices.map((invoice) => <label key={invoice.id} className="grid grid-cols-[1fr_8rem] items-center gap-3 text-xs"><span>{invoice.invoiceNumber}<small className="block text-ink-500">المتبقي {money(invoice.outstandingAmount)}</small></span><input aria-label={`مبلغ الربط للفاتورة ${invoice.invoiceNumber}`} className="field" type="number" min="0" max={invoice.outstandingAmount} step="0.01" value={allocationAmounts[invoice.id] ?? ''} onChange={(event) => setAllocationAmounts((current) => ({ ...current, [invoice.id]: event.target.value }))} /></label>)}</fieldset>}
      {error && <p className="rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{error}</p>}
      <Button type="submit" variant="gold" disabled={busy || !branchId || Number(amount) <= 0 || !reference.trim() || (duplicateRisk && !duplicateRiskAcknowledged)}>{busy ? 'جاري التسجيل…' : 'تسجيل الدفعة'}</Button>
    </form>}
  </Modal>
}

function PaymentActionDialog({ supplier, suppliers, action, ledger, close, saved }: { supplier: Supplier; suppliers: Supplier[]; action: PaymentAction; ledger?: SupplierLedger; close: () => void; saved: () => Promise<void> }) {
  const { accessToken, authorizationScopeKey } = useAuth()
  const client = useQueryClient()
  const correctionDraft = createSupplierPaymentCorrectionDraft({
    supplierId: action.payment.supplierId,
    branchId: action.payment.branchId ?? '',
    amount: action.payment.amount,
    method: action.payment.method,
    paymentDate: action.payment.paymentDate ?? action.payment.businessDate ?? '',
    externalReference: action.payment.externalReference,
  })
  const [amount, setAmount] = useState(action.mode === 'correct' ? correctionDraft.amount : '')
  const [reason, setReason] = useState('')
  const [method, setMethod] = useState<SupplierPaymentMethod>(correctionDraft.method)
  const [date, setDate] = useState(action.mode === 'correct' ? correctionDraft.paymentDate : today())
  const [targetSupplierId, setTargetSupplierId] = useState(correctionDraft.supplierId)
  const [externalReference, setExternalReference] = useState(correctionDraft.externalReference ?? '')
  const [allocationAmounts, setAllocationAmounts] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [duplicateRiskAcknowledged, setDuplicateRiskAcknowledged] = useState(false)
  const [serverDuplicateRisk, setServerDuplicateRisk] = useState(false)
  const [actionKey] = useState(() => crypto.randomUUID())
  const invoices = ledger?.invoices.filter((invoice) => invoice.branchId === action.payment.branchId && invoice.recordOrigin === 'ERP_V1' && Number(invoice.outstandingAmount) > 0) ?? []
  const kind: SupplierActionKind = action.mode === 'allocate' ? 'SUPPLIER_ALLOCATION' : action.mode === 'reverse' ? 'SUPPLIER_ALLOCATION_REVERSAL' : action.mode === 'correct' ? 'SUPPLIER_PAYMENT_CORRECTION' : 'SUPPLIER_REFUND'
  const allocationId = action.mode === 'reverse' ? action.allocation.id : null
  const [pending, setPending] = useState<FinancialRecoveryEnvelope | null>(null)
  const [recoveryServerConfirmed, setRecoveryServerConfirmed] = useState(false)
  const recoveries = useQuery({
    queryKey: ['financial-recovery-envelopes', authorizationScopeKey],
    queryFn: () => financialRecoveryApi.restore(accessToken!, financialRecoveryEnvelopeIds(window.sessionStorage)),
    enabled: Boolean(accessToken),
  })
  const title = action.mode === 'allocate' ? 'ربط دفعة بفواتير' : action.mode === 'reverse' ? 'فك ربط خاطئ' : action.mode === 'correct' ? 'تصحيح دفعة مسجلة' : 'تسجيل مبلغ رجع من المورد'
  const replacementFields = { supplierId: targetSupplierId, branchId: action.payment.branchId ?? '', amount, method, paymentDate: date, externalReference }
  const hasMaterialChange = action.mode !== 'correct' || hasMaterialSupplierPaymentCorrection(correctionDraft, replacementFields)
  const duplicateRisk = action.mode === 'correct' && (serverDuplicateRisk || Boolean(ledger?.payments.some((payment) =>
    payment.id !== action.payment.id
    && !payment.reversed
    && payment.supplierId === targetSupplierId
    && payment.branchId === action.payment.branchId
    && payment.method === method
    && payment.paymentDate === date
    && supplierPaymentAmountsEqual(payment.amount, amount),
  )))
  useEffect(() => { setDuplicateRiskAcknowledged(false); setServerDuplicateRisk(false) }, [targetSupplierId, amount, date, method])
  useEffect(() => {
    const recovery = recoveries.data?.find((envelope) => envelope.resourceType === 'SUPPLIER'
      && envelope.resourceId === supplier.id
      && envelope.branchId === action.payment.branchId
      && envelope.operationType === kind
      && envelope.context.paymentId === action.payment.id
      && (envelope.context.allocationId ?? null) === allocationId
      && (envelope.status === 'OPEN' || financialRecoveryEnvelopeIds(window.sessionStorage).includes(envelope.id))) ?? null
    setPending(recovery)
    if (recovery) setRecoveryServerConfirmed(true)
  }, [action.payment.branchId, action.payment.id, allocationId, kind, recoveries.data, supplier.id])

  function command(): PendingSupplierAction {
    const idempotencyKey = actionKey
    const payload = action.mode === 'allocate'
      ? { allocations: invoices.map((invoice) => ({ invoiceId: invoice.id, amount: allocationAmounts[invoice.id] ?? '' })).filter((row) => Number(row.amount) > 0), idempotencyKey }
      : action.mode === 'reverse'
        ? { reason, idempotencyKey }
        : action.mode === 'correct'
          ? { reason: reason.trim(), idempotencyKey, replacement: { supplierId: targetSupplierId, branchId: action.payment.branchId, amount, method, paymentDate: date, externalReference: externalReference.trim(), duplicateRiskAcknowledged, allocations: [] } }
          : { amount, method, refundDate: date, idempotencyKey }
    return { createdAt: new Date().toISOString(), kind, paymentId: action.payment.id, allocationId, command: payload }
  }

  async function clearPending(envelopeId: string) {
    removeFinancialRecoveryEnvelope(window.sessionStorage, envelopeId)
    setPending(null)
    await client.invalidateQueries({ queryKey: ['financial-recovery-envelopes'] })
  }

  async function submit(value: PendingSupplierAction) {
    setBusy(true); setError('')
    const recoveryId = crypto.randomUUID()
    let envelope: FinancialRecoveryEnvelope | null = null
    rememberFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
    setRecoveryServerConfirmed(false)
    setPending({ id: recoveryId, resourceType: 'SUPPLIER', resourceId: supplier.id, branchId: action.payment.branchId ?? '', operationType: value.kind, context: { paymentId: value.paymentId, ...(value.allocationId ? { allocationId: value.allocationId } : {}) }, summary: {}, status: 'OPEN', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), expired: false })
    try {
      envelope = await financialRecoveryApi.create(accessToken!, {
        recoveryId,
        resourceType: 'SUPPLIER',
        resourceId: supplier.id,
        operationType: value.kind,
        context: { paymentId: value.paymentId, ...(value.allocationId ? { allocationId: value.allocationId } : {}) },
        command: value.command,
      })
      if (envelope.id !== recoveryId) {
        removeFinancialRecoveryEnvelope(window.sessionStorage, recoveryId)
        rememberFinancialRecoveryEnvelope(window.sessionStorage, envelope.id)
      }
      setRecoveryServerConfirmed(true); setPending(envelope)
      await financialRecoveryApi.execute(accessToken!, envelope.id)
      await clearPending(envelope.id)
      await saved(); await showSuccess(action.mode === 'refund' ? 'تم تسجيل المبلغ المرتجع' : 'تم تسجيل التصحيح بدون حذف التاريخ'); close()
    } catch (cause) {
      if ((cause instanceof FinancialRecoveryApiError || cause instanceof SupplierApiError) && cause.status < 500) {
        await clearPending(recoveryId)
        if (cause.code === 'SUPPLIER_PAYMENT_DUPLICATE_REVIEW_REQUIRED') { setServerDuplicateRisk(true); setError('توجد دفعة نشطة بنفس المورد والفرع والمبلغ والطريقة والتاريخ. راجعها ثم فعّل إقرار التكرار لو التصحيح مقصود.') }
        else if (cause.code === 'SUPPLIER_PAYMENT_CORRECTION_NO_CHANGE') setError('لم يتغير أي بيان مالي مؤثر. عدّل بيانًا واحدًا على الأقل قبل الحفظ.')
        else if (cause.code === 'CASH_DAY_CLOSED' || cause.code === 'CASH_DAY_NOT_OPEN') setError('لا يمكن تصحيح دفعة نقدية على يوم مالي مغلق أو غير مفتوح.')
        else setError(cause.message)
      } else {
        if (!envelope) await client.invalidateQueries({ queryKey: ['financial-recovery-envelopes'] }).catch(() => undefined)
        setError('نتيجة العملية غير مؤكدة. لا تنشئ عملية جديدة؛ تحقق بعد رجوع الاتصال.')
      }
    } finally { setBusy(false) }
  }

  async function verify() {
    if (!pending) return
    setBusy(true); setError('')
    try {
      const verified = await financialRecoveryApi.verify(accessToken!, pending.id)
      if ((verified.outcome as { status?: string }).status === 'COMMITTED') {
        await clearPending(pending.id)
        await saved(); await showSuccess('تم العثور على العملية المسجلة'); close()
      } else setError('العملية لم تظهر كعملية مسجلة. أعد إرسال نفس العملية فقط، بنفس رقمها الحالي.')
    } catch { setError('تعذر التحقق الآن. لا تنشئ عملية جديدة.') } finally { setBusy(false) }
  }

  async function retry() {
    if (!pending) return
    setBusy(true); setError('')
    try {
      await financialRecoveryApi.execute(accessToken!, pending.id)
      await clearPending(pending.id)
      await saved(); await showSuccess(action.mode === 'refund' ? 'تم تسجيل المبلغ المرتجع' : 'تم تسجيل التصحيح بدون حذف التاريخ'); close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذر إعادة إرسال نفس العملية.')
    } finally { setBusy(false) }
  }

  return <Modal title={title} close={close}>
    {pending ? <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">
      <div className="flex items-center gap-2 font-bold text-amber-900"><AlertTriangle className="size-5" />عملية غير مؤكدة</div>
      <p>{recoveryServerConfirmed ? 'المحاولة الأصلية محفوظة على السيرفر. تحقق أولًا، أو أعد إرسال نفس الأمر بنفس الهوية.' : 'الاتصال انقطع قبل تأكيد الحفظ. احتفظنا برقم استرجاع غير حساس فقط؛ تحقق بعد رجوع الاتصال.'}</p>
      {pending.expired && <p className="text-xs font-bold text-amber-900">انتهت مدة إعادة التنفيذ؛ التحقق فقط متاح.</p>}
      <div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy} icon={<RefreshCw className="size-4" />} onClick={verify}>التحقق من العملية</Button><Button size="sm" variant="secondary" disabled={busy || !recoveryServerConfirmed || pending.expired} onClick={retry}>إعادة إرسال نفس العملية</Button></div>
      {error && <p className="text-danger">{error}</p>}
    </div> : <form onSubmit={(event) => { event.preventDefault(); void submit(command()) }} className="space-y-3">
      {action.mode === 'allocate' && <><Notice>الربط لا يخرج فلوس جديدة؛ هو يوزع جزءًا من دفعة مسجلة بالفعل.</Notice>{invoices.map((invoice) => <Field key={invoice.id} label={`${invoice.invoiceNumber} — متبقي ${money(invoice.outstandingAmount)}`} type="number" value={allocationAmounts[invoice.id] ?? ''} set={(value) => setAllocationAmounts((current) => ({ ...current, [invoice.id]: value }))} />)}</>}
      {action.mode === 'reverse' && <><Notice>سيتم فك ربط {money(action.allocation.amount)} عن الفاتورة {action.allocation.invoiceNumber} بدون حركة كاش جديدة.</Notice><Field label="سبب التصحيح" value={reason} set={setReason} /></>}
      {action.mode === 'correct' && <>
        <Notice>القيد الأصلي لن يُحذف. سيتم عكسه وإنشاء دفعة بديلة بدون حركة مالية ثانية. تاريخ الدفع الأصلي محفوظ افتراضيًا، وأي تغيير عليه مقصود ومسجل.</Notice>
        <div className="grid gap-3 rounded-xl border border-black/[0.08] bg-white p-3 text-xs sm:grid-cols-2">
          <CorrectionSummary title="قبل التصحيح" supplier={supplier.name} date={correctionDraft.paymentDate} amount={correctionDraft.amount} method={correctionDraft.method} />
          <CorrectionSummary title="بعد التصحيح" supplier={suppliers.find((option) => option.id === targetSupplierId)?.name ?? 'مورد غير متاح'} date={date} amount={amount || '0.00'} method={method} />
        </div>
        <Field label="سبب التصحيح" value={reason} set={setReason} />
        <label className="block text-xs font-bold">المورد الصحيح<select aria-label="المورد الصحيح" className="field mt-1.5" value={targetSupplierId} onChange={(event) => setTargetSupplierId(event.target.value)} required>{suppliers.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        <Field label="المبلغ الصحيح" type="number" value={amount} set={setAmount} />
        <Field label="تاريخ الدفع الصحيح" type="date" value={date} set={setDate} />
        <SelectMethod value={method} set={setMethod} />
        <Field label={method === 'CASH' ? 'رقم إيصال المورد أو سند الصرف' : 'مرجع العملية البنكية أو الإلكترونية'} value={externalReference} set={setExternalReference} />
        {!hasMaterialChange && <p className="rounded-xl bg-amber-50 p-3 text-xs font-bold text-amber-900">لم يتغير أي بيان مالي مؤثر. لن يتم إنشاء عكس أو دفعة بديلة.</p>}
        {duplicateRisk && <label className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-950"><input className="mt-1 size-4" type="checkbox" checked={duplicateRiskAcknowledged} onChange={(event) => setDuplicateRiskAcknowledged(event.target.checked)} /><span><b className="block">مراجعة تكرار مطلوبة</b>توجد دفعة نشطة مطابقة للبيانات الجديدة. راجع المرجع ثم أكد أن الاستبدال مقصود.</span></label>}
      </>}
      {action.mode === 'refund' && <><Notice>ده مبلغ رجع فعليًا من المورد. الحد الأقصى هو الجزء غير المربوط حاليًا: {money(action.payment.unallocatedAmount)}. لو محتاج ترجع مبلغ مربوط، فك الربط الأول بشكل صريح.</Notice><Field label="المبلغ المرتجع" type="number" value={amount} set={setAmount} /><Field label="تاريخ الاستلام" type="date" value={date} set={setDate} /><SelectMethod value={method} set={setMethod} /></>}
      {error && <p className="rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{error}</p>}
      <Button type="submit" variant="gold" disabled={busy || (action.mode === 'correct' && (!reason.trim() || !hasMaterialChange || !date || !externalReference.trim() || (duplicateRisk && !duplicateRiskAcknowledged)))}>{busy ? 'جاري الحفظ…' : 'حفظ'}</Button>
    </form>}
  </Modal>
}

function CorrectionSummary({ title, supplier, date, amount, method }: { title: string; supplier: string; date: string; amount: string; method: SupplierPaymentMethod }) {
  return <section><h3 className="font-bold text-gold-700">{title}</h3><dl className="mt-2 space-y-1 text-ink-600"><div className="flex justify-between gap-2"><dt>المورد</dt><dd className="font-bold text-ink-950">{supplier}</dd></div><div className="flex justify-between gap-2"><dt>التاريخ</dt><dd className="number-ltr font-bold text-ink-950">{date || '—'}</dd></div><div className="flex justify-between gap-2"><dt>المبلغ</dt><dd className="number-ltr font-bold text-ink-950">{money(amount)}</dd></div><div className="flex justify-between gap-2"><dt>الطريقة</dt><dd className="font-bold text-ink-950">{methodLabel[method]}</dd></div></dl></section>
}

function GoodsDialog({ supplier, branchId, close, saved }: { supplier: Supplier; branchId: string; close: () => void; saved: () => Promise<void> }) {
  const { accessToken } = useAuth()
  const items = useQuery({ queryKey: ['inventory-items'], queryFn: () => inventoryApi.items(accessToken!), enabled: Boolean(accessToken) })
  const [itemId, setItem] = useState('')
  const [itemSearch, setItemSearch] = useState('')
  const [expected, setExpected] = useState('')
  const [received, setReceived] = useState('')
  const [reference, setReference] = useState('')
  const query = itemSearch.trim().toLocaleLowerCase('ar')
  const options = items.data?.filter((item) => item.branchId === branchId && item.status === 'ACTIVE' && (!query || `${item.name} ${item.sku ?? ''}`.toLocaleLowerCase('ar').includes(query))) ?? []
  return <Modal title={`استلام من ${supplier.name}`} close={close}>
    <Notice>المخزون يزيد بالكمية المستلمة فقط. الاستلام لا يغيّر حساب المورد.</Notice>
    <Form save={async () => { await supplierApi.goodsReceipt(accessToken!, supplier.id, { branchId, reference: reference || undefined, idempotencyKey: crypto.randomUUID(), items: [{ itemId, expectedQuantity: expected, receivedQuantity: received }] }); await saved(); close() }}>
      <Field label="ابحث في دليل الأصناف النشطة" type="search" value={itemSearch} set={setItemSearch} />
      <label className="block text-xs font-bold">الصنف<select className="field mt-1.5" value={itemId} onChange={(event) => setItem(event.target.value)} required><option value="">اختر الصنف</option>{options.map((item) => <option key={item.id} value={item.id}>{item.name}{item.sku ? ` · ${item.sku}` : ''}</option>)}</select></label>
      {!items.isLoading && !options.length && <div className="rounded-xl border border-dashed border-black/10 p-3 text-sm"><p>لا يوجد صنف نشط مطابق في الفرع الحالي.</p><p className="mt-2 text-xs text-ink-500">إضافة وإدارة الأصناف مؤجلة خارج نطاق Core V1.</p></div>}
      <Field label="الكمية المتوقعة" type="number" value={expected} set={setExpected} />
      <Field label="الكمية المستلمة فعليًا" type="number" value={received} set={setReceived} />
      <Field label="مرجع (اختياري)" value={reference} set={setReference} />
    </Form>
  </Modal>
}

function SelectMethod({ value, set }: { value: SupplierPaymentMethod; set: (value: SupplierPaymentMethod) => void }) {
  return <label className="block text-xs font-bold">طريقة الدفع<select className="field mt-1.5" value={value} onChange={(event) => set(event.target.value as SupplierPaymentMethod)}>{Object.entries(methodLabel).map(([method, label]) => <option key={method} value={method}>{label}</option>)}</select></label>
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="mb-3 rounded-xl bg-cream-100 p-3 text-xs leading-5"><Banknote className="ms-1 inline size-4" />{children}</p>
}

function Form({ save, children }: { save: () => Promise<void>; children: ReactNode }) {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault(); if (pending) return
    setPending(true); setError('')
    try { await save() } catch (cause) { setError(cause instanceof Error ? cause.message : 'تعذر الحفظ') } finally { setPending(false) }
  }
  return <form onSubmit={submit} className="space-y-3">{children}{error && <p className="rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{error}</p>}<Button type="submit" variant="gold" disabled={pending}>{pending ? 'جاري الحفظ…' : 'حفظ'}</Button></form>
}

function Field({ label, value, set, type = 'text' }: { label: string; value: string; set: (value: string) => void; type?: string }) {
  return <label className="block text-xs font-bold">{label}<input className="field mt-1.5" required={!label.includes('اختياري')} type={type} min={type === 'number' ? '0.01' : undefined} step={type === 'number' ? '0.01' : undefined} value={value} onChange={(event) => set(event.target.value)} /></label>
}

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return <SharedDialog title={title} onClose={close} size="md">{children}</SharedDialog>
}
