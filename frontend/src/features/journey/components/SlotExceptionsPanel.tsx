import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type SlotException } from '../api/journeyApi'
import { Button } from '../../../shared/components/ui/Button'

const labels = { PENDING_APPROVAL:'بانتظار قرار الطبيب', APPROVED:'معتمد — يحتاج تأكيد الحجز', REJECTED:'مرفوض', FULL_DURATION_REQUIRED:'يلزم حجز المدة كاملة', BOOKED:'تم الحجز' }

export function SlotExceptionsPanel() {
  const { accessToken, currentUser, can } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [selected,setSelected] = useState<SlotException|null>(null)
  const [note,setNote] = useState('')
  const [method,setMethod] = useState('PHONE')
  const [confirmed,setConfirmed] = useState(false)
  const [approvedDuration,setApprovedDuration] = useState('')
  const [error,setError] = useState('')
  const doctor = currentUser?.roles.includes('DOCTOR') && !currentUser.roles.includes('OWNER')
  const rows = useQuery({queryKey:['slot-exceptions',currentUser?.id],queryFn:()=>journeyApi.slotExceptions(accessToken!),enabled:Boolean(accessToken)})
  const decision = useMutation({mutationFn:(status:string)=>journeyApi.decideSlotException(accessToken!,selected!.id,{
    expectedVersion:selected!.version,decision:status,method:doctor?'DOCTOR_ACCOUNT':method,doctorId:selected!.doctor_id,
    doctorConfirmed:confirmed,approvedDurationMinutes:Number(approvedDuration),note,
  }),onSuccess:()=>{setSelected(null);setNote('');setConfirmed(false);void queryClient.invalidateQueries({queryKey:['slot-exceptions']})}})
  async function book(row:SlotException){
    setError('')
    try {
      const tasks = await journeyApi.followUps(accessToken!)
      const task = tasks.find(task=>task.id===row.follow_up_task_id)
      if(!task) return setError('الطلب مش متاح لحسابك حاليًا. حدّث القائمة أو راجع المسؤول.')
      navigate('/call-center/booking',{state:{followUp:task,slotException:row,slot:{doctorId:row.doctor_id,branchId:row.branch_id,date:new Date(row.starts_at).toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'}),startTime:new Date(row.starts_at).toLocaleTimeString('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit'})}}})
    }catch{setError('تعذر فتح الحجز. حاول مرة أخرى.')}
  }
  if(rows.isLoading)return <p className="my-4 text-sm">جاري مراجعة طلبات المدة…</p>
  if(rows.isError)return <p role="alert" className="my-4 text-sm text-danger">تعذر تحميل طلبات تعديل مدة الجلسة.</p>
  if(!rows.data?.length)return null
  return <section className="my-5 rounded-2xl border border-gold-400/30 bg-white p-4"><h2 className="font-bold">طلبات تعديل مدة جلسة العلاج</h2><p className="mt-1 text-xs text-ink-500">الموافقة مش حجز؛ لازم يتأكد توافر الفترة عند تأكيد الموعد.</p>
    <div className="mt-3 space-y-3">{rows.data.map(row=><article key={row.id} className="rounded-xl border border-black/10 p-3"><b>{row.patient_name} · {row.file_number??'لم يصدر ملف بعد'}</b><p className="mt-1 text-sm">{new Date(row.starts_at).toLocaleString('ar-EG',{timeZone:'Africa/Cairo'})} · المدة الأصلية {row.original_duration} دقيقة · المقترحة {row.proposed_duration} دقيقة</p><p className="mt-1 text-sm font-bold">{labels[row.status]}</p>{row.decision_note&&<p className="text-sm">{row.decision_note}</p>}{row.decision_method&&<p className="text-xs text-ink-500">{row.decision_method==='DOCTOR_ACCOUNT'?'قرار مباشر من حساب الطبيب':'سجله الاستقبال بالنيابة عن الطبيب'}{row.decided_at?` · ${new Date(row.decided_at).toLocaleString('ar-EG',{timeZone:'Africa/Cairo'})}`:''}</p>}
      {row.approved_duration!==null&&<p className="text-sm">المدة المعتمدة: {row.approved_duration} دقيقة</p>}
      {row.decision_actor_name&&<p className="text-xs text-ink-500">سجّل القرار: {row.decision_actor_name}</p>}
      {row.status==='PENDING_APPROVAL'&&(doctor||can('appointments.check_in'))&&<Button className="mt-2" variant="secondary" onClick={()=>{setSelected(row);setNote('');setConfirmed(false);setApprovedDuration(String(row.proposed_duration))}}>مراجعة قرار الطبيب</Button>}
      {row.status==='APPROVED'&&currentUser?.roles.includes('CALL_CENTER')&&<Button className="mt-2" onClick={()=>void book(row)}>تأكيد الموعد مع المريض</Button>}
    </article>)}</div>{error&&<p role="alert" className="mt-3 text-danger">{error}</p>}
    {selected&&<div role="dialog" aria-modal="true" aria-label="قرار مدة الجلسة" className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"><div className="w-full max-w-lg space-y-4 rounded-2xl bg-cream-50 p-5"><h3 className="font-bold">قرار جلسة {selected.proposed_duration} دقيقة</h3>{!doctor&&<><label className="block text-sm">طريقة تأكيد الطبيب<select className="field mt-1" value={method} onChange={event=>setMethod(event.target.value)}><option value="PHONE">بالتليفون</option><option value="VERBAL">موافقة شفهية</option><option value="IN_PERSON">مباشرة في العيادة</option></select></label><label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/>أؤكد إني تواصلت مع الطبيب المسؤول وبسجل قراره الفعلي، مش قرار طبي من عندي.</label></>}
      <label className="block text-sm">المدة التي وافق عليها الطبيب (دقيقة)<input type="number" min="1" max={selected.proposed_duration} step="1" className="field mt-1" value={approvedDuration} onChange={event=>setApprovedDuration(event.target.value)}/></label>
      <label className="block text-sm">سبب القرار وتعليمات الطبيب<textarea className="field mt-1" value={note} onChange={event=>setNote(event.target.value)}/></label>{decision.isError&&<p role="alert" className="text-danger">{decision.error.message}</p>}
      <div className="flex flex-wrap gap-2">{[['APPROVED','اعتماد المدة'],['REJECTED','رفض'],['FULL_DURATION_REQUIRED','يلزم المدة كاملة']].map(([value,label])=><Button key={value} disabled={decision.isPending||!note.trim()||(!doctor&&!confirmed)} onClick={()=>decision.mutate(value)}>{label}</Button>)}<Button variant="secondary" disabled={decision.isPending} onClick={()=>setSelected(null)}>رجوع</Button></div>
    </div></div>}
  </section>
}
