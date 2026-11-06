import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type ClinicalServiceFinanceItem } from '../../journey/api/journeyApi'

export function CompletedClinicalServicesCard({ patientId, branchId, onSaved }: { patientId:string;branchId:string;onSaved:()=>void }) {
  const { accessToken, currentUser } = useAuth()
  const queryClient = useQueryClient()
  const [override, setOverride] = useState<ClinicalServiceFinanceItem|null>(null)
  const keys = useRef<Record<string,string>>({})
  const isOwner = currentUser?.roles.includes('OWNER') ?? false
  const queue = useQuery({
    queryKey:['clinical-service-finance',patientId,branchId],
    queryFn:()=>journeyApi.clinicalServiceFinanceQueue(accessToken!,patientId,branchId),
    enabled:Boolean(accessToken&&patientId&&branchId),
  })
  const activate = useMutation({
    mutationFn:({item,overrideAmount,overrideReason}:{item:ClinicalServiceFinanceItem;overrideAmount?:string;overrideReason?:string})=>{
      keys.current[item.id] ??= crypto.randomUUID()
      return journeyApi.activateClinicalServiceFinance(accessToken!,item.id,{branchId,idempotencyKey:keys.current[item.id],...(overrideAmount?{overrideAmount,overrideReason}:{})})
    },
    onSuccess:async(_,variables)=>{
      delete keys.current[variables.item.id]
      setOverride(null)
      await queryClient.invalidateQueries({queryKey:['clinical-service-finance',patientId,branchId]})
      await showSuccess('تم تفعيل الاستحقاق المالي للخدمة المكتملة')
      onSaved()
    },
  })
  if (!branchId) return <Card className="mt-5 p-4 text-sm text-amber-800">اختر الفرع المرتبط بالزيارة لمراجعة الخدمات المكتملة.</Card>
  if (queue.isLoading) return <Card className="mt-5 p-4 text-sm text-ink-500">جاري تحميل الخدمات الإكلينيكية المكتملة…</Card>
  if (queue.isError) return <Card className="mt-5 flex flex-wrap items-center justify-between gap-3 p-4"><p className="text-sm text-danger">تعذر تحميل الخدمات المكتملة.</p><Button size="sm" variant="secondary" onClick={()=>void queue.refetch()}>إعادة المحاولة</Button></Card>
  if (!queue.data?.length) return null
  return <>
    <Card className="mt-5 overflow-hidden">
      <div className="border-b border-black/[0.06] p-4"><h2 className="font-bold">خدمات إكلينيكية مكتملة — مراجعة مالية</h2><p className="mt-1 text-xs text-ink-500">الطبيب سجّل ما تم فعليًا فقط. التفعيل هنا يستخدم سعر الكتالوج المعتمد، ولا يغيّر السجل الإكلينيكي.</p></div>
      {queue.data.map(item=><div key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.05] p-4"><div><b>{item.serviceName}</b><p className="mt-1 text-xs text-ink-500">{item.toothNumbers.length?`سن ${item.toothNumbers.join('، ')} · `:''}الكمية {item.quantity} · {new Date(item.completedAt).toLocaleDateString('ar-EG',{timeZone:'Africa/Cairo'})}</p><p className="mt-1 text-xs font-bold">{financeStatus(item)}</p></div><div className="flex items-center gap-2">{item.authorizedAmount&&<b className="text-sm">{item.authorizedAmount} ج.م</b>}{item.financialStatus==='PENDING'&&<Button size="sm" variant="gold" disabled={activate.isPending} onClick={()=>activate.mutate({item})}>تفعيل الاستحقاق</Button>}{item.financialStatus==='OWNER_PRICING_REQUIRED'&&isOwner&&<Button size="sm" variant="secondary" onClick={()=>setOverride(item)}>اعتماد سعر استثنائي</Button>}</div></div>)}
      {activate.isError&&<p className="m-4 rounded-xl bg-danger/[0.06] p-3 text-sm text-danger">{activate.error.message}</p>}
    </Card>
    {override&&<OwnerPriceDialog item={override} pending={activate.isPending} error={activate.isError?activate.error.message:null} close={()=>setOverride(null)} save={(overrideAmount,overrideReason)=>activate.mutate({item:override,overrideAmount,overrideReason})}/>}
  </>
}

function financeStatus(item:ClinicalServiceFinanceItem){
  if(item.financialStatus==='ACTIVATED')return 'تم إنشاء الاستحقاق المالي'
  if(item.financialStatus==='COVERED')return 'مغطاة باتفاق تقويم نشط — بدون استحقاق مكرر'
  if(item.financialStatus==='OWNER_PRICING_REQUIRED')return 'تحتاج اعتماد سعر من المالك'
  return 'جاهزة للتفعيل بسعر الكتالوج المعتمد'
}

function OwnerPriceDialog({item,pending,error,close,save}:{item:ClinicalServiceFinanceItem;pending:boolean;error:string|null;close:()=>void;save:(amount:string,reason:string)=>void}){
  const[amount,setAmount]=useState('')
  const[reason,setReason]=useState('')
  const valid=Number(amount)>0&&Boolean(reason.trim())
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true"><Card className="w-full max-w-md p-5"><h2 className="text-lg font-bold">اعتماد سعر استثنائي</h2><p className="mt-1 text-xs text-ink-500">{item.serviceName} · السجل الإكلينيكي لن يتغير.</p><label className="mt-4 block text-xs font-bold">السعر المعتمد<input className="field mt-1" inputMode="decimal" value={amount} onChange={event=>setAmount(event.target.value)}/></label><label className="mt-3 block text-xs font-bold">سبب الاستثناء<textarea className="field mt-1 min-h-20" value={reason} onChange={event=>setReason(event.target.value)}/></label>{error&&<p className="mt-3 text-sm text-danger">{error}</p>}<div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={close}>إلغاء</Button><Button variant="gold" disabled={!valid||pending} onClick={()=>save(amount,reason)}>{pending?'جاري الحفظ…':'اعتماد وإنشاء الاستحقاق'}</Button></div></Card></div>
}
