import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { journeyApi } from '../api/journeyApi'
import { Button } from '../../../shared/components/ui/Button'

export function ShortSlotRequest({token,taskId,start,end,required}:{token:string;taskId:string;start:string;end:string;required:number}) {
  const [note,setNote] = useState('')
  const [key] = useState(()=>crypto.randomUUID())
  const client = useQueryClient()
  const duration = Math.floor((Date.parse(end)-Date.parse(start))/60000)
  const mutation = useMutation({mutationFn:()=>journeyApi.requestSlotException(token,{
    followUpTaskId:taskId,startsLocal:`${new Date(start).toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'})}T${new Date(start).toLocaleTimeString('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit'})}`,
    proposedDurationMinutes:duration,idempotencyKey:key,note,
  }),onSuccess:()=>client.invalidateQueries({queryKey:['slot-exceptions']})})
  if(duration<1||Date.parse(start)<=Date.now())return null
  return <div className="mt-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3"><p className="text-sm font-bold">الجلسة تحتاج {required} دقيقة، والمتاح {duration} دقيقة فقط.</p><p className="text-xs">{new Date(start).toLocaleTimeString('ar-EG',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit'})} — اختار فترة كاملة في يوم تاني، أو اطلب موافقة الطبيب. الطلب مش حجز.</p>{mutation.isSuccess?<p role="status" className="text-sm font-bold text-success">اتسجل الطلب — بانتظار قرار الطبيب أو تسجيل الاستقبال لموافقته.</p>:<><label className="block text-xs">ملاحظة للطلب (اختياري)<input className="field mt-1" value={note} onChange={event=>setNote(event.target.value)}/></label><Button variant="secondary" disabled={mutation.isPending} onClick={()=>mutation.mutate()}>طلب استثناء للمدة المتاحة</Button></>}{mutation.isError&&<p role="alert" className="text-sm text-danger">{mutation.error.message}</p>}</div>
}
