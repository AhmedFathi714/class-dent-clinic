import { AppError } from '../../../shared/errors/appError'
import type { AuthContext } from '../../auth/auth.types'
import { localDateAt } from '../../schedules/domain/clinic-time'
import { calendarDate } from '../../../shared/time/calendar-date'
import { KnexOperationsRepository } from '../infrastructure/knex-operations.repository'

type WorkItem = {
  id: string; sourceType: string; sourceId: string; sourceVersion: string; branchId: string
  patientId: string | null; patientName: string | null; fileNumber: string | null
  title: string; reason: string; assignee: string | null; targetAt: string
  latestAction: string | null; nextAction: string; status: string; severity: 'ACTION_NOW'|'TODAY'|'INFORMATIONAL'
  bucket: 'NOW'|'TODAY'|'UPCOMING'|'DEFERRED'|'NEEDS_INTERVENTION'|'COMPLETED'; deepLink: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const financeRequestLabels: Record<string, string> = {
  CLOSED_DAY_EXPENSE: 'مصروف بعد إغلاق اليومية',
  PAYMENT_REFUND: 'استرداد دفعة',
  CREDIT_REFUND: 'استرداد رصيد دائن',
  DISCOUNT: 'خصم',
  WRITE_OFF: 'تسوية مديونية',
  CHARGE_CORRECTION: 'تصحيح استحقاق',
  PAYMENT_REVERSAL: 'عكس دفعة',
}

const sourceStatusLabels: Record<string, string> = {
  OPEN: 'مفتوح',
  OFFERED: 'تم عرض موعد',
  BOOKED: 'تم الحجز',
  PENDING: 'في انتظار المراجعة',
  READY_TO_EXECUTE: 'معتمد وجاهز للتنفيذ',
  EXECUTED: 'تم التنفيذ',
  REJECTED: 'مرفوض',
  CANCELLED: 'ملغي',
  BLOCKED_CONFIGURATION: 'متوقف لحين تهيئة مزود الرسائل',
  FAILED: 'فشل الإرسال',
  SENT: 'تم الإرسال',
  DELIVERED: 'تم التسليم',
  DRAFT: 'مسودة',
  REQUESTED: 'تم تجهيز الطلب',
  RECEIVED: 'تم الاستلام',
  AWAITING_CLINICAL_REVIEW: 'بانتظار مراجعة الطبيب',
  ACCEPTED_READY: 'مقبول وجاهز',
  RETURNED_REMAKE: 'أُعيد للتصنيع',
  COMPLETED: 'مكتمل',
}

const labelFor = (labels: Record<string, string>, value: unknown) => labels[String(value)] ?? 'حالة تحتاج مراجعة'

export class OperationsService {
  constructor(private readonly repository: KnexOperationsRepository, private readonly now = () => new Date()) {}

  async list(context: AuthContext) {
    this.require(context, 'operations.work.view')
    const branches = context.branches.map((branch) => branch.id)
    const [employee, clinic] = await Promise.all([
      this.repository.employeeForUser(context.clinic.id, context.user.id),
      this.repository.clinicTimezone(context.clinic.id),
    ])
    const owner = context.roles.includes('OWNER')
    const [followUps, handoffs, finance, doctorWaiting, lowStock, failures, waitlist, treatmentReviews, snoozes] = await Promise.all([
      context.permissions.includes('followups.view') || context.permissions.includes('followups.manage') ? this.repository.followUps(context.clinic.id, branches, employee?.id ?? null, owner || context.permissions.includes('followups.assign')) : [],
      context.permissions.includes('checkout.complete') ? this.repository.receptionHandoffs(context.clinic.id, branches) : [],
      context.permissions.includes('finance_requests.review') || context.permissions.includes('finance_requests.execute') ? this.repository.financeRequests(context.clinic.id, branches) : [],
      context.roles.includes('DOCTOR') ? this.repository.doctorWaiting(context.clinic.id, branches, context.user.id) : [],
      context.permissions.includes('inventory.view') ? this.repository.lowStock(context.clinic.id, branches) : [],
      context.permissions.includes('communications.view') ? this.repository.messageFailures(context.clinic.id, branches) : [],
      context.permissions.includes('waitlist.view') ? this.repository.waitlistWork(context.clinic.id, branches) : [],
      context.permissions.includes('visits.view') && (owner || context.roles.includes('DOCTOR')) ? this.repository.treatmentReviews(context.clinic.id, branches, context.user.id, owner) : [],
      this.repository.snoozes(context.clinic.id, context.user.id),
    ])
    const today = localDateAt(this.now(), clinic?.timezone || 'Africa/Cairo')
    const items: WorkItem[] = []
    for (const row of followUps as any[]) {
      const completed = ['COMPLETED', 'CANCELLED'].includes(row.status)
      const bucket = completed ? 'COMPLETED' : row.assigned_employee_id == null ? 'NEEDS_INTERVENTION' : row.due_date < today ? 'NOW' : row.due_date === today ? 'TODAY' : 'UPCOMING'
      items.push({ id:`FOLLOW_UP:${row.id}`,sourceType:'FOLLOW_UP',sourceId:row.id,sourceVersion:`${row.status}:${new Date(row.updated_at).toISOString()}`,branchId:row.branch_id,patientId:row.patient_id,patientName:row.patient_name,fileNumber:row.file_number,title:'متابعة مريض',reason:row.reason,assignee:row.assignee_name??null,targetAt:String(row.due_date),latestAction:row.latest_result?`${row.latest_result} · ${new Date(row.latest_action_at).toISOString()}`:null,nextAction:completed?'لا يوجد إجراء':row.assigned_employee_id?'تسجيل نتيجة التواصل أو الحجز':'تعيين مسؤول مؤهل',status:row.status,severity:bucket==='NOW'||bucket==='NEEDS_INTERVENTION'?'ACTION_NOW':bucket==='TODAY'?'TODAY':'INFORMATIONAL',bucket,deepLink:`/call-center/followups?task=${row.id}` })
    }
    for (const row of handoffs as any[]) {
      const completed = Boolean(row.acknowledged_at)
      items.push({id:`RECEPTION_HANDOFF:${row.id}`,sourceType:'RECEPTION_HANDOFF',sourceId:row.id,sourceVersion:`${row.acknowledged_at??'OPEN'}:${new Date(row.created_at).toISOString()}`,branchId:row.branch_id,patientId:row.patient_id,patientName:row.patient_name,fileNumber:row.file_number,title:'تسليم من الطبيب للاستقبال',reason:row.visit_summary??'الزيارة جاهزة للاستقبال',assignee:'الاستقبال',targetAt:new Date(row.created_at).toISOString(),latestAction:completed?`تم الاستلام ${new Date(row.acknowledged_at).toISOString()}`:`أرسلها ${row.doctor_name}`,nextAction:completed?'لا يوجد إجراء':'فتح حساب المريض وإتمام الخروج',status:completed?'COMPLETED':'OPEN',severity:completed?'INFORMATIONAL':'ACTION_NOW',bucket:completed?'COMPLETED':'NOW',deepLink:`/patients/${row.patient_id}?tab=account`})
    }
    for (const row of finance as any[]) {
      const completed=['EXECUTED','REJECTED'].includes(row.status)
      items.push({id:`FINANCE_REQUEST:${row.id}`,sourceType:'FINANCE_REQUEST',sourceId:row.id,sourceVersion:`${row.status}:${row.request_version}`,branchId:row.branch_id,patientId:row.patient_id??null,patientName:row.patient_name??null,fileNumber:row.file_number??null,title:'طلب اعتماد مالي',reason:`${labelFor(financeRequestLabels,row.request_type)} · ${row.amount} جنيه`,assignee:row.status==='PENDING'?'المالك':'منفذ مالي مصرح',targetAt:new Date(row.created_at).toISOString(),latestAction:`طلب بواسطة ${row.requester_name}`,nextAction:completed?'لا يوجد إجراء':row.status==='PENDING'?'مراجعة الطلب':'تنفيذ الطلب المعتمد',status:row.status,severity:completed?'INFORMATIONAL':'ACTION_NOW',bucket:completed?'COMPLETED':'NEEDS_INTERVENTION',deepLink:row.patient_id?`/patients/${row.patient_id}?tab=account`:'/reception/accounts'})
    }
    for (const row of doctorWaiting as any[]) items.push({id:`DOCTOR_WAITING:${row.id}`,sourceType:'DOCTOR_WAITING',sourceId:row.id,sourceVersion:String(row.version),branchId:row.branch_id,patientId:row.patient_id,patientName:row.patient_name,fileNumber:row.file_number,title:'مريض جاهز للطبيب',reason:'المريض في حالة انتظار للطبيب المعيّن',assignee:context.user.name,targetAt:new Date(row.planned_start_at).toISOString(),latestAction:null,nextAction:'بدء الزيارة',status:row.journey_state,severity:'ACTION_NOW',bucket:'NOW',deepLink:`/doctor/appointments/${row.id}`})
    for (const row of lowStock as any[]) items.push({id:`LOW_STOCK:${row.id}`,sourceType:'LOW_STOCK',sourceId:row.id,sourceVersion:`${row.quantity}:${new Date(row.updated_at).toISOString()}`,branchId:row.branch_id,patientId:null,patientName:null,fileNumber:null,title:'مخزون منخفض',reason:`${row.name} · المتاح ${row.quantity} · الحد ${row.minimum_level}`,assignee:'المخزون / المالك',targetAt:new Date(row.updated_at).toISOString(),latestAction:null,nextAction:'مراجعة حركة المخزون',status:'OPEN',severity:'TODAY',bucket:'TODAY',deepLink:'/inventory'})
    for (const row of failures as any[]) items.push({id:`MESSAGE_FAILURE:${row.id}`,sourceType:'MESSAGE_FAILURE',sourceId:row.id,sourceVersion:`${row.status}:${new Date(row.updated_at).toISOString()}`,branchId:row.branch_id,patientId:row.patient_id,patientName:row.patient_name,fileNumber:row.file_number,title:'رسالة تحتاج مراجعة تشغيلية',reason:row.status==='BLOCKED_CONFIGURATION'?'مزود الرسائل غير مهيأ':'فشل تقني أو حالة تحتاج مراجعة',assignee:'تشغيل الاتصالات',targetAt:new Date(row.updated_at).toISOString(),latestAction:labelFor(sourceStatusLabels,row.status),nextAction:'مراجعة الحالة بدون تسجيل «لم يرد» للمريض',status:row.status,severity:'ACTION_NOW',bucket:'NEEDS_INTERVENTION',deepLink:`/operations/work-center?message=${row.id}`})
    for (const row of waitlist as any[]) { const expired=row.status==='OFFERED'&&row.offer_expires_at&&new Date(row.offer_expires_at).getTime()<=this.now().getTime();items.push({id:`WAITLIST:${row.id}`,sourceType:'WAITLIST',sourceId:row.id,sourceVersion:`${row.status}:${row.version}`,branchId:row.branch_id,patientId:row.patient_id,patientName:row.patient_name,fileNumber:row.file_number,title:'طلب موعد مناسب',reason:expired?'عرض الموعد انتهى ويحتاج مراجعة':`${row.purpose} · ${row.doctor_name??'أي طبيب مناسب'}`,assignee:'الكول سنتر / الاستقبال',targetAt:row.offer_expires_at??calendarDate(row.desired_from),latestAction:labelFor(sourceStatusLabels,row.status),nextAction:expired?'إعادة البحث عن موعد صالح':'عرض موعد متاح والتأكيد مع المريض',status:row.status,severity:expired?'ACTION_NOW':'INFORMATIONAL',bucket:expired?'NEEDS_INTERVENTION':'UPCOMING',deepLink:'/call-center/waitlist'}) }
    for (const row of treatmentReviews as any[]) items.push({id:`TREATMENT_REVIEW:${row.id}`,sourceType:'TREATMENT_REVIEW',sourceId:row.id,sourceVersion:`${row.version}:${new Date(row.updated_at).toISOString()}`,branchId:row.branch_id,patientId:row.patient_id,patientName:row.patient_name,fileNumber:row.file_number,title:'حالة علاج مستمرة بدون خطوة تالية',reason:'لا توجد متابعة مفتوحة أو موعد نشط؛ القرار للطبيب المسؤول قبل أي تواصل',assignee:row.doctor_name,targetAt:new Date(row.updated_at).toISOString(),latestAction:null,nextAction:'مراجعة الخطة وتحديد هل توجد متابعة مطلوبة',status:'REVIEW_REQUIRED',severity:'TODAY',bucket:'NEEDS_INTERVENTION',deepLink:`/patients/${row.patient_id}?tab=treatment-plan`})
    const snoozeBySource = new Map((snoozes as any[]).map((row) => [`${row.source_type}:${row.source_id}`, row]))
    const now = this.now().getTime()
    const projected = items.map((item) => { const snooze=snoozeBySource.get(`${item.sourceType}:${item.sourceId}`); return snooze&&snooze.source_version===item.sourceVersion&&new Date(snooze.snoozed_until).getTime()>now&&item.bucket!=='COMPLETED'?{...item,bucket:'DEFERRED' as const,snoozedUntil:snooze.snoozed_until,snoozeReason:snooze.reason}:item })
    return { items: projected.sort((a,b)=>({NOW:0,TODAY:1,NEEDS_INTERVENTION:2,UPCOMING:3,DEFERRED:4,COMPLETED:5}[a.bucket]-{NOW:0,TODAY:1,NEEDS_INTERVENTION:2,UPCOMING:3,DEFERRED:4,COMPLETED:5}[b.bucket])||a.targetAt.localeCompare(b.targetAt)||a.id.localeCompare(b.id)) }
  }

  async snooze(context: AuthContext, sourceType: string, sourceId: string, input: Record<string, unknown>) {
    this.require(context, 'operations.work.snooze')
    if (!UUID.test(sourceId)) throw this.invalid('sourceId')
    const listing = await this.list(context)
    const item = listing.items.find((value) => value.sourceType === sourceType && value.sourceId === sourceId && value.bucket !== 'COMPLETED')
    if (!item) throw new AppError('Operational source is no longer actionable', 409, 'OPERATIONAL_SOURCE_NOT_ACTIONABLE')
    const until = new Date(String(input.snoozedUntil ?? ''))
    if (!Number.isFinite(until.getTime()) || until.getTime() <= this.now().getTime()) throw this.invalid('snoozedUntil')
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (!reason || reason.length > 500) throw this.invalid('reason')
    const row = await this.repository.upsertSnooze({clinic_id:context.clinic.id,user_id:context.user.id,source_type:item.sourceType,source_id:item.sourceId,source_version:item.sourceVersion,snoozed_until:until,reason})
    await this.repository.audit(context.clinic.id, context.user.id, item.sourceType, item.sourceId, { sourceVersion:item.sourceVersion, snoozedUntil:until.toISOString(), reason })
    return row
  }

  private require(context: AuthContext, permission: string) { if (!context.permissions.includes(permission)) throw new AppError('Permission is required', 403, 'AUTH_FORBIDDEN') }
  private invalid(field: string) { return new AppError('Invalid operational task input', 400, 'OPERATIONS_INVALID_INPUT', { field }) }
}
