import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../auth/hooks/useAuth'
import { inventoryApi, type SupplyRequest } from '../api/inventoryApi'
import { Button } from '../../../shared/components/ui/Button'

const status = {DRAFT:'طلب مسودة — لم يُصرف',PARTIALLY_ISSUED:'صرف جزئي',ISSUED:'تم الصرف كاملًا'}
export function DailySuppliesPage(){
  const{accessToken,currentUser,can}=useAuth()
  const client=useQueryClient()
  const[branch,setBranch]=useState(currentUser?.branches[0]?.id??'')
  const[date,setDate]=useState(new Date().toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'}))
  const[destination,setDestination]=useState(''),[note,setNote]=useState('')
  const[lines,setLines]=useState([{itemId:'',quantity:''}])
  const[creating,setCreating]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('')
  const[operation,setOperation]=useState<{request:SupplyRequest;returning:boolean}|null>(null)
  const[amounts,setAmounts]=useState<Record<string,string>>({}),[reason,setReason]=useState('')
  const key=useRef<{signature:string;value:string}|null>(null)
  const items=useQuery({queryKey:['supply-options',currentUser?.id],queryFn:()=>inventoryApi.supplyOptions(accessToken!),enabled:Boolean(accessToken)})
  const requests=useQuery({queryKey:['supply-requests',currentUser?.id],queryFn:()=>inventoryApi.supplies(accessToken!),enabled:Boolean(accessToken)})
  const options=items.data?.filter(item=>item.branchId===branch&&item.status==='ACTIVE')??[]
  async function submit(){
    if(pending)return;setPending(true);setError('');setSuccess('')
    const data=operation?{lines:operation.request.lines.filter(line=>Number(amounts[line.id])>0).map(line=>({lineId:line.id,quantity:amounts[line.id]})),reason}:{branchId:branch,date,destination,note,lines}
    const signature=JSON.stringify({data,id:operation?.request.id,returning:operation?.returning})
    if(key.current?.signature!==signature)key.current={signature,value:crypto.randomUUID()}
    try{
      if(operation)await inventoryApi.fulfillSupply(accessToken!,operation.request.id,{...data,idempotencyKey:key.current.value},operation.returning)
      else await inventoryApi.createSupply(accessToken!,{...data,idempotencyKey:key.current.value})
      await Promise.all([client.invalidateQueries({queryKey:['supply-requests']}),client.invalidateQueries({queryKey:['supply-options']}),client.invalidateQueries({queryKey:['inventory']})])
      setSuccess(operation?'اتسجلت الكمية الفعلية وتحدّث المخزون.':'اتحفظ الطلب بدون خصم أي مخزون.');setOperation(null);setCreating(false);setLines([{itemId:'',quantity:''}]);key.current=null
    }catch(cause){setError(cause instanceof Error?cause.message:'تعذر الحفظ')}finally{setPending(false)}
  }
  return <div className="page-container"><header className="flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-2xl font-bold">مستلزمات اليوم</h1><p className="mt-2 text-sm text-ink-500">الطلب لا يخصم مخزون. المسؤول عن المخزن يسجل الكمية اللي اتصرفت فعلًا.</p></div><Button onClick={()=>{setCreating(true);setError('')}}>طلب مستلزمات</Button></header>
    <label className="mt-5 block max-w-xs text-sm">الفرع<select className="field mt-1" value={branch} onChange={event=>setBranch(event.target.value)}>{currentUser?.branches.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    {success&&<p role="status" className="mt-4 rounded-xl bg-emerald-50 p-3 text-success">{success}</p>}
    {(requests.isError||items.isError)&&<p role="alert" className="mt-4 text-danger">تعذر تحميل بيانات المستلزمات. أعد المحاولة.</p>}
    {(requests.isLoading||items.isLoading)&&<p className="mt-4">جاري تحميل المخزون والطلبات…</p>}
    <div className="mt-5 space-y-4">{requests.data?.filter(row=>row.branch_id===branch).map(row=><article key={row.id} className="rounded-2xl border border-black/10 bg-white p-4"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-bold">طلب {row.requested_date} {row.destination?`· ${row.destination}`:''}</h2><b className="text-sm text-gold-700">{status[row.status]}</b></div>{row.note&&<p className="mt-2 text-sm">{row.note}</p>}<div className="mt-3 overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr><th className="p-2">الصنف</th><th>المطلوب</th><th>المصروف فعليًا</th><th>المرتجع</th><th>المتاح الآن</th></tr></thead><tbody>{row.lines.map(line=><tr key={line.id} className="border-t border-black/5"><td className="p-2">{line.item_name} · {line.unit_snapshot}</td><td>{line.requested_quantity}</td><td>{line.issued_quantity}</td><td>{line.returned_quantity}</td><td>{options.find(item=>item.id===line.item_id)?.quantity??'—'}</td></tr>)}</tbody></table></div>{can('inventory.adjust')&&<div className="mt-3 flex gap-2">{row.status!=='ISSUED'&&<Button variant="secondary" onClick={()=>{setOperation({request:row,returning:false});setAmounts({});setReason('');setError('')}}>تسجيل صرف فعلي</Button>}{row.lines.some(line=>Number(line.issued_quantity)>Number(line.returned_quantity))&&<Button variant="secondary" onClick={()=>{setOperation({request:row,returning:true});setAmounts({});setReason('');setError('')}}>إرجاع مستلزمات غير مستخدمة</Button>}</div>}</article>)}</div>
    {(creating||operation)&&<div role="dialog" aria-modal="true" aria-label={operation?'تسجيل الكمية الفعلية':'طلب مستلزمات'} className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-3"><form onSubmit={event=>{event.preventDefault();void submit()}} className="max-h-[90dvh] w-full max-w-2xl space-y-4 overflow-auto rounded-2xl bg-cream-50 p-5"><h2 className="text-xl font-bold">{operation?(operation.returning?'مرتجع صالح وغير مستخدم':'صرف فعلي من المخزن'):'طلب مستلزمات بدون خصم مخزون'}</h2>
      {operation?<>{operation.request.lines.map(line=><label key={line.id} className="block text-sm">{line.item_name} · {line.unit_snapshot}<input type="number" min="0" step="0.001" className="field mt-1" value={amounts[line.id]??''} onChange={event=>setAmounts({...amounts,[line.id]:event.target.value})}/></label>)}<label className="block text-sm">سبب الحركة وتأكيد حالة المستلزمات<textarea required className="field mt-1" value={reason} onChange={event=>setReason(event.target.value)}/></label><p className="text-xs text-ink-500">المرتجع للصنف الصالح غير المستخدم فقط. التالف يسجل كتسوية مخزون منفصلة بواسطة المسؤول.</p></>:<><label className="block text-sm">تاريخ الطلب<input required type="date" className="field mt-1" value={date} onChange={event=>setDate(event.target.value)}/></label><label className="block text-sm">الطبيب / الغرفة (اختياري)<input className="field mt-1" value={destination} onChange={event=>setDestination(event.target.value)}/></label>{lines.map((line,index)=><div key={index} className="grid gap-2 rounded-xl bg-white p-3 sm:grid-cols-2"><label className="text-sm">الصنف<select required className="field mt-1" value={line.itemId} onChange={event=>setLines(lines.map((entry,i)=>i===index?{...entry,itemId:event.target.value}:entry))}><option value="">اختر الصنف</option>{options.map(item=><option key={item.id} value={item.id}>{item.name} · {item.unit} · متاح {item.quantity}</option>)}</select></label><label className="text-sm">الكمية المطلوبة<input required type="number" min="0.001" step="0.001" className="field mt-1" value={line.quantity} onChange={event=>setLines(lines.map((entry,i)=>i===index?{...entry,quantity:event.target.value}:entry))}/></label></div>)}<Button type="button" variant="secondary" onClick={()=>setLines([...lines,{itemId:'',quantity:''}])}>إضافة صنف</Button><label className="block text-sm">ملاحظات<textarea className="field mt-1" value={note} onChange={event=>setNote(event.target.value)}/></label></>}
      {error&&<p role="alert" className="text-danger">{error}</p>}<div className="flex gap-2"><Button type="submit" disabled={pending}>{pending?'جاري التسجيل…':operation?'تأكيد الكمية الفعلية':'حفظ الطلب'}</Button><Button type="button" variant="secondary" disabled={pending} onClick={()=>{setCreating(false);setOperation(null)}}>رجوع</Button></div>
    </form></div>}
  </div>
}
