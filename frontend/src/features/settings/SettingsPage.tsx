import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { Settings } from 'lucide-react'
import { Button } from '../../shared/components/ui/Button'
import { Card } from '../../shared/components/ui/Card'
import { useAuth } from '../auth/hooks/useAuth'
import { AnnouncementComposer } from '../notifications/components/AnnouncementComposer'
import { confirmAction } from '../../shared/lib/confirmAction'
import { CatalogV2Workspace } from './CatalogV2Workspace'

type PermissionRow = { id: string; code: string; description: string }
type Data = {
  clinic: { id: string; name: string; code: string; timezone: string }
  branches: Array<{ id: string; name: string; code: string; isActive: boolean }>
  services: Array<{ id: string; name: string; category:string;referencePrice: string;pricingMode:'MANUAL_REQUIRED'|'APPROVED_DEFAULT';defaultDurationMinutes:number|null; status: string }>
  expenseCategories: Array<{ id: string; name: string; status: string }>
  roles: Array<{ id: string; code: string; name: string; permissions: string[] }>
  permissionGroups: Record<string, PermissionRow[]>
  callCenterAssignments:Array<{id:string;branchId:string;specialization:'ORTHODONTICS'|'PROSTHODONTICS_OTHER';employeeId:string;employeeName:string}>
  callCenterAgents:Array<{id:string;fullName:string;branchId:string}>
  paymentMethods: string[]
  system: { version: string; lastUpdate: string }
}
interface Envelope<T> { data: T }

async function api<T>(token: string, path = '', init?: RequestInit) {
  const response = await fetch(`/api/settings${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } })
  if (!response.ok) throw new Error('تعذر حفظ الإعدادات')
  return ((await response.json()) as Envelope<T>).data
}

const tabs = [
  ['clinic', 'العيادة والفروع'], ['booking', 'الحجز والتشغيل'], ['clinical', 'الطب والخدمات'],
  ['finance', 'الحسابات'], ['users', 'المستخدمون والصلاحيات'], ['notifications', 'الإشعارات'], ['system', 'عن النظام'],
] as const

export function SettingsPage() {
  const { accessToken } = useAuth(); const client = useQueryClient(); const [params, setParams] = useSearchParams(); const tab = params.get('tab') ?? 'clinic'
  const query = useQuery({ queryKey: ['settings'], queryFn: () => api<Data>(accessToken!), enabled: Boolean(accessToken) })
  const refresh = () => client.invalidateQueries({ queryKey: ['settings'] })
  return <div className="page-container"><header><p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gold-500"><Settings className="size-4" />إدارة النظام</p><h1 className="text-3xl font-bold">الإعدادات</h1></header>
    <nav className="mt-5 flex flex-wrap gap-2" aria-label="أقسام الإعدادات">{tabs.map(([id, label]) => <Button key={id} size="sm" variant={tab === id ? 'primary' : 'secondary'} onClick={() => setParams({ tab: id })}>{label}</Button>)}</nav>
    {query.data && <div className="mt-5">
      {tab === 'clinic' && <Clinic data={query.data} token={accessToken!} refresh={refresh} />}
      {tab === 'booking' && <div className="grid gap-5 lg:grid-cols-2"><BookingHours token={accessToken!} /><Card className="p-5"><h2 className="font-bold">الأطباء والجداول</h2><p className="mt-2 text-sm text-ink-500">إدارة ملفات الأطباء والجداول والاستثناءات من مساحة الأطباء المستقلة.</p><Link to="/doctors"><Button className="mt-4" variant="secondary">فتح مساحة الأطباء</Button></Link></Card><CallCenterAssignments data={query.data} token={accessToken!} refresh={refresh}/></div>}
      {tab === 'clinical' && <CatalogV2Workspace services={query.data.services} token={accessToken!} refresh={refresh} />}
      {tab === 'finance' && <FinanceCatalog data={query.data} token={accessToken!} refresh={refresh} />}
      {tab === 'users' && <div className="space-y-5"><Card className="p-5"><h2 className="font-bold">المستخدمون والفريق</h2><p className="mt-2 text-sm text-ink-500">إنشاء الموظفين والدعوات والأدوار وفروع الدخول من مساحة الفريق.</p><Link to="/team"><Button className="mt-4" variant="secondary">فتح الفريق</Button></Link></Card><Permissions data={query.data} token={accessToken!} refresh={refresh} /></div>}
      {tab === 'notifications' && <div className="space-y-5"><AnnouncementComposer /><Card className="p-5"><h2 className="font-bold">سجل الإشعارات</h2><p className="mt-2 text-sm text-ink-500">الإعلانات المقروءة تظل محفوظة داخل سجل الجرس. لا توجد محادثات أو ردود.</p></Card></div>}
      {tab === 'system' && <Card className="p-5"><h2 className="font-bold">عن النظام</h2><p className="mt-3">الإصدار: {query.data.system.version}</p><p>آخر تحديث: {query.data.system.lastUpdate}</p><p className="mt-3 text-sm text-ink-500">نشر وتحديث النظام مسؤولية فريق التقنية، وليس مستخدم الـERP.</p></Card>}
    </div>}
  </div>
}

function Clinic({ data, token, refresh }: { data: Data; token: string; refresh: () => Promise<unknown> }) {
  const [name, setName] = useState(data.clinic.name)
  return <div className="grid gap-5 lg:grid-cols-2"><Card className="p-5"><h2 className="font-bold">بيانات العيادة</h2><form className="mt-4 flex gap-2" onSubmit={async (event) => { event.preventDefault(); await api(token, '/clinic', { method: 'PATCH', body: JSON.stringify({ name }) }); await refresh() }}><input className="field" value={name} onChange={(event) => setName(event.target.value)} /><Button type="submit">حفظ</Button></form><p className="mt-3 text-xs text-ink-500">المنطقة الزمنية: {data.clinic.timezone}</p></Card><Card className="p-5"><h2 className="font-bold">الفروع</h2>{data.branches.map((branch) => <div key={branch.id} className="mt-3 flex justify-between"><span>{branch.name}</span><b>{branch.isActive ? 'نشط' : 'غير نشط'}</b></div>)}</Card></div>
}

export function ClinicalCatalog({ data, token, refresh }: { data: Data; token: string; refresh: () => Promise<unknown> }) {
  const [editing,setEditing]=useState<Data['services'][number]|null>(null);const [service, setService] = useState(''); const [price, setPrice] = useState('0');const[category,setCategory]=useState('GENERAL');const[duration,setDuration]=useState('30')
  async function submit(event: FormEvent) { event.preventDefault(); const response = await fetch('/api/services', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ name: service,category, referencePrice: price,defaultDurationMinutes:Number(duration) }) }); if (!response.ok) throw new Error(); await refresh(); setService('');setPrice('0');setCategory('GENERAL');setDuration('30') }
  async function serviceAction(path:string,init:RequestInit){const response=await fetch(`/api/services/${path}`,{...init,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`}});if(!response.ok)throw new Error();await refresh()}
  return <Card className="p-5"><h2 className="font-bold">دليل الخدمات الطبية</h2><p className="mt-1 text-xs text-ink-500">التعديلات تؤثر على القرارات الجديدة فقط؛ السعر المعتمد مصدره الكتالوج، والاستثناء يتطلب اعتماد المالك، والتاريخ يحتفظ بالـsnapshot.</p>{data.services.map((item) => <div key={item.id} className="mt-2 flex flex-col gap-2 rounded-xl border border-black/[0.06] p-3 sm:flex-row sm:items-center sm:justify-between"><div><b>{item.name}</b><small className="mr-2">{categoryLabel(item.category)} · {item.pricingMode==='APPROVED_DEFAULT'?`سعر كتالوج معتمد ${item.referencePrice}`:`مرجعي غير معتمد ${item.referencePrice}`} ج.م · {item.defaultDurationMinutes??'—'} دقيقة · {item.status === 'ACTIVE' ? 'نشط' : 'غير نشط'}</small></div><div className="flex gap-2"><Button size="sm" variant="ghost" onClick={()=>setEditing(item)}>تعديل</Button><Button size="sm" variant="secondary" onClick={async()=>{if(!await confirmAction({title:item.status==='ACTIVE'?'تعطيل الخدمة؟':'إعادة تفعيل الخدمة؟',description:'لن يتغير تاريخ الخدمات المنفذة سابقًا.',confirmLabel:item.status==='ACTIVE'?'تعطيل':'إعادة تفعيل'}))return;await serviceAction(`${item.id}/${item.status==='ACTIVE'?'deactivate':'reactivate'}`,{method:'POST',body:'{}'})}}>{item.status==='ACTIVE'?'تعطيل':'إعادة تفعيل'}</Button></div></div>)}<form className="mt-4 grid gap-2 sm:grid-cols-2" onSubmit={(event) => void submit(event)}><input className="field" placeholder="الاسم العربي" value={service} onChange={(event) => setService(event.target.value)} required /><select className="field" value={category} onChange={event=>setCategory(event.target.value)}>{serviceCategories.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select><input className="field" type="number" min="0" step="0.01" placeholder="السعر المرجعي" value={price} onChange={(event) => setPrice(event.target.value)} required /><input className="field" type="number" min="1" max="720" placeholder="المدة الافتراضية" value={duration} onChange={event=>setDuration(event.target.value)} required/><Button className="sm:col-span-2" type="submit">إضافة خدمة</Button></form>{editing&&<ServiceEditDialog service={editing} close={()=>setEditing(null)} save={async input=>{await serviceAction(editing.id,{method:'PATCH',body:JSON.stringify(input)});setEditing(null)}}/>}</Card>
}

const serviceCategories=[['GENERAL','عام'],['PREVENTIVE','وقائي / تنظيف'],['RESTORATIVE','حشو وترميم'],['ENDODONTIC','علاج عصب'],['SURGERY','جراحة وخلع'],['PROSTHODONTIC','تركيبات'],['ORTHODONTIC','تقويم'],['IMPLANTOLOGY','زراعة'],['COSMETIC','تجميل']] as const
const categoryLabel=(value:string)=>serviceCategories.find(item=>item[0]===value)?.[1]??value
function ServiceEditDialog({ service, close, save }: { service: Data['services'][number]; close: () => void; save: (input: { name: string; category: string; referencePrice: string; defaultDurationMinutes: number }) => Promise<void> }) {
  const [name, setName] = useState(service.name)
  const [category, setCategory] = useState(service.category)
  const [price, setPrice] = useState(service.referencePrice)
  const [duration, setDuration] = useState(String(service.defaultDurationMinutes ?? 30))
  const [error, setError] = useState('')
  async function submit(event: FormEvent) { event.preventDefault(); try { await save({ name, category, referencePrice: price, defaultDurationMinutes: Number(duration) }) } catch { setError('تعذر حفظ الخدمة. راجع الحقول وحاول مرة أخرى.') } }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" onMouseDown={close}><form className="w-full max-w-md space-y-3 rounded-2xl bg-cream-50 p-5" onMouseDown={event => event.stopPropagation()} onSubmit={(event) => void submit(event)}><h3 className="text-xl font-bold">تعديل الخدمة</h3><label className="block text-xs font-bold">الاسم العربي<input className="field mt-1" value={name} onChange={event => setName(event.target.value)} required /></label><label className="block text-xs font-bold">التصنيف<select className="field mt-1" value={category} onChange={event => setCategory(event.target.value)}>{serviceCategories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label className="block text-xs font-bold">السعر المرجعي<input className="field mt-1" type="number" min="0" step="0.01" value={price} onChange={event => setPrice(event.target.value)} required /></label><label className="block text-xs font-bold">المدة الافتراضية بالدقائق<input className="field mt-1" type="number" min="1" max="720" value={duration} onChange={event => setDuration(event.target.value)} required /></label>{error && <p className="text-sm text-danger">{error}</p>}<div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={close}>إلغاء</Button><Button type="submit">حفظ التعديلات</Button></div></form></div>
}

function FinanceCatalog({ data, token, refresh }: { data: Data; token: string; refresh: () => Promise<unknown> }) {
  const [category, setCategory] = useState('')
  return <div className="grid gap-5 lg:grid-cols-2"><Card className="p-5"><h2 className="font-bold">تصنيفات المصروفات</h2><p className="mt-1 text-xs text-ink-500">منفصلة تمامًا عن الخدمات الطبية ولا تغيّر المخزون.</p>{data.expenseCategories.map((item) => <div key={item.id} className="mt-2 flex items-center justify-between gap-2"><span>{item.name}</span><div className="flex gap-1"><Button size="sm" variant="ghost" onClick={async()=>{const name=window.prompt('اسم التصنيف',item.name);if(!name||name===item.name)return;await api(token,`/expense-categories/${item.id}`,{method:'PATCH',body:JSON.stringify({name})});await refresh()}}>تعديل</Button><Button size="sm" variant="ghost" onClick={async () => { if(!await confirmAction({title:item.status==='ACTIVE'?'تعطيل التصنيف؟':'إعادة تفعيل التصنيف؟',description:'العمليات المالية السابقة ستظل محفوظة.',confirmLabel:item.status==='ACTIVE'?'تعطيل':'إعادة تفعيل'}))return;await api(token, `/expense-categories/${item.id}/status`, { method: 'POST', body: JSON.stringify({ active: item.status !== 'ACTIVE' }) }); await refresh() }}>{item.status === 'ACTIVE' ? 'تعطيل' : 'إعادة تفعيل'}</Button></div></div>)}<form className="mt-4 flex gap-2" onSubmit={async (event) => { event.preventDefault(); await api(token, '/expense-categories', { method: 'POST', body: JSON.stringify({ name: category }) }); await refresh(); setCategory('') }}><input className="field" placeholder="تصنيف جديد" value={category} onChange={(event) => setCategory(event.target.value)} required /><Button type="submit">إضافة</Button></form></Card><Card className="p-5"><h2 className="font-bold">وسائل الدفع</h2><p className="mt-3">{data.paymentMethods.map(paymentMethodLabel).join(' · ')}</p><p className="mt-2 text-xs text-ink-500">وسائل الدفع المعتمدة في الإصدار الحالي.</p></Card></div>
}

function Permissions({ data, token, refresh }: { data: Data; token: string; refresh: () => Promise<unknown> }) {
  const [roleId, setRole] = useState(data.roles.find((role) => role.code !== 'OWNER')?.id ?? ''); const [selected, setSelected] = useState<string[]>([]); const role = data.roles.find((item) => item.id === roleId)
  useEffect(() => setSelected(role?.permissions ?? []), [role])
  const protectedRole = role?.code === 'OWNER' || role?.code === 'FINANCE_VIEWER'
  const visibleGroups = Object.entries(data.permissionGroups).map(([group, permissions]) => [group, permissions.filter((permission) => permission.code !== 'finance.viewer.read' || role?.code === 'FINANCE_VIEWER')] as const).filter(([, permissions]) => permissions.length)
  return <Card className="p-5"><h2 className="font-bold">الصلاحيات حسب المجال</h2><p className="mt-1 text-xs text-ink-500">الأسماء التقنية محفوظة في الـBackend ولا تظهر للمستخدم.</p><select className="field mt-3 max-w-sm" value={roleId} onChange={(event) => setRole(event.target.value)}>{data.roles.map((item) => <option key={item.id} value={item.id}>{item.name}{['OWNER','FINANCE_VIEWER'].includes(item.code) ? ' — محمي' : ''}</option>)}</select>{role?.code === 'FINANCE_VIEWER' && <p className="mt-3 text-xs font-semibold text-ink-500">دور المراجع المالي ثابت بصلاحية قراءة مالية محددة، ولا يمكن توسيعه من الإعدادات.</p>}<div className="mt-5 grid gap-5 lg:grid-cols-2">{visibleGroups.map(([group, permissions]) => <fieldset key={group} disabled={protectedRole} className="rounded-xl border border-black/[0.07] p-4 disabled:opacity-60"><legend className="px-2 font-bold">{permissionGroupLabel(group)}</legend>{permissions.map((permission) => <label key={permission.code} className="mt-2 flex gap-2 text-sm"><input type="checkbox" checked={selected.includes(permission.code)} onChange={(event) => setSelected(event.target.checked ? [...selected, permission.code] : selected.filter((code) => code !== permission.code))} /><span>{permissionLabel(permission.code)}</span></label>)}</fieldset>)}</div><Button className="mt-5" disabled={!role || protectedRole} onClick={async () => { await api(token, `/roles/${roleId}/permissions`, { method: 'PUT', body: JSON.stringify({ permissions: selected }) }); await refresh() }}>حفظ الصلاحيات</Button></Card>
}

type BookingWindow = { id: string; effectiveFrom: string; revision: number; startMinute: number; endMinute: number }
type BookingWindowData = { effective: BookingWindow | null; latestRevision: number; latestEffectiveFrom: string | null }
const minuteToTime = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const timeToMinute = (value: string) => { const [hour, minute] = value.split(':').map(Number); return hour * 60 + minute }
function BookingHours({ token }: { token: string }) {
  const client = useQueryClient(); const query = useQuery({ queryKey: ['booking-window'], queryFn: () => api<BookingWindowData>(token, '/booking-window') }); const [effectiveFrom, setEffectiveFrom] = useState(''); const [start, setStart] = useState(''); const [end, setEnd] = useState(''); const [message, setMessage] = useState('')
  useEffect(() => { if (!query.data) return; if (query.data.effective) { setStart(minuteToTime(query.data.effective.startMinute)); setEnd(minuteToTime(query.data.effective.endMinute)) } else { setStart(''); setEnd('') } const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); setEffectiveFrom(tomorrow.toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'})) }, [query.data])
  return <Card className="p-5"><h2 className="font-bold">ساعات الحجز</h2><p className="mt-1 text-sm text-ink-500">أي تعديل يبدأ من تاريخ جديد ولا يعيد كتابة التاريخ.</p>{query.data?.effective ? <div className="mt-4 rounded-xl bg-cream-100 p-4"><b>المطبق حاليًا</b><p className="mt-1">{minuteToTime(query.data.effective.startMinute)} — {minuteToTime(query.data.effective.endMinute)}</p><small>نسخة {query.data.effective.revision} · من {query.data.effective.effectiveFrom}</small></div> : query.data ? <div className="mt-4 rounded-xl bg-amber-50 p-4 text-amber-950"><b>لا توجد ساعات حجز مهيأة</b><p className="mt-1 text-sm leading-6">اختر تاريخ البداية ووقت الفتح والإغلاق المعتمدين. النظام لن يفترض ساعات بديلة.</p></div> : null}<form className="mt-5 grid gap-3 sm:grid-cols-3" onSubmit={async (event) => { event.preventDefault(); setMessage(''); try { await api(token, '/booking-window', { method: 'POST', body: JSON.stringify({ expectedCurrentRevision: query.data?.latestRevision ?? 0, effectiveFrom, startMinute: timeToMinute(start), endMinute: timeToMinute(end) }) }); await client.invalidateQueries({ queryKey: ['booking-window'] }); setMessage('تم حفظ نسخة جديدة.') } catch { setMessage('تعذر الحفظ. راجع التاريخ والساعات.') } }}><Field label="تاريخ التطبيق"><input className="field" type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} required /></Field><Field label="من"><input className="field" type="time" value={start} onChange={(event) => setStart(event.target.value)} required /></Field><Field label="إلى"><input className="field" type="time" value={end} onChange={(event) => setEnd(event.target.value)} required /></Field><Button type="submit" className="sm:col-span-3" disabled={!query.data||!start||!end}>حفظ نسخة فعالة جديدة</Button></form>{message && <p className="mt-3 text-sm font-semibold">{message}</p>}</Card>
}

function CallCenterAssignments({data,token,refresh}:{data:Data;token:string;refresh:()=>Promise<unknown>}){
  const [saving,setSaving]=useState('')
  const specializations=[['ORTHODONTICS','متابعة التقويم'],['PROSTHODONTICS_OTHER','التركيبات وباقي الخدمات']] as const
  async function assign(branchId:string,specialization:string,employeeId:string){setSaving(`${branchId}:${specialization}`);try{await api(token,'/call-center-assignments',{method:'PUT',body:JSON.stringify({branchId,specialization,employeeId:employeeId||null})});await refresh()}finally{setSaving('')}}
  return <Card className="p-5 lg:col-span-2"><h2 className="font-bold">توزيع شغل الكول سنتر</h2><p className="mt-1 text-sm text-ink-500">مسؤول أساسي واحد لكل تخصص وفرع. الموظف لازم يكون نشطًا، حسابه نشط، وله دور CALL_CENTER ودخول للفرع.</p><div className="mt-4 grid gap-3 sm:grid-cols-2">{data.branches.filter(branch=>branch.isActive).flatMap(branch=>specializations.map(([specialization,label])=>{const current=data.callCenterAssignments.find(item=>item.branchId===branch.id&&item.specialization===specialization);const agents=data.callCenterAgents.filter(agent=>agent.branchId===branch.id);const key=`${branch.id}:${specialization}`;return <label key={key} className="rounded-xl border border-black/[0.07] p-3 text-xs font-bold">{branch.name} · {label}<select className="field mt-2" value={current?.employeeId??''} disabled={saving===key} onChange={event=>void assign(branch.id,specialization,event.target.value)}><option value="">غير مسندة — تحتاج تعيين مسؤول</option>{agents.map(agent=><option key={agent.id} value={agent.id}>{agent.fullName}</option>)}</select></label>}))}</div></Card>
}

function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="text-sm font-semibold">{label}<div className="mt-1">{children}</div></label> }
function paymentMethodLabel(value: string) { return ({ CASH: 'نقدي', CARD: 'بطاقة', INSTAPAY: 'InstaPay', BANK_TRANSFER: 'تحويل بنكي', ELECTRONIC_WALLET: 'محفظة إلكترونية' } as Record<string, string>)[value] ?? 'وسيلة دفع' }
function permissionGroupLabel(value: string) { return ({ Patients: 'المرضى', Appointments: 'الحجوزات', Clinical: 'الملف الطبي', 'Call Center': 'الكول سنتر', Finance: 'الحسابات', Inventory: 'المخزون', Reports: 'التقارير', Team: 'الفريق', Settings: 'الإعدادات', Suppliers: 'الموردون', Other: 'صلاحيات أخرى' } as Record<string, string>)[value] ?? 'صلاحيات أخرى' }
function permissionLabel(code: string) {
  const domain = code.startsWith('patients.') ? 'المرضى' : code.startsWith('appointments.') ? 'الحجوزات' : /^(clinical|visits|treatment)/.test(code) ? 'الملف الطبي' : /^(followups|followup|contact)/.test(code) ? 'المتابعات والتواصل' : /^(payments|expenses|cash|finance|checkout)/.test(code) ? 'الحسابات' : /^(inventory|goods)/.test(code) ? 'المخزون' : /^(supplier)/.test(code) ? 'الموردون' : code.startsWith('reports.') ? 'التقارير' : /^(employees|users|compensation|doctors)/.test(code) ? 'الفريق' : 'إعدادات النظام'
  const action = code.endsWith('.view') || code.endsWith('.view_own') ? 'عرض' : code.endsWith('.search') ? 'بحث' : code.endsWith('.create') || code.endsWith('.receive') ? 'إنشاء وتسجيل' : code.endsWith('.update') || code.endsWith('.edit') ? 'تعديل' : code.endsWith('.deactivate') ? 'تعطيل' : code.endsWith('.reactivate') ? 'إعادة تفعيل' : code.endsWith('.cancel') ? 'إلغاء' : code.endsWith('.reschedule') ? 'تعديل الموعد' : code.endsWith('.reverse') || code.endsWith('.void') ? 'عكس عملية' : code.endsWith('.manage') ? 'إدارة' : code.endsWith('.close') ? 'إغلاق' : code.endsWith('.open') || code.endsWith('.reopen') ? 'فتح وإعادة فتح' : code.includes('check_in') ? 'تسجيل الوصول' : code.includes('mark_waiting') ? 'إدخال الانتظار' : code.includes('mark_no_show') ? 'تسجيل عدم الحضور' : code.includes('complete') ? 'إكمال' : code.includes('start') ? 'بدء' : code.includes('adjust') ? 'تسوية' : code.includes('count') ? 'جرد' : 'استخدام'
  return `${action} ${domain}`
}
