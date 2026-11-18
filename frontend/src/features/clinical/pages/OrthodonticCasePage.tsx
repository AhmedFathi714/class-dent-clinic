import { useEffect, useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Braces, ChevronDown } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { showSuccess } from '../../../shared/lib/notifications'
import { useUnsavedChanges } from '../../../shared/hooks/useUnsavedChanges'
import { useAuth } from '../../auth/hooks/useAuth'
import { JourneyApiError, journeyApi, type OrthodonticClinicalProgress, type OrthodonticFinalNote } from '../../journey/api/journeyApi'
import { OrthodonticDiagnosticWorkflow } from '../components/OrthodonticDiagnosticWorkflow'

interface OrthodonticCaseDraft {
  diagnosisSummary:string
  actualStartDate:string
  clinicalStage:string
  estimatedDurationMonths:string
}

const caseDrafts = new Map<string, OrthodonticCaseDraft>()

export function OrthodonticCasePage() {
  const { appointmentId = '' } = useParams()
  const { accessToken, authorizationScopeKey } = useAuth()
  const queryClient = useQueryClient()
  const restoredDraft = caseDrafts.get(appointmentId)
  const [diagnosisSummary, setDiagnosisSummary] = useState(restoredDraft?.diagnosisSummary ?? '')
  const [actualStartDate, setActualStartDate] = useState(restoredDraft?.actualStartDate ?? '')
  const [clinicalStage, setClinicalStage] = useState(restoredDraft?.clinicalStage ?? '')
  const [estimatedDurationMonths, setEstimatedDurationMonths] = useState(restoredDraft?.estimatedDurationMonths ?? '')
  const dirty = Boolean(diagnosisSummary.trim() || actualStartDate || clinicalStage.trim() || estimatedDurationMonths)
  useUnsavedChanges(dirty)
  useEffect(() => {
    if (!dirty) caseDrafts.delete(appointmentId)
    else caseDrafts.set(appointmentId, { diagnosisSummary, actualStartDate, clinicalStage, estimatedDurationMonths })
  }, [actualStartDate, appointmentId, clinicalStage, diagnosisSummary, dirty, estimatedDurationMonths])
  const workspace = useInfiniteQuery({ queryKey: ['orthodontic-workspace', appointmentId, authorizationScopeKey, 'history'], queryFn: ({pageParam}) => journeyApi.orthodonticWorkspace(accessToken!, appointmentId,pageParam), initialPageParam:1, getNextPageParam:last=>last.pagination.hasMore?last.pagination.page+1:undefined, enabled: Boolean(accessToken && appointmentId) })
  const createCase = useMutation({
    mutationFn: () => journeyApi.createOrthodonticCase(accessToken!, appointmentId, { diagnosisSummary, actualStartDate: actualStartDate || null, clinicalStage: clinicalStage || null, estimatedDurationMonths: estimatedDurationMonths ? Number(estimatedDurationMonths) : null }),
    onSuccess: async () => { caseDrafts.delete(appointmentId); setDiagnosisSummary(''); setActualStartDate(''); setClinicalStage(''); setEstimatedDurationMonths(''); await queryClient.invalidateQueries({ queryKey: ['orthodontic-workspace', appointmentId] }); await showSuccess('تم إنشاء ملف التقويم وربطه بالمريض') },
  })
  if (workspace.isLoading) return <div className="page-container">جاري تحميل ملف التقويم…</div>
  if (workspace.isError || !workspace.data) return <div className="page-container"><Card className="p-10 text-center"><p className="font-bold">تعذر فتح ملف التقويم.</p><Button className="mt-4" variant="secondary" onClick={() => void workspace.refetch()}>إعادة المحاولة</Button></Card></div>
  const data = workspace.data.pages[0]
  const notes = [...new Map(workspace.data.pages.flatMap(page=>page.notes).map(note=>[note.id,note])).values()]
  return <div className="page-container">
    <Link to="/doctor" className="flex items-center gap-2 text-sm font-bold text-ink-500"><ArrowRight className="size-4" />العودة لمرضاي اليوم</Link>
    <header className="mt-5 rounded-2xl bg-ink-950 p-5 text-white"><p className="flex items-center gap-2 text-xs font-bold tracking-[0.12em] text-gold-400"><Braces className="size-4" />ملف تقويم إكلينيكي</p><div className="mt-4 flex flex-col justify-between gap-4 sm:flex-row sm:items-end"><div><h1 className="text-2xl font-bold">{data.appointment.patientName}</h1><p className="number-ltr mt-1 text-right text-sm text-white/60">{data.appointment.fileNumber || 'لم يصدر رقم ملف بعد'} · {new Date(data.appointment.plannedStartAt).toLocaleString('ar-EG',{timeZone:'Africa/Cairo'})}</p></div>{data.currentVisit?.status === 'DRAFT' && <Link to={`/doctor/appointments/${appointmentId}`}><Button variant="gold">استكمال متابعة اليوم</Button></Link>}</div></header>
    {!data.orthodonticCase ? <Card className="mt-5 p-5"><h2 className="text-lg font-bold">إنشاء ملف التقويم</h2><p className="mt-1 text-sm text-ink-500">الملف داخل نفس سجل المريض، ومسؤول عنه الطبيب المعيّن لهذا الموعد.</p><div className="mt-5 grid gap-4 sm:grid-cols-2"><label className="text-xs font-bold text-ink-600 sm:col-span-2">التشخيص / ملخص الحالة *<textarea className="field mt-1.5 min-h-28 py-3" value={diagnosisSummary} onChange={(event)=>setDiagnosisSummary(event.target.value)} /></label><label className="text-xs font-bold text-ink-600">تاريخ البداية الفعلي<input type="date" className="field mt-1.5" value={actualStartDate} onChange={(event)=>setActualStartDate(event.target.value)} /></label><label className="text-xs font-bold text-ink-600">المرحلة الحالية<input className="field mt-1.5" value={clinicalStage} onChange={(event)=>setClinicalStage(event.target.value)} /></label><label className="text-xs font-bold text-ink-600">المدة التقديرية بالشهور<input type="number" min="1" max="120" className="field mt-1.5" value={estimatedDurationMonths} onChange={(event)=>setEstimatedDurationMonths(event.target.value)} /></label></div>{createCase.isError&&<p className="mt-3 text-sm text-danger">{createCase.error.message}</p>}<div className="mt-5 flex justify-end"><Button variant="gold" disabled={!diagnosisSummary.trim()||createCase.isPending} onClick={()=>createCase.mutate()}>{createCase.isPending?'جاري الإنشاء…':'إنشاء ملف التقويم'}</Button></div></Card> : <>
      <Card className="mt-5 p-5"><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5"><Fact label="الطبيب المسؤول" value={data.orthodonticCase.responsibleDoctorName}/><Fact label="تاريخ البداية" value={data.orthodonticCase.actualStartDate||'غير محدد'}/><Fact label="المرحلة الحالية" value={data.orthodonticCase.clinicalStage||'غير محددة'}/><Fact label="حالة المسار" value={progressLabel(data.orthodonticCase.clinicalProgressStatus)}/><Fact label="المدة التقديرية" value={data.orthodonticCase.estimatedDurationMonths?`${data.orthodonticCase.estimatedDurationMonths} شهر`:'غير محددة'}/></div><div className="mt-4 border-t border-black/[0.07] pt-4"><Fact label="ملخص الحالة" value={data.orthodonticCase.diagnosisSummary}/>{data.orthodonticCase.treatmentPlanId&&<p className="mt-2 text-xs font-bold text-success">مرتبط بخطة العلاج النشطة</p>}</div></Card>
      <OrthodonticDiagnosticWorkflow appointmentId={appointmentId} workspace={data}/>
      {data.currentProposal&&data.orthodonticCase.status==='ACTIVE'&&<OrthodonticProgressActions key={appointmentId + ':' + authorizationScopeKey} appointmentId={appointmentId} status={data.orthodonticCase.clinicalProgressStatus} version={data.orthodonticCase.version}/>}
      <section className="mt-5"><h2 className="text-xl font-bold">سجل متابعات التقويم</h2><p className="mt-1 text-sm text-ink-500">الملاحظات المعتمدة لا تتغير؛ أي تصحيح يضاف كتوضيح محفوظ بالتاريخ.</p><div className="mt-4 space-y-3">{notes.map(note=><HistoryNote key={note.id} note={note} appointmentId={appointmentId}/>) }{!notes.length&&<Card className="p-8 text-center text-sm text-ink-500">لا توجد متابعة معتمدة بعد.</Card>}</div>{workspace.hasNextPage&&<Button className="mt-4" variant="secondary" disabled={workspace.isFetchingNextPage} onClick={()=>void workspace.fetchNextPage()}>{workspace.isFetchingNextPage?'جاري تحميل المتابعات…':'متابعات أقدم'}</Button>}{workspace.isFetchNextPageError&&<p role="alert" className="mt-3 text-sm text-danger">تعذر تحميل المتابعات الأقدم. أعد المحاولة.</p>}</section>
    </>}
  </div>
}

function OrthodonticProgressActions({appointmentId,status,version}:{appointmentId:string;status:OrthodonticClinicalProgress;version:number}){
  const{accessToken}=useAuth();const client=useQueryClient();const[reason,setReason]=useState('');const[next,setNext]=useState<Exclude<OrthodonticClinicalProgress,'PREPARATION'>|null>(null)
  const mutation=useMutation({mutationFn:()=>journeyApi.transitionOrthodonticCase(accessToken!,appointmentId,{expectedCaseVersion:version,clinicalProgressStatus:next!,reason}),onSuccess:async()=>{setNext(null);setReason('');await client.invalidateQueries({queryKey:['orthodontic-workspace',appointmentId]});await showSuccess('تم حفظ حالة مسار التقويم بدون أي أثر مالي')}})
  const error = mutation.error
  const openVisitConflict = error instanceof JourneyApiError && ['ORTHODONTIC_CASE_OPEN_VISIT', 'ORTHODONTIC_CASE_LEGACY_VISIT_UNRESOLVED'].includes(error.code)
  const blockingAppointmentId = openVisitConflict ? error.details?.blockingAppointmentId : undefined
  const actions:Array<{value:Exclude<OrthodonticClinicalProgress,'PREPARATION'>;label:string;show:boolean}>=[
    {value:'ACTIVE_TREATMENT',label:'بدء العلاج',show:status==='PREPARATION'||status==='FOLLOW_UP_SCHEDULED'||status==='FOLLOW_UP_MISSED'},
    {value:'COMPLETED',label:'إتمام الحالة إكلينيكيًا',show:['ACTIVE_TREATMENT','FOLLOW_UP_SCHEDULED'].includes(status)},
    {value:'DISCONTINUED',label:'إيقاف الحالة',show:['PREPARATION','ACTIVE_TREATMENT','FOLLOW_UP_SCHEDULED','FOLLOW_UP_MISSED'].includes(status)},
  ]
  return <Card className="mt-5 p-5">
    <h2 className="font-bold">حالة مسار العلاج</h2>
    <p className="mt-1 text-xs text-ink-500">التغيير إكلينيكي وتدقيقي فقط؛ لا ينشئ قسطًا أو Charge ولا يغيّر الاتفاق المالي.</p>
    <div className="mt-4 flex flex-wrap gap-2">{actions.filter(item=>item.show).map(item=><Button key={item.value} variant={item.value==='DISCONTINUED'?'secondary':'gold'} disabled={mutation.isPending} onClick={()=>{mutation.reset();setNext(item.value)}}>{item.label}</Button>)}</div>
    {next&&<div className="mt-4 rounded-xl bg-black/[0.035] p-4">
      <label className="text-xs font-bold">سبب التغيير *<textarea className="field mt-1 min-h-20" value={reason} onChange={event=>setReason(event.target.value)}/></label>
      {error&&<div role="alert" className="mt-2 text-xs text-danger">
        {error.message}
        {typeof blockingAppointmentId === 'string'
          ? <Link className="mt-2 block font-bold underline" to={`/doctor/appointments/${encodeURIComponent(blockingAppointmentId)}`}>استكمال وإنهاء الزيارة أولًا</Link>
          : openVisitConflict && <p className="mt-2">اطلب من الطبيب المصرّح له إنهاء الزيارة.</p>}
      </div>}
      <div className="mt-3 flex justify-end gap-2"><Button variant="secondary" disabled={mutation.isPending} onClick={()=>{setNext(null);setReason('')}}>رجوع</Button><Button disabled={!reason.trim()||mutation.isPending} onClick={()=>mutation.mutate()}>حفظ الحالة</Button></div>
    </div>}
  </Card>
}

function HistoryNote({note,appointmentId}:{note:OrthodonticFinalNote;appointmentId:string}){
  const {accessToken}=useAuth();const queryClient=useQueryClient();const[open,setOpen]=useState(false);const[clarification,setClarification]=useState('');const[reason,setReason]=useState('')
  const addendum=useMutation({mutationFn:()=>journeyApi.addOrthodonticAddendum(accessToken!,note.id,{clarification,reason}),onSuccess:async()=>{setClarification('');setReason('');await queryClient.invalidateQueries({queryKey:['orthodontic-workspace',appointmentId]});await showSuccess('تمت إضافة التوضيح بدون تعديل الملاحظة الأصلية')}})
  return <Card className="p-5"><button type="button" className="flex w-full items-start justify-between gap-4 text-right" onClick={()=>setOpen(!open)}><div><p className="font-bold">{new Date(note.finalizedAt).toLocaleDateString('ar-EG',{timeZone:'Africa/Cairo'})} · {note.authorDoctorName}</p><p className="mt-2 line-clamp-2 whitespace-pre-wrap text-sm text-ink-600">{note.mainNote}</p></div><ChevronDown className={`mt-1 size-4 shrink-0 transition ${open?'rotate-180':''}`}/></button>{open&&<div className="mt-4 space-y-4 border-t border-black/[0.07] pt-4"><Fact label="ملاحظة المتابعة" value={note.mainNote}/><Fact label="الفك العلوي" value={note.upperArchNote||'—'}/><Fact label="الفك السفلي" value={note.lowerArchNote||'—'}/><Fact label="تعليمات للمريض" value={note.patientInstructions||'—'}/><Fact label="الخطوة القادمة" value={note.nextStepNote||'—'}/>{note.addenda.map(item=><div key={item.id} className="rounded-xl border border-gold-400/30 bg-gold-400/[0.06] p-4"><p className="text-xs font-bold text-gold-700">توضيح لاحق · {item.authorDoctorName} · {new Date(item.createdAt).toLocaleString('ar-EG',{timeZone:'Africa/Cairo'})}</p><p className="mt-2 whitespace-pre-wrap text-sm">{item.clarification}</p><p className="mt-2 text-xs text-ink-500">السبب: {item.reason}</p></div>)}<div className="rounded-xl bg-black/[0.025] p-4"><p className="text-sm font-bold">إضافة توضيح</p><textarea className="field mt-3 min-h-20 py-3" placeholder="التوضيح *" value={clarification} onChange={event=>setClarification(event.target.value)}/><input className="field mt-2" placeholder="سبب إضافة التوضيح *" value={reason} onChange={event=>setReason(event.target.value)}/>{addendum.isError&&<p className="mt-2 text-xs text-danger">{addendum.error.message}</p>}<div className="mt-3 flex justify-end"><Button size="sm" variant="secondary" disabled={!clarification.trim()||!reason.trim()||addendum.isPending} onClick={()=>addendum.mutate()}>حفظ التوضيح</Button></div></div></div>}</Card>
}
function Fact({label,value}:{label:string;value:string}){return <div><p className="text-xs font-bold text-ink-500">{label}</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold">{value}</p></div>}
function progressLabel(value:OrthodonticClinicalProgress){return({PREPARATION:'تحضير وتقييم',ACTIVE_TREATMENT:'علاج نشط',FOLLOW_UP_SCHEDULED:'متابعة محجوزة',FOLLOW_UP_MISSED:'متابعة فائتة',COMPLETED:'مكتملة إكلينيكيًا',DISCONTINUED:'متوقفة'} as Record<OrthodonticClinicalProgress,string>)[value]}
