import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Plus, Trash2 } from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Dialog } from '../../../shared/components/ui/Dialog'
import { confirmAction, confirmActionWithReason } from '../../../shared/lib/confirmAction'
import { showSuccess } from '../../../shared/lib/notifications'
import { DENTAL_SURFACE_LABELS, dentalSurfaceLabel } from '../../../shared/lib/userFacingLabels'
import { useAuth } from '../../auth/hooks/useAuth'
import { JourneyApiError, journeyApi, type Appointment, type CatalogService, type TreatmentPlanItem, type Visit, type VisitLine } from '../../journey/api/journeyApi'
import { appointmentPurposeDurations } from '../../journey/model/appointmentPurpose'
import { patientApi } from '../../patients/api/patientApi'
import { doctorApi } from '../../team/api/teamApi'
import { DentalChart } from '../components/DentalChart'
import { MedicalSafetyAlerts } from '../components/MedicalSafetyAlerts'
import { elapsedLabel, useElapsedMinutes } from '../../../shared/hooks/useElapsedMinutes'
import { useUnsavedChanges } from '../../../shared/hooks/useUnsavedChanges'
import { defaultFollowUpDate } from '../model/followUpDefaults'
import { appendIndependentClinicalService, canAutoSaveVisitDraft, createContextualPerformedServiceDraft, isToothSpecificService, supportsVariableServiceQuantity } from '../model/dentalChartWorkflow'
import { filterClinicalServices, nextServiceIndex } from '../model/serviceSelectorPresentation'
import { OrthodonticFollowUpWorkspace } from '../components/OrthodonticFollowUpWorkspace'

const activeSteps = [
  ['visit-health', 'مراجعة التاريخ الصحي'], ['visit-complaint', 'سبب الزيارة'], ['visit-diagnosis', 'الفحص والتشخيص'], ['visit-dental-chart', 'خريطة الأسنان'],
  ['visit-treatment-plan', 'خطة العلاج'], ['visit-performed-services', 'ما تم تنفيذه'], ['visit-charges', 'مراجعة الخدمات'],
  ['visit-follow-up', 'المتابعة'], ['visit-reception-handoff', 'رسالة الاستقبال'], ['visit-review', 'مراجعة وإنهاء الجلسة'],
] as const
const cairoDate=(instant:string)=>new Date(instant).toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'})
const cairoMinute=(instant:string)=>{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(instant));return Number(parts.find(part=>part.type==='hour')?.value??0)*60+Number(parts.find(part=>part.type==='minute')?.value??0)}
const clinicalWritesAllowed = (status: string) => status === 'VERIFIED' || status === 'REVALIDATING'

export function DoctorVisitPage() {
  const { appointmentId = '' } = useParams()
  const { authorizationScopeKey } = useAuth()
  return <DoctorVisitEditor key={`${authorizationScopeKey}:${appointmentId}`} appointmentId={appointmentId} authorizationScopeKey={authorizationScopeKey} />
}

function DoctorVisitEditor({ appointmentId, authorizationScopeKey }: { appointmentId: string; authorizationScopeKey: string }) {
  const { accessToken, authorizationFreshness } = useAuth()
  const navigate = useNavigate()
  const location=useLocation();const origin=location.state as {returnTo?:string;returnScrollY?:number}|null
  const returnTo=origin?.returnTo?.startsWith('/doctor')?origin.returnTo:(sessionStorage.getItem('doctor-workspace-return')??'/doctor')
  const returnState=typeof origin?.returnScrollY==='number'?{restoreScrollY:origin.returnScrollY}:undefined
  const queryClient = useQueryClient()
  const visit = useQuery({ queryKey: ['visit', appointmentId, authorizationScopeKey], queryFn: () => journeyApi.getVisit(accessToken!, appointmentId), enabled: Boolean(accessToken && appointmentId) })
  const patient = useQuery({ queryKey: ['patient', visit.data?.patientId, authorizationScopeKey], queryFn: () => patientApi.get(accessToken!, visit.data!.patientId), enabled: Boolean(accessToken && visit.data?.patientId) })
  const patientJourney = useQuery({ queryKey: ['patient-journey', visit.data?.patientId, authorizationScopeKey], queryFn: () => journeyApi.patientJourney(accessToken!, visit.data!.patientId), enabled: Boolean(accessToken && visit.data?.patientId) })
  const appointment = { data: patientJourney.data?.appointments.find(item => item.id === appointmentId) }
  const medicalSafety = useQuery({ queryKey: ['patient-medical-safety', visit.data?.patientId, authorizationScopeKey], queryFn: () => patientApi.medicalSafety(accessToken!, visit.data!.patientId), enabled: Boolean(accessToken && visit.data?.patientId) })
  const services = useQuery({ queryKey: ['services-active'], queryFn: () => journeyApi.services(accessToken!), enabled: Boolean(accessToken) })
  const doctors = useQuery({ queryKey: ['visit-doctors'], queryFn: () => doctorApi.list(accessToken!, true), enabled: Boolean(accessToken) })
  const orthodonticWorkspace = useQuery({ queryKey: ['orthodontic-workspace', appointmentId, authorizationScopeKey], queryFn: () => journeyApi.orthodonticWorkspace(accessToken!, appointmentId), enabled: Boolean(accessToken && appointmentId && visit.data?.purpose === 'ORTHODONTIC_FOLLOW_UP') })
  const [reason, setReason] = useState('')
  const [diagnosis, setDiagnosis] = useState('')
  const [notes, setNotes] = useState('')
  const [handoff, setHandoff] = useState('')
  const [administrativeDiagnosis, setAdministrativeDiagnosis] = useState('')
  const [outcome, setOutcome] = useState<'PERFORMED_SERVICES' | 'CONSULTATION_NO_PROCEDURE' | ''>('')
  const [follow, setFollow] = useState(false)
  const [followReason, setFollowReason] = useState('')
  const [recommended, setRecommended] = useState('')
  const [followDuration, setFollowDuration] = useState(0)
  const [followPlanItemId, setFollowPlanItemId] = useState('')
  useEffect(()=>{setFollowPlanItemId(visit.data?.followUpPlanItemId??'')},[visit.data])
  const [preferredDoctorId, setPreferredDoctorId] = useState('')
  const [followSpecialization,setFollowSpecialization]=useState<'ORTHODONTICS'|'PROSTHODONTICS_OTHER'|''>('')
  const [followBookingPurpose,setFollowBookingPurpose]=useState<'GENERAL_FOLLOW_UP'|'ORTHODONTIC_FOLLOW_UP'|'TREATMENT_SESSION'>('GENERAL_FOLLOW_UP')
  const [followPreferredTimeMinutes,setFollowPreferredTimeMinutes]=useState<number|null>(null)
  const [lines, setLines] = useState<VisitLine[]>([])
  const [planNotes, setPlanNotes] = useState('')
  const [planItems, setPlanItems] = useState<TreatmentPlanItem[]>([])
  const [orthodonticMainNote, setOrthodonticMainNote] = useState('')
  const [upperArchNote, setUpperArchNote] = useState('')
  const [lowerArchNote, setLowerArchNote] = useState('')
  const [patientInstructions, setPatientInstructions] = useState('')
  const [nextStepNote, setNextStepNote] = useState('')
  const [activeSection, setActiveSection] = useState<string>('visit-health')
  const [showLastVisit, setShowLastVisit] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
  const [finishError, setFinishError] = useState('')
  const [completionIssues, setCompletionIssues] = useState<Array<{label:string;section:string}>>([])
  const [pendingExecution,setPendingExecution]=useState<TreatmentPlanItem|null>(null)
  const preserveLocalDraftRef = useRef(false)
  const latestDraftFingerprintRef = useRef('')
  const latestDraftPayloadRef = useRef<Record<string, unknown>>({})
  const lastAutoSaveFingerprintRef = useRef<string | null>(null)
  const authorizationFreshnessRef = useRef(authorizationFreshness)
  const mountedRef = useRef(true)
  authorizationFreshnessRef.current = authorizationFreshness
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const liveMinutes = useElapsedMinutes(visit.data?.startedAt, visit.data?.status === 'DRAFT')

  useEffect(() => {
    if (!visit.data) return
    if (preserveLocalDraftRef.current) { preserveLocalDraftRef.current = false; return }
    setReason(visit.data.reason ?? ''); setDiagnosis(visit.data.diagnosis ?? ''); setNotes(visit.data.doctorNotes ?? '')
    setHandoff(visit.data.administrativeHandoffNote ?? ''); setAdministrativeDiagnosis(visit.data.administrativeDiagnosisSummary ?? '')
    setOutcome(visit.data.outcome ?? ''); setFollow(visit.data.needsFollowUp)
    setFollowReason(visit.data.followUpReason ?? ''); setRecommended(visit.data.recommendedDate ?? '')
    setFollowDuration(visit.data.suggestedDurationMinutes ?? 0); setPreferredDoctorId(visit.data.preferredDoctorId ?? visit.data.doctorId)
    setFollowSpecialization(visit.data.followUpSpecialization??'');setFollowBookingPurpose(visit.data.followUpBookingPurpose==='TREATMENT_SESSION'?'TREATMENT_SESSION':visit.data.followUpBookingPurpose==='ORTHODONTIC_FOLLOW_UP'?'ORTHODONTIC_FOLLOW_UP':'GENERAL_FOLLOW_UP');setFollowPreferredTimeMinutes(visit.data.followUpPreferredTimeMinutes??(appointment.data?cairoMinute(appointment.data.plannedStartAt):null))
    setLines(visit.data.serviceLines.map(line=>({...line,clientLineId:line.clientLineId??line.id??crypto.randomUUID()}))); setPlanNotes(visit.data.treatmentPlan?.notes ?? '')
    setPlanItems(visit.data.treatmentPlan?.items.map((item) => ({ ...item, serviceId: item.serviceId ?? '' })) ?? [])
    setOrthodonticMainNote(visit.data.orthodonticNote?.mainNote ?? ''); setUpperArchNote(visit.data.orthodonticNote?.upperArchNote ?? '')
    setLowerArchNote(visit.data.orthodonticNote?.lowerArchNote ?? ''); setPatientInstructions(visit.data.orthodonticNote?.patientInstructions ?? '')
    setNextStepNote(visit.data.orthodonticNote?.nextStepNote ?? '')
  }, [visit.data,appointment.data])

  const draft = () => ({
    expectedVersion: visit.data!.version, reason, diagnosis, doctorNotes: notes,
    administrativeHandoffNote: handoff, administrativeDiagnosisSummary: administrativeDiagnosis,
    outcome: outcome || null, needsFollowUp: follow, followUpReason: follow ? followReason : null,
    recommendedDate: follow ? recommended || null : null, suggestedDurationMinutes: follow ? followDuration || null : null, followUpPlanItemId: follow && followBookingPurpose==='TREATMENT_SESSION' ? followPlanItemId : null, followUpPlanVersion: follow && followBookingPurpose==='TREATMENT_SESSION' ? visit.data?.treatmentPlan?.version : null,
    preferredDoctorId: follow ? preferredDoctorId || visit.data!.doctorId : null,
    followUpSpecialization:follow?followSpecialization:null,followUpBookingPurpose:follow?followBookingPurpose:null,followUpPreferredTimeMinutes:follow?followPreferredTimeMinutes:null,
    serviceLines: lines.map(({ clientLineId,id,treatmentPlanItemId,executionOutcome,clinicalStatus,quantity,serviceId,toothNumbers,surfaces,note }) => ({ clientLineId:clientLineId??id??crypto.randomUUID(),treatmentPlanItemId:treatmentPlanItemId??null,executionOutcome:executionOutcome??null,clinicalStatus,quantity,serviceId,toothNumbers:toothNumbers??[],surfaces:surfaces??[],note:note??null })),
    ...(planItems.length || planNotes ? { treatmentPlan: { expectedVersion: visit.data?.treatmentPlan?.version ?? null, notes: planNotes || null, items: planItems.map(({ id, serviceId, description, notes: itemNotes, toothNumber, surfaces, priority, approvalStatus, executionStatus }) => ({ id: id ?? null, serviceId: serviceId || null, description, notes: itemNotes ?? null, toothNumber: toothNumber ?? null, surfaces: surfaces ?? [], priority: priority ?? 'NORMAL', approvalStatus: approvalStatus ?? 'PENDING', executionStatus: executionStatus ?? 'PLANNED' })) } } : {}),
    ...(visit.data?.purpose === 'ORTHODONTIC_FOLLOW_UP' ? { orthodonticNote: { mainNote: orthodonticMainNote || null, upperArchNote: upperArchNote || null, lowerArchNote: lowerArchNote || null, patientInstructions: patientInstructions || null, nextStepNote: nextStepNote || null } } : {}),
  })
  const dirtyState = { reason, diagnosis, notes, handoff, administrativeDiagnosis, outcome, follow, followReason, recommended, followDuration, followPlanItemId, preferredDoctorId,followSpecialization,followBookingPurpose,followPreferredTimeMinutes, lines, planNotes, planItems, orthodonticMainNote, upperArchNote, lowerArchNote, patientInstructions, nextStepNote }
  const savedState = { reason: visit.data?.reason ?? '', diagnosis: visit.data?.diagnosis ?? '', notes: visit.data?.doctorNotes ?? '', handoff: visit.data?.administrativeHandoffNote ?? '', administrativeDiagnosis: visit.data?.administrativeDiagnosisSummary ?? '', outcome: visit.data?.outcome ?? '', follow: visit.data?.needsFollowUp ?? false, followReason: visit.data?.followUpReason ?? '', recommended: visit.data?.recommendedDate ?? '', followDuration: visit.data?.suggestedDurationMinutes ?? 0,followPlanItemId:visit.data?.followUpPlanItemId??'', preferredDoctorId: visit.data?.preferredDoctorId ?? visit.data?.doctorId ?? '',followSpecialization:visit.data?.followUpSpecialization??'',followBookingPurpose:visit.data?.followUpBookingPurpose==='TREATMENT_SESSION'?'TREATMENT_SESSION':visit.data?.followUpBookingPurpose==='ORTHODONTIC_FOLLOW_UP'?'ORTHODONTIC_FOLLOW_UP':'GENERAL_FOLLOW_UP',followPreferredTimeMinutes:visit.data?.followUpPreferredTimeMinutes??(appointment.data?cairoMinute(appointment.data.plannedStartAt):null), lines: visit.data?.serviceLines ?? [], planNotes: visit.data?.treatmentPlan?.notes ?? '', planItems: visit.data?.treatmentPlan?.items.map((item) => ({ ...item, serviceId: item.serviceId ?? '' })) ?? [], orthodonticMainNote: visit.data?.orthodonticNote?.mainNote ?? '', upperArchNote: visit.data?.orthodonticNote?.upperArchNote ?? '', lowerArchNote: visit.data?.orthodonticNote?.lowerArchNote ?? '', patientInstructions: visit.data?.orthodonticNote?.patientInstructions ?? '', nextStepNote: visit.data?.orthodonticNote?.nextStepNote ?? '' }
  const isDirty = JSON.stringify(dirtyState) !== JSON.stringify(savedState)
  const draftFingerprint = JSON.stringify(dirtyState)
  latestDraftFingerprintRef.current = draftFingerprint
  latestDraftPayloadRef.current = visit.data ? draft() : {}
  const save = useMutation({
    mutationFn: (request: { silent: boolean; fingerprint: string; payload: Record<string, unknown> }) => {
      if (!clinicalWritesAllowed(authorizationFreshnessRef.current)) throw new Error('تعذر حفظ المسودة قبل التحقق من صلاحية الجلسة')
      return journeyApi.saveVisit(accessToken!, visit.data!.id, request.payload)
    },
    retry: (failureCount, error) => clinicalWritesAllowed(authorizationFreshnessRef.current) && failureCount < 2 && (!(error instanceof JourneyApiError) || error.status >= 500),
    retryDelay: (attempt) => Math.min(1000 * (2 ** attempt), 5000),
    onSuccess: async (data, request) => {
      if (!mountedRef.current || !clinicalWritesAllowed(authorizationFreshnessRef.current)) return
      preserveLocalDraftRef.current = latestDraftFingerprintRef.current !== request.fingerprint
      queryClient.setQueryData(['visit', appointmentId, authorizationScopeKey], data)
      await queryClient.invalidateQueries({ queryKey: ['patient-journey', data.patientId] })
      setLastSavedAt(new Date())
      if (!request.silent) await showSuccess(data.purpose === 'ORTHODONTIC_FOLLOW_UP' ? 'تم حفظ المسودة' : 'تم حفظ مسودة الزيارة')
    },
  })
  const { mutate: saveMutate } = save
  const canWriteClinicalDraft = clinicalWritesAllowed(authorizationFreshness)
  const requestSave = (silent = false) => {
    if (!canWriteClinicalDraft) return
    saveMutate({ silent, fingerprint: latestDraftFingerprintRef.current, payload: latestDraftPayloadRef.current })
  }
  const autoSaveReady = Boolean(
    visit.data?.status === 'DRAFT'
    && isDirty
    && !save.isPending
    && !finishing
    && canWriteClinicalDraft
    && canAutoSaveVisitDraft({ serviceLines: lines, treatmentPlanItems: planItems }),
  )
  useEffect(() => {
    if (!autoSaveReady || lastAutoSaveFingerprintRef.current === draftFingerprint) return
    const payload = latestDraftPayloadRef.current
    const timer = window.setTimeout(() => {
      if (!clinicalWritesAllowed(authorizationFreshnessRef.current)) return
      lastAutoSaveFingerprintRef.current = draftFingerprint
      saveMutate({ silent: true, fingerprint: draftFingerprint, payload })
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [autoSaveReady, draftFingerprint, saveMutate])
  const activePlan = patientJourney.data?.treatmentPlans.find((plan) => plan.status === 'IN_PROGRESS' || plan.status === 'PROPOSED')
  const orthodonticCase = orthodonticWorkspace.data?.orthodonticCase
  const showOrthodonticFollowUpSuggestion = Boolean(
    visit.data?.status === 'DRAFT' &&
    visit.data.purpose === 'ORTHODONTIC_FOLLOW_UP' &&
    !visit.data.needsFollowUp &&
    !follow &&
    orthodonticCase,
  )
  const acceptOrthodonticFollowUpSuggestion = () => {
    if (!visit.data || !orthodonticCase) return
    setFollow(true)
    setFollowSpecialization('ORTHODONTICS')
    setFollowBookingPurpose('ORTHODONTIC_FOLLOW_UP')
    setFollowReason('متابعة تقويم دورية')
    setRecommended(defaultFollowUpDate(cairoDate(visit.data.startedAt), 'ORTHODONTICS'))
    setPreferredDoctorId(orthodonticCase.responsibleDoctorId)
    setFollowDuration(appointmentPurposeDurations.ORTHODONTIC_FOLLOW_UP)
    setFollowPreferredTimeMinutes(appointment.data ? cairoMinute(appointment.data.plannedStartAt) : null)
  }
  const caseContextIsCurrent = Boolean(visit.data?.caseContextReviewedAt && orthodonticCase && visit.data.reviewedCaseId === orthodonticCase.id && visit.data.reviewedCaseVersion === orthodonticCase.version && visit.data.reviewedPlanId === (activePlan?.id ?? null) && visit.data.reviewedPlanVersion === (activePlan?.version ?? null))
  const followUpSuggestion = showOrthodonticFollowUpSuggestion ? <div className="mb-4 rounded-xl border border-gold-400/30 bg-gold-400/[0.07] p-4" data-testid="orthodontic-follow-up-suggestion"><p className="text-sm font-bold">اقتراح لموعد المتابعة القادمة</p><p className="mt-1 text-xs text-ink-600">متابعة تقويم دورية بتاريخ {defaultFollowUpDate(cairoDate(visit.data!.startedAt), 'ORTHODONTICS')} ولمدة {appointmentPurposeDurations.ORTHODONTIC_FOLLOW_UP} دقيقة. الاقتراح لا يُحفظ ولا ينشئ متابعة إلا بعد قبولك.</p><Button className="mt-3" size="sm" variant="secondary" onClick={acceptOrthodonticFollowUpSuggestion}>استخدام الاقتراح</Button></div> : null
  const reviewCaseContext = useMutation({
    mutationFn: () => journeyApi.reviewCaseContext(accessToken!, visit.data!.id, { expectedVisitVersion: visit.data!.version, expectedCaseVersion: orthodonticCase!.version, expectedPlanVersion: activePlan?.version ?? null }),
    onSuccess: async (data) => { queryClient.setQueryData(['visit', appointmentId, authorizationScopeKey], data); await showSuccess('تم تسجيل مراجعة التشخيص والخطة بدون تغيير') },
  })
  useUnsavedChanges(isDirty && visit.data?.status === 'DRAFT' && !finishing)
  const selectSection = (id: string) => setActiveSection(id)

  async function confirmCaseContextReview() {
    if (!orthodonticCase || isDirty || save.isPending || reviewCaseContext.isPending) return
    if (!(await confirmAction({ title:'تأكيد مراجعة سياق الحالة؟', description:`سيُسجل أنك راجعت تشخيص الحالة v${orthodonticCase.version}${activePlan?` وخطة العلاج v${activePlan.version}`:' ولا توجد خطة علاج نشطة'} بدون تعديلهما في هذه الزيارة.`, confirmLabel:'راجعته — بدون تغيير', cancelLabel:'رجوع' }))) return
    reviewCaseContext.mutate()
  }

  async function finish() {
    if (!visit.data || !appointment.data) { setFinishError('تعذر تحميل سياق الموعد. أعد المحاولة قبل إنهاء الزيارة.'); return }
    if (isDirty) { setCompletionIssues([{label:'احفظ المسودة قبل إنهاء الجلسة',section:'visit-review'}]); focusRequirement('visit-review',selectSection); return }
    const issues:Array<{label:string;section:string}>=[]
    const orthodonticMode=visit.data.purpose==='ORTHODONTIC_FOLLOW_UP'
    if (!orthodonticMode&&!diagnosis.trim()) issues.push({label:'التشخيص مطلوب',section:'visit-diagnosis'})
    if (orthodonticMode && !orthodonticMainNote.trim()) issues.push({label:'ملاحظة متابعة التقويم مطلوبة',section:'visit-orthodontic-note'})
    if (orthodonticMode&&!caseContextIsCurrent) issues.push({label:'راجع نسخة تشخيص وخطة التقويم الحالية',section:'visit-orthodontic-note'})
    if ((!orthodonticMode&&!outcome) || (outcome === 'PERFORMED_SERVICES' && !lines.length) || (outcome === 'CONSULTATION_NO_PROCEDURE' && lines.length) || (orthodonticMode&&lines.length>0&&outcome!=='PERFORMED_SERVICES')) issues.push({label:'حدد نتيجة الزيارة والخدمات المنفذة',section:'visit-performed-services'})
    if (lines.some((line) => !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 100)) issues.push({label:'راجع كمية كل خدمة',section:'visit-performed-services'})
    if (follow && (!followReason.trim() || !recommended || !preferredDoctorId || !followSpecialization)) issues.push({label:'المتابعة تحتاج نوعًا وسببًا وتاريخًا وطبيبًا',section:'visit-follow-up'})
    if(issues.length){setCompletionIssues(issues);focusRequirement(issues[0].section,selectSection);return}
    setCompletionIssues([])
    if (!(await confirmAction({ title: 'إنهاء زيارة الطبيب؟', description: `الخدمات المسجلة: ${lines.length} · المتابعة: ${follow ? 'نعم' : 'لا'}. بعد الإنهاء تصبح الزيارة للقراءة فقط وتنتقل للاستقبال للمراجعة الإدارية والمالية.`, confirmLabel: 'إنهاء الزيارة', cancelLabel: 'رجوع' }))) return
    setFinishing(true); setFinishError('')
    try {
      await journeyApi.completeVisit(accessToken!, visit.data.id, visit.data.version, appointment.data.version)
      await showSuccess('تم إنهاء الجلسة وإرسالها للاستقبال')
      navigate(returnTo,{state:returnState})
    } catch (error) {
      setFinishError(error instanceof Error ? error.message : 'تعذر إنهاء الجلسة. حاول مرة أخرى.')
    } finally { setFinishing(false) }
  }

  async function sendToCashier() {
    if (!visit.data || !appointment.data) { setFinishError('تعذر تحميل سياق الموعد. أعد المحاولة قبل إرسال المريض للتحصيل.'); return }
    if (isDirty || finishing) return
    if (!(await confirmAction({ title:'إرسال المريض للتحصيل قبل العلاج؟',description:'ستظل نفس الزيارة مفتوحة. بعد تسجيل الدفعة يرجع المريض لنفس الطبيب بدون Start جديد أو قسط جديد.',confirmLabel:'إرسال للاستقبال',cancelLabel:'رجوع' }))) return
    setFinishing(true);setFinishError('')
    try{await journeyApi.sendVisitToCashier(accessToken!,visit.data.id,visit.data.version,appointment.data.version);await showSuccess('تم إرسال المريض للتحصيل والزيارة ما زالت مفتوحة');navigate(returnTo,{state:returnState})}
    catch(error){setFinishError(error instanceof Error?error.message:'تعذر إرسال المريض للتحصيل.')}
    finally{setFinishing(false)}
  }

  async function interrupt() {
    if (!visit.data || !appointment.data) { setFinishError('تعذر تحميل سياق الموعد. أعد المحاولة قبل إيقاف الجلسة.'); return }
    if (isDirty || finishing) return
    const reason = await confirmActionWithReason({ title:'إيقاف الجلسة قبل الإكمال؟', description:'سيتم اعتماد ما تم حفظه فعليًا فقط، ونقل الحالة للاستقبال لإتمام الخروج. البنود غير المنفذة ستظل في الخطة.', inputLabel:'سبب إيقاف الجلسة', confirmLabel:'إيقاف الجلسة', cancelLabel:'رجوع' })
    if (!reason) return
    setFinishing(true); setFinishError('')
    try { await journeyApi.interruptVisit(accessToken!,visit.data.id,visit.data.version,appointment.data.version,reason); await showSuccess('تم إيقاف الجلسة وإرسال الحالة للاستقبال'); navigate(returnTo,{state:returnState}) }
    catch(error){setFinishError(error instanceof Error?error.message:'تعذر إيقاف الجلسة. حاول مرة أخرى.')}
    finally{setFinishing(false)}
  }

  if (visit.isLoading) return <div className="page-container">جاري تحميل الزيارة…</div>
  if (visit.isError || !visit.data) return <div className="page-container"><Card className="p-10 text-center"><p className="font-bold">تعذر فتح الزيارة.</p><Button className="mt-4" variant="secondary" onClick={() => void visit.refetch()}>إعادة المحاولة</Button></Card></div>
  // Historical Visit access is independently authorized; the broader current Patient journey may be denied after checkout.
  const duration = visit.data.endedAt ? Math.max(0, Math.round((new Date(visit.data.endedAt).getTime() - new Date(visit.data.startedAt).getTime()) / 60_000)) : liveMinutes
  if (visit.data.status === 'COMPLETED') return <CompletedVisitSummary visit={visit.data} appointment={appointment.data} patientName={patient.data?.fullName ?? appointment.data?.patientName ?? '—'} duration={duration} returnTo={returnTo} returnState={returnState}/>
  if (patientJourney.isLoading) return <div className="page-container" role="status">جاري تحميل سياق الموعد والزيارة…</div>
  if (patientJourney.isError || !appointment.data) return <div className="page-container"><Card className="p-6"><p role="alert">تعذر تحميل سياق الموعد المصرح به. أعد المحاولة؛ لو الصلاحية اتغيرت تواصل مع الإدارة.</p><Button onClick={() => void patientJourney.refetch()}>إعادة تحميل سياق الموعد</Button></Card></div>
  const previousVisits = (patientJourney.data?.visits ?? []).filter((item) => item.id !== visit.data.id && item.status === 'COMPLETED').sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()).slice(0, 3)
  const continuationFields = follow ? <div className="my-4 space-y-3 rounded-xl border border-gold-400/30 p-3"><label className="block text-sm font-bold"><input type="checkbox" checked={followBookingPurpose==='TREATMENT_SESSION'} onChange={event=>{setFollowBookingPurpose(event.target.checked?'TREATMENT_SESSION':followSpecialization==='ORTHODONTICS'?'ORTHODONTIC_FOLLOW_UP':'GENERAL_FOLLOW_UP');setFollowDuration(event.target.checked?0:followSpecialization==='ORTHODONTICS'?15:10);if(event.target.checked)setPreferredDoctorId(visit.data!.doctorId)}}/> جلسة استكمال علاج من الخطة الحالية</label>{followBookingPurpose==='TREATMENT_SESSION'&&<><label className="block text-xs font-bold">العلاج المطلوب للجلسة<select className="field mt-1" value={followPlanItemId} onChange={event=>setFollowPlanItemId(event.target.value)}><option value="">اختر علاجًا محفوظًا في الخطة</option>{visit.data?.treatmentPlan?.items.filter(item=>item.id&&!['COMPLETED','SKIPPED'].includes(item.executionStatus??'')).map(item=><option key={item.id} value={item.id}>{item.description}{item.toothNumber?` · سن ${item.toothNumber}`:''}</option>)}</select></label><label className="block text-xs font-bold">جهة متابعة طلب الجلسة<select className="field mt-1" value={followSpecialization} onChange={event=>setFollowSpecialization(event.target.value as typeof followSpecialization)}><option value="">اختر التخصص المسؤول</option><option value="ORTHODONTICS">التقويم</option><option value="PROSTHODONTICS_OTHER">التركيبات وباقي الخدمات</option></select></label><p className="text-xs text-ink-600">حدد مدة الجلسة الفعلية بالدقائق أدناه. الحجز لا يعيد رسم الكشف، ولا ينشئ تكلفة علاج جديدة.</p></>}</div> : null
  const addChartPlanItem = (teeth: number[]) => setPlanItems([...planItems, ...teeth.map((toothNumber) => ({ serviceId: '', description: `إجراء مقترح للسن ${toothNumber}`, toothNumber, surfaces: [] }))])
  const addChartPerformedLine = (teeth: number[]) => {
    setOutcome('PERFORMED_SERVICES')
    setLines([...lines, createContextualPerformedServiceDraft(teeth, crypto.randomUUID())])
  }
  const chartPlanEditor = <TreatmentPlanEditor items={planItems} notes={planNotes} services={services.data ?? []} setItems={setPlanItems} setNotes={setPlanNotes} onPerform={setPendingExecution} />
  const chartPerformedEditor = <><OutcomeEditor outcome={outcome} setOutcome={(value) => { setOutcome(value); if (value === 'CONSULTATION_NO_PROCEDURE') setLines([]) }} />{outcome === 'PERFORMED_SERVICES' && <ServiceLinesEditor lines={lines} services={services.data ?? []} setLines={setLines} />}</>
  const executionDialog=pendingExecution?<ExecutionDecisionDialog item={pendingExecution} service={services.data?.find(value=>value.id===pendingExecution.serviceId)} onClose={()=>setPendingExecution(null)} onChoose={(executionOutcome)=>{const service=services.data?.find(value=>value.id===pendingExecution.serviceId);if(!service||!pendingExecution.id)return;setOutcome('PERFORMED_SERVICES');setLines([...lines,{clientLineId:crypto.randomUUID(),treatmentPlanItemId:pendingExecution.id,executionOutcome,clinicalStatus:executionOutcome==='PARTIAL'?'IN_PROGRESS':'COMPLETED',quantity:1,serviceId:service.id,serviceName:service.name,toothNumbers:pendingExecution.toothNumber?[pendingExecution.toothNumber]:[],surfaces:pendingExecution.surfaces??[],note:null}]);setPendingExecution(null);if(visit.data?.purpose!=='ORTHODONTIC_FOLLOW_UP')jumpTo('visit-performed-services',selectSection)}}/>:null

  if(visit.data.purpose==='ORTHODONTIC_FOLLOW_UP'){
    if(orthodonticWorkspace.isLoading)return <div className="page-container">جاري تحميل متابعة التقويم…</div>
    if(!orthodonticCase)return <div className="page-container"><Link to="/doctor" className="flex items-center gap-2 text-sm font-bold text-ink-500"><ArrowRight className="size-4"/>العودة لمرضاي اليوم</Link><Card className="mt-5 border border-amber-200 bg-amber-50 p-6"><h1 className="text-xl font-bold text-amber-950">التقييم الأولي مطلوب قبل متابعة اليوم</h1><p className="mt-2 text-sm text-amber-900">لا يوجد ملف تقويم نشط بتشخيص أساسي مسؤول عنه طبيب الموعد. أنشئ التقييم الأولي الحقيقي؛ لن ينسخ النظام تشخيصًا أو ملاحظة قديمة تلقائيًا.</p><Link to={`/doctor/orthodontics/${appointmentId}`}><Button className="mt-4" variant="gold">فتح التقييم الأولي</Button></Link></Card></div>
    if (orthodonticCase.status !== 'ACTIVE') return <div className="page-container"><Card className="border border-amber-200 bg-amber-50 p-6"><div role="alert"><h1 className="text-xl font-bold">حالة التقويم المرتبطة انتهت والزيارة ما زالت مفتوحة</h1><p className="mt-2 text-sm">راجع سجل الحالة مع الإدارة لتحديد التصحيح المصرح به. لن يغيّر النظام الحالة أو الزيارة القديمة تلقائيًا.</p></div><div className="mt-4 flex flex-wrap gap-3"><Link className="focus-ring rounded-xl border px-4 py-3 text-sm font-bold" to={`/doctor/orthodontics/${appointmentId}`}>مراجعة سجل الحالة</Link><Link className="focus-ring rounded-xl border px-4 py-3 text-sm font-bold" to="/doctor">العودة لمساحة الطبيب</Link></div></Card></div>
    const healthAlerts=[medicalSafety.data?.allergies,medicalSafety.data?.chronicConditions,medicalSafety.data?.currentMedications,medicalSafety.data?.importantMedicalNotes].filter((value):value is string=>Boolean(value))
    return <><OrthodonticFollowUpWorkspace appointmentId={appointmentId} patientId={visit.data.patientId} patientName={patient.data?.fullName??appointment.data?.patientName??'—'} visit={visit.data} appointment={appointment.data} duration={duration} orthodonticCase={orthodonticCase} activePlan={activePlan} lastNote={orthodonticWorkspace.data?.notes[0]} health={{known:(medicalSafety.data?.version??0)>0,alerts:healthAlerts,lastReviewedAt:medicalSafety.data?.lastReviewedAt??null}} mainNote={orthodonticMainNote} setMainNote={setOrthodonticMainNote} upperArchNote={upperArchNote} setUpperArchNote={setUpperArchNote} lowerArchNote={lowerArchNote} setLowerArchNote={setLowerArchNote} patientInstructions={patientInstructions} setPatientInstructions={setPatientInstructions} nextStepNote={nextStepNote} setNextStepNote={setNextStepNote} contextReviewed={caseContextIsCurrent} contextReviewPending={!canWriteClinicalDraft||reviewCaseContext.isPending||save.isPending} onReviewContext={()=>void confirmCaseContextReview()} isDirty={isDirty} lastSavedAt={lastSavedAt} savePending={save.isPending} saveError={save.isError?save.error.message:undefined} onSave={()=>requestSave()} finishPending={finishing} finishError={finishError} issues={completionIssues.map(issue=>issue.label)} onCashier={()=>void sendToCashier()} onFinish={()=>void finish()} tools={{health:<MedicalSafetyAlerts patientId={visit.data.patientId}/>,chart:<DentalChart patientId={visit.data.patientId} visitId={visit.data.id} currentPlanItems={planItems} currentPerformedLines={lines} onAddToPlan={addChartPlanItem} onAddPerformed={addChartPerformedLine} planEditor={chartPlanEditor} performedEditor={chartPerformedEditor}/>,plan:chartPlanEditor,service:<><OutcomeEditor outcome={outcome} setOutcome={value=>{setOutcome(value);if(value==='CONSULTATION_NO_PROCEDURE')setLines([])}}/>{outcome==='PERFORMED_SERVICES'&&<ServiceLinesEditor lines={lines} services={services.data??[]} setLines={setLines}/>}<div className="mt-4"><ClinicalServicesSummary lines={lines}/></div></>,handoff:<div className="grid gap-4 sm:grid-cols-2"><Text label="ملخص إداري آمن للاستقبال" value={administrativeDiagnosis} set={setAdministrativeDiagnosis} area/><Text label="رسالة الاستقبال" value={handoff} set={setHandoff} area/></div>,follow:<>{followUpSuggestion}{continuationFields}<label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={follow} onChange={event=>setFollow(event.target.checked)}/>يحتاج متابعة</label>{follow&&<div className="mt-4 grid gap-3 sm:grid-cols-2"><Text label="سبب المتابعة الآمن *" value={followReason} set={setFollowReason}/><label className="text-xs font-bold">التاريخ المستهدف *<input className="field mt-1.5" type="date" value={recommended} onChange={event=>setRecommended(event.target.value)}/></label><label className="text-xs font-bold">المدة المقترحة<input className="field mt-1.5" type="number" min="1" max="720" value={followDuration||''} onChange={event=>setFollowDuration(Number(event.target.value))}/></label><p className="rounded-xl bg-cream-100 p-3 text-xs">الطبيب المسؤول ثابت من ملف التقويم. وقت الحجز المقترح مأخوذ من الموعد الأصلي.</p></div>}</>}}/>{executionDialog}</>
  }

  return <div className="page-container">
    <Link to={returnTo} state={returnState} className="flex items-center gap-2 text-sm font-bold text-ink-500"><ArrowRight className="size-4" />العودة لمرضاي اليوم</Link>
    <VisitHeader visit={visit.data} appointment={appointment.data} patientName={patient.data?.fullName ?? appointment.data?.patientName ?? '—'} duration={duration} />
    {visit.data.purpose==='DENTAL_EXAM'&&<Card className="mt-5 flex flex-col justify-between gap-3 border border-gold-400/30 bg-gold-400/[0.05] p-4 sm:flex-row sm:items-center"><div><p className="font-bold">هل كشف اليوم أظهر احتياجًا لتقييم تقويم؟</p><p className="mt-1 text-xs text-ink-600">ابدأ أو افتح حالة التقويم لنفس المريض ونفس الكشف؛ لن ينشئ ذلك كشفًا أو رسومًا جديدة.</p></div><Link to={`/doctor/orthodontics/${appointmentId}`}><Button variant="secondary">فتح / إنشاء حالة تقويم</Button></Link></Card>}
    <div data-testid="doctor-visit-layout" className="mt-5 flex flex-col gap-5 [&>aside]:w-full [&_aside_.space-y-4]:grid [&_aside_.space-y-4]:grid-cols-2 [&_aside_.space-y-4>*]:mt-0 xl:flex-row-reverse xl:items-start xl:[&>aside]:w-72 xl:[&_aside_.space-y-4]:grid-cols-1">
      <main className="order-last space-y-5 xl:order-none xl:min-w-0 xl:flex-1">
        {visit.data.purpose==='ORTHODONTIC_FOLLOW_UP'&&<VisitSection id="visit-orthodontic-note" title="متابعة تقويم اليوم" active={activeSection} select={selectSection}>{orthodonticCase?<><div className="mb-5 rounded-xl border border-gold-400/30 bg-gold-400/[0.07] p-4"><div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><p className="text-xs font-bold text-gold-700">سياق الحالة المعتمد</p><p className="mt-2 whitespace-pre-wrap text-sm font-semibold">{orthodonticCase.diagnosisSummary}</p><p className="mt-2 text-xs text-ink-500">الحالة v{orthodonticCase.version} · {new Date(orthodonticCase.createdAt).toLocaleDateString('ar-EG',{timeZone:'Africa/Cairo'})} · {orthodonticCase.responsibleDoctorName}</p><p className="mt-1 text-xs text-ink-500">{activePlan?`خطة العلاج v${activePlan.version} · ${new Date(activePlan.createdAt).toLocaleDateString('ar-EG',{timeZone:'Africa/Cairo'})} · ${activePlan.doctorName}`:'لا توجد خطة علاج نشطة'}</p></div>{caseContextIsCurrent?<div className="rounded-lg bg-success/10 px-3 py-2 text-xs font-bold text-success">تمت المراجعة بدون تغيير<br/><span className="font-medium">Visit v{visit.data.caseContextVisitVersion}</span></div>:<Button size="sm" variant="secondary" disabled={isDirty||save.isPending||reviewCaseContext.isPending} onClick={()=>void confirmCaseContextReview()}>{reviewCaseContext.isPending?'جاري التسجيل…':'راجعته — بدون تغيير'}</Button>}</div>{isDirty&&!caseContextIsCurrent&&<p className="mt-3 text-xs font-bold text-amber-700">احفظ تعديلات الزيارة أولًا قبل تسجيل المراجعة.</p>}{reviewCaseContext.isError&&<p className="mt-3 text-xs font-bold text-danger">{reviewCaseContext.error.message}</p>}</div><div className="grid gap-5 lg:grid-cols-2"><div className="rounded-xl bg-black/[0.025] p-4"><p className="text-xs font-bold text-ink-500">آخر متابعة تقويم معتمدة</p>{orthodonticWorkspace.data?.notes[0]?<><p className="mt-2 text-xs text-ink-500">{new Date(orthodonticWorkspace.data.notes[0].finalizedAt).toLocaleDateString('ar-EG',{timeZone:'Africa/Cairo'})} · {orthodonticWorkspace.data.notes[0].authorDoctorName}</p><p className="mt-3 whitespace-pre-wrap text-sm font-semibold">{orthodonticWorkspace.data.notes[0].mainNote}</p></>:<p className="mt-3 text-sm text-ink-500">دي أول متابعة مسجلة على الملف.</p>}<Link to={`/doctor/orthodontics/${appointmentId}`} className="mt-4 inline-block text-xs font-bold text-gold-700">عرض سجل التقويم الكامل</Link></div><div className="space-y-3"><Text label="ملاحظة متابعة اليوم *" value={orthodonticMainNote} set={setOrthodonticMainNote} area/><div className="grid gap-3 sm:grid-cols-2"><Text label="ملاحظة الفك العلوي (اختياري)" value={upperArchNote} set={setUpperArchNote} area/><Text label="ملاحظة الفك السفلي (اختياري)" value={lowerArchNote} set={setLowerArchNote} area/></div><Text label="تعليمات للمريض (اختياري)" value={patientInstructions} set={setPatientInstructions} area/><Text label="الخطوة القادمة (اختياري)" value={nextStepNote} set={setNextStepNote} area/></div></div></>:<div className="rounded-xl border border-amber-300 bg-amber-50 p-4"><p className="font-bold text-amber-900">ملف التقويم غير منشأ بعد.</p><p className="mt-1 text-sm text-amber-800">أنشئ الملف الإكلينيكي أولًا، وبعدها ارجع لمتابعة اليوم.</p><Link to={`/doctor/orthodontics/${appointmentId}`}><Button className="mt-3" size="sm" variant="secondary">إنشاء ملف التقويم</Button></Link></div>}</VisitSection>}
        <VisitSection id="visit-health" title="1. مراجعة التاريخ الصحي" active={activeSection} select={selectSection}>{appointment.data && <MedicalSafetyAlerts patientId={appointment.data.patientId} />}<p className="mt-3 text-xs text-ink-500">تم تسجيل قرار المراجعة قبل بدء الجلسة، ويظل التاريخ الصحي بنسخه المؤرخة.</p></VisitSection>
        <VisitSection id="visit-complaint" title="2. سبب الزيارة / شكوى المريض" active={activeSection} select={selectSection}><Text label="سبب الزيارة / الشكوى (اختياري)" value={reason} set={setReason} area /></VisitSection>
        <VisitSection id="visit-diagnosis" title="3. الفحص والتشخيص" active={activeSection} select={selectSection}><div className="grid gap-4 sm:grid-cols-2"><Text label="التشخيص / التقييم الإكلينيكي *" value={diagnosis} set={setDiagnosis} area /><Text label="ملاحظات الطبيب الخاصة (اختياري)" value={notes} set={setNotes} area /></div></VisitSection>
        <section id="visit-dental-chart" tabIndex={-1} className={`scroll-mt-28 rounded-2xl ${activeSection === 'visit-dental-chart' ? 'ring-2 ring-gold-400/60' : ''}`} onFocusCapture={() => selectSection('visit-dental-chart')} onClickCapture={() => selectSection('visit-dental-chart')}>
          <h2 className="mb-3 px-1 font-bold">4. خريطة الأسنان</h2>
          <DentalChart patientId={visit.data.patientId} visitId={visit.data.id} currentPlanItems={planItems} currentPerformedLines={lines} onAddToPlan={addChartPlanItem} onAddPerformed={addChartPerformedLine} planEditor={chartPlanEditor} performedEditor={chartPerformedEditor} />
        </section>
        <VisitSection id="visit-treatment-plan" title="5. خطة العلاج" active={activeSection} select={selectSection}><TreatmentPlanEditor items={planItems} notes={planNotes} services={services.data ?? []} setItems={setPlanItems} setNotes={setPlanNotes} onPerform={setPendingExecution} /></VisitSection>
        <VisitSection id="visit-performed-services" title="6. ما تم تنفيذه اليوم" active={activeSection} select={selectSection}><OutcomeEditor outcome={outcome} setOutcome={(value) => { setOutcome(value); if (value === 'CONSULTATION_NO_PROCEDURE') setLines([]) }} />{outcome === 'PERFORMED_SERVICES' && <ServiceLinesEditor lines={lines} services={services.data ?? []} setLines={setLines} />}</VisitSection>
        <VisitSection id="visit-charges" title="7. مراجعة الخدمات السريرية" active={activeSection} select={selectSection}><ClinicalServicesSummary lines={lines} /></VisitSection>
        <VisitSection id="visit-follow-up" title="8. المتابعة" active={activeSection} select={selectSection}>{followUpSuggestion}{continuationFields}<label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />يحتاج متابعة</label>{follow && <div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-xs font-bold text-ink-600">نوع المتابعة *<select className="field mt-1.5" value={followSpecialization} disabled={visit.data.purpose==='ORTHODONTIC_FOLLOW_UP'} onChange={event=>{const value=event.target.value as typeof followSpecialization;setFollowSpecialization(value);setFollowBookingPurpose(value==='ORTHODONTICS'?'ORTHODONTIC_FOLLOW_UP':'GENERAL_FOLLOW_UP');setFollowDuration(value==='ORTHODONTICS'?15:10);if(value==='PROSTHODONTICS_OTHER'&&!recommended)setRecommended(defaultFollowUpDate(cairoDate(visit.data!.startedAt),'PROSTHODONTICS_OTHER'))}}><option value="">اختر النوع</option><option value="ORTHODONTICS">متابعة التقويم</option><option value="PROSTHODONTICS_OTHER">التركيبات وباقي الخدمات</option></select></label><Text label="سبب المتابعة الآمن *" value={followReason} set={setFollowReason} /><label className="text-xs font-bold text-ink-600">التاريخ المستهدف *<input type="date" value={recommended} onChange={(event) => setRecommended(event.target.value)} className="field mt-1.5" /></label><label className="text-xs font-bold text-ink-600">المدة المقترحة<input type="number" min="1" max="720" value={followDuration||''} onChange={(event) => setFollowDuration(Number(event.target.value))} className="field mt-1.5" /></label><label className="text-xs font-bold text-ink-600">الطبيب المسؤول *<select value={preferredDoctorId} disabled={followSpecialization==='ORTHODONTICS'} onChange={(event) => setPreferredDoctorId(event.target.value)} className="field mt-1.5">{doctors.data?.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.employee.fullName}</option>)}</select></label><div className="rounded-xl bg-cream-100 p-3 text-xs text-ink-600"><b>تفضيل الوقت:</b> {followPreferredTimeMinutes==null?'غير محدد':`${String(Math.floor(followPreferredTimeMinutes/60)).padStart(2,'0')}:${String(followPreferredTimeMinutes%60).padStart(2,'0')}`}<br/>مأخوذ من وقت الحجز الأصلي، وليس وقت بدء الجلسة المتأخر.</div></div>}</VisitSection>
        <VisitSection id="visit-reception-handoff" title="9. رسالة الاستقبال" active={activeSection} select={selectSection}><div className="grid gap-4 sm:grid-cols-2"><Text label="ملخص إداري آمن للاستقبال (اختياري)" value={administrativeDiagnosis} set={setAdministrativeDiagnosis} area /><Text label="رسالة الاستقبال (اختياري)" value={handoff} set={setHandoff} area /></div></VisitSection>
        <VisitSection id="visit-review" title="10. مراجعة وإنهاء الجلسة" active={activeSection} select={selectSection}><div className="grid gap-3 text-sm sm:grid-cols-2"><Context label="الخدمات المسجلة" value={String(lines.length)} /><Context label="المتابعة" value={follow?'مطلوبة':'غير مطلوبة'} /></div>{completionIssues.length>0&&<div className="mt-4 rounded-xl border border-danger/20 bg-danger/[0.06] p-4"><p className="font-bold text-danger">قبل إنهاء الجلسة، أكمل التالي</p><div className="mt-2 space-y-1">{completionIssues.map(issue=><button key={`${issue.section}-${issue.label}`} type="button" className="block w-full rounded-lg px-2 py-2 text-right text-sm font-bold text-danger hover:bg-danger/[0.06]" onClick={()=>focusRequirement(issue.section,selectSection)}>← {issue.label}</button>)}</div></div>}<p className="mt-4 text-xs text-ink-500">راجع التشخيص والخدمات ورسالة الاستقبال قبل إنهاء الجلسة. الاستقبال يراجع التفعيل المالي بشكل منفصل؛ الطبيب لا يحدد أو يرى أسعارًا هنا.</p></VisitSection>
      </main>
      <aside className="xl:sticky xl:top-24 xl:self-start"><Card className="p-5"><h2 className="font-bold">ملخص الحالة</h2><div className="mt-4 space-y-4 text-sm"><Context label="سبب زيارة اليوم" value={reason || (appointment.data ? purposeName(appointment.data.purpose) : visit.data.purpose)} /><Context label="نوع المريض" value={appointment.data?.patientClassification === 'RETURNING' ? 'مريض عائد' : 'مريض جديد'} /><Context label="تنبيهات طبية مهمة" value={[medicalSafety.data?.allergies,medicalSafety.data?.currentMedications,medicalSafety.data?.chronicConditions,medicalSafety.data?.importantMedicalNotes].filter(Boolean).join(' · ')||'لا توجد تنبيهات مسجلة'} /><Context label="آخر زيارة مكتملة" value={previousVisits[0] ? `${new Date(previousVisits[0].startedAt).toLocaleDateString('ar-EG', { timeZone: 'Africa/Cairo' })} · ${previousVisits[0].doctorName}` : 'لا توجد زيارة سابقة'} /><Context label="شكوى المريض السابقة" value={previousVisits[0]?.reason || 'غير مسجلة'} /><Context label="آخر تشخيص" value={previousVisits[0]?.diagnosis || 'غير مسجل'} /><Context label="آخر خدمات منفذة" value={previousVisits[0]?.serviceLines.map(line=>`${line.serviceName}${line.toothNumbers?.length?` — سن ${line.toothNumbers.join('،')}`:''}${line.surfaces?.length?` — ${line.surfaces.map(dentalSurfaceLabel).join('، ')}`:''}`).filter(Boolean).join(' · ') || 'لا توجد'} /><Context label="توصية المتابعة" value={previousVisits[0]?.needsFollowUp?`${previousVisits[0].followUpReason||'متابعة'} · ${previousVisits[0].recommendedDate||'بدون تاريخ'}`:'لا توجد'} /><Context label="خطة العلاج النشطة" value={activePlan?.items.filter(item=>!['COMPLETED','SKIPPED'].includes(item.executionStatus??'PLANNED')).map(item=>`${item.description}${item.toothNumber?` — سن ${item.toothNumber}`:''} — ${executionLabel(item.executionStatus)} — أولوية ${priorityLabel(item.priority)}`).join(' · ')||'لا توجد بنود متبقية'} />{previousVisits[0]&&<Button className="w-full" size="sm" variant="secondary" onClick={()=>setShowLastVisit(true)}>عرض تفاصيل آخر زيارة</Button>}</div><nav className="mt-5 border-t border-black/[0.07] pt-4" aria-label="مراحل الجلسة"><p className="text-xs font-bold text-ink-500">مراحل الجلسة</p><div className="mt-2 grid grid-cols-2 gap-1 text-xs xl:grid-cols-1">{activeSteps.map(([target, label], index) => {const invalid=completionIssues.some(issue=>issue.section===target);return <button type="button" key={target} onClick={() => jumpTo(target, selectSection)} className={`rounded-lg px-2 py-1.5 text-right font-semibold ${invalid?'bg-danger/[0.07] text-danger':activeSection === target ? 'bg-gold-400/15 text-gold-700' : 'text-ink-600 hover:bg-black/[0.04] hover:text-ink-950'}`}>{invalid?'● ':''}{index + 1}. {label}</button>})}</div></nav></Card></aside>
    </div>
    {(save.isError || finishError) && <p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">{finishError || (save.error instanceof Error ? save.error.message : 'تعذر حفظ المسودة. راجع البيانات وحاول مرة أخرى.')}</p>}
    <div className="sticky bottom-3 z-10 mt-5 flex flex-col gap-3 rounded-2xl border border-black/[0.08] bg-cream-50/95 p-3 shadow-soft backdrop-blur sm:flex-row sm:items-center sm:justify-between"><p className={`text-xs font-bold ${save.isError?'text-danger':isDirty ? 'text-amber-700' : 'text-success'}`}>{save.isPending ? 'جاري الحفظ الآمن…' : save.isError?'فشل الحفظ — بياناتك ما زالت في الشاشة، جرّب الحفظ الآن':isDirty ? autoSaveReady?'سيتم حفظ التعديلات تلقائيًا':'أكمل السطر الحالي ليبدأ الحفظ التلقائي' : lastSavedAt ? `تم الحفظ الساعة ${lastSavedAt.toLocaleTimeString('ar-EG',{hour:'2-digit',minute:'2-digit'})}` : 'كل التعديلات محفوظة'}</p><div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={!canWriteClinicalDraft || save.isPending || finishing || !isDirty || !canAutoSaveVisitDraft({serviceLines:lines,treatmentPlanItems:planItems})} onClick={() => requestSave()}>حفظ الآن</Button><Button variant="secondary" disabled={!canWriteClinicalDraft || save.isPending || finishing || isDirty} onClick={() => void sendToCashier()}>تحصيل الدفعة قبل العلاج</Button><Button variant="secondary" disabled={!canWriteClinicalDraft || save.isPending || finishing || isDirty} onClick={() => void interrupt()}>إيقاف الجلسة</Button><Button variant="gold" disabled={!canWriteClinicalDraft || save.isPending || finishing || isDirty} onClick={() => void finish()}>{finishing ? 'جاري إنهاء الجلسة…' : visit.data.purpose==='ORTHODONTIC_FOLLOW_UP'?'اعتماد المتابعة وإنهاء الجلسة':'إنهاء الجلسة'}</Button></div></div>
    {showLastVisit&&previousVisits[0]&&<LastVisitDrawer visit={previousVisits[0]} close={()=>setShowLastVisit(false)}/>}
    {executionDialog}
  </div>
}

function LastVisitDrawer({visit,close}:{visit:Visit;close:()=>void}){return <Dialog title="آخر زيارة مكتملة" description={`قراءة فقط · ${new Date(visit.startedAt).toLocaleString('ar-EG',{timeZone:'Africa/Cairo'})} · ${visit.doctorName}`} onClose={close} size="md" placement="end"><div className="space-y-5"><SummaryText label="شكوى المريض / سبب الزيارة" value={visit.reason}/><SummaryText label="التشخيص" value={visit.diagnosis}/><div><p className="mb-3 text-xs font-bold text-ink-500">الخدمات والأسنان والأسطح</p><ServiceSummary lines={visit.serviceLines}/></div><SummaryText label="توصية المتابعة" value={visit.needsFollowUp?`${visit.followUpReason||'متابعة'} · ${visit.recommendedDate||'بدون تاريخ'}`:'لا توجد متابعة موصى بها'}/><div><p className="mb-3 text-xs font-bold text-ink-500">خطة العلاج النشطة</p><PlanSummary plan={visit.treatmentPlan}/></div></div></Dialog>}

function CompletedVisitSummary({ visit, appointment, patientName, duration,returnTo,returnState }: { visit: Visit; appointment?: Appointment; patientName: string; duration: number | null;returnTo:string;returnState?:{restoreScrollY:number} }) {
  return <div className="page-container"><Link to={returnTo} state={returnState} className="flex items-center gap-2 text-sm font-bold text-ink-500"><ArrowRight className="size-4" />العودة لمرضاي اليوم</Link><VisitHeader visit={visit} appointment={appointment} patientName={patientName} duration={duration} />
    {visit.completionType==='INTERRUPTED'&&<div className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"><b>تم إيقاف الجلسة قبل الإكمال</b><p className="mt-1">{visit.interruptionReason}</p></div>}
    <div className="mt-5 grid gap-5 lg:grid-cols-2">
      <SummaryCard title="ملخص الزيارة"><SummaryList items={[["الغرض", purposeName(appointment?.purpose ?? visit.purpose)], ["الطبيب", visit.doctorName], ["التاريخ والوقت", new Date(visit.startedAt).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' })], ["المدة", duration === null ? '—' : `${duration} دقيقة`]]} /></SummaryCard>
      <SummaryCard title="الملخص الإكلينيكي"><SummaryText label="الشكوى" value={visit.reason} /><SummaryText label="التشخيص / التقييم" value={visit.diagnosis} /></SummaryCard>
      {visit.orthodonticNote&&<SummaryCard title="متابعة التقويم المعتمدة"><SummaryText label="ملاحظة المتابعة" value={visit.orthodonticNote.mainNote}/><SummaryText label="الفك العلوي" value={visit.orthodonticNote.upperArchNote}/><SummaryText label="الفك السفلي" value={visit.orthodonticNote.lowerArchNote}/><SummaryText label="تعليمات المريض" value={visit.orthodonticNote.patientInstructions}/><SummaryText label="الخطوة القادمة" value={visit.orthodonticNote.nextStepNote}/></SummaryCard>}
      <SummaryCard title="العمل على الأسنان والخدمات"><ServiceSummary lines={visit.serviceLines} /></SummaryCard>
      <SummaryCard title="خطة العلاج"><PlanSummary plan={visit.treatmentPlan} /></SummaryCard>
      <SummaryCard title="حالة السجل"><p className="text-sm text-ink-500">تم حفظ الخدمات السريرية وإرسالها للاستقبال للمراجعة الإدارية والمالية المنفصلة.</p></SummaryCard>
      <SummaryCard title="المتابعة"><SummaryText label="الحالة" value={visit.needsFollowUp ? 'متابعة مطلوبة' : 'لا توجد متابعة مطلوبة'} />{visit.needsFollowUp && <><SummaryText label="السبب" value={visit.followUpReason} /><SummaryText label="التاريخ المستهدف" value={visit.recommendedDate} /><SummaryText label="الطبيب المفضل" value={visit.preferredDoctorId ? 'الطبيب المحدد في الخطة' : null} /></>}</SummaryCard>
      <SummaryCard title="رسالة الاستقبال"><p className="whitespace-pre-wrap text-sm">{visit.administrativeHandoffNote || 'لا توجد رسالة إضافية.'}</p></SummaryCard>
    </div>
  </div>
}

function VisitHeader({ visit, appointment, patientName, duration }: { visit: Visit; appointment?: Appointment; patientName: string; duration: number | null }) { const complete = visit.status === 'COMPLETED'; const completedLabel=visit.completionType==='INTERRUPTED'?'موقوفة قبل الإكمال':'مكتملة'; return <header className="mt-5 rounded-2xl bg-ink-950 p-5 text-white"><div className="flex items-center justify-between"><p className="text-xs font-bold tracking-[0.12em] text-gold-400">الزيارة الحالية</p><span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold">{complete ? completedLabel : `الجلسة جارية · ${elapsedLabel(duration)}`}</span></div><dl className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-6"><Band label="المريض" value={patientName} /><Band label="الطبيب" value={visit.doctorName} /><Band label="نوع الموعد" value={purposeName(appointment?.purpose ?? visit.purpose)} /><Band label="الفرع" value={appointment?.branchName ?? '—'} /><Band label="بدأت في" value={new Date(visit.startedAt).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' })} /><Band label="الحالة" value={complete ? `${completedLabel} · ${duration ?? 0} دقيقة` : `مع الطبيب منذ ${elapsedLabel(duration)}`} /></dl></header> }
function VisitSection({ id, title, active, select, children }: { id: string; title: string; active: string; select: (id: string) => void; children: ReactNode }) { return <Card id={id} tabIndex={-1} className={`scroll-mt-28 p-5 transition ${active === id ? 'ring-2 ring-gold-400/60' : ''}`} onFocusCapture={() => select(id)} onClickCapture={() => select(id)}><h2 className="mb-4 font-bold">{title}</h2>{children}</Card> }
function Text({ label, value, set, area = false }: { label: string; value: string; set: (value: string) => void; area?: boolean }) { return <label className="block text-xs font-bold text-ink-600">{label}{area ? <textarea value={value} onChange={(event) => set(event.target.value)} className="field mt-1.5 min-h-24 py-3" /> : <input value={value} onChange={(event) => set(event.target.value)} className="field mt-1.5" />}</label> }

function OutcomeEditor({ outcome, setOutcome }: { outcome: string; setOutcome: (value: 'PERFORMED_SERVICES' | 'CONSULTATION_NO_PROCEDURE') => void }) { return <div><p className="text-xs text-ink-500">سجّل ما حدث إكلينيكيًا فقط؛ قرار الدفع منفصل.</p><div className="mt-3 grid gap-2 sm:grid-cols-2"><button type="button" onClick={() => setOutcome('PERFORMED_SERVICES')} className={`rounded-xl border p-3 text-right text-sm font-bold ${outcome === 'PERFORMED_SERVICES' ? 'border-gold-400 bg-gold-400/10' : 'border-black/10'}`}>تم تنفيذ خدمة اليوم</button><button type="button" onClick={() => setOutcome('CONSULTATION_NO_PROCEDURE')} className={`rounded-xl border p-3 text-right text-sm font-bold ${outcome === 'CONSULTATION_NO_PROCEDURE' ? 'border-gold-400 bg-gold-400/10' : 'border-black/10'}`}>انتهاء التقييم — لا يوجد علاج إضافي بدأ الآن</button></div></div> }
const SERVICE_CATEGORY_LABELS:Record<string,string>={GENERAL:'عام',RESTORATIVE:'حشو وترميم',ENDODONTIC:'علاج جذور',SURGERY:'جراحة وخلع',PREVENTIVE:'وقاية وتنظيف',PROSTHODONTIC:'تركيبات',ORTHODONTIC:'تقويم',IMPLANTOLOGY:'زراعة',COSMETIC:'تجميل'}

function serviceIdentity(service:CatalogService){const unit=service.pricingUnit==='PER_TOOTH'?'لكل سن معالَجة · ':service.pricingUnit==='PER_UNIT'?'لكل وحدة · ':service.pricingUnit==='PER_CASE'?'لاتفاق الحالة · ':'';return unit+(service.businessCode?`${SERVICE_CATEGORY_LABELS[service.category]??service.category} · دليل الأسعار المعتمد`:`${SERVICE_CATEGORY_LABELS[service.category]??service.category} · خدمة قديمة غير مصنفة`)}

function ServiceLinesEditor({ lines, services, setLines }: { lines: VisitLine[]; services: CatalogService[]; setLines: (lines: VisitLine[]) => void }) {
  return <div className="mt-5"><div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-ink-500">سجّل كل خدمة كسطر مستقل. يمكن تكرار نفس الإجراء لأسنان مختلفة عند الحاجة.</p><Button size="sm" variant="gold" icon={<Plus className="size-4" />} onClick={() => setLines(appendIndependentClinicalService(lines,crypto.randomUUID()))}>إضافة خدمة أخرى</Button></div><div className="mt-4 space-y-3">{lines.map((line,index)=><ServiceLineEditor key={line.clientLineId??line.id??index} line={line} index={index} lines={lines} services={services} setLines={setLines}/>)}</div></div>
}

function ServiceLineEditor({line,index,lines,services,setLines}:{line:VisitLine;index:number;lines:VisitLine[];services:CatalogService[];setLines:(lines:VisitLine[])=>void}){
  const selected=services.find(item=>item.id===line.serviceId)
  const[search,setSearch]=useState(selected?.name??'')
  useEffect(()=>{setSearch(selected?.name??'')},[selected?.id,selected?.name])
  const[category,setCategory]=useState('ALL')
  const[activeIndex,setActiveIndex]=useState(-1)
  const[listOpen,setListOpen]=useState(false)
  const listId=useId()
  const eligible=filterClinicalServices(services.map(service=>({...service,categoryLabel:SERVICE_CATEGORY_LABELS[service.category]??service.category})),search,category).slice(0,12)
  const choose=(service:CatalogService)=>{setSearch(service.name);setListOpen(false);setActiveIndex(-1);setLines(lines.map((item,itemIndex)=>itemIndex===index?{...item,serviceId:service.id,serviceName:service.name,quantity:service.restoration?.mode==='BRIDGE'?Math.max(2,item.quantity):1,toothNumbers:isToothSpecificService(service.category)?item.toothNumbers:[],surfaces:isToothSpecificService(service.category)?item.surfaces:[]}:item))}
  const toothSpecific=isToothSpecificService(selected?.category)
  const variableQuantity=supportsVariableServiceQuantity(selected?.pricingUnit)
  useEffect(()=>{
    if(!selected||variableQuantity||line.quantity===1)return
    setLines(lines.map((item,itemIndex)=>itemIndex===index?{...item,quantity:1}:item))
  },[index,line.quantity,lines,selected,setLines,variableQuantity])
  const showList=listOpen&&(!selected||search!==selected.name)
  return <div className="min-w-0 rounded-xl border border-black/[0.07] p-3"><div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_170px_130px_auto]"><div className="min-w-0"><div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_150px]"><input role="combobox" aria-label="البحث عن خدمة" aria-autocomplete="list" aria-expanded={showList} aria-controls={listId} aria-activedescendant={activeIndex>=0?`${listId}-${activeIndex}`:undefined} className="field min-w-0" value={search} placeholder="اكتب اسم الخدمة أو الكود" onFocus={()=>setListOpen(true)} onChange={event=>{setSearch(event.target.value);setListOpen(true);setActiveIndex(-1)}} onKeyDown={event=>{if(['ArrowDown','ArrowUp','Escape'].includes(event.key)){event.preventDefault();const next=nextServiceIndex(activeIndex,event.key,eligible.length);setActiveIndex(next);if(event.key==='Escape')setListOpen(false)}else if(event.key==='Enter'&&activeIndex>=0&&eligible[activeIndex]){event.preventDefault();choose(eligible[activeIndex])}}}/><select aria-label="تصنيف الخدمات" className="field min-w-0" value={category} onChange={event=>{setCategory(event.target.value);setListOpen(true);setActiveIndex(-1)}}><option value="ALL">كل التصنيفات</option>{[...new Set(services.map(service=>service.category))].map(value=><option key={value} value={value}>{SERVICE_CATEGORY_LABELS[value]??value}</option>)}</select></div>{showList&&<div id={listId} role="listbox" aria-label="الخدمات المطابقة" className="mt-2 max-h-[min(18rem,40vh)] overflow-y-auto rounded-xl border border-black/[0.09] bg-white p-1 shadow-soft">{eligible.map((service,serviceIndex)=><button type="button" role="option" aria-selected={serviceIndex===activeIndex} id={`${listId}-${serviceIndex}`} key={service.id} data-service-id={service.id} className={`block min-h-12 w-full min-w-0 rounded-lg p-2 text-right ${serviceIndex===activeIndex?'bg-gold-400/15':'hover:bg-gold-400/[0.08]'}`} onMouseEnter={()=>setActiveIndex(serviceIndex)} onClick={()=>choose(eligible[serviceIndex])}><span className="block break-words text-sm font-bold leading-6">{service.name}</span><span className="block break-words text-[11px] leading-5 text-ink-500">{serviceIdentity(service)}</span></button>)}{!eligible.length&&<p className="p-3 text-xs text-ink-500">لا توجد خدمة مطابقة. غيّر البحث أو التصنيف.</p>}</div>}{selected&&search===selected.name&&<button type="button" onClick={()=>setListOpen(true)} data-selected-service-id={selected.id} className="mt-2 block w-full rounded-lg bg-black/[0.035] p-2 text-right text-xs"><b className="break-words">{selected.name}</b><span className="block break-words leading-5 text-ink-500">{serviceIdentity(selected)}</span></button>}</div><label className="text-xs font-bold text-ink-600">الحالة السريرية<select className="field mt-1.5" value={line.clinicalStatus} disabled={Boolean(line.treatmentPlanItemId)} onChange={event=>setLines(lines.map((item,itemIndex)=>itemIndex===index?{...item,clinicalStatus:event.target.value as VisitLine['clinicalStatus']}:item))}><option value="PLANNED">مخطط</option><option value="IN_PROGRESS">قيد التنفيذ</option><option value="COMPLETED">مكتمل اليوم</option></select></label><label className="text-xs font-bold text-ink-600">الكمية{selected?.pricingUnit==='PER_TOOTH'?' — لكل سن':''}<input aria-label="كمية الخدمة" className="field mt-1.5" type="number" min="1" max="100" disabled={!variableQuantity} value={variableQuantity?line.quantity:1} onChange={event=>setLines(lines.map((item,itemIndex)=>itemIndex===index?{...item,quantity:Number(event.target.value)}:item))}/></label><Button size="icon" variant="ghost" title="إزالة الخدمة" icon={<Trash2 className="size-4"/>} onClick={()=>setLines(lines.filter((_,itemIndex)=>itemIndex!==index))}/></div>{toothSpecific&&<><input className="field mt-2" placeholder="أرقام الأسنان * مثال: 16, 17" value={(line.toothNumbers??[]).join(', ')} onChange={event=>setLines(lines.map((item,itemIndex)=>itemIndex===index?{...item,toothNumbers:event.target.value.split(',').map(value=>Number(value.trim())).filter(value=>Number.isInteger(value)&&value>=1&&value<=32)}:item))}/>{(line.toothNumbers?.length??0)>0&&<SurfacePicker values={line.surfaces??[]} onChange={surfaces=>setLines(lines.map((item,itemIndex)=>itemIndex===index?{...item,surfaces}:item))}/>}</>}<input className="field mt-2" placeholder="ملاحظة الإجراء (اختياري)" value={line.note??''} onChange={event=>setLines(lines.map((item,itemIndex)=>itemIndex===index?{...item,note:event.target.value}:item))}/></div>
}
function ClinicalServicesSummary({ lines }: { lines: VisitLine[] }) { const counts=lines.reduce<Record<VisitLine['clinicalStatus'],number>>((result,line)=>({...result,[line.clinicalStatus]:result[line.clinicalStatus]+1}),{PLANNED:0,IN_PROGRESS:0,COMPLETED:0}); return <div className="mb-4 rounded-xl bg-black/[0.035] p-4"><p className="text-sm font-bold">ملخص الخدمات السريرية</p><div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs"><span className="rounded-lg bg-white p-2">مخطط: <b>{counts.PLANNED}</b></span><span className="rounded-lg bg-white p-2">قيد التنفيذ: <b>{counts.IN_PROGRESS}</b></span><span className="rounded-lg bg-white p-2">مكتمل: <b>{counts.COMPLETED}</b></span></div><p className="mt-3 text-xs text-ink-500">إتمام الخدمة يجعلها متاحة للاستقبال للمراجعة المالية المنفصلة، ولا ينشئ تحصيلًا من شاشة الطبيب.</p></div> }

function TreatmentPlanEditor({ items, notes, services, setItems, setNotes, onPerform }: { items: TreatmentPlanItem[]; notes: string; services: CatalogService[]; setItems: (items: TreatmentPlanItem[]) => void; setNotes: (value: string) => void; onPerform: (item: TreatmentPlanItem) => void }) {
  const update = (index: number, fields: Partial<TreatmentPlanItem>) => setItems(items.map((item, itemIndex) => itemIndex === index ? { ...item, ...fields } : item))
  return <div><div className="flex items-center justify-between gap-3"><p className="text-xs text-ink-500">الخطة مستمرة بين الزيارات. سجّل الإجراء والسن والأولوية فقط؛ القبول المالي مسؤولية الاستقبال.</p><Button size="sm" variant="secondary" onClick={() => setItems([...items, { serviceId: '', description: '' }])}>إضافة بند</Button></div><textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="ملاحظات الخطة (اختياري)" className="field mt-3 min-h-20 py-3" /><div className="mt-3 space-y-3">{items.map((item, index) => {const selected=services.find(service=>service.id===item.serviceId);const showSurfaces=isToothSpecificService(selected?.category)&&Boolean(item.toothNumber);return <div key={item.id ?? index} className="rounded-xl border border-black/[0.07] p-4"><div className="grid gap-2 sm:grid-cols-[1fr_1.5fr_auto]"><div><select aria-label="خدمة بند خطة العلاج" className="field" value={item.serviceId} onChange={(event) => {const service=services.find(value=>value.id===event.target.value);update(index, { serviceId: event.target.value, ...(!isToothSpecificService(service?.category)?{toothNumber:null,surfaces:[]}:{}) })}}><option value="">بدون خدمة محددة</option>{services.map((service) => <option key={service.id} value={service.id}>{service.name} — {serviceIdentity(service)}</option>)}</select>{selected&&<p className="mt-1.5 text-[11px] text-ink-500">الخدمة المختارة: {selected.name} · {serviceIdentity(selected)}</p>}</div><input className="field" value={item.description} onChange={(event) => update(index, { description: event.target.value })} placeholder="وصف الإجراء المقترح" />{!item.id&&<Button size="icon" variant="ghost" title="إزالة البند غير المحفوظ" icon={<Trash2 className="size-4" />} onClick={() => setItems(items.filter((_, itemIndex) => itemIndex !== index))} />}</div><div className="mt-3 grid gap-3 sm:grid-cols-2">{isToothSpecificService(selected?.category)&&<SmallField label="رقم السن"><input type="number" min="1" max="32" className="field mt-1" value={item.toothNumber ?? ''} onChange={(event) => update(index, { toothNumber: event.target.value ? Number(event.target.value) : null, ...(!event.target.value?{surfaces:[]}:{}) })} /></SmallField>}<SmallField label="الأولوية"><select className="field mt-1" value={item.priority ?? 'NORMAL'} onChange={(event) => update(index, { priority: event.target.value as TreatmentPlanItem['priority'] })}><option value="LOW">منخفضة</option><option value="NORMAL">عادية</option><option value="HIGH">عالية</option><option value="URGENT">عاجلة</option></select></SmallField></div>{showSurfaces&&<SurfacePicker values={item.surfaces??[]} onChange={(surfaces)=>update(index,{surfaces})}/>}<div className="mt-3 rounded-lg bg-black/[0.03] p-3 text-xs"><b>التنفيذ: {executionLabel(item.executionStatus)}</b><p className="mt-1 text-ink-500">{item.executions?.length?`${item.executions.length} جلسة منفذة مسجلة`:'لا توجد جلسات منفذة'}</p><p className="mt-1 text-ink-500">حالة قبول المريض: {item.approvalStatus==='APPROVED'?'مسجلة لدى الاستقبال':item.approvalStatus==='DECLINED'?'غير مقبول':'في انتظار الاستقبال'}</p></div>{item.id&&item.serviceId&&item.approvalStatus==='APPROVED'&&!['COMPLETED','SKIPPED'].includes(item.executionStatus ?? 'PLANNED') && <div className="mt-3 flex justify-end"><Button size="sm" variant="gold" onClick={() => onPerform(item)}>تسجيل تنفيذ اليوم</Button></div>}</div>})}</div></div>
}

function ExecutionDecisionDialog({item,service,onClose,onChoose}:{item:TreatmentPlanItem;service?:CatalogService;onClose:()=>void;onChoose:(outcome:'PARTIAL'|'COMPLETE')=>void}){
  return <Dialog title="تسجيل تنفيذ علاج اليوم" description={`${item.description} · ${service?.name??'الخدمة المخططة'}${item.toothNumber?` · السن ${item.toothNumber}`:''}${item.surfaces?.length?` · ${item.surfaces.map(dentalSurfaceLabel).join('، ')}`:''}`} onClose={onClose} size="md"><div className="grid gap-3 sm:grid-cols-2"><button type="button" className="rounded-xl border border-gold-400/30 p-4 text-right hover:bg-gold-400/[0.07]" onClick={()=>onChoose('PARTIAL')}><b>تنفيذ جزئي</b><p className="mt-1 text-xs text-ink-500">يسجل ما تم اليوم ويُبقي البند قيد التنفيذ.</p></button><button type="button" className="rounded-xl border border-success/30 p-4 text-right hover:bg-success/[0.07]" onClick={()=>onChoose('COMPLETE')}><b>إتمام البند</b><p className="mt-1 text-xs text-ink-500">يسجل الجلسة ويغلق هذا البند بعد إنهاء الزيارة.</p></button></div><p className="mt-4 text-xs text-ink-500">الاختيار إكلينيكي فقط. الاستحقاق المالي يتبع شروط السداد المعتمدة ولا يُنشأ من كل جلسة.</p></Dialog>
}

function SummaryCard({ title, children }: { title: string; children: ReactNode }) { return <Card className="p-5"><h2 className="mb-4 text-lg font-bold">{title}</h2>{children}</Card> }
function SummaryList({ items }: { items: Array<[string, string]> }) { return <dl className="space-y-3">{items.map(([label, value]) => <div key={label} className="flex justify-between gap-4 border-b border-black/[0.06] pb-2"><dt className="text-sm text-ink-500">{label}</dt><dd className="text-sm font-bold">{value}</dd></div>)}</dl> }
function SummaryText({ label, value }: { label: string; value?: string | null }) { return <div className="mb-4 last:mb-0"><p className="text-xs font-bold text-ink-500">{label}</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold">{value || '—'}</p></div> }
function ServiceSummary({ lines }: { lines: VisitLine[] }) { return lines.length ? <div className="space-y-3">{lines.map((line) => <div key={line.clientLineId ?? line.id ?? `${line.serviceId}-${line.toothNumbers?.join('-')}`} className="rounded-xl bg-black/[0.025] p-3"><div className="flex flex-wrap justify-between gap-3"><b>{line.serviceName ?? 'خدمة سريرية'}</b><span className="rounded-full bg-white px-2.5 py-1 text-xs font-bold">{clinicalStatusLabel(line.clinicalStatus)} · الكمية {line.quantity}</span></div>{(line.toothNumbers?.length ?? 0) > 0 && <p className="mt-2 text-xs text-ink-500">الأسنان: {line.toothNumbers!.join('، ')}</p>}{(line.surfaces?.length ?? 0) > 0 && <p className="mt-1 text-xs text-ink-500">الأسطح: {line.surfaces!.map(dentalSurfaceLabel).join('، ')}</p>}</div>)}</div> : <p className="text-sm text-ink-500">لا توجد خدمات سريرية مسجلة في هذه الزيارة.</p> }
function clinicalStatusLabel(status:VisitLine['clinicalStatus']){return status==='PLANNED'?'مخطط':status==='IN_PROGRESS'?'قيد التنفيذ':'مكتمل'}
function PlanSummary({ plan }: { plan: Visit['treatmentPlan'] }) { if (!plan?.items.length) return <p className="text-sm text-ink-500">لا توجد خطة علاج مرتبطة بالزيارة.</p>; return <div className="space-y-3">{plan.items.map((item) => <div key={item.id ?? item.description} className="rounded-xl bg-black/[0.025] p-3"><b>{item.description}</b><p className="mt-1 text-xs text-ink-500">{item.toothNumber ? `السن ${item.toothNumber}` : 'بدون سن محدد'}{item.surfaces?.length ? ` · ${item.surfaces.map(dentalSurfaceLabel).join('، ')}` : ''}</p><p className="mt-2 text-xs">الحالة: {executionLabel(item.executionStatus)} · موافقة المريض: {approvalLabel(item.approvalStatus)}</p></div>)}</div> }
function SurfacePicker({values,onChange}:{values:string[];onChange:(values:string[])=>void}) { return <fieldset className="mt-3"><legend className="text-xs font-bold">أسطح السن (اختياري)</legend><div className="mt-2 flex flex-wrap gap-2">{Object.entries(DENTAL_SURFACE_LABELS).map(([surface,label])=><label key={surface} className="flex items-center gap-1 rounded-lg border border-black/[0.07] px-2 py-1.5 text-xs"><input type="checkbox" checked={values.includes(surface)} onChange={event=>onChange(event.target.checked?[...values,surface]:values.filter(value=>value!==surface))}/>{label}</label>)}</div></fieldset> }
function SmallField({ label, children }: { label: string; children: ReactNode }) { return <label className="text-xs font-bold">{label}{children}</label> }
function Context({ label, value }: { label: string; value: string }) { return <div><p className="text-xs font-bold text-ink-500">{label}</p><p className="mt-1 font-semibold">{value}</p></div> }
function Band({ label, value }: { label: string; value: string }) { return <div><dt className="text-[10px] font-bold tracking-wider text-white/45">{label}</dt><dd className="mt-1 text-sm font-semibold text-white">{value}</dd></div> }
function jumpTo(id: string, select: (id: string) => void) { const element = document.getElementById(id); if (!element) return; select(id); element.scrollIntoView({ behavior: 'smooth', block: 'start' }); element.focus({ preventScroll: true }) }
function focusRequirement(id:string,select:(id:string)=>void){jumpTo(id,select);window.setTimeout(()=>{const target=document.getElementById(id)?.querySelector<HTMLElement>('input, textarea, select, button');target?.focus({preventScroll:true})},350)}
function executionLabel(value?: TreatmentPlanItem['executionStatus']) { return ({ PLANNED: 'مخطط', IN_PROGRESS: 'قيد التنفيذ', COMPLETED: 'مكتمل', SKIPPED: 'مؤجل / مستبعد' } as Record<string, string>)[value ?? 'PLANNED'] }
function approvalLabel(value?: TreatmentPlanItem['approvalStatus']) { return ({ PENDING: 'في انتظار القرار', APPROVED: 'موافق', DECLINED: 'مرفوض' } as Record<string, string>)[value ?? 'PENDING'] }
function priorityLabel(value?: TreatmentPlanItem['priority']) { return ({ LOW: 'منخفضة', NORMAL: 'عادية', HIGH: 'عالية', URGENT: 'عاجلة' } as Record<string, string>)[value ?? 'NORMAL'] }
function purposeName(value: string) { return ({ DENTAL_EXAM:'كشف أسنان',ORTHODONTIC_EXAM:'كشف تقويم (حجز تاريخي)',GENERAL_FOLLOW_UP:'متابعة عامة',ORTHODONTIC_FOLLOW_UP:'متابعة تقويم',PROSTHODONTIC_FOLLOW_UP:'متابعة تركيبات',IMPLANT_FOLLOW_UP:'متابعة زراعة',FIRST_VISIT:'كشف أول مرة (قديم)',CONSULTATION:'استشارة (قديم)',FOLLOW_UP:'متابعة (قديم)',TREATMENT_SESSION:'جلسة علاج (قديم)',EMERGENCY:'طوارئ (قديم)',OTHER:'أخرى (قديم)' } as Record<string, string>)[value] ?? value }
