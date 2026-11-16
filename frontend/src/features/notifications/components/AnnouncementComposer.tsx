import { useState, type Dispatch, type SetStateAction } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Megaphone } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Dialog, DialogActions } from '../../../shared/components/ui/Dialog'
import { useAuth } from '../../auth/hooks/useAuth'
import { employeeApi } from '../../team/api/teamApi'
import { notificationApi } from '../api/notificationApi'
import { showSuccess } from '../../../shared/lib/notifications'

const roleOptions = [{id:'OWNER',label:'المالك'},{id:'DOCTOR',label:'الأطباء'},{id:'RECEPTION',label:'الاستقبال'},{id:'CALL_CENTER',label:'الكول سنتر'},{id:'CONFIRMATION_AGENT',label:'تأكيد المواعيد'}]
const toggle = (values:string[], value:string) => values.includes(value) ? values.filter(item=>item!==value) : [...values,value]

export function AnnouncementComposer(){
  const{accessToken,currentUser}=useAuth();const queryClient=useQueryClient();const[open,setOpen]=useState(false);const[title,setTitle]=useState('');const[body,setBody]=useState('');const[all,setAll]=useState(true);const[roles,setRoles]=useState<string[]>([]);const[branchIds,setBranchIds]=useState<string[]>([]);const[userIds,setUserIds]=useState<string[]>([])
  const employees=useQuery({queryKey:['announcement-employees'],queryFn:()=>employeeApi.list(accessToken!),enabled:Boolean(accessToken&&open)})
  const resetTargets=()=>{setAll(true);setRoles([]);setBranchIds([]);setUserIds([])}
  const choose=(setter:Dispatch<SetStateAction<string[]>>,value:string)=>{setAll(false);setter(values=>toggle(values,value))}
  const hasRecipients=all||roles.length>0||branchIds.length>0||userIds.length>0
  const send=useMutation({mutationFn:()=>notificationApi.announce(accessToken!,{title,body,targets:{all,roles,branchIds,userIds}}),onSuccess:async()=>{setTitle('');setBody('');resetTargets();setOpen(false);await queryClient.invalidateQueries({queryKey:['notifications']});await showSuccess('تم إرسال الإعلان')}})
  return <><Button variant="gold" icon={<Megaphone className="size-4"/>} onClick={()=>setOpen(true)}>إعلان الإدارة</Button>{open&&<Dialog title="إعلان الإدارة" onClose={()=>setOpen(false)} size="lg" busy={send.isPending} footer={<DialogActions><Button variant="secondary" disabled={send.isPending} onClick={()=>setOpen(false)}>إلغاء</Button><Button variant="gold" disabled={send.isPending||!title.trim()||!body.trim()||!hasRecipients} onClick={()=>send.mutate()}>{send.isPending?'جاري الإرسال…':'إرسال الإعلان'}</Button></DialogActions>}>
    <div className="grid gap-4"><label className="text-xs font-bold">العنوان<input className="field mt-1.5" value={title} onChange={e=>setTitle(e.target.value)}/></label><fieldset className="rounded-xl border border-black/10 p-4"><legend className="px-2 text-sm font-bold">المستلمون</legend><label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-black/[0.03]"><input type="checkbox" checked={all} onChange={event=>event.target.checked?resetTargets():setAll(false)}/><b>كل الموظفين النشطين</b></label>{!all&&<div className="mt-3 grid gap-4 sm:grid-cols-3"><RecipientGroup title="الأدوار" options={roleOptions} selected={roles} onToggle={value=>choose(setRoles,value)}/><RecipientGroup title="الفروع" options={(currentUser?.branches??[]).map(branch=>({id:branch.id,label:branch.name}))} selected={branchIds} onToggle={value=>choose(setBranchIds,value)}/><RecipientGroup title="موظفون بأسمائهم" options={(employees.data?.items??[]).filter(employee=>employee.userId).map(employee=>({id:employee.userId!,label:employee.fullName}))} selected={userIds} onToggle={value=>choose(setUserIds,value)} loading={employees.isLoading}/></div>}<div className="mt-3"><Button size="sm" variant="secondary" onClick={()=>{setAll(false);setRoles([]);setBranchIds([]);setUserIds([])}}>اختيار مجموعات محددة</Button></div><p className="mt-3 text-xs text-ink-500">يصل الإعلان مرة واحدة فقط حتى لو كان الموظف مختارًا بالاسم والدور والفرع معًا.</p></fieldset><label className="text-xs font-bold">الرسالة<textarea className="field mt-1.5 min-h-28 py-3" value={body} onChange={e=>setBody(e.target.value)}/></label></div>
    {send.isError&&<p className="mt-3 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{send.error.message||'تعذر إرسال الإعلان.'}</p>}
  </Dialog>}</>
}

function RecipientGroup({title,options,selected,onToggle,loading=false}:{title:string;options:Array<{id:string;label:string}>;selected:string[];onToggle:(value:string)=>void;loading?:boolean}){
  return <div><p className="mb-2 text-xs font-bold text-ink-500">{title}</p><div className="max-h-44 space-y-1 overflow-y-auto rounded-lg bg-black/[0.025] p-2">{loading?<p className="p-2 text-xs text-ink-500">جاري التحميل…</p>:options.map(option=><label key={option.id} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-white"><input type="checkbox" checked={selected.includes(option.id)} onChange={()=>onToggle(option.id)}/><span>{option.label}</span></label>)}{!loading&&!options.length&&<p className="p-2 text-xs text-ink-500">لا توجد خيارات.</p>}</div></div>
}
