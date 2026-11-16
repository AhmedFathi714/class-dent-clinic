import { db } from '../../shared/database/knex'
import { AppError } from '../../shared/errors/appError'
import type { AuthContext } from '../auth/auth.types'
import { addLocalDays, assertLocalDate, localDateAt, zonedLocalDateTimeToUtc } from '../schedules/domain/clinic-time'
import { centsToMoney, moneyToCents, normalizeMoney } from '../../shared/money'
import { REPORT_LIMITATIONS, REPORT_METRICS } from './report-definitions'
import { ReportReadRepository, type ReportScope } from './report-read.repository'
import { createApplicationClock, type ApplicationClock } from '../../shared/time/application-clock'
import { KnexJourneyRepository } from '../journey/infrastructure/knex-journey.repository'
import type { Knex } from 'knex'
import { applyFinancialAdjustmentBranchScope } from './financial-adjustment-branch-scope'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const money = (value: unknown) => normalizeMoney(value ?? 0)
const count = (row: unknown) => Number((row as { count?: string | number } | undefined)?.count ?? 0)
const COMMUNICATION_ROLES = ['CALL_CENTER', 'CONFIRMATION_AGENT'] as const

export class ReportService {
  constructor(private readonly reads = new ReportReadRepository(), private readonly now: ApplicationClock = createApplicationClock(), private readonly journeyReads = new KnexJourneyRepository()) {}

  async overview(context: AuthContext, input: Record<string, unknown>) {
    if (!context.permissions.includes('reports.view')) throw new AppError('Permission is required', 403, 'AUTH_FORBIDDEN')
    const from = this.date(input.from)
    const to = this.date(input.to)
    if (to < from) throw this.bad('dateRange')
    const clinic = await db('clinics').select('timezone').where({ id: context.clinic.id }).first()
    const requestedAt = this.now()
    const start = zonedLocalDateTimeToUtc(`${from}T00:00`, clinic.timezone)
    const end = zonedLocalDateTimeToUtc(`${addLocalDays(to, 1)}T00:00`, clinic.timezone)
    const branchId = input.branchId ? this.uuid(input.branchId) : null
    if (branchId && !context.branches.some((branch) => branch.id === branchId)) throw new AppError('Branch access is forbidden', 403, 'AUTH_FORBIDDEN')
    const doctorId = input.doctorId ? this.uuid(input.doctorId) : null
    const serviceId = input.serviceId ? this.uuid(input.serviceId) : null
    const employeeId = input.employeeId ? this.uuid(input.employeeId) : null
    const branches = branchId ? [branchId] : context.branches.map((branch) => branch.id)

    const appointments = db('appointments').where({ clinic_id: context.clinic.id }).whereIn('branch_id', branches).andWhere('planned_start_at', '>=', start).andWhere('planned_start_at', '<', end).modify((query) => { if (doctorId) query.where({ doctor_id: doctorId }) })
    const visits = db('visits').where({ 'visits.clinic_id': context.clinic.id, 'visits.status': 'COMPLETED' }).whereIn('visits.branch_id', branches).andWhere('visits.ended_at', '>=', start).andWhere('visits.ended_at', '<', end).modify((query) => { if (doctorId) query.where({ 'visits.doctor_id': doctorId }); if (serviceId) query.whereExists(function serviceLine() { this.select(db.raw('1')).from('visit_service_lines as filtered_line').whereRaw('filtered_line.visit_id = visits.id').where('filtered_line.service_id', serviceId) }) })

    const [states, visitCounts, services, charges, payments, expenses, attempts, followUpsCompleted, movements, balances, supplierInvoices, supplierPayments, supplierPaymentUnallocated, supplierInvoiceAllocated, supplierRefunds, deliveries, cashVariance, doctorAppointments, doctorCharges, newPatients, returningPatients, noShowPatients, rebookedAfterNoShow, lapsedPatients, activePlanNoAppointment, contactAgents, historyAgents, completedFollowUpAgents] = await Promise.all([
      appointments.clone().select(db.raw('coalesce(outcome,journey_state) as status')).count({ count: 'id' }).groupByRaw('coalesce(outcome,journey_state)'),
      visits.clone().select(
        db.raw('count(*) as total'),
        db.raw("count(*) filter (where coalesce(completion_type, 'NORMAL') = 'NORMAL') as normal"),
        db.raw("count(*) filter (where completion_type = 'INTERRUPTED') as interrupted"),
      ).first(),
      db('visit_service_lines as line').join('visits as visit', 'visit.id', 'line.visit_id').where({ 'line.clinic_id': context.clinic.id, 'visit.status': 'COMPLETED' }).whereIn('visit.branch_id', branches).andWhere('visit.ended_at', '>=', start).andWhere('visit.ended_at', '<', end).modify((query) => { if (doctorId) query.where('visit.doctor_id', doctorId); if (serviceId) query.where('line.service_id', serviceId) }).select('line.service_id as serviceId','line.service_name_snapshot as name').count({ count: 'line.id' }).select(db.raw('coalesce(sum(case when line.treatment_plan_item_id is null then line.actual_charge else 0 end), 0) as amount')).select(db.raw('coalesce(sum(line.prosthetic_unit_count), 0) as unit_count')).groupBy('line.service_id','line.service_name_snapshot').orderBy('count', 'desc'),
      db('charges as charge').join('charge_financial_balances as balance', function joinBalance(){this.on('balance.id','=','charge.id').andOn('balance.clinic_id','=','charge.clinic_id')}).leftJoin('visits as visit', function joinVisit(){this.on('visit.id','=','charge.visit_id').andOn('visit.clinic_id','=','charge.clinic_id')}).leftJoin('treatment_payment_terms as treatment_term',function joinTreatmentTerm(){this.on('treatment_term.id','=','charge.treatment_payment_term_id').andOn('treatment_term.clinic_id','=','charge.clinic_id')}).leftJoin('treatment_billing_units as treatment_unit',function joinTreatmentUnit(){this.on('treatment_unit.id','=','treatment_term.billing_unit_id').andOn('treatment_unit.clinic_id','=','treatment_term.clinic_id')}).where({ 'charge.clinic_id': context.clinic.id, 'charge.status': 'ACTIVE' }).andWhere(function branchScope(){this.whereIn('visit.branch_id',branches).orWhereIn('treatment_unit.branch_id',branches)}).andWhere('charge.finalized_at', '>=', start).andWhere('charge.finalized_at', '<', end).modify((query) => { if (doctorId) query.where('charge.doctor_id', doctorId); if (serviceId) query.where('charge.service_id', serviceId) }).sum({ total: 'balance.effective_amount' }).first(),
      db('payment_allocations as allocation').join('payments as payment',function joinPayment(){this.on('payment.id','=','allocation.payment_id').andOn('payment.clinic_id','=','allocation.clinic_id')}).join('charges as charge',function joinCharge(){this.on('charge.id','=','allocation.charge_id').andOn('charge.clinic_id','=','allocation.clinic_id')}).leftJoin('refund_allocations as refund_allocation',function joinRefundAllocation(){this.on('refund_allocation.payment_allocation_id','=','allocation.id').andOn('refund_allocation.clinic_id','=','allocation.clinic_id')}).leftJoin('refunds as refund',function joinRefund(){this.on('refund.id','=','refund_allocation.refund_id').andOn('refund.clinic_id','=','refund_allocation.clinic_id').andOnVal('refund.status','=','POSTED')}).where({ 'payment.clinic_id': context.clinic.id, 'payment.status': 'POSTED' }).whereIn('payment.branch_id', branches).andWhere('payment.occurred_at', '>=', start).andWhere('payment.occurred_at', '<', end).modify(query=>{if(doctorId)query.where('charge.doctor_id',doctorId);if(serviceId)query.where('charge.service_id',serviceId)}).select('payment.method').select(db.raw('sum(allocation.amount) - coalesce(sum(case when refund.id is not null then refund_allocation.amount else 0 end), 0) as total')).groupBy('payment.method'),
      db('expenses').where({ clinic_id: context.clinic.id, status: 'POSTED' }).whereIn('branch_id', branches).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).select('method').sum({ total: 'amount' }).groupBy('method'),
      db('contact_attempts as attempt').join('employees as employee', 'employee.id', 'attempt.employee_id').join('user_roles as user_role', 'user_role.user_id', 'employee.user_id').join('roles as role', function joinRole(){this.on('role.id','=','user_role.role_id').andOn('role.clinic_id','=','employee.clinic_id')}).where({ 'attempt.clinic_id': context.clinic.id, 'role.is_active':true }).whereIn('role.code', COMMUNICATION_ROLES).andWhere('attempt.occurred_at', '>=', start).andWhere('attempt.occurred_at', '<', end).modify((query) => { if (employeeId) query.where('attempt.employee_id', employeeId) }).select('attempt.result as result').countDistinct({ count: 'attempt.id' }).groupBy('attempt.result'),
      db('follow_up_tasks as task').join('employees as employee', function joinCompleter(){this.on('employee.user_id','=','task.completed_by').andOn('employee.clinic_id','=','task.clinic_id')}).join('user_roles as user_role', 'user_role.user_id', 'employee.user_id').join('roles as role', function joinRole(){this.on('role.id','=','user_role.role_id').andOn('role.clinic_id','=','employee.clinic_id')}).where({ 'task.clinic_id': context.clinic.id, 'role.code':'CALL_CENTER', 'role.is_active':true }).whereIn('task.branch_id',branches).andWhere('task.completed_at', '>=', start).andWhere('task.completed_at', '<', end).count<{ count: string }>('* as count').first(),
      db('stock_movements').where({ clinic_id: context.clinic.id }).whereIn('branch_id', branches).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).select('movement_type as type').sum({ quantity: 'quantity' }).groupBy('movement_type'),
      db('inventory_balances as balance').join('inventory_items as item', 'item.id', 'balance.item_id').where('balance.clinic_id', context.clinic.id).whereIn('balance.branch_id', branches).select('item.name', 'balance.quantity', 'item.minimum_level as minimumLevel'),
      db('supplier_invoices').where({ clinic_id: context.clinic.id, record_origin: 'ERP_V1' }).whereIn('branch_id', branches).andWhere('invoice_date', '>=', from).andWhere('invoice_date', '<=', to).sum({ total: 'amount' }).first(),
      db('supplier_payments as supplier_payment').where({ 'supplier_payment.clinic_id': context.clinic.id, 'supplier_payment.record_origin': 'ERP_V1' }).whereIn('supplier_payment.branch_id', branches).andWhere('supplier_payment.payment_date', '>=', from).andWhere('supplier_payment.payment_date', '<=', to).whereNotExists(function reversedSupplierPayment(){this.select(db.raw('1')).from('supplier_payment_reversals as supplier_reversal').whereRaw('supplier_reversal.clinic_id = supplier_payment.clinic_id').whereRaw('supplier_reversal.supplier_payment_id = supplier_payment.id')}).sum({ total: 'supplier_payment.amount' }).first(),
      db('supplier_payments as supplier_payment').where({ 'supplier_payment.clinic_id': context.clinic.id, 'supplier_payment.record_origin':'ERP_V1' }).whereIn('supplier_payment.branch_id',branches).andWhere('supplier_payment.payment_date','>=',from).andWhere('supplier_payment.payment_date','<=',to).whereNotExists(function reversedSupplierPayment(){this.select(db.raw('1')).from('supplier_payment_reversals as supplier_reversal').whereRaw('supplier_reversal.clinic_id = supplier_payment.clinic_id').whereRaw('supplier_reversal.supplier_payment_id = supplier_payment.id')}).select(db.raw(`coalesce(sum(greatest(supplier_payment.amount
        - coalesce((select sum(allocation.amount) from supplier_payment_allocations allocation left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id where allocation.clinic_id = supplier_payment.clinic_id and allocation.supplier_payment_id = supplier_payment.id and reversal.id is null), 0)
        - coalesce((select sum(refund.amount) from supplier_refunds refund where refund.clinic_id = supplier_payment.clinic_id and refund.supplier_payment_id = supplier_payment.id), 0), 0)), 0) as total`)).first(),
      db('supplier_payment_allocations as supplier_allocation').join('supplier_invoices as supplier_invoice',function joinSupplierInvoice(){this.on('supplier_invoice.id','=','supplier_allocation.supplier_invoice_id').andOn('supplier_invoice.clinic_id','=','supplier_allocation.clinic_id')}).leftJoin('supplier_payment_allocation_reversals as supplier_allocation_reversal','supplier_allocation_reversal.supplier_payment_allocation_id','supplier_allocation.id').where({ 'supplier_allocation.clinic_id': context.clinic.id, 'supplier_invoice.record_origin':'ERP_V1' }).whereIn('supplier_allocation.branch_id',branches).whereNull('supplier_allocation_reversal.id').andWhere('supplier_invoice.invoice_date','>=',from).andWhere('supplier_invoice.invoice_date','<=',to).sum({total:'supplier_allocation.amount'}).first(),
      db('supplier_refunds').where({ clinic_id: context.clinic.id }).whereIn('branch_id',branches).andWhere('refund_date','>=',from).andWhere('refund_date','<=',to).sum({total:'amount'}).first(),
      db('goods_receipt_items as item').join('goods_receipts as receipt', 'receipt.id', 'item.goods_receipt_id').where('item.clinic_id', context.clinic.id).whereIn('receipt.branch_id', branches).andWhere('receipt.received_at', '>=', start).andWhere('receipt.received_at', '<', end).sum({ expected: 'item.expected_quantity', received: 'item.received_quantity' }).first(),
      db('cash_days').where({ clinic_id: context.clinic.id }).whereIn('branch_id', branches).andWhere('business_date', '>=', from).andWhere('business_date', '<=', to).sum({ total: 'variance', expected: 'expected_closing_cash' }).first(),
      db('appointments as appointment').join('doctor_profiles as doctor', 'doctor.id', 'appointment.doctor_id').join('employees as employee', 'employee.id', 'doctor.employee_id').where('appointment.clinic_id', context.clinic.id).whereIn('appointment.branch_id', branches).andWhere('appointment.planned_start_at', '>=', start).andWhere('appointment.planned_start_at', '<', end).modify((query) => { if (doctorId) query.where('appointment.doctor_id', doctorId); if (serviceId) query.whereExists(function serviceLine() { this.select(db.raw('1')).from('visits as filtered_visit').join('visit_service_lines as filtered_line','filtered_line.visit_id','filtered_visit.id').whereRaw('filtered_visit.appointment_id = appointment.id').where('filtered_line.service_id', serviceId) }) }).select('appointment.doctor_id as doctorId', 'employee.full_name as doctorName').count({ appointments: 'appointment.id' }).countDistinct({ patients: 'appointment.patient_id' }).select(db.raw("count(distinct appointment.patient_id) filter (where appointment.journey_state = 'COMPLETED' and appointment.outcome is null) as patients_seen"), db.raw("count(*) filter (where appointment.journey_state = 'COMPLETED' and appointment.outcome is null) as completed"), db.raw("count(*) filter (where appointment.outcome = 'NO_SHOW') as no_show"), db.raw("count(*) filter (where appointment.outcome = 'CANCELLED') as cancelled"), db.raw("coalesce(sum(appointment.planned_duration_minutes),0) as booked_minutes"), db.raw("count(distinct (appointment.planned_start_at at time zone ?)::date) as working_days", [clinic.timezone]), db.raw("coalesce(round(avg(extract(epoch from ((select min(v.started_at) from visits v where v.appointment_id=appointment.id) - (select min(h.created_at) from appointment_history h where h.appointment_id=appointment.id and h.event_type='WAITING')))/60)::numeric,1),0) as average_wait_minutes")).groupBy('appointment.doctor_id', 'employee.full_name').orderBy('appointments', 'desc'),
      db('visit_service_lines as line').join('visits as visit', 'visit.id', 'line.visit_id').where({ 'line.clinic_id': context.clinic.id, 'visit.status': 'COMPLETED' }).whereIn('visit.branch_id', branches).andWhere('visit.ended_at', '>=', start).andWhere('visit.ended_at', '<', end).modify((query) => { if (doctorId) query.where('visit.doctor_id', doctorId); if(serviceId)query.where('line.service_id',serviceId) }).select('visit.doctor_id as doctorId').select(db.raw('coalesce(sum(case when line.treatment_plan_item_id is null then line.actual_charge else 0 end),0) as "performedCharges"')).count({performedServices:'line.id'}).groupBy('visit.doctor_id'),
      db('visits as visit').where({ 'visit.clinic_id': context.clinic.id, 'visit.status': 'COMPLETED' }).whereIn('visit.branch_id', branches).andWhere('visit.ended_at', '>=', start).andWhere('visit.ended_at', '<', end).whereNotExists(function priorVisit() { this.select(db.raw('1')).from('visits as prior').whereRaw('prior.clinic_id = visit.clinic_id').whereRaw('prior.patient_id = visit.patient_id').where('prior.status', 'COMPLETED').whereRaw('prior.ended_at < visit.ended_at') }).countDistinct<{ count: string }>({ count: 'visit.patient_id' }).first(),
      db('visits as visit').where({ 'visit.clinic_id': context.clinic.id, 'visit.status': 'COMPLETED' }).whereIn('visit.branch_id', branches).andWhere('visit.ended_at', '>=', start).andWhere('visit.ended_at', '<', end).whereExists(function priorVisit() { this.select(db.raw('1')).from('visits as prior').whereRaw('prior.clinic_id = visit.clinic_id').whereRaw('prior.patient_id = visit.patient_id').where('prior.status', 'COMPLETED').whereRaw('prior.ended_at < visit.ended_at') }).countDistinct<{ count: string }>({ count: 'visit.patient_id' }).first(),
      appointments.clone().where('outcome', 'NO_SHOW').countDistinct<{ count: string }>({ count: 'patient_id' }).first(),
      db('follow_up_tasks').where({ clinic_id: context.clinic.id, reason_type: 'NO_SHOW', status: 'COMPLETED' }).whereIn('branch_id',branches).whereNotNull('linked_appointment_id').andWhere('completed_at', '>=', start).andWhere('completed_at', '<', end).countDistinct<{ count: string }>({ count: 'patient_id' }).first(),
      db('visits as visit').where({ 'visit.clinic_id': context.clinic.id, 'visit.status': 'COMPLETED' }).whereIn('visit.branch_id', branches).groupBy('visit.patient_id').havingRaw('max(visit.ended_at) < ?', [zonedLocalDateTimeToUtc(`${addLocalDays(to, -90)}T00:00`, clinic.timezone)]).count<{ count: string }>('* as count'),
      db('treatment_plans as plan').where({ 'plan.clinic_id': context.clinic.id }).whereIn('plan.status', ['PROPOSED', 'IN_PROGRESS']).whereNotExists(function futureAppointment() { this.select(db.raw('1')).from('appointments as future').whereRaw('future.clinic_id = plan.clinic_id').whereRaw('future.patient_id = plan.patient_id').whereNull('future.outcome').where('future.planned_start_at', '>=', end) }).countDistinct<{ count: string }>({ count: 'plan.patient_id' }).first(),
      db('contact_attempts as attempt').join('employees as employee', 'employee.id', 'attempt.employee_id').join('user_roles as user_role', 'user_role.user_id', 'employee.user_id').join('roles as role', function joinRole(){this.on('role.id','=','user_role.role_id').andOn('role.clinic_id','=','employee.clinic_id')}).where({ 'attempt.clinic_id': context.clinic.id, 'role.is_active':true }).whereIn('role.code', COMMUNICATION_ROLES).andWhere('attempt.occurred_at', '>=', start).andWhere('attempt.occurred_at', '<', end).modify((query) => { if (employeeId) query.where('attempt.employee_id', employeeId) }).select('employee.id as employeeId', 'employee.full_name as employeeName').countDistinct({ attempts: 'attempt.id' }).select(db.raw("count(distinct attempt.id) filter (where attempt.result in ('CONTACTED','CONFIRMED','BOOKED')) as contacted"), db.raw("count(distinct attempt.id) filter (where attempt.result = 'NO_ANSWER') as no_answer"), db.raw("count(distinct attempt.id) filter (where attempt.result = 'CONFIRMED') as confirmed"), db.raw("count(distinct attempt.id) filter (where attempt.result = 'BOOKED') as booked")).groupBy('employee.id', 'employee.full_name'),
      db('appointment_history as history').join('employees as employee', function joinActor() { this.on('employee.user_id', '=', 'history.actor_user_id').andOn('employee.clinic_id', '=', 'history.clinic_id') }).join('user_roles as user_role', 'user_role.user_id', 'employee.user_id').join('roles as role', function joinRole(){this.on('role.id','=','user_role.role_id').andOn('role.clinic_id','=','employee.clinic_id')}).where({ 'history.clinic_id': context.clinic.id, 'role.is_active':true }).whereIn('role.code', COMMUNICATION_ROLES).andWhere('history.created_at', '>=', start).andWhere('history.created_at', '<', end).modify((query) => { if (employeeId) query.where('employee.id', employeeId) }).select('employee.id as employeeId', 'employee.full_name as employeeName').select(db.raw("count(distinct history.id) filter (where history.event_type = 'CREATED') as bookings"), db.raw("count(distinct history.id) filter (where history.event_type = 'RESCHEDULED') as reschedules"), db.raw("count(distinct history.id) filter (where history.event_type = 'CANCELLED') as cancellations")).groupBy('employee.id', 'employee.full_name'),
      db('follow_up_tasks as task').join('employees as employee', function joinCompleter() { this.on('employee.user_id', '=', 'task.completed_by').andOn('employee.clinic_id', '=', 'task.clinic_id') }).join('user_roles as user_role', 'user_role.user_id', 'employee.user_id').join('roles as role', function joinRole(){this.on('role.id','=','user_role.role_id').andOn('role.clinic_id','=','employee.clinic_id')}).where({ 'task.clinic_id': context.clinic.id, 'role.code':'CALL_CENTER', 'role.is_active':true }).whereIn('task.branch_id',branches).andWhere('task.completed_at', '>=', start).andWhere('task.completed_at', '<', end).modify((query) => { if (employeeId) query.where('employee.id', employeeId) }).select('employee.id as employeeId', 'employee.full_name as employeeName').count({ followUpsCompleted: 'task.id' }).select(db.raw("count(*) filter (where task.reason_type = 'NO_SHOW' and task.linked_appointment_id is not null) as noShowRecovered")).groupBy('employee.id', 'employee.full_name'),
    ])

    const confirmedAgents = await db('appointment_communications as communication')
      .join('employees as employee', function joinEmployee() { this.on('employee.user_id', '=', 'communication.updated_by').andOn('employee.clinic_id', '=', 'communication.clinic_id') })
      .join('user_roles as user_role', 'user_role.user_id', 'employee.user_id')
      .join('roles as role', function joinRole() { this.on('role.id', '=', 'user_role.role_id').andOn('role.clinic_id', '=', 'employee.clinic_id') })
      .where({ 'communication.clinic_id': context.clinic.id, 'communication.status': 'CONFIRMED_BY_PATIENT', 'role.is_active': true })
      .whereIn('role.code', COMMUNICATION_ROLES)
      .andWhere('communication.updated_at', '>=', start).andWhere('communication.updated_at', '<', end)
      .modify((query) => { if (employeeId) query.where('employee.id', employeeId) })
      .select('employee.id as employeeId', 'employee.full_name as employeeName').countDistinct({ confirmed: 'communication.appointment_id' }).groupBy('employee.id', 'employee.full_name')

    const communicationStates = await db('appointment_communications as communication')
      .join('employees as employee', function joinEmployee() { this.on('employee.user_id', '=', 'communication.updated_by').andOn('employee.clinic_id', '=', 'communication.clinic_id') })
      .join('user_roles as user_role', 'user_role.user_id', 'employee.user_id')
      .join('roles as role', function joinRole() { this.on('role.id', '=', 'user_role.role_id').andOn('role.clinic_id', '=', 'employee.clinic_id') })
      .where({ 'communication.clinic_id': context.clinic.id, 'role.is_active': true })
      .whereIn('role.code', COMMUNICATION_ROLES)
      .andWhere('communication.updated_at', '>=', start).andWhere('communication.updated_at', '<', end)
      .modify((query) => { if (employeeId) query.where('employee.id', employeeId) })
      .select('communication.status').countDistinct({ count: 'communication.appointment_id' }).groupBy('communication.status')

    const followUpQueue = await db('follow_up_tasks as task')
      .where({ 'task.clinic_id': context.clinic.id })
      .whereIn('task.branch_id', branches)
      .whereIn('task.status', ['OPEN', 'IN_PROGRESS'])
      .modify((query) => { if (doctorId) query.where('task.preferred_doctor_id', doctorId) })
      .select(
        db.raw('count(*) filter (where task.due_date between ? and ?) as due', [from, to]),
        db.raw('count(*) filter (where task.due_date < ?) as overdue', [from]),
      ).first()

    const total = (rows: Array<{ total?: unknown }>) => centsToMoney(rows.reduce((sum, row) => sum + moneyToCents(row.total ?? 0), 0n))
    const state = Object.fromEntries((states as Array<{ status: string; count: string }>).map((row) => [row.status, Number(row.count)]))
    const unattributedRows = doctorId || serviceId ? [] : await db('payments as payment')
      .where({ 'payment.clinic_id': context.clinic.id, 'payment.status': 'POSTED' }).whereIn('payment.branch_id', branches)
      .andWhere('payment.occurred_at', '>=', start).andWhere('payment.occurred_at', '<', end)
      .whereNotExists(function allocatedPayment() { this.select(db.raw('1')).from('payment_allocations as allocation').whereRaw('allocation.payment_id = payment.id') })
      .select('payment.method').sum({ total: 'payment.amount' }).groupBy('payment.method')
    const collectionByMethod = new Map<string, bigint>()
    for (const row of [...payments, ...unattributedRows] as Array<{ method: string; total: unknown }>) collectionByMethod.set(row.method, (collectionByMethod.get(row.method) ?? 0n) + moneyToCents(row.total ?? 0))
    const collectionRows = [...collectionByMethod].map(([method, value]) => ({ method, total: centsToMoney(value) }))
    const chargeByDoctor = new Map((doctorCharges as Array<{ doctorId: string; performedCharges: string;performedServices:string }>).map((row) => [row.doctorId, {amount:money(row.performedCharges),count:Number(row.performedServices)}]))
    const agentMap = new Map<string, Record<string, unknown>>()
    for (const row of contactAgents as Array<Record<string, unknown>>) agentMap.set(String(row.employeeId), { employeeId: row.employeeId, employeeName: row.employeeName, attempts: Number(row.attempts), contacted: Number(row.contacted), noAnswer: Number(row.no_answer), confirmed: Number(row.confirmed), bookedFromContact: Number(row.booked), bookings: 0, reschedules: 0, cancellations: 0, followUpsCompleted: 0, noShowRecovered: 0 })
    for (const row of historyAgents as Array<Record<string, unknown>>) Object.assign(this.agent(agentMap, row), { bookings: Number(row.bookings), reschedules: Number(row.reschedules), cancellations: Number(row.cancellations) })
    for (const row of completedFollowUpAgents as Array<Record<string, unknown>>) Object.assign(this.agent(agentMap, row), { followUpsCompleted: Number(row.followUpsCompleted), noShowRecovered: Number(row.noShowRecovered) })
    for (const row of confirmedAgents as Array<Record<string, unknown>>) Object.assign(this.agent(agentMap, row), { confirmed: Number(row.confirmed) })

    const asOf = localDateAt(requestedAt, clinic.timezone)
    const currentCashStart = zonedLocalDateTimeToUtc(`${asOf}T00:00`, clinic.timezone)
    const currentCashEnd = zonedLocalDateTimeToUtc(`${addLocalDays(asOf, 1)}T00:00`, clinic.timezone)
    const [crossDomain, ...currentCashRows] = await Promise.all([
      this.reads.crossDomainOverview({ clinicId: context.clinic.id, branchIds: branches, doctorId, employeeId, from, to, start, end, asOf, requestedAt }),
      ...branches.map((id) => this.journeyReads.dailySummary(context.clinic.id, id, currentCashStart, currentCashEnd, asOf)),
    ])
    const currentExpectedCash = centsToMoney(currentCashRows.reduce((total, row) => total + moneyToCents(row.expectedPhysicalCash), 0n))

    return {
      definitions: REPORT_METRICS,
      limitations: REPORT_LIMITATIONS,
      filters: { from, to, branchId, doctorId, serviceId, employeeId },
      operations: { appointments: Object.values(state).reduce((sum, value) => sum + Number(value), 0), states: state },
      clinical: { visits: Number(visitCounts?.total ?? 0), normalVisits: Number(visitCounts?.normal ?? 0), interruptedVisits: Number(visitCounts?.interrupted ?? 0), services, doctors: (doctorAppointments as Array<Record<string, unknown>>).map((row) => ({ ...row, appointments: Number(row.appointments), completed: Number(row.completed), noShow: Number(row.no_show), cancelled:Number(row.cancelled),patients: Number(row.patients),patientsSeen:Number(row.patients_seen),bookedMinutes:Number(row.booked_minutes), workingDays: Number(row.working_days), averageWaitMinutes: Number(row.average_wait_minutes), performedCharges: chargeByDoctor.get(String(row.doctorId))?.amount ?? '0.00',performedServices:chargeByDoctor.get(String(row.doctorId))?.count??0 })) },
      finance: { charges: money(charges?.total), payments: total(collectionRows), paymentMethods: Object.fromEntries(collectionRows.map((row) => [row.method, row.total])), unattributedPayments: total(unattributedRows), outstanding: null, expenses: total(expenses), expenseMethods: Object.fromEntries((expenses as Array<{ method: string; total: unknown }>).map((row) => [row.method, money(row.total)])), cashVariance: money(cashVariance?.total), expectedCash: currentExpectedCash },
      callCenter: {
        attempts: Object.fromEntries((attempts as Array<{ result: string; count: string }>).map((row) => [row.result, Number(row.count)])),
        communication: Object.fromEntries((communicationStates as Array<{ status: string; count: string }>).map((row) => [row.status, Number(row.count)])),
        followUpsDue: Number(followUpQueue?.due ?? 0),
        followUpsCompleted: count(followUpsCompleted),
        overdueFollowUps: Number(followUpQueue?.overdue ?? 0),
        noShowRecovery: (completedFollowUpAgents as Array<{ noShowRecovered: string }>).reduce((sum, row) => sum + Number(row.noShowRecovered), 0),
        rebookedAfterRecovery: (completedFollowUpAgents as Array<{ noShowRecovered: string }>).reduce((sum, row) => sum + Number(row.noShowRecovered), 0),
        employees: [...agentMap.values()],
      },
      patients: { newPatients: count(newPatients), returningPatients: count(returningPatients), noShow: count(noShowPatients), rebookedAfterNoShow: count(rebookedAfterNoShow), lapsed: Array.isArray(lapsedPatients) ? lapsedPatients.length : 0, activeTreatmentWithoutAppointment: count(activePlanNoAppointment), lapsedThresholdDays: 90 },
      inventory: { movements, items: balances, alerts: (balances as Array<{ quantity: unknown; minimumLevel: unknown }>).filter((row) => Number(row.quantity) <= Number(row.minimumLevel)).length },
      suppliers: {
        invoices: money(supplierInvoices?.total),
        payments: money(supplierPayments?.total),
        allocated: money(supplierInvoiceAllocated?.total),
        refunds: money(supplierRefunds?.total),
        unallocated: money(supplierPaymentUnallocated?.total),
        outstanding: centsToMoney(moneyToCents(supplierInvoices?.total ?? 0) - moneyToCents(supplierInvoiceAllocated?.total ?? 0)),
        deliveryExpected: Number(deliveries?.expected ?? 0).toFixed(3),
        deliveryReceived: Number(deliveries?.received ?? 0).toFixed(3),
      },
      ...crossDomain,
      payroll: crossDomain.payroll,
    }
  }

  async detailsPage(context: AuthContext, input: Record<string, unknown>) {
    const page = this.integer(input.page, 1, 100000, 1)
    const limit = this.integer(input.limit, 1, 100, 25)
    return this.details(context, { ...input, __page: page, __limit: limit })
  }

  async details(context: AuthContext, input: Record<string, unknown>) {
    if (!context.permissions.includes('reports.view')) throw new AppError('Permission is required', 403, 'AUTH_FORBIDDEN')
    const kind = this.kind(input.kind)
    const from = this.date(input.from); const to = this.date(input.to)
    if (to < from) throw this.bad('dateRange')
    const clinic = await db('clinics').select('timezone').where({ id: context.clinic.id }).first()
    const requestedAt = this.now()
    const start = zonedLocalDateTimeToUtc(`${from}T00:00`, clinic.timezone)
    const end = zonedLocalDateTimeToUtc(`${addLocalDays(to, 1)}T00:00`, clinic.timezone)
    const branchId = input.branchId ? this.uuid(input.branchId) : null
    if (branchId && !context.branches.some((branch) => branch.id === branchId)) throw new AppError('Branch access is forbidden', 403, 'AUTH_FORBIDDEN')
    const branches = branchId ? [branchId] : context.branches.map((branch) => branch.id)
    const doctorId = input.doctorId ? this.uuid(input.doctorId) : null
    const serviceId = input.serviceId ? this.uuid(input.serviceId) : null
    const employeeId = input.employeeId ? this.uuid(input.employeeId) : null
    const scope: ReportScope = { clinicId: context.clinic.id, branchIds: branches, doctorId, employeeId, from, to, start, end, asOf: localDateAt(requestedAt, clinic.timezone), requestedAt }

    if (kind === 'OUTSTANDING_BALANCE') throw new AppError('Patient outstanding aggregate is unavailable', 409, 'REPORT_METRIC_UNAVAILABLE')

    if (kind === 'REGISTERED_PATIENT') return this.executeDetails(this.reads.registeredPatients(scope), input)
    if (kind === 'FILE_ISSUED_PATIENT') return this.executeDetails(this.reads.issuedFiles(scope), input)
    if (kind === 'ORTHODONTIC_CASE') return this.executeDetails(this.reads.orthodonticCases(scope), input)
    if (kind === 'ORTHODONTIC_FOLLOW_UP') return this.executeDetails(this.reads.orthodonticFollowUps(scope), input)
    if (kind === 'RECEIPT') return this.executeDetails(this.reads.receipts(scope), input)
    if (kind === 'PAYMENT_REVERSAL') return this.executeDetails(this.reads.paymentReversals(scope), input)
    if (kind === 'CREDIT_APPLICATION') return this.executeDetails(this.reads.creditApplications(scope), input)
    if (kind === 'AGREEMENT_OBLIGATION') return this.executeDetails(this.reads.agreementObligations(scope), input)

    if (kind === 'APPOINTMENT') {
      const status = typeof input.status === 'string' && ['NOT_STARTED','ARRIVED','WAITING','WITH_DOCTOR','READY_FOR_CHECKOUT','COMPLETED','CANCELLED','NO_SHOW','LEFT_BEFORE_SEEN'].includes(input.status) ? input.status : null
      const query = db('appointments as appointment')
        .join('patients as patient','patient.id','appointment.patient_id')
        .join('doctor_profiles as doctor','doctor.id','appointment.doctor_id')
        .join('employees as employee','employee.id','doctor.employee_id')
        .where({'appointment.clinic_id':context.clinic.id}).whereIn('appointment.branch_id',branches)
        .andWhere('appointment.planned_start_at','>=',start).andWhere('appointment.planned_start_at','<',end)
        .modify(query=>{if(doctorId)query.where('appointment.doctor_id',doctorId);if(status)query.whereRaw('coalesce(appointment.outcome, appointment.journey_state) = ?',[status])})
        .select('appointment.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','employee.full_name as doctorName','appointment.planned_start_at as appointmentAt','appointment.purpose','appointment.source',db.raw('coalesce(appointment.outcome, appointment.journey_state) as status'))
        .select(db.raw("exists(select 1 from appointment_outcome_corrections correction where correction.clinic_id=appointment.clinic_id and correction.appointment_id=appointment.id) as \"wasOutcomeCorrected\""))
        .select(db.raw("(select jsonb_agg(jsonb_build_object('originalOutcome',correction.original_outcome,'reason',correction.reason,'correctedAt',correction.corrected_at,'correctedBy',actor.display_name) order by correction.corrected_at) from appointment_outcome_corrections correction join users actor on actor.id=correction.corrected_by and actor.clinic_id=correction.clinic_id where correction.clinic_id=appointment.clinic_id and correction.appointment_id=appointment.id) as \"outcomeCorrections\""))
        .orderBy('appointment.planned_start_at','desc').orderBy('appointment.id','desc')
      return this.executeDetails(query, input)
    }

    if (kind === 'COMPLETED_VISIT') {
      const completionType = typeof input.status === 'string' && ['NORMAL', 'INTERRUPTED'].includes(input.status) ? input.status : null
      const query = db('visits as visit').join('patients as patient','patient.id','visit.patient_id').join('doctor_profiles as doctor','doctor.id','visit.doctor_id').join('employees as employee','employee.id','doctor.employee_id')
        .where({'visit.clinic_id':context.clinic.id,'visit.status':'COMPLETED'}).whereIn('visit.branch_id',branches)
        .andWhere('visit.ended_at','>=',start).andWhere('visit.ended_at','<',end)
        .modify(query=>{if(doctorId)query.where('visit.doctor_id',doctorId);if(serviceId)query.whereExists(function(){this.select(db.raw('1')).from('visit_service_lines as line').whereRaw('line.visit_id=visit.id').where('line.service_id',serviceId)});if(completionType==='NORMAL')query.whereRaw("coalesce(visit.completion_type, 'NORMAL') = 'NORMAL'");if(completionType==='INTERRUPTED')query.where('visit.completion_type','INTERRUPTED')})
        .select('visit.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','employee.full_name as doctorName','visit.started_at as startedAt','visit.ended_at as completedAt','visit.outcome','visit.completion_type as completionType','visit.interruption_reason as interruptionReason')
        .orderBy('visit.started_at','desc').orderBy('visit.id','desc')
      return this.executeDetails(query, input)
    }

    if (kind === 'CANCELLED' || kind === 'NO_SHOW') {
      const query = db('appointments as appointment')
        .join('patients as patient', 'patient.id', 'appointment.patient_id')
        .join('doctor_profiles as doctor', 'doctor.id', 'appointment.doctor_id')
        .join('employees as doctor_employee', 'doctor_employee.id', 'doctor.employee_id')
        .join('appointment_history as outcome_event', function joinEvent(){this.on('outcome_event.appointment_id','=','appointment.id').andOn('outcome_event.clinic_id','=','appointment.clinic_id')})
        .leftJoin('users as actor', function joinActor(){this.on('actor.id','=','outcome_event.actor_user_id').andOn('actor.clinic_id','=','outcome_event.clinic_id')})
        .where({ 'appointment.clinic_id': context.clinic.id, 'outcome_event.event_type': kind })
        .whereIn('appointment.branch_id', branches).andWhere('appointment.planned_start_at', '>=', start).andWhere('appointment.planned_start_at', '<', end)
        .modify((query) => { if (doctorId) query.where('appointment.doctor_id', doctorId) })
        .select('appointment.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','appointment.planned_start_at as appointmentAt','doctor_employee.full_name as doctorName','appointment.purpose','appointment.source','actor.display_name as markedBy','outcome_event.created_at as markedAt',db.raw("coalesce(outcome_event.reason,'غير مسجل') as reason"))
        .select(db.raw("exists(select 1 from appointment_outcome_corrections correction where correction.clinic_id=appointment.clinic_id and correction.appointment_id=appointment.id and correction.original_outcome=?) as corrected",[kind]))
        .select(db.raw("(select correction.reason from appointment_outcome_corrections correction where correction.clinic_id=appointment.clinic_id and correction.appointment_id=appointment.id and correction.original_outcome=? limit 1) as \"correctionReason\"",[kind]))
        .select(db.raw('(select attempt.result from contact_attempts attempt where attempt.clinic_id=appointment.clinic_id and attempt.appointment_id=appointment.id order by attempt.occurred_at desc limit 1) as "lastContactResult"'))
        .select(db.raw("(select task.status from follow_up_tasks task where task.clinic_id=appointment.clinic_id and task.source_appointment_id=appointment.id order by task.created_at desc limit 1) as \"recoveryStatus\""))
        .select(db.raw("exists(select 1 from appointments newer where newer.clinic_id=appointment.clinic_id and newer.patient_id=appointment.patient_id and newer.created_at > outcome_event.created_at and newer.outcome is null) as rebooked"))
        .select(db.raw("(select newer.planned_start_at from appointments newer where newer.clinic_id=appointment.clinic_id and newer.patient_id=appointment.patient_id and newer.created_at > outcome_event.created_at and newer.outcome is null order by newer.created_at asc limit 1) as \"newAppointmentAt\""))
        .orderBy('appointment.planned_start_at','desc').orderBy('appointment.id','desc')
      return this.executeDetails(query, input)
    }
    if (kind === 'LEFT_BEFORE_SEEN') {
      const query = db('appointments as appointment').join('patients as patient','patient.id','appointment.patient_id').join('doctor_profiles as doctor','doctor.id','appointment.doctor_id').join('employees as doctor_employee','doctor_employee.id','doctor.employee_id').join('users as actor','actor.id','appointment.left_by')
        .where({'appointment.clinic_id':context.clinic.id,'appointment.outcome':'LEFT_BEFORE_SEEN'}).whereIn('appointment.branch_id',branches).andWhere('appointment.left_at','>=',start).andWhere('appointment.left_at','<',end)
        .modify(query=>{if(doctorId)query.where('appointment.doctor_id',doctorId)})
        .select('appointment.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','doctor_employee.full_name as doctorName','appointment.planned_start_at as appointmentAt','appointment.left_at as leftAt','appointment.waiting_duration_minutes as waitingDurationMinutes','appointment.left_reason as reason','actor.display_name as actorName')
        .select(db.raw("(select min(history.created_at) from appointment_history history where history.clinic_id=appointment.clinic_id and history.appointment_id=appointment.id and history.event_type='CHECKED_IN') as \"arrivedAt\""))
        .select(db.raw("(select task.status from follow_up_tasks task where task.clinic_id=appointment.clinic_id and task.source_appointment_id=appointment.id limit 1) as \"recoveryStatus\""))
        .orderBy('appointment.left_at','desc').orderBy('appointment.id','desc')
      return this.executeDetails(query, input)
    }

    if (kind === 'PERFORMED_SERVICE') {
      if (!serviceId) throw this.bad('serviceId')
      const query = db('visit_service_lines as line').join('visits as visit','visit.id','line.visit_id').join('patients as patient','patient.id','visit.patient_id').join('doctor_profiles as doctor','doctor.id','visit.doctor_id').join('employees as employee','employee.id','doctor.employee_id')
        .where({'line.clinic_id':context.clinic.id,'line.service_id':serviceId,'visit.status':'COMPLETED'}).whereIn('visit.branch_id',branches).andWhere('visit.ended_at','>=',start).andWhere('visit.ended_at','<',end)
        .modify(query=>{if(doctorId)query.where('visit.doctor_id',doctorId)})
        .select('line.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','visit.id as visitId','visit.started_at as visitAt','employee.full_name as doctorName','line.service_name_snapshot as serviceName','line.tooth_numbers as toothNumbers','line.surfaces','line.actual_charge as actualCharge').orderBy('visit.started_at','desc').orderBy('line.id','desc')
      return this.executeDetails(query, input)
    }

    if (kind === 'NEW_PATIENT' || kind === 'RETURNING_PATIENT') {
      const query = db('visits as visit').join('patients as patient','patient.id','visit.patient_id').join('doctor_profiles as doctor','doctor.id','visit.doctor_id').join('employees as employee','employee.id','doctor.employee_id')
        .where({'visit.clinic_id':context.clinic.id,'visit.status':'COMPLETED'}).whereIn('visit.branch_id',branches).andWhere('visit.ended_at','>=',start).andWhere('visit.ended_at','<',end)
        .modify(builder=>{if(doctorId)builder.where('visit.doctor_id',doctorId)})
      const prior = function(this:any){this.select(db.raw('1')).from('visits as prior').whereRaw('prior.clinic_id=visit.clinic_id').whereRaw('prior.patient_id=visit.patient_id').where('prior.status','COMPLETED').whereRaw('prior.ended_at < visit.ended_at')}
      if(kind==='NEW_PATIENT')query.whereNotExists(prior);else query.whereExists(prior)
      const finalQuery = query.distinctOn('patient.id').select('patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','patient.referral_source as referralSource','visit.ended_at as completedAt','employee.full_name as doctorName').select(db.raw("(select future.planned_start_at from appointments future where future.clinic_id=patient.clinic_id and future.patient_id=patient.id and future.outcome is null and future.planned_start_at >= now() order by future.planned_start_at limit 1) as \"nextAppointmentAt\"")).orderBy('patient.id').orderBy('visit.ended_at')
      return this.executeDetails(finalQuery, input)
    }

    if (kind === 'LAPSED_PATIENT') {
      const threshold=zonedLocalDateTimeToUtc(`${addLocalDays(to,-90)}T00:00`,clinic.timezone)
      const query = db('visits as visit').join('patients as patient','patient.id','visit.patient_id').where({'visit.clinic_id':context.clinic.id,'visit.status':'COMPLETED','patient.status':'ACTIVE'}).whereIn('visit.branch_id',branches).groupBy('patient.id','patient.full_name','patient.file_number').havingRaw('max(visit.ended_at) < ?',[threshold]).select('patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber').max({lastCompletedVisitAt:'visit.ended_at'}).orderBy('lastCompletedVisitAt','asc').orderBy('patient.id','asc')
      return this.executeDetails(query, input)
    }

    if (kind === 'ACTIVE_PLAN_NO_APPOINTMENT') {
      const query = db('treatment_plans as plan').join('patients as patient','patient.id','plan.patient_id').join('doctor_profiles as doctor','doctor.id','plan.doctor_id').join('employees as employee','employee.id','doctor.employee_id').where({'plan.clinic_id':context.clinic.id}).whereIn('plan.status',['PROPOSED','IN_PROGRESS']).whereNotExists(function(){this.select(db.raw('1')).from('appointments as future').whereRaw('future.clinic_id=plan.clinic_id').whereRaw('future.patient_id=plan.patient_id').whereNull('future.outcome').where('future.planned_start_at','>=',end)}).modify(query=>{if(doctorId)query.where('plan.doctor_id',doctorId)}).select('plan.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','employee.full_name as doctorName','plan.status','plan.created_at as createdAt').orderBy('plan.created_at','desc').orderBy('plan.id','desc')
      return this.executeDetails(query, input)
    }

    if (kind === 'CONTACT_ATTEMPT') {
      const result=typeof input.result==='string'&&['CONTACTED','NO_ANSWER','BUSY','CALL_BACK_LATER'].includes(input.result)?input.result:null
      const query = db('contact_attempts as attempt').join('patients as patient','patient.id','attempt.patient_id').join('employees as employee','employee.id','attempt.employee_id').where({'attempt.clinic_id':context.clinic.id}).andWhere('attempt.occurred_at','>=',start).andWhere('attempt.occurred_at','<',end).modify(query=>{if(employeeId)query.where('attempt.employee_id',employeeId);if(result)query.where('attempt.result',result)}).select('attempt.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','employee.full_name as employeeName','attempt.channel','attempt.result','attempt.occurred_at as occurredAt').orderBy('attempt.occurred_at','desc').orderBy('attempt.id','desc')
      return this.executeDetails(query, input)
    }

    if(kind==='COMMUNICATION'){
      const status=typeof input.status==='string'&&['CONFIRMED_BY_PATIENT','RESCHEDULE_REQUESTED','CANCEL_REQUESTED'].includes(input.status)?input.status:null
      if(!status)throw this.bad('status')
      const query = db('appointment_communications as communication').join('appointments as appointment','appointment.id','communication.appointment_id').join('patients as patient','patient.id','appointment.patient_id').join('users as actor','actor.id','communication.updated_by').where({'communication.clinic_id':context.clinic.id,'communication.status':status}).whereIn('appointment.branch_id',branches).andWhere('communication.updated_at','>=',start).andWhere('communication.updated_at','<',end).select('communication.appointment_id as id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','appointment.planned_start_at as appointmentAt','communication.status','actor.display_name as actorName','communication.updated_at as occurredAt').orderBy('communication.updated_at','desc').orderBy('communication.appointment_id','desc')
      return this.executeDetails(query, input)
    }

    if(kind==='FOLLOW_UP'){
      const bucket=typeof input.bucket==='string'&&['DUE','COMPLETED','OVERDUE','RECOVERY'].includes(input.bucket)?input.bucket:null
      if(!bucket)throw this.bad('bucket')
      const query = db('follow_up_tasks as task').join('patients as patient','patient.id','task.patient_id').leftJoin('users as actor','actor.id','task.completed_by').where({'task.clinic_id':context.clinic.id}).whereIn('task.branch_id',branches).modify(query=>{if(doctorId)query.where('task.preferred_doctor_id',doctorId);if(bucket==='DUE')query.whereIn('task.status',['OPEN','IN_PROGRESS']).whereBetween('task.due_date',[from,to]);if(bucket==='OVERDUE')query.whereIn('task.status',['OPEN','IN_PROGRESS']).andWhere('task.due_date','<',from);if(bucket==='COMPLETED')query.where('task.status','COMPLETED').andWhere('task.completed_at','>=',start).andWhere('task.completed_at','<',end);if(bucket==='RECOVERY')query.where({ 'task.status':'COMPLETED','task.reason_type':'NO_SHOW' }).whereNotNull('task.linked_appointment_id').andWhere('task.completed_at','>=',start).andWhere('task.completed_at','<',end)}).select('task.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','task.reason','task.reason_type as reasonType','task.status','task.due_date as dueDate','actor.display_name as actorName','task.completed_at as completedAt').select(db.raw('case when exists (select 1 from appointments linked where linked.id=task.linked_appointment_id and linked.clinic_id=task.clinic_id and linked.branch_id = any(?::uuid[])) then task.linked_appointment_id else null end as "linkedAppointmentId"',[branches])).orderBy('task.due_date').orderBy('task.id')
      return this.executeDetails(query, input)
    }

    if(kind==='REBOOKED_NO_SHOW'){
      const query = db('follow_up_tasks as task').join('patients as patient','patient.id','task.patient_id').where({'task.clinic_id':context.clinic.id,'task.reason_type':'NO_SHOW','task.status':'COMPLETED'}).whereIn('task.branch_id',branches).whereNotNull('task.linked_appointment_id').andWhere('task.completed_at','>=',start).andWhere('task.completed_at','<',end).select('task.id','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','task.completed_at as recoveredAt').select(db.raw('(select appointment.planned_start_at from appointments appointment where appointment.id=task.linked_appointment_id and appointment.clinic_id=task.clinic_id and appointment.branch_id = any(?::uuid[])) as "newAppointmentAt"',[branches])).orderBy('task.completed_at','desc').orderBy('task.id','desc')
      return this.executeDetails(query, input)
    }

    if(kind==='CASH_DAY')return this.executeDetails(db('cash_days as day').join('branches as branch','branch.id','day.branch_id').where({'day.clinic_id':context.clinic.id}).whereIn('day.branch_id',branches).andWhere('day.business_date','>=',from).andWhere('day.business_date','<=',to).select('day.id','branch.name as branchName','day.business_date as businessDate','day.status','day.expected_closing_cash as expectedCash','day.actual_counted_cash as actualCash','day.variance').orderBy('day.business_date','desc').orderBy('day.id','desc'),input)

    if (kind === 'PAYMENT' && !doctorId && !serviceId) return this.executeDetails(db('payments as payment')
      .join('patients as patient','patient.id','payment.patient_id').join('users as actor','actor.id','payment.created_by')
      .where({'payment.clinic_id':context.clinic.id,'payment.status':'POSTED'}).whereIn('payment.branch_id',branches).andWhere('payment.occurred_at','>=',start).andWhere('payment.occurred_at','<',end)
      .select('payment.id','payment.reference_number as reference','payment.external_reference as externalReference','payment.status','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','payment.method','actor.display_name as actorName','payment.occurred_at as occurredAt')
      .select(db.raw(`case
        when exists (select 1 from payment_allocations allocation where allocation.clinic_id=payment.clinic_id and allocation.payment_id=payment.id)
        then (select coalesce(sum(allocation.amount),0) from payment_allocations allocation where allocation.clinic_id=payment.clinic_id and allocation.payment_id=payment.id)
          - (select coalesce(sum(refund_allocation.amount),0) from refund_allocations refund_allocation join refunds refund on refund.id=refund_allocation.refund_id and refund.clinic_id=refund_allocation.clinic_id and refund.status='POSTED' join payment_allocations allocation on allocation.id=refund_allocation.payment_allocation_id and allocation.clinic_id=refund_allocation.clinic_id where allocation.payment_id=payment.id and allocation.clinic_id=payment.clinic_id)
        else payment.amount end as amount`))
      .orderBy('payment.occurred_at','desc').orderBy('payment.id','desc'), input)
    if (kind === 'PAYMENT') return this.executeDetails(db('payment_allocations as allocation')
      .join('payments as payment',function(){this.on('payment.id','=','allocation.payment_id').andOn('payment.clinic_id','=','allocation.clinic_id')})
      .join('charges as charge',function(){this.on('charge.id','=','allocation.charge_id').andOn('charge.clinic_id','=','allocation.clinic_id')})
      .join('patients as patient','patient.id','payment.patient_id').join('users as actor','actor.id','payment.created_by')
      .leftJoin('refund_allocations as refund_allocation',function(){this.on('refund_allocation.payment_allocation_id','=','allocation.id').andOn('refund_allocation.clinic_id','=','allocation.clinic_id')})
      .leftJoin('refunds as refund',function(){this.on('refund.id','=','refund_allocation.refund_id').andOn('refund.clinic_id','=','refund_allocation.clinic_id').andOnVal('refund.status','=','POSTED')})
      .where({'payment.clinic_id':context.clinic.id,'payment.status':'POSTED'}).whereIn('payment.branch_id',branches).andWhere('payment.occurred_at','>=',start).andWhere('payment.occurred_at','<',end)
      .modify(query=>{if(doctorId)query.where('charge.doctor_id',doctorId);if(serviceId)query.where('charge.service_id',serviceId)})
      .select('payment.id','payment.reference_number as reference','payment.external_reference as externalReference','payment.status','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','payment.method','actor.display_name as actorName','payment.occurred_at as occurredAt')
      .select(db.raw('sum(allocation.amount) - coalesce(sum(case when refund.id is not null then refund_allocation.amount else 0 end), 0) as amount'))
      .groupBy('payment.id','patient.id','patient.full_name','patient.file_number','actor.display_name').orderBy('payment.occurred_at','desc').orderBy('payment.id','desc'), input)
    if (kind === 'REFUND') return this.executeDetails(db('refunds as refund')
      .join('patients as patient',function(){this.on('patient.id','=','refund.patient_id').andOn('patient.clinic_id','=','refund.clinic_id')})
      .join('payments as source_payment',function(){this.on('source_payment.id','=','refund.payment_id').andOn('source_payment.clinic_id','=','refund.clinic_id')})
      .join('users as actor',function(){this.on('actor.id','=','refund.created_by').andOn('actor.clinic_id','=','refund.clinic_id')})
      .leftJoin('finance_approval_requests as request',function(){this.on('request.resulting_entity_id','=','refund.id').andOn('request.clinic_id','=','refund.clinic_id').andOnVal('request.resulting_entity_type','=','REFUND')})
      .leftJoin('users as approver',function(){this.on('approver.id','=','request.approved_by').andOn('approver.clinic_id','=','request.clinic_id')})
      .leftJoin('finance_external_refund_settlements as settlement',function(){this.on('settlement.id','=','refund.external_settlement_id').andOn('settlement.clinic_id','=','refund.clinic_id')})
      .where({'refund.clinic_id':context.clinic.id,'refund.status':'POSTED'}).whereIn('refund.branch_id',branches).andWhere('refund.occurred_at','>=',start).andWhere('refund.occurred_at','<',end)
      .select('refund.id','refund.reference_number as reference','patient.id as patientId','patient.full_name as patientName','patient.file_number as fileNumber','refund.amount','refund.method','refund.reason','actor.display_name as actorName','refund.occurred_at as occurredAt','source_payment.reference_number as originalReceiptReference','source_payment.method as originalPaymentMethod','request.id as requestId','request.status as requestStatus','approver.display_name as approvedBy','request.approved_at as approvedAt','settlement.transfer_reference_masked as externalReferenceMasked')
      .orderBy('refund.occurred_at','desc').orderBy('refund.id','desc'),input)
    if (kind === 'FINANCIAL_ADJUSTMENT') return this.executeDetails(db('financial_adjustments as adjustment')
      .join('charges as charge',function(){this.on('charge.id','=','adjustment.charge_id').andOn('charge.clinic_id','=','adjustment.clinic_id')})
      .leftJoin('visits as visit',function(){this.on('visit.id','=','charge.visit_id').andOn('visit.clinic_id','=','charge.clinic_id')})
      .leftJoin('patient_initial_examinations as exam',function(){this.on('exam.id','=','charge.initial_examination_id').andOn('exam.clinic_id','=','charge.clinic_id')})
      .leftJoin('appointments as appointment',function(){this.on('appointment.id','=','exam.appointment_id').andOn('appointment.clinic_id','=','exam.clinic_id')})
      .leftJoin('treatment_payment_terms as treatmentTerm',function(){this.on('treatmentTerm.id','=','charge.treatment_payment_term_id').andOn('treatmentTerm.clinic_id','=','charge.clinic_id')})
      .leftJoin('treatment_billing_units as treatmentUnit',function(){this.on('treatmentUnit.id','=','treatmentTerm.billing_unit_id').andOn('treatmentUnit.clinic_id','=','treatmentTerm.clinic_id')})
      .join('patients as patient',function(){this.on('patient.id','=','adjustment.patient_id').andOn('patient.clinic_id','=','adjustment.clinic_id')})
      .join('users as actor',function(){this.on('actor.id','=','adjustment.created_by').andOn('actor.clinic_id','=','adjustment.clinic_id')})
      .where({'adjustment.clinic_id':context.clinic.id})
      .modify((query) => applyFinancialAdjustmentBranchScope(query, branches))
      .andWhere('adjustment.created_at','>=',start).andWhere('adjustment.created_at','<',end)
      .select('adjustment.id','adjustment.adjustment_type as type','adjustment.delta_amount as amount','adjustment.reason','patient.full_name as patientName','patient.file_number as fileNumber','actor.display_name as actorName','adjustment.created_at as occurredAt')
      .orderBy('adjustment.created_at','desc').orderBy('adjustment.id','desc'),input)
    if (kind === 'EXPENSE') return this.executeDetails(db('expenses as expense').leftJoin('expense_categories as category','category.id','expense.category_id').join('users as actor','actor.id','expense.created_by').where({'expense.clinic_id':context.clinic.id,'expense.status':'POSTED'}).whereIn('expense.branch_id',branches).andWhere('expense.occurred_at','>=',start).andWhere('expense.occurred_at','<',end).select('expense.id','category.name as category','expense.amount','expense.method','expense.paid_to as paidTo','expense.description','actor.display_name as actorName','expense.occurred_at as occurredAt').orderBy('expense.occurred_at','desc').orderBy('expense.id','desc'),input)
    if (kind === 'INVENTORY_LOW') return this.executeDetails(db('inventory_balances as balance').join('inventory_items as item','item.id','balance.item_id').join('branches as branch','branch.id','balance.branch_id').where('balance.clinic_id',context.clinic.id).whereIn('balance.branch_id',branches).whereRaw('balance.quantity <= item.minimum_level').select('item.id','item.name','branch.name as branchName','balance.quantity','item.minimum_level as minimumLevel').orderBy('item.name').orderBy('item.id'),input)
    throw this.bad('kind')
  }

  private agent(map: Map<string, Record<string, unknown>>, row: Record<string, unknown>) {
    const id = String(row.employeeId)
    const current = map.get(id) ?? { employeeId: row.employeeId, employeeName: row.employeeName, attempts: 0, contacted: 0, noAnswer: 0, confirmed: 0, bookedFromContact: 0, bookings: 0, reschedules: 0, cancellations: 0, followUpsCompleted: 0, noShowRecovered: 0 }
    map.set(id, current)
    return current
  }

  private async executeDetails(query: Knex.QueryBuilder, input: Record<string, unknown>) {
    if (input.__page === undefined || input.__limit === undefined) return query
    const page = Number(input.__page); const limit = Number(input.__limit); const offset = (page - 1) * limit
    return db.transaction(async (trx) => {
      const totalRow = await trx.from(query.clone().clear('order').as('report_cohort')).count<{ count: string }>('* as count').first()
      const total = Number(totalRow?.count ?? 0)
      const items = await query.clone().transacting(trx).limit(limit).offset(offset)
      return { items, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }, generatedAt: this.now().toISOString() }
    }, { isolationLevel: 'repeatable read', readOnly: true })
  }

  private date(value: unknown) { try { if (typeof value !== 'string') throw new Error(); return assertLocalDate(value) } catch { throw this.bad('date') } }
  private uuid(value: unknown) { if (typeof value !== 'string' || !UUID.test(value)) throw this.bad('id'); return value }
  private kind(value: unknown) { const values=['APPOINTMENT','COMPLETED_VISIT','CANCELLED','NO_SHOW','LEFT_BEFORE_SEEN','PERFORMED_SERVICE','NEW_PATIENT','RETURNING_PATIENT','REGISTERED_PATIENT','FILE_ISSUED_PATIENT','ORTHODONTIC_CASE','ORTHODONTIC_FOLLOW_UP','RECEIPT','PAYMENT_REVERSAL','CREDIT_APPLICATION','AGREEMENT_OBLIGATION','LAPSED_PATIENT','ACTIVE_PLAN_NO_APPOINTMENT','CONTACT_ATTEMPT','COMMUNICATION','FOLLOW_UP','REBOOKED_NO_SHOW','OUTSTANDING_BALANCE','CASH_DAY','PAYMENT','REFUND','FINANCIAL_ADJUSTMENT','EXPENSE','INVENTORY_LOW'];if(typeof value!=='string'||!values.includes(value))throw this.bad('kind');return value }
  private integer(value: unknown, min: number, max: number, fallback: number) { if (value === undefined) return fallback; const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN; if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw this.bad('pagination'); return parsed }
  private bad(field: string) { return new AppError(`Invalid ${field}`, 400, 'REPORT_INVALID_INPUT', { field }) }
}
