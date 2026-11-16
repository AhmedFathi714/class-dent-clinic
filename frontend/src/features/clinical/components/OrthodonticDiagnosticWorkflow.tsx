import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ClipboardCheck, FileScan, FlaskConical, Plus, ScanLine } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { useUnsavedChanges } from '../../../shared/hooks/useUnsavedChanges'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type OrthodonticDiagnosticRequest, type OrthodonticWorkspace } from '../../journey/api/journeyApi'

interface Props {
  appointmentId:string
  workspace:OrthodonticWorkspace
}

const STAGES:Record<OrthodonticWorkspace['workflowStage'],string>={
  ASSESSMENT:'التقييم الأولي',
  WAITING_FOR_DIAGNOSTICS:'في انتظار نتائج الأشعة',
  DIAGNOSTICS_READY:'النتائج جاهزة للمراجعة',
  ASSESSMENT_COMPLETE:'اكتملت مراجعة النتائج',
  TREATMENT_PROPOSED:'مقترح العلاج مسجل',
}

const REQUEST_STATUS:Record<OrthodonticDiagnosticRequest['status'],string>={
  REQUESTED:'بانتظار النتيجة',
  RESULT_ATTACHED:'النتيجة مربوطة وتحتاج مراجعة',
  REVIEWED:'تمت المراجعة',
  CANCELLED:'ملغي',
}

export function OrthodonticDiagnosticWorkflow({appointmentId,workspace}:Props){
  const{accessToken}=useAuth()
  const queryClient=useQueryClient()
  const[requestOpen,setRequestOpen]=useState(false)
  const[requestedStudy,setRequestedStudy]=useState('')
  const[clinicalReason,setClinicalReason]=useState('')
  const[selectedAttachments,setSelectedAttachments]=useState<Record<string,string>>({})
  const[findings,setFindings]=useState<Record<string,string>>({})
  const[paperDrafts,setPaperDrafts]=useState<Record<string,{open:boolean;title:string;documentDate:string;note:string}>>({})
  const[proposalOpen,setProposalOpen]=useState(false)
  const[proposedTreatment,setProposedTreatment]=useState('')
  const[expectedDurationMonths,setExpectedDurationMonths]=useState('')
  const[followUpIntervalDays,setFollowUpIntervalDays]=useState('')
  const[followUpDurationMinutes,setFollowUpDurationMinutes]=useState('15')
  const caseVersion=workspace.orthodonticCase?.version??0
  const dirty=Boolean(requestedStudy.trim()||clinicalReason.trim()||Object.values(selectedAttachments).some(Boolean)||Object.values(findings).some(value=>value.trim())||Object.values(paperDrafts).some(value=>value.title.trim()||value.documentDate||value.note.trim())||proposedTreatment.trim()||expectedDurationMonths||followUpIntervalDays||followUpDurationMinutes!=='15')
  useUnsavedChanges(dirty)
  const refresh=()=>queryClient.invalidateQueries({queryKey:['orthodontic-workspace',appointmentId]})
  const requestDiagnostic=useMutation({
    mutationFn:()=>journeyApi.requestOrthodonticDiagnostic(accessToken!,appointmentId,{expectedCaseVersion:caseVersion,requestedStudy:requestedStudy.trim(),clinicalReason:clinicalReason.trim()}),
    onSuccess:async()=>{setRequestedStudy('');setClinicalReason('');setRequestOpen(false);await refresh();await showSuccess('تم تسجيل طلب الأشعة والسبب الإكلينيكي')},
  })
  const linkResult=useMutation({
    mutationFn:({requestId,attachmentId}:{requestId:string;attachmentId:string})=>journeyApi.linkOrthodonticDiagnosticResult(accessToken!,appointmentId,requestId,{expectedCaseVersion:caseVersion,attachmentId}),
    onSuccess:async(_,variables)=>{setSelectedAttachments(current=>({...current,[variables.requestId]:''}));await refresh();await showSuccess('تم ربط نتيجة الأشعة بالحالة')},
  })
  const recordPaperResult=useMutation({
    mutationFn:({requestId,title,documentDate,note}:{requestId:string;title:string;documentDate:string;note:string})=>journeyApi.recordOrthodonticPaperDiagnosticResult(accessToken!,appointmentId,requestId,{expectedCaseVersion:caseVersion,title:title.trim(),documentDate:documentDate||null,note:note.trim()||null}),
    onSuccess:async(_,variables)=>{setPaperDrafts(current=>({...current,[variables.requestId]:{open:false,title:'',documentDate:'',note:''}}));await refresh();await showSuccess('تم تسجيل استلام نتيجة الأشعة الورقية بدون ادعاء رفع ملف رقمي')},
  })
  const reviewResult=useMutation({
    mutationFn:({requestId,value}:{requestId:string;value:string})=>journeyApi.reviewOrthodonticDiagnostic(accessToken!,appointmentId,requestId,{expectedCaseVersion:caseVersion,findings:value.trim()}),
    onSuccess:async(_,variables)=>{setFindings(current=>({...current,[variables.requestId]:''}));await refresh();await showSuccess('تم حفظ قراءة الطبيب للنتيجة')},
  })
  const createProposal=useMutation({
    mutationFn:()=>journeyApi.proposeOrthodonticTreatment(accessToken!,appointmentId,{expectedCaseVersion:caseVersion,proposedTreatment:proposedTreatment.trim(),expectedDurationMonths:Number(expectedDurationMonths),followUpIntervalDays:Number(followUpIntervalDays),followUpDurationMinutes:Number(followUpDurationMinutes)}),
    onSuccess:async()=>{setProposedTreatment('');setExpectedDurationMonths('');setFollowUpIntervalDays('');setFollowUpDurationMinutes('15');setProposalOpen(false);await refresh();await showSuccess('تم حفظ مقترح العلاج الإكلينيكي')},
  })
  const linkedAttachmentIds=useMemo(()=>new Set(workspace.diagnostics.flatMap(item=>item.results.map(result=>result.attachmentId).filter((id):id is string=>Boolean(id)))),[workspace.diagnostics])
  const availableAttachments=workspace.diagnosticAttachments.filter(item=>!linkedAttachmentIds.has(item.id))
  const allReviewed=workspace.diagnostics.length>0&&workspace.diagnostics.every(item=>(item.status==='REVIEWED'&&item.reviewValid)||item.status==='CANCELLED')
  const mutationError=requestDiagnostic.error??linkResult.error??recordPaperResult.error??reviewResult.error??createProposal.error

  return <section className="mt-5" aria-labelledby="orthodontic-diagnostics-title">
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-4 border-b border-black/[0.07] p-5 sm:flex-row sm:items-start sm:justify-between">
        <div><p className="text-xs font-bold text-gold-600">المرحلة الحالية · {STAGES[workspace.workflowStage]}</p><h2 id="orthodontic-diagnostics-title" className="mt-1 text-xl font-bold">التشخيص ومقترح العلاج</h2><p className="mt-1 max-w-2xl text-sm text-ink-500">طلبات الأشعة ونتائجها ومراجعة الطبيب محفوظة داخل نفس حالة التقويم. لا توجد أسعار أو التزامات مالية في المساحة دي.</p></div>
        <Button size="sm" variant="secondary" icon={<Plus className="size-4"/>} onClick={()=>setRequestOpen(current=>!current)}>{requestOpen?'إغلاق طلب الأشعة':'طلب أشعة أو فحص'}</Button>
      </div>

      {requestOpen&&<div className="border-b border-black/[0.07] bg-gold-50/30 p-5">
        <div className="grid gap-4 sm:grid-cols-2"><label className="text-xs font-bold text-ink-600">نوع الأشعة / الفحص المطلوب *<input className="field mt-1.5" value={requestedStudy} maxLength={160} onChange={event=>setRequestedStudy(event.target.value)} placeholder="مثال: بانوراما رقمية"/></label><label className="text-xs font-bold text-ink-600 sm:col-span-2">السبب الإكلينيكي *<textarea className="field mt-1.5 min-h-24 py-3" value={clinicalReason} onChange={event=>setClinicalReason(event.target.value)} placeholder="سبب الطلب والسؤال الإكلينيكي المطلوب تقييمه"/></label></div>
        <div className="mt-4 flex justify-end"><Button icon={<ScanLine className="size-4"/>} disabled={!requestedStudy.trim()||!clinicalReason.trim()||requestDiagnostic.isPending} onClick={()=>requestDiagnostic.mutate()}>{requestDiagnostic.isPending?'جاري التسجيل…':'تسجيل طلب الأشعة'}</Button></div>
      </div>}

      <div className="space-y-3 p-5">
        {!workspace.diagnostics.length&&<div className="rounded-xl bg-black/[0.025] p-6 text-center"><FileScan className="mx-auto size-7 text-ink-300"/><p className="mt-3 text-sm text-ink-500">لا توجد أشعة مطلوبة للحالة حتى الآن.</p></div>}
        {workspace.diagnostics.map((request,index)=>{const paper=paperDrafts[request.id]??{open:false,title:'',documentDate:'',note:''};return <DiagnosticRequestCard key={request.id} index={index} appointmentId={appointmentId} patientId={workspace.appointment.patientId} caseId={workspace.orthodonticCase!.id} request={request} availableAttachments={availableAttachments} selectedAttachment={selectedAttachments[request.id]??''} findings={findings[request.id]??''} paper={paper} busy={linkResult.isPending||recordPaperResult.isPending||reviewResult.isPending} onAttachmentChange={value=>setSelectedAttachments(current=>({...current,[request.id]:value}))} onLink={()=>linkResult.mutate({requestId:request.id,attachmentId:selectedAttachments[request.id]})} onPaperChange={value=>setPaperDrafts(current=>({...current,[request.id]:{...paper,...value}}))} onPaperSave={()=>recordPaperResult.mutate({requestId:request.id,title:paper.title,documentDate:paper.documentDate,note:paper.note})} onFindingsChange={value=>setFindings(current=>({...current,[request.id]:value}))} onReview={()=>reviewResult.mutate({requestId:request.id,value:findings[request.id]})}/>}) }
      </div>

      <div className="border-t border-black/[0.07] p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><h3 className="font-bold">مقترح العلاج الإكلينيكي</h3><p className="mt-1 text-sm text-ink-500">يتاح بعد مراجعة كل النتائج. أي تعديل ينشئ نسخة جديدة ويحفظ السابقة.</p></div>{allReviewed&&<Button size="sm" variant="secondary" icon={<ClipboardCheck className="size-4"/>} onClick={()=>setProposalOpen(current=>!current)}>{workspace.currentProposal?'مراجعة المقترح بنسخة جديدة':'إضافة مقترح العلاج'}</Button>}</div>
        {workspace.currentProposal&&<div className="mt-4 grid gap-3 rounded-xl border border-success/20 bg-success/[0.05] p-4 sm:grid-cols-3"><div className="sm:col-span-3"><p className="text-xs font-bold text-success">المقترح الحالي · النسخة {workspace.currentProposal.version}</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold">{workspace.currentProposal.proposedTreatment}</p></div><Metric label="المدة المتوقعة" value={`${workspace.currentProposal.expectedDurationMonths} شهر`}/><Metric label="تكرار المتابعة" value={`كل ${workspace.currentProposal.followUpIntervalDays} يوم`}/><Metric label="مدة جلسة المتابعة" value={`${workspace.currentProposal.followUpDurationMinutes} دقيقة`}/></div>}
        {!allReviewed&&workspace.diagnostics.length>0&&<p className="mt-4 rounded-xl bg-warning/10 p-3 text-sm text-warning">مقترح العلاج يظل مغلقًا لحد ما الطبيب يراجع كل نتائج الأشعة المطلوبة.</p>}
        {proposalOpen&&allReviewed&&<div className="mt-4 rounded-xl border border-gold-400/25 bg-gold-50/30 p-4"><label className="block text-xs font-bold text-ink-600">العلاج المقترح *<textarea className="field mt-1.5 min-h-28 py-3" value={proposedTreatment} onChange={event=>setProposedTreatment(event.target.value)} placeholder="الهدف الإكلينيكي ومراحل العلاج المقترحة"/></label><div className="mt-4 grid gap-4 sm:grid-cols-3"><NumberField label="المدة المتوقعة بالشهور *" value={expectedDurationMonths} min={1} max={120} onChange={setExpectedDurationMonths}/><NumberField label="الفاصل بين المتابعات بالأيام *" value={followUpIntervalDays} min={1} max={365} onChange={setFollowUpIntervalDays}/><NumberField label="مدة جلسة المتابعة بالدقائق *" value={followUpDurationMinutes} min={5} max={480} onChange={setFollowUpDurationMinutes}/></div><p className="mt-3 text-xs text-ink-500">المدة دي قرار إكلينيكي للحجز فقط. لا تنشئ قسطًا أو Charge ولا تعرض أي مبلغ للطبيب.</p><div className="mt-4 flex justify-end"><Button icon={<FlaskConical className="size-4"/>} disabled={!proposedTreatment.trim()||!expectedDurationMonths||!followUpIntervalDays||!followUpDurationMinutes||createProposal.isPending} onClick={()=>createProposal.mutate()}>{createProposal.isPending?'جاري الحفظ…':'حفظ مقترح العلاج'}</Button></div></div>}
        {!workspace.diagnosticAttachments.length&&workspace.diagnostics.some(item=>item.status==='REQUESTED')&&<p className="mt-4 text-sm text-ink-500">بعد توفر النتيجة، ارفعها من <Link className="font-bold text-gold-700 underline underline-offset-4" to={`/patients/${workspace.appointment.patientId}?tab=documents`}>مستندات المريض</Link> واربطها بحالة التقويم الحالية.</p>}
        {mutationError&&<p role="alert" className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm font-bold text-danger">{mutationError.message}</p>}
      </div>
    </Card>
  </section>
}

function DiagnosticRequestCard({index,appointmentId,patientId,caseId,request,availableAttachments,selectedAttachment,findings,paper,busy,onAttachmentChange,onLink,onPaperChange,onPaperSave,onFindingsChange,onReview}:{index:number;appointmentId:string;patientId:string;caseId:string;request:OrthodonticDiagnosticRequest;availableAttachments:OrthodonticWorkspace['diagnosticAttachments'];selectedAttachment:string;findings:string;paper:{open:boolean;title:string;documentDate:string;note:string};busy:boolean;onAttachmentChange:(value:string)=>void;onLink:()=>void;onPaperChange:(value:Partial<typeof paper>)=>void;onPaperSave:()=>void;onFindingsChange:(value:string)=>void;onReview:()=>void}){
  const needsReplacement=request.status==='REVIEWED'&&!request.reviewValid
  return <article className="rounded-xl border border-black/[0.07] p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold text-gold-600">طلب {index+1}</p><h3 className="mt-1 font-bold">{request.requestedStudy}</h3><p className="mt-2 whitespace-pre-wrap text-sm text-ink-600">{request.clinicalReason}</p></div><span className="status-badge bg-black/[0.05] text-ink-700">{REQUEST_STATUS[request.status]}</span></div>
    {request.results.map(result=><div key={result.id} className="mt-4 rounded-xl bg-black/[0.025] p-3"><p className="text-xs font-bold text-ink-500">{result.evidenceKind==='PAPER'?'نتيجة ورقية مستلمة':'نتيجة رقمية مربوطة'}</p><p className="mt-1 text-sm font-semibold">{result.title}</p><p className="mt-1 text-xs text-ink-500">{result.evidenceKind==='PAPER'?'ورقي — لا يوجد ملف رقمي مرفوع':result.category==='RADIOGRAPH'?'أشعة':'صورة تشخيصية'}{result.documentDate?` · ${new Date(`${result.documentDate}T12:00:00`).toLocaleDateString('ar-EG')}`:''}</p>{result.note&&<p className="mt-2 whitespace-pre-wrap text-xs text-ink-600">{result.note}</p>}{result.evidenceKind==='DIGITAL'&&<Link className="mt-2 inline-block text-xs font-bold text-gold-700 underline underline-offset-4" to={`/patients/${patientId}?tab=documents`} target="_blank" rel="noreferrer">فتح النتيجة من مستندات المريض</Link>}</div>)}
    {(request.status==='REQUESTED'||request.status==='RESULT_ATTACHED'||needsReplacement)&&<div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end"><label className="text-xs font-bold text-ink-600">{request.results.length?'إضافة نتيجة أخرى لنفس الطلب':needsReplacement?'نتيجة بديلة متاحة لنفس الحالة':'نتيجة متاحة لنفس الحالة'}<select className="field mt-1.5" value={selectedAttachment} onChange={event=>onAttachmentChange(event.target.value)}><option value="">اختر نتيجة الأشعة</option>{availableAttachments.map(item=><option key={item.id} value={item.id}>{item.title} · {item.category==='RADIOGRAPH'?'أشعة':'صورة تشخيصية'}</option>)}</select></label><Button size="sm" disabled={!selectedAttachment||busy} onClick={onLink}>{request.results.length?'ربط نتيجة إضافية':needsReplacement?'ربط النتيجة البديلة':'ربط النتيجة'}</Button></div>}
    {(request.status==='REQUESTED'||request.status==='RESULT_ATTACHED'||needsReplacement)&&<div className="mt-3 flex flex-wrap items-center gap-2"><Link className="focus-ring inline-flex min-h-9 items-center justify-center rounded-xl border border-cream-200 bg-cream-50 px-3.5 text-sm font-semibold text-ink-950 hover:bg-white" to={`/patients/${patientId}?${new URLSearchParams({tab:'documents',upload:'1',category:'RADIOGRAPH',orthodonticCaseId:caseId,diagnosticRequestId:request.id,returnTo:`/doctor/orthodontics/${appointmentId}`})}`}>رفع نتيجة أشعة</Link><Button size="sm" variant="secondary" disabled={busy} onClick={()=>onPaperChange({open:!paper.open})}>{paper.open?'إغلاق تسجيل النتيجة الورقية':'تسجيل نتيجة ورقية مستلمة'}</Button>{!availableAttachments.length&&<span className="text-xs text-ink-500">لا توجد نتيجة رقمية مؤهلة للربط. ارفع مستندًا مصرحًا أو سجّل الاستلام الورقي.</span>}</div>}
    {paper.open&&<div className="mt-3 grid gap-3 rounded-xl border border-gold-400/25 bg-gold-50/30 p-4 sm:grid-cols-2"><label className="text-xs font-bold text-ink-600 sm:col-span-2">وصف النتيجة الورقية *<input className="field mt-1.5" maxLength={180} value={paper.title} onChange={event=>onPaperChange({title:event.target.value})} placeholder="مثال: أشعة بانوراما ورقية مستلمة"/></label><label className="text-xs font-bold text-ink-600">تاريخ النتيجة — اختياري<input className="field mt-1.5" type="date" value={paper.documentDate} onChange={event=>onPaperChange({documentDate:event.target.value})}/></label><label className="text-xs font-bold text-ink-600 sm:col-span-2">ملاحظة الاستلام — اختياري<textarea className="field mt-1.5 min-h-20" value={paper.note} onChange={event=>onPaperChange({note:event.target.value})} placeholder="حالة النسخة الورقية أو مصدرها بدون تفسير إكلينيكي"/></label><div className="sm:col-span-2 flex justify-end"><Button size="sm" disabled={!paper.title.trim()||busy} onClick={onPaperSave}>حفظ الاستلام الورقي</Button></div></div>}
    {request.status==='RESULT_ATTACHED'&&request.results.length>0&&<div className="mt-4"><label className="block text-xs font-bold text-ink-600">قراءة الطبيب والنتائج الإكلينيكية *<textarea className="field mt-1.5 min-h-24 py-3" value={findings} onChange={event=>onFindingsChange(event.target.value)} placeholder="سجل قراءة النتيجة وتأثيرها على قرار العلاج"/></label><div className="mt-3 flex justify-end"><Button size="sm" disabled={!findings.trim()||busy} onClick={onReview}>اعتماد مراجعة النتيجة</Button></div></div>}
    {request.status==='RESULT_ATTACHED'&&!request.results.length&&<p className="mt-4 rounded-xl bg-warning/10 p-3 text-sm text-warning">النتيجة المربوطة لم تعد متاحة للمراجعة. اربط نتيجة بديلة متاحة؛ لن يُحذف سجل المستند السابق.</p>}
    {needsReplacement&&<p className="mt-4 rounded-xl bg-warning/10 p-3 text-sm text-warning">النتيجة التي استندت إليها المراجعة لم تعد متاحة. اربط نتيجة بديلة ثم سجّل مراجعة جديدة قبل تعديل مقترح العلاج.</p>}
    {request.status==='REVIEWED'&&<div className={`mt-4 border-r pr-3 ${request.reviewValid?'border-success':'border-warning'}`}><p className={`text-xs font-bold ${request.reviewValid?'text-success':'text-warning'}`}>{request.reviewValid?'قراءة الطبيب الحالية':'قراءة تاريخية غير فعالة'}</p><p className="mt-1 whitespace-pre-wrap text-sm">{request.reviewedFindings}</p></div>}
  </article>
}

function NumberField({label,value,min,max,onChange}:{label:string;value:string;min:number;max:number;onChange:(value:string)=>void}){return <label className="text-xs font-bold text-ink-600">{label}<input type="number" min={min} max={max} className="field mt-1.5" value={value} onChange={event=>onChange(event.target.value)}/></label>}
function Metric({label,value}:{label:string;value:string}){return <div><p className="text-xs font-bold text-ink-500">{label}</p><p className="mt-1 text-sm font-semibold">{value}</p></div>}
