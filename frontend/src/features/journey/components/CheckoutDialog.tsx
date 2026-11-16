import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Dialog, DialogActions } from '../../../shared/components/ui/Dialog'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type Appointment, type ClinicalServiceFinanceItem, type PaymentMethod } from '../api/journeyApi'
import { completeCheckoutFlow } from '../lib/checkoutFlow'
import { checkoutFinancialState } from '../model/checkoutFinancialState'
import { checkoutIntentKey, clearCheckoutIntentKey } from '../lib/checkoutIntentLocator'
import { useFinancialRecoveryIntent } from '../../finance/hooks/useFinancialRecoveryIntent'

export function CheckoutDialog({ appointment, onClose, onSaved }: { appointment: Appointment; onClose: () => void; onSaved: () => void }) {
  const { accessToken, authorizationScopeKey } = useAuth(); const [amount, setAmount] = useState(''); const [method, setMethod] = useState<PaymentMethod>('CASH'); const [saving, setSaving] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [paymentPosted, setPaymentPosted] = useState(false)
  const navigate = useNavigate()
  const checkoutKey = useRef(checkoutIntentKey(window.sessionStorage, appointment.id))
  const paymentRecovery = useFinancialRecoveryIntent({ accessToken, authorizationScopeKey, resourceType: 'PATIENT', resourceId: appointment.patientId, branchId: appointment.branchId, operationType: 'PAYMENT' })
  const account = useQuery({ queryKey: ['patient-journey', appointment.patientId, authorizationScopeKey], queryFn: () => journeyApi.patientJourney(accessToken!, appointment.patientId), enabled: Boolean(accessToken) })
  const financialAccount = useQuery({ queryKey: ['patient-account', appointment.patientId, authorizationScopeKey], queryFn: () => journeyApi.patientAccount(accessToken!, appointment.patientId), enabled: Boolean(accessToken) })
  const completedServices = useQuery({ queryKey: ['clinical-service-finance', appointment.patientId, appointment.branchId, authorizationScopeKey], queryFn: () => journeyApi.clinicalServiceFinanceQueue(accessToken!, appointment.patientId, appointment.branchId), enabled: Boolean(accessToken) })
  const visit = account.data?.visits.find((item) => item.appointmentId === appointment.id)
  const totals = account.data?.account
  const visitPlanItemIds = new Set((visit?.serviceLines ?? []).map((line) => line.treatmentPlanItemId).filter((id): id is string => Boolean(id)))
  const settledPlanItemIds = (financialAccount.data?.ordinaryTreatmentAgreements ?? []).filter((agreement) => visitPlanItemIds.has(agreement.treatmentPlanItemId) && Number(agreement.agreementRemaining) === 0).map((agreement) => agreement.treatmentPlanItemId)
  const financialState = checkoutFinancialState({
    visitId: visit?.id,
    accountState: financialAccount.isError ? 'ERROR' : financialAccount.data ? 'READY' : 'LOADING',
    queueState: completedServices.isError ? 'ERROR' : completedServices.data ? 'READY' : 'LOADING',
    outstandingCharges: financialAccount.data?.outstandingCharges ?? [],
    completedServices: completedServices.data ?? [],
    settledPlanItemIds,
  })
  const visitOutstanding = financialState.amountDue
  const patientOutstanding = Number(financialAccount.data?.summary.remaining ?? 0)
  const financiallyVerifiable = paymentRecovery.ready && !['LOADING','ERROR','AWAITING_ACTIVATION'].includes(financialState.kind)
  async function submit() {
    if (!accessToken || saving) return
    if (Number(amount)>patientOutstanding) { setError('المبلغ أكبر من إجمالي الرصيد المستحق على المريض.'); return }
    setSaving(true); setError(''); setNotice('')
    let paid = paymentPosted
    try {
      const result = await completeCheckoutFlow({
        paymentAlreadyPosted: paymentPosted,
        postPayment: amount ? async () => {
          const result = await paymentRecovery.executeCommand({ patientId: appointment.patientId, branchId: appointment.branchId, visitId: visit?.id, amount, method })
          if ((result.verified.outcome as {status?:string}).status !== 'RECORDED') throw new Error('تعذر تأكيد تسجيل التحصيل. راجع نفس العملية قبل إعادة المحاولة.')
          return result
        } : undefined,
        checkout: () => journeyApi.checkout(accessToken, appointment.id, { expectedAppointmentVersion: appointment.version, idempotencyKey: checkoutKey.current }),
        onPaymentPosted: () => { paid = true; setPaymentPosted(true) },
      })
      paid = result.paymentPosted
      await paymentRecovery.clearPending()
      clearCheckoutIntentKey(window.sessionStorage, appointment.id)
      await showSuccess(paid ? 'تم تسجيل الدفعة وإنهاء الزيارة' : 'تم إنهاء الزيارة بنجاح'); onSaved(); onClose()
    } catch (e) {
      setError(paid ? 'تم تسجيل التحصيل، لكن تعذر إتمام الخروج.' : e instanceof Error ? e.message : 'تعذر إتمام الحساب')
    } finally { setSaving(false) }
  }
  async function recoverPayment(retry=false){
    setSaving(true);setError('');setNotice('')
    try{
      const result=retry?await paymentRecovery.retryPending():await paymentRecovery.verifyPending()
      if((result.outcome as {status?:string}).status!=='RECORDED'){setError('النتيجة لسه غير مؤكدة. ما تسجلش دفعة جديدة؛ حاول التحقق بعد استقرار الاتصال.');return}
      setPaymentPosted(true);setAmount('');setNotice('تم تأكيد التحصيل من السجل المالي. اضغط إتمام الزيارة لإكمال الخروج بدون تحصيل جديد.')
    }catch(cause){setError(cause instanceof Error?cause.message:'تعذر التحقق من التحصيل')}finally{setSaving(false)}
  }
  if(paymentRecovery.pendingEnvelope&&!paymentPosted)return <Dialog title={`استكمال حساب ${appointment.patientName}`} description="فيه محاولة تحصيل سابقة لازم تتراجع قبل إنشاء أي دفعة جديدة." onClose={onClose} busy={saving||paymentRecovery.busy} size="sm" footer={<DialogActions><Button variant="secondary" disabled={saving||paymentRecovery.busy} onClick={onClose}>إغلاق مؤقتًا</Button><Button variant="secondary" disabled={saving||paymentRecovery.busy} onClick={()=>void recoverPayment()}>التحقق من النتيجة</Button><Button variant="gold" disabled={saving||paymentRecovery.busy} onClick={()=>void recoverPayment(true)}>إعادة إرسال نفس التحصيل</Button></DialogActions>}><StateBox tone="warning" title="التحصيل غير مؤكد في الشاشة" body="لن نصدر هوية دفع جديدة. التحقق يتم من السجل المالي الموثوق، وإعادة الإرسال تستخدم نفس الأمر فقط."/>{error&&<p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{error}</p>}</Dialog>
  return <Dialog title={`إنهاء زيارة ${appointment.patientName}`} description="الخروج التشغيلي منفصل عن التسوية المالية؛ ويمكن تسجيل دفعة جزئية أو الخروج برصيد قائم وفق الصلاحيات الحالية." onClose={onClose} busy={saving} size="sm" footer={<DialogActions><Button variant="secondary" disabled={saving} onClick={onClose}>إلغاء</Button><Button variant="gold" disabled={saving||!financiallyVerifiable} onClick={()=>void submit()}>{saving?'جاري الحفظ…':paymentPosted?'إعادة محاولة إتمام الخروج':'إتمام الزيارة'}</Button></DialogActions>}><p className="mb-3 text-xs leading-5 text-ink-500">الأرقام دي تخص إجمالي حساب المريض في العيادة، مش الزيارة الحالية بس.</p>{paymentRecovery.recoveries.isPending&&<StateBox tone="neutral" title="جاري مراجعة محاولات التحصيل السابقة" body="زر الإتمام هيفضل مقفول لحد ما نتأكد إن مفيش تحصيل سابق محتاج استرجاع."/>}{paymentRecovery.recoveries.isError&&<StateBox tone="warning" title="تعذر التحقق من محاولات التحصيل السابقة" body="استعد الاتصال قبل تسجيل دفعة أو إتمام الخروج حتى لا تتكرر العملية."/>}<div className="grid grid-cols-3 gap-2 text-center"><Summary label="إجمالي استحقاقات المريض" value={totals?.charges}/><Summary label="صافي مدفوعات المريض" value={totals?.payments}/><Summary label="إجمالي الرصيد على المريض" value={totals?.remaining}/></div>{visit&&<div className="mt-4 rounded-xl bg-ink-950/[0.035] p-3 text-sm"><p className="font-bold">الخدمات المنفذة</p><ul className="mt-2 space-y-1">{visit.serviceLines.map(line=>{const finance=completedServices.data?.find(item=>item.id===line.id);const settledPlanItem=Boolean(line.treatmentPlanItemId&&settledPlanItemIds.includes(line.treatmentPlanItemId));return <li key={line.id??line.serviceId}>{line.serviceName} · {financeStatusLabel(finance,settledPlanItem)}</li>})}</ul>{visit.administrativeHandoffNote&&<p className="mt-3 border-t border-black/[0.06] pt-3"><b>ملاحظة الطبيب للاستقبال:</b> {visit.administrativeHandoffNote}</p>}</div>}
    {financialState.kind==='LOADING'&&<StateBox tone="neutral" title="جاري التحقق من الحالة المالية" body="لن يعتبر النظام الزيارة مسددة قبل اكتمال القراءة من السجل المالي."/>}
    {financialState.kind==='ERROR'&&<div className="mt-5 rounded-xl border border-danger/20 bg-danger/[0.06] p-4 text-sm text-danger"><b>تعذر التحقق من الحالة المالية</b><p className="mt-1 text-xs">أعد المحاولة؛ لا يمكن اعتبار القيم المفقودة صفرًا.</p><Button className="mt-3" size="sm" variant="secondary" onClick={()=>void Promise.all([financialAccount.refetch(),completedServices.refetch()])}>إعادة المحاولة</Button></div>}
    {financialState.kind==='AWAITING_ACTIVATION'&&<div className="mt-5 rounded-xl border border-warning/25 bg-warning/[0.08] p-4 text-sm text-ink-800"><b>خدمات مكتملة تحتاج مراجعة مالية</b><ul className="mt-2 space-y-2">{financialState.unresolved.map(item=><li key={item.id}><span className="font-bold">{item.serviceName}</span> — {item.financialStatus==='OWNER_PRICING_REQUIRED'?'السعر غير معتمد ويحتاج استثناء مالك':`جاهزة للتفعيل بسعر ${item.authorizedAmount} ج.م`}</li>)}</ul><Button className="mt-3" size="sm" variant="gold" onClick={()=>{onClose();navigate(`/patients/${appointment.patientId}?tab=account`)}}>فتح حساب المريض للمراجعة</Button></div>}
    {financialState.kind==='PAID'&&<StateBox tone="success" title="الزيارة مسددة ويمكن إتمام الخروج بدون تسجيل دفعة جديدة." body="لا يوجد مبلغ مطلوب للتحصيل"/>}
    {financialState.kind==='COVERED'&&<StateBox tone="success" title="الخدمة مغطاة بالاتفاق" body="لا يوجد استحقاق علاجي إضافي لهذه الخدمة."/>}
    {financialState.kind==='NO_ADDITIONAL_BILLING'&&<StateBox tone="success" title="لا توجد خدمة علاجية إضافية قابلة للفوترة" body="يمكن إتمام الخروج بدون إنشاء استحقاق جديد."/>}
    {(financialState.kind==='AMOUNT_DUE'||financialState.kind==='PARTIALLY_PAID')&&<><StateBox tone="warning" title={financialState.kind==='PARTIALLY_PAID'?'الخدمة مسددة جزئيًا':'يوجد مبلغ مستحق لهذه الزيارة'} body={`متبقي الزيارة الحالية ${visitOutstanding.toFixed(2)} ج.م، وإجمالي رصيد المريض ${patientOutstanding.toFixed(2)} ج.م.`}/><p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-950"><b>ترتيب التوزيع:</b> أي دفعة من الشاشة دي تتوزع تلقائيًا على أقدم استحقاقات المريض أولًا. لو فيه دين أقدم، ممكن الدفعة ما تسددش الزيارة الحالية بالكامل.</p><label className="mt-4 block text-xs font-bold text-ink-600">دفعة اختيارية على إجمالي حساب المريض<input disabled={paymentPosted} inputMode="decimal" value={amount} onChange={(e)=>setAmount(e.target.value)} placeholder="0.00" className="focus-ring mt-1.5 h-11 w-full rounded-xl border border-black/10 bg-white px-3 disabled:opacity-60" /></label></>}
    {amount&&(financialState.kind==='AMOUNT_DUE'||financialState.kind==='PARTIALLY_PAID') && <label className="mt-4 block text-xs font-bold text-ink-600">وسيلة الدفع<select disabled={paymentPosted} value={method} onChange={(e)=>setMethod(e.target.value as PaymentMethod)} className="focus-ring mt-1.5 h-11 w-full rounded-xl border border-black/10 bg-white px-3 disabled:opacity-60"><option value="CASH">نقدي</option><option value="CARD">بطاقة</option><option value="INSTAPAY">InstaPay</option><option value="BANK_TRANSFER">تحويل بنكي</option><option value="ELECTRONIC_WALLET">محفظة إلكترونية</option></select></label>}{notice&&<p className="mt-4 rounded-xl bg-success/[0.07] p-3 text-sm text-success">{notice}</p>}{error&&<p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{error}</p>}</Dialog>
}
function Summary({label,value}:{label:string;value?:string}) { return <div className="rounded-xl bg-black/[0.035] p-3"><p className="text-[10px] text-ink-500">{label}</p><p className="mt-1 font-bold">{value??'—'} ج.م</p></div> }
function StateBox({tone,title,body}:{tone:'neutral'|'success'|'warning';title:string;body:string}){const styles=tone==='success'?'border-success/20 bg-success/[0.07] text-success':tone==='warning'?'border-warning/25 bg-warning/[0.08] text-ink-800':'border-black/10 bg-black/[0.035] text-ink-700';return <div className={`mt-5 rounded-xl border p-4 text-sm ${styles}`}><b>{title}</b><p className="mt-1 text-xs">{body}</p></div>}
function financeStatusLabel(item:ClinicalServiceFinanceItem|undefined,settledPlanItem=false){if(settledPlanItem)return 'مرتبطة باتفاق علاج مسدد';if(!item)return 'مرتبطة بسجل الخطة — راجع حساب المريض';if(item.financialStatus==='ACTIVATED')return item.authorizedAmount?`استحقاق مفعل ${item.authorizedAmount} ج.م`:'استحقاق مفعل';if(item.financialStatus==='COVERED')return 'مغطاة بالاتفاق';if(item.financialStatus==='OWNER_PRICING_REQUIRED')return 'تحتاج اعتماد سعر من المالك';return item.authorizedAmount?`في انتظار التفعيل — ${item.authorizedAmount} ج.م`:'في انتظار التفعيل'}
