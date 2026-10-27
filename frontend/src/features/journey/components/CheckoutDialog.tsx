import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type Appointment, type PaymentMethod } from '../api/journeyApi'
import { completeCheckoutFlow } from '../lib/checkoutFlow'

export function CheckoutDialog({ appointment, onClose, onSaved }: { appointment: Appointment; onClose: () => void; onSaved: () => void }) {
  const { accessToken, authorizationScopeKey } = useAuth(); const [amount, setAmount] = useState(''); const [method, setMethod] = useState<PaymentMethod>('CASH'); const [saving, setSaving] = useState(false); const [error, setError] = useState(''); const [paymentPosted, setPaymentPosted] = useState(false)
  const paymentKey = useRef(crypto.randomUUID()); const checkoutKey = useRef(crypto.randomUUID())
  const account = useQuery({ queryKey: ['patient-journey', appointment.patientId, authorizationScopeKey], queryFn: () => journeyApi.patientJourney(accessToken!, appointment.patientId), enabled: Boolean(accessToken) })
  const financialAccount = useQuery({ queryKey: ['patient-account', appointment.patientId, authorizationScopeKey], queryFn: () => journeyApi.patientAccount(accessToken!, appointment.patientId), enabled: Boolean(accessToken) })
  const visit = account.data?.visits.find((item) => item.appointmentId === appointment.id)
  const totals = account.data?.account
  const visitOutstanding = financialAccount.data?.outstandingCharges.filter(charge=>charge.visitId===visit?.id&&charge.payableNow!==false).reduce((total,charge)=>total+Number(charge.remaining),0) ?? 0
  const settled = Boolean(visit&&financialAccount.data&&!financialAccount.isLoading&&visitOutstanding<=0)
  async function submit() {
    if (!accessToken || saving) return
    if (Number(amount)>visitOutstanding) { setError('المبلغ أكبر من المطلوب تحصيله لهذه الزيارة.'); return }
    setSaving(true); setError('')
    let paid = paymentPosted
    try {
      const result = await completeCheckoutFlow({
        paymentAlreadyPosted: paymentPosted,
        postPayment: amount ? () => journeyApi.postPayment(accessToken, { patientId: appointment.patientId, branchId: appointment.branchId, visitId: visit?.id, amount, method, idempotencyKey: paymentKey.current }) : undefined,
        checkout: () => journeyApi.checkout(accessToken, appointment.id, { expectedAppointmentVersion: appointment.version, idempotencyKey: checkoutKey.current }),
        onPaymentPosted: () => { paid = true; setPaymentPosted(true) },
      })
      paid = result.paymentPosted
      await showSuccess(paid ? 'تم تسجيل الدفعة وإنهاء الزيارة' : 'تم إنهاء الزيارة بنجاح'); onSaved(); onClose()
    } catch (e) {
      setError(paid ? 'تم تسجيل التحصيل، لكن تعذر إتمام الخروج.' : e instanceof Error ? e.message : 'تعذر إتمام الحساب')
    } finally { setSaving(false) }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true"><div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl bg-cream-50 p-5 shadow-float"><div className="flex justify-between"><div><h2 className="text-xl font-bold">إنهاء زيارة {appointment.patientName}</h2><p className="mt-1 text-xs text-ink-500">يمكن إنهاء الزيارة بدون دفع أو تسجيل دفعة جزئية.</p></div><Button variant="ghost" size="icon" onClick={onClose} icon={<X className="size-5" />} /></div><div className="mt-5 grid grid-cols-3 gap-2 text-center"><Summary label="المطلوب" value={totals?.charges}/><Summary label="المدفوع" value={totals?.payments}/><Summary label="المتبقي" value={totals?.remaining}/></div>{visit&&<div className="mt-4 rounded-xl bg-ink-950/[0.035] p-3 text-sm"><p className="font-bold">الخدمات المنفذة</p><ul className="mt-2 space-y-1">{visit.serviceLines.map(line=><li key={line.id??line.serviceId}>{line.serviceName} · {line.actualCharge} ج.م</li>)}</ul>{visit.administrativeHandoffNote&&<p className="mt-3 border-t border-black/[0.06] pt-3"><b>ملاحظة الطبيب للاستقبال:</b> {visit.administrativeHandoffNote}</p>}</div>}{settled?<div className="mt-5 rounded-xl border border-success/20 bg-success/[0.07] p-4 text-sm text-success"><b>لا يوجد مبلغ مطلوب للتحصيل</b><p className="mt-1 text-xs">الزيارة مسددة ويمكن إتمام الخروج بدون تسجيل دفعة جديدة.</p></div>:<label className="mt-5 block text-xs font-bold text-ink-600">دفعة اختيارية — المطلوب لهذه الزيارة {visitOutstanding.toFixed(2)} ج.م<input disabled={paymentPosted||financialAccount.isLoading} inputMode="decimal" value={amount} onChange={(e)=>setAmount(e.target.value)} placeholder="0.00" className="focus-ring mt-1.5 h-11 w-full rounded-xl border border-black/10 bg-white px-3 disabled:opacity-60" /></label>}{amount&&!settled && <label className="mt-4 block text-xs font-bold text-ink-600">وسيلة الدفع<select disabled={paymentPosted} value={method} onChange={(e)=>setMethod(e.target.value as PaymentMethod)} className="focus-ring mt-1.5 h-11 w-full rounded-xl border border-black/10 bg-white px-3 disabled:opacity-60"><option value="CASH">نقدي</option><option value="CARD">بطاقة</option><option value="INSTAPAY">InstaPay</option><option value="BANK_TRANSFER">تحويل بنكي</option><option value="ELECTRONIC_WALLET">محفظة إلكترونية</option></select></label>}{error&&<p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{error}</p>}<div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>إلغاء</Button><Button variant="gold" disabled={saving||financialAccount.isLoading} onClick={()=>void submit()}>{saving?'جاري الحفظ…':paymentPosted?'إعادة محاولة إتمام الخروج':'إتمام الزيارة'}</Button></div></div></div>
}
function Summary({label,value}:{label:string;value?:string}) { return <div className="rounded-xl bg-black/[0.035] p-3"><p className="text-[10px] text-ink-500">{label}</p><p className="mt-1 font-bold">{value??'—'} ج.م</p></div> }
