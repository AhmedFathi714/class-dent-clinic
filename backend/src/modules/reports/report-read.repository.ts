import type { Knex } from 'knex'
import { db } from '../../shared/database/knex'
import { centsToMoney, moneyToCents, normalizeMoney } from '../../shared/money'

export type ReportScope = {
  clinicId: string
  branchIds: string[]
  doctorId: string | null
  employeeId: string | null
  from: string
  to: string
  start: Date
  end: Date
  asOf: string
  requestedAt: Date
}

type Row = Record<string, any>
const money = (value: unknown) => normalizeMoney(value ?? 0)
const count = (row: Row | undefined) => Number(row?.count ?? 0)
const sumMoney = (rows: Row[], key = 'total') => centsToMoney(rows.reduce((total, row) => total + moneyToCents(row[key] ?? 0), 0n))

export class ReportReadRepository {
  constructor(private readonly connection: Knex = db) {}

  async crossDomainOverview(scope: ReportScope) {
    const { clinicId, branchIds, doctorId, employeeId, from, to, start, end, asOf, requestedAt } = scope
    const c = this.connection

    const [
      registered, filesIssued, firstVisitPatients, returningPatients,
      activeCases, openedCases, finalizedNotes, draftNotes, interruptedFollowUps, casesWithoutAppointment,
      ordinaryReceipts, prepaymentReceipts, paymentReversals, creditApplications, refunds, creditRefunds,
      availableCredit, agreementTotals, overdueAgreementCount, initialExamSnapshot, agreementSettlementSnapshot,
      unassignedTasks, exhaustedTasks, callbackTasks,
      compensationRows, currentSalaryRows, obligationAdjustments, grossExpenses, expenseReversals, approvedUnexecuted,
    ] = await Promise.all([
      c('patients').where({ clinic_id: clinicId }).andWhere('created_at', '>=', start).andWhere('created_at', '<', end).countDistinct({ count: 'id' }).first(),
      c('patients').where({ clinic_id: clinicId }).andWhere('file_number_issued_at', '>=', start).andWhere('file_number_issued_at', '<', end).countDistinct({ count: 'id' }).first(),
      this.firstVisitQuery(scope).countDistinct({ count: 'visit.patient_id' }).first(),
      this.returningVisitQuery(scope).countDistinct({ count: 'visit.patient_id' }).first(),
      c('orthodontic_cases as orthodonticCase').where({ 'orthodonticCase.clinic_id': clinicId, 'orthodonticCase.status': 'ACTIVE' }).whereIn('orthodonticCase.origin_branch_id', branchIds).modify((query) => { if (doctorId) query.where('orthodonticCase.responsible_doctor_id', doctorId) }).count({ count: 'orthodonticCase.id' }).first(),
      c('orthodontic_cases as orthodonticCase').where({ 'orthodonticCase.clinic_id': clinicId }).whereIn('orthodonticCase.origin_branch_id', branchIds).andWhere('orthodonticCase.created_at', '>=', start).andWhere('orthodonticCase.created_at', '<', end).modify((query) => { if (doctorId) query.where('orthodonticCase.responsible_doctor_id', doctorId) }).count({ count: 'orthodonticCase.id' }).first(),
      this.orthodonticNotesQuery(scope, 'FINALIZED').count({ count: 'note.id' }).first(),
      this.orthodonticNotesQuery(scope, 'DRAFT').count({ count: 'note.id' }).first(),
      c('visits as visit').join('appointments as appointment', function joinAppointment(){this.on('appointment.id','=','visit.appointment_id').andOn('appointment.clinic_id','=','visit.clinic_id')}).where({'visit.clinic_id':clinicId,'visit.status':'COMPLETED','visit.completion_type':'INTERRUPTED','appointment.purpose':'ORTHODONTIC_FOLLOW_UP'}).whereIn('visit.branch_id',branchIds).andWhere('visit.ended_at','>=',start).andWhere('visit.ended_at','<',end).modify(query=>{if(doctorId)query.where('visit.doctor_id',doctorId)}).count({count:'visit.id'}).first(),
      c('orthodontic_cases as orthodonticCase').where({ 'orthodonticCase.clinic_id': clinicId, 'orthodonticCase.status': 'ACTIVE' }).whereIn('orthodonticCase.origin_branch_id', branchIds).modify((query) => { if (doctorId) query.where('orthodonticCase.responsible_doctor_id', doctorId) }).whereNotExists(function validNextAppointment() {
        this.select(c.raw('1')).from('follow_up_tasks as task').join('appointments as appointment', function joinAppointment() { this.on('appointment.id', '=', 'task.linked_appointment_id').andOn('appointment.clinic_id', '=', 'task.clinic_id') })
          .whereRaw('task.orthodontic_case_id = "orthodonticCase".id').where('task.clinic_id', clinicId).whereNotNull('task.linked_appointment_id').whereNull('appointment.outcome').andWhere('appointment.planned_start_at', '>=', requestedAt)
      }).count({ count: 'orthodonticCase.id' }).first(),
      c('payments').where({ clinic_id: clinicId }).whereIn('branch_id', branchIds).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).select('method').sum({ total: 'amount' }).groupBy('method'),
      c('patient_credits').where({ clinic_id: clinicId, status: 'POSTED' }).whereIn('branch_id', branchIds).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).select('method').sum({ total: 'amount' }).groupBy('method'),
      c('payment_reversals as reversal').join('payments as payment', function joinPayment() { this.on('payment.id', '=', 'reversal.payment_id').andOn('payment.clinic_id', '=', 'reversal.clinic_id') }).where({ 'reversal.clinic_id': clinicId }).whereIn('payment.branch_id', branchIds).andWhere('reversal.reversed_at', '>=', start).andWhere('reversal.reversed_at', '<', end).sum({ total: 'payment.amount' }).first(),
      c('patient_credit_applications').where({ clinic_id: clinicId }).whereIn('branch_id', branchIds).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).sum({ total: 'amount' }).first(),
      c('refunds').where({ clinic_id: clinicId, status: 'POSTED' }).whereIn('branch_id', branchIds).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).sum({ total: 'amount' }).first(),
      c('patient_credit_refunds').where({ clinic_id: clinicId }).whereIn('branch_id', branchIds).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).sum({ total: 'amount' }).first(),
      c('patient_credit_balances').where({ clinic_id: clinicId }).whereIn('branch_id', branchIds).sum({ total: 'available_amount' }).first(),
      this.agreementObligationQuery(scope).select(
        c.raw('coalesce(sum(coalesce(balance.original_amount, obligation.amount)),0) as "approvedTotal"'),
        c.raw('coalesce(sum(coalesce(balance.net_paid, 0)),0) as "netSettled"'),
        c.raw('coalesce(sum(coalesce(balance.outstanding_amount, obligation.amount)),0) as remaining'),
        c.raw('coalesce(sum(coalesce(balance.outstanding_amount, obligation.amount)) filter (where due.effective_due_date <= ?),0) as "dueNow"', [asOf]),
        c.raw('coalesce(sum(coalesce(balance.outstanding_amount, obligation.amount)) filter (where due.effective_due_date > ? or due.effective_due_date is null),0) as "futureRemaining"', [asOf]),
        c.raw("coalesce(sum(coalesce(balance.outstanding_amount, obligation.amount)) filter (where obligation.due_type <> 'ATTENDANCE' and due.effective_due_date < ?),0) as overdue", [asOf]),
      ).first(),
      this.agreementObligationQuery(scope).whereRaw('coalesce(balance.outstanding_amount, obligation.amount) > 0').whereNot('obligation.due_type', 'ATTENDANCE').andWhere('due.effective_due_date', '<', asOf).count({ count: 'obligation.id' }).first(),
      c('charges as charge').join('charge_financial_balances as balance',function(){this.on('balance.id','=','charge.id').andOn('balance.clinic_id','=','charge.clinic_id')}).join('patient_initial_examinations as exam',function(){this.on('exam.id','=','charge.initial_examination_id').andOn('exam.clinic_id','=','charge.clinic_id')}).join('appointments as appointment',function(){this.on('appointment.id','=','exam.appointment_id').andOn('appointment.clinic_id','=','exam.clinic_id')}).where({'charge.clinic_id':clinicId,'charge.source':'INITIAL_EXAMINATION','charge.status':'ACTIVE'}).whereIn('appointment.branch_id',branchIds).select(c.raw('coalesce(sum(balance.effective_amount),0) as billed'),c.raw('coalesce(sum(balance.net_paid),0) as paid'),c.raw("count(*) filter (where exam.outcome_status = 'COMPLETED') as performed")).first(),
      this.agreementObligationQuery(scope).select('obligation.obligation_type as type').sum({settled:this.connection.raw('coalesce(balance.net_paid, 0)')}).groupBy('obligation.obligation_type'),
      c('follow_up_tasks').where({ clinic_id: clinicId }).whereIn('branch_id', branchIds).whereIn('status', ['OPEN', 'IN_PROGRESS']).whereNull('assigned_employee_id').count({ count: 'id' }).first(),
      c('follow_up_tasks as task').where({ 'task.clinic_id': clinicId }).whereIn('task.branch_id', branchIds).whereIn('task.status', ['OPEN', 'IN_PROGRESS']).whereExists(function exhausted() { this.select(c.raw('1')).from('contact_attempts as attempt').whereRaw('attempt.follow_up_task_id = task.id').groupBy('attempt.follow_up_task_id').havingRaw('count(*) >= 3') }).modify((query) => { if (employeeId) query.where('task.assigned_employee_id', employeeId) }).count({ count: 'task.id' }).first(),
      c('contact_attempts').where({ clinic_id: clinicId, result: 'CALL_BACK_LATER' }).andWhere('occurred_at', '>=', start).andWhere('occurred_at', '<', end).modify((query) => { if (employeeId) query.where('employee_id', employeeId) }).count({ count: 'id' }).first(),
      c('employee_compensation_adjustments').where({ clinic_id: clinicId }).andWhere('business_date', '>=', from).andWhere('business_date', '<=', to).select('adjustment_type as type').sum({ total: 'amount' }).groupBy('adjustment_type'),
      c('employee_compensation as compensation').join('employees as employee', function joinEmployee() { this.on('employee.id', '=', 'compensation.employee_id').andOn('employee.clinic_id', '=', 'compensation.clinic_id') }).where({ 'compensation.clinic_id': clinicId, 'employee.employment_status': 'ACTIVE' }).andWhere('compensation.effective_from', '<=', to).andWhere((query) => query.whereNull('compensation.effective_to').orWhere('compensation.effective_to', '>=', to)).select('compensation.amount'),
      c('financial_adjustments as adjustment').join('charges as charge',function(){this.on('charge.id','=','adjustment.charge_id').andOn('charge.clinic_id','=','adjustment.clinic_id')}).leftJoin('visits as visit',function(){this.on('visit.id','=','charge.visit_id').andOn('visit.clinic_id','=','charge.clinic_id')}).leftJoin('patient_initial_examinations as exam',function(){this.on('exam.id','=','charge.initial_examination_id').andOn('exam.clinic_id','=','charge.clinic_id')}).leftJoin('appointments as appointment',function(){this.on('appointment.id','=','exam.appointment_id').andOn('appointment.clinic_id','=','exam.clinic_id')}).leftJoin('treatment_payment_terms as treatmentTerm',function(){this.on('treatmentTerm.id','=','charge.treatment_payment_term_id').andOn('treatmentTerm.clinic_id','=','charge.clinic_id')}).leftJoin('treatment_billing_units as treatmentUnit',function(){this.on('treatmentUnit.id','=','treatmentTerm.billing_unit_id').andOn('treatmentUnit.clinic_id','=','treatmentTerm.clinic_id')}).where({'adjustment.clinic_id':clinicId}).andWhere(function branchScope(){this.whereIn('visit.branch_id',branchIds).orWhereIn('appointment.branch_id',branchIds).orWhereIn('treatmentUnit.branch_id',branchIds)}).andWhere('adjustment.created_at','>=',start).andWhere('adjustment.created_at','<',end).select('adjustment.adjustment_type as type').sum({total:'adjustment.delta_amount'}).groupBy('adjustment.adjustment_type'),
      c('expenses').where({clinic_id:clinicId}).whereIn('branch_id',branchIds).andWhere('occurred_at','>=',start).andWhere('occurred_at','<',end).sum({total:'amount'}).first(),
      c('expense_reversals as reversal').join('expenses as expense',function(){this.on('expense.id','=','reversal.expense_id').andOn('expense.clinic_id','=','reversal.clinic_id')}).where({'reversal.clinic_id':clinicId}).whereIn('expense.branch_id',branchIds).andWhere('reversal.reversed_at','>=',start).andWhere('reversal.reversed_at','<',end).sum({total:'expense.amount'}).first(),
      c('finance_approval_requests').where({clinic_id:clinicId}).whereIn('branch_id',branchIds).whereIn('status',['APPROVED','READY_TO_EXECUTE']).select(c.raw('count(*) as count'),c.raw('coalesce(sum(amount),0) as total')).first(),
    ])

    const ordinary = sumMoney(ordinaryReceipts as Row[])
    const prepaid = sumMoney(prepaymentReceipts as Row[])
    const received = centsToMoney(moneyToCents(ordinary) + moneyToCents(prepaid))
    const receiptMethods = new Map<string, bigint>()
    for (const row of [...ordinaryReceipts as Row[], ...prepaymentReceipts as Row[]]) receiptMethods.set(row.method, (receiptMethods.get(row.method) ?? 0n) + moneyToCents(row.total ?? 0))
    const agreement = agreementTotals ?? {}
    const settlementByType = Object.fromEntries((agreementSettlementSnapshot as Row[]).map((row) => [row.type, money(row.settled)]))
    const compensation = Object.fromEntries((compensationRows as Row[]).map((row) => [row.type, money(row.total)]))

    return {
      patientEvents: { registered: count(registered), filesIssued: count(filesIssued), firstVisitPatients: count(firstVisitPatients), returningPatients: count(returningPatients) },
      orthodontics: { activeCases: count(activeCases), openedCases: count(openedCases), followUpsPerformed: count(finalizedNotes), draftNotes: count(draftNotes), casesWithoutNextAppointment: count(casesWithoutAppointment), interruptedFollowUps: count(interruptedFollowUps) },
      financeEvents: {
        moneyReceived: received,
        ordinaryReceipts: ordinary,
        prepaymentReceipts: prepaid,
        paymentReversals: money(paymentReversals?.total),
        creditApplied: money(creditApplications?.total),
        refunds: money(refunds?.total),
        creditRefunds: money(creditRefunds?.total),
        availableCredit: money(availableCredit?.total),
        netRetained: centsToMoney(moneyToCents(received) - moneyToCents(paymentReversals?.total ?? 0) - moneyToCents(refunds?.total ?? 0) - moneyToCents(creditRefunds?.total ?? 0)),
        receiptMethods: Object.fromEntries([...receiptMethods].map(([method, value]) => [method, centsToMoney(value)])),
        obligationAdjustments: Object.fromEntries((obligationAdjustments as Row[]).map(row=>[row.type,money(row.total)])),
        grossExpenses: money(grossExpenses?.total),
        expenseReversals: money(expenseReversals?.total),
        netExpenseOutflow: centsToMoney(moneyToCents(grossExpenses?.total??0)-moneyToCents(expenseReversals?.total??0)),
        approvedUnexecutedRequests: { count: count(approvedUnexecuted), amount: money(approvedUnexecuted?.total), financialEffect: '0.00' },
      },
      agreements: {
        approvedTotal: money(agreement.approvedTotal), netSettled: money(agreement.netSettled), remaining: money(agreement.remaining),
        dueNow: money(agreement.dueNow), overdue: money(agreement.overdue), futureRemaining: money(agreement.futureRemaining), overdueInstallments: count(overdueAgreementCount),
      },
      billingPolicy: {
        initialExamination: { billed: money(initialExamSnapshot?.billed), paid: money(initialExamSnapshot?.paid), performed: Number(initialExamSnapshot?.performed ?? 0) },
        downPaymentSettled: settlementByType.DOWN_PAYMENT ?? '0.00',
        installmentSettled: settlementByType.MONTHLY_INSTALLMENT ?? '0.00',
      },
      callCenterQueue: { unassigned: count(unassignedTasks), exhausted: count(exhaustedTasks), callbacksRecorded: count(callbackTasks) },
      payroll: {
        supported: false,
        currentMonthlyBase: sumMoney(currentSalaryRows as Row[], 'amount'),
        periodLedger: compensation,
      },
    }
  }

  registeredPatients(scope: ReportScope) {
    return this.connection('patients as patient').where({ 'patient.clinic_id': scope.clinicId }).andWhere('patient.created_at', '>=', scope.start).andWhere('patient.created_at', '<', scope.end)
      .select('patient.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', 'patient.created_at as occurredAt').orderBy([{ column: 'patient.created_at', order: 'desc' }, { column: 'patient.id', order: 'desc' }])
  }

  issuedFiles(scope: ReportScope) {
    return this.connection('patients as patient').where({ 'patient.clinic_id': scope.clinicId }).andWhere('patient.file_number_issued_at', '>=', scope.start).andWhere('patient.file_number_issued_at', '<', scope.end)
      .select('patient.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', 'patient.file_number_issued_at as occurredAt').orderBy([{ column: 'patient.file_number_issued_at', order: 'desc' }, { column: 'patient.id', order: 'desc' }])
  }

  orthodonticCases(scope: ReportScope) {
    return this.connection('orthodontic_cases as orthodonticCase').join('patients as patient', 'patient.id', 'orthodonticCase.patient_id').join('doctor_profiles as doctor', 'doctor.id', 'orthodonticCase.responsible_doctor_id').join('employees as employee', 'employee.id', 'doctor.employee_id')
      .where({ 'orthodonticCase.clinic_id': scope.clinicId, 'orthodonticCase.status': 'ACTIVE' }).whereIn('orthodonticCase.origin_branch_id', scope.branchIds).modify((query) => { if (scope.doctorId) query.where('orthodonticCase.responsible_doctor_id', scope.doctorId) })
      .select('orthodonticCase.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', 'employee.full_name as doctorName', 'orthodonticCase.status', 'orthodonticCase.actual_start_date as startedAt', 'orthodonticCase.clinical_stage as stage').orderBy([{ column: 'orthodonticCase.created_at', order: 'desc' }, { column: 'orthodonticCase.id', order: 'desc' }])
  }

  orthodonticFollowUps(scope: ReportScope) {
    return this.orthodonticNotesQuery(scope, 'FINALIZED').join('patients as patient', 'patient.id', 'orthodonticCase.patient_id').join('doctor_profiles as doctor', 'doctor.id', 'note.author_doctor_id').join('employees as employee', 'employee.id', 'doctor.employee_id')
      .select('note.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', 'orthodonticCase.id as caseId', 'note.visit_id as visitId', 'employee.full_name as doctorName', 'note.finalized_at as occurredAt').orderBy([{ column: 'note.finalized_at', order: 'desc' }, { column: 'note.id', order: 'desc' }])
  }

  receipts(scope: ReportScope) {
    const payments = this.connection('payments as receipt').join('patients as patient', 'patient.id', 'receipt.patient_id').where({ 'receipt.clinic_id': scope.clinicId }).whereIn('receipt.branch_id', scope.branchIds).andWhere('receipt.occurred_at', '>=', scope.start).andWhere('receipt.occurred_at', '<', scope.end)
      .select('receipt.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', this.connection.raw("'ORDINARY_PAYMENT' as type"), 'receipt.reference_number as reference', 'receipt.amount', 'receipt.method', 'receipt.status', 'receipt.occurred_at as occurredAt')
    const credits = this.connection('patient_credits as receipt').join('patients as patient', 'patient.id', 'receipt.patient_id').where({ 'receipt.clinic_id': scope.clinicId, 'receipt.status': 'POSTED' }).whereIn('receipt.branch_id', scope.branchIds).andWhere('receipt.occurred_at', '>=', scope.start).andWhere('receipt.occurred_at', '<', scope.end)
      .select('receipt.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', this.connection.raw("'PREPAYMENT' as type"), 'receipt.reference_number as reference', 'receipt.amount', 'receipt.method', 'receipt.status', 'receipt.occurred_at as occurredAt')
    return payments.unionAll([credits], true).orderBy([{ column: 'occurredAt', order: 'desc' }, { column: 'id', order: 'desc' }])
  }

  paymentReversals(scope: ReportScope) {
    return this.connection('payment_reversals as reversal').join('payments as payment', function joinPayment() { this.on('payment.id', '=', 'reversal.payment_id').andOn('payment.clinic_id', '=', 'reversal.clinic_id') }).join('patients as patient', 'patient.id', 'payment.patient_id').join('users as actor', function joinActor() { this.on('actor.id', '=', 'reversal.reversed_by').andOn('actor.clinic_id', '=', 'reversal.clinic_id') })
      .where({ 'reversal.clinic_id': scope.clinicId }).whereIn('payment.branch_id', scope.branchIds).andWhere('reversal.reversed_at', '>=', scope.start).andWhere('reversal.reversed_at', '<', scope.end)
      .select('reversal.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', 'payment.reference_number as paymentReference', 'reversal.reference_number as reference', 'payment.amount', 'payment.method', 'reversal.reason', 'actor.display_name as actorName', 'reversal.reversed_at as occurredAt').orderBy([{ column: 'reversal.reversed_at', order: 'desc' }, { column: 'reversal.id', order: 'desc' }])
  }

  creditApplications(scope: ReportScope) {
    return this.connection('patient_credit_applications as application').join('patients as patient', 'patient.id', 'application.patient_id').where({ 'application.clinic_id': scope.clinicId }).whereIn('application.branch_id', scope.branchIds).andWhere('application.occurred_at', '>=', scope.start).andWhere('application.occurred_at', '<', scope.end)
      .select('application.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', 'application.reference_number as reference', 'application.amount', 'application.occurred_at as occurredAt').orderBy([{ column: 'application.occurred_at', order: 'desc' }, { column: 'application.id', order: 'desc' }])
  }

  agreementObligations(scope: ReportScope) {
    return this.agreementObligationQuery(scope).join('patients as patient', 'patient.id', 'obligation.patient_id').join('doctor_profiles as doctor', 'doctor.id', 'agreement.responsible_doctor_id').join('employees as employee', 'employee.id', 'doctor.employee_id').whereRaw('coalesce(balance.outstanding_amount, obligation.amount) > 0')
      .select('obligation.id', 'patient.id as patientId', 'patient.full_name as patientName', 'patient.file_number as fileNumber', 'agreement.id as agreementId', 'agreement.agreement_number as agreementNumber', 'employee.full_name as doctorName', 'obligation.label', 'obligation.due_type as dueType', 'due.effective_due_date as dueDate').select(this.connection.raw('coalesce(balance.original_amount, obligation.amount) as amount'), this.connection.raw('coalesce(balance.net_paid, 0) as "netSettled"'), this.connection.raw('coalesce(balance.outstanding_amount, obligation.amount) as remaining')).select(this.connection.raw("case when obligation.due_type = 'ATTENDANCE' then 0 else greatest(?::date - due.effective_due_date, 0) end as \"daysOverdue\"", [scope.asOf])).orderBy([{ column: 'due.effective_due_date', order: 'asc' }, { column: 'obligation.id', order: 'asc' }])
  }

  private firstVisitQuery(scope: ReportScope) {
    return this.completedVisitBase(scope).whereNotExists(function priorVisit() { this.select(db.raw('1')).from('visits as prior').whereRaw('prior.clinic_id = visit.clinic_id').whereRaw('prior.patient_id = visit.patient_id').where('prior.status', 'COMPLETED').whereRaw('prior.ended_at < visit.ended_at') })
  }

  private returningVisitQuery(scope: ReportScope) {
    return this.completedVisitBase(scope).whereExists(function priorVisit() { this.select(db.raw('1')).from('visits as prior').whereRaw('prior.clinic_id = visit.clinic_id').whereRaw('prior.patient_id = visit.patient_id').where('prior.status', 'COMPLETED').whereRaw('prior.ended_at < visit.ended_at') })
  }

  private completedVisitBase(scope: ReportScope) {
    return this.connection('visits as visit').where({ 'visit.clinic_id': scope.clinicId, 'visit.status': 'COMPLETED' }).whereIn('visit.branch_id', scope.branchIds).andWhere('visit.ended_at', '>=', scope.start).andWhere('visit.ended_at', '<', scope.end).modify((query) => { if (scope.doctorId) query.where('visit.doctor_id', scope.doctorId) })
  }

  private orthodonticNotesQuery(scope: ReportScope, status: 'DRAFT' | 'FINALIZED') {
    const query = this.connection('orthodontic_follow_up_notes as note').join('orthodontic_cases as orthodonticCase', function joinCase() { this.on('orthodonticCase.id', '=', 'note.case_id').andOn('orthodonticCase.clinic_id', '=', 'note.clinic_id') }).join('visits as visit', function joinVisit() { this.on('visit.id', '=', 'note.visit_id').andOn('visit.clinic_id', '=', 'note.clinic_id') }).where({ 'note.clinic_id': scope.clinicId, 'note.status': status }).whereIn('visit.branch_id', scope.branchIds).modify((builder) => { if (scope.doctorId) builder.where('note.author_doctor_id', scope.doctorId) })
    if (status === 'FINALIZED') query.andWhere('note.finalized_at', '>=', scope.start).andWhere('note.finalized_at', '<', scope.end)
    return query
  }

  private agreementObligationQuery(scope: ReportScope) {
    return this.connection('orthodontic_agreement_obligations as obligation').join('orthodontic_financial_agreements as agreement', function joinAgreement() { this.on('agreement.id', '=', 'obligation.agreement_id').andOn('agreement.clinic_id', '=', 'obligation.clinic_id') }).leftJoin('charges as charge', function joinCharge() { this.on('charge.agreement_obligation_id', '=', 'obligation.id').andOn('charge.clinic_id', '=', 'obligation.clinic_id') }).leftJoin('charge_financial_balances as balance', function joinBalance() { this.on('balance.id', '=', 'charge.id').andOn('balance.clinic_id', '=', 'obligation.clinic_id') }).joinRaw(`LEFT JOIN LATERAL (
      SELECT case when obligation.due_type = 'ATTENDANCE' then (SELECT event.due_date FROM orthodontic_obligation_due_events event WHERE event.clinic_id=obligation.clinic_id AND event.obligation_id=obligation.id LIMIT 1) else coalesce((SELECT amendment.proposed_due_date FROM orthodontic_due_date_amendments amendment WHERE amendment.clinic_id=obligation.clinic_id AND amendment.obligation_id=obligation.id AND amendment.status='APPROVED' ORDER BY amendment.reviewed_at DESC, amendment.id DESC LIMIT 1), obligation.due_date) end AS effective_due_date
    ) due ON true`).where({ 'obligation.clinic_id': scope.clinicId, 'agreement.status': 'ACTIVE' }).andWhere(function validChargeState() { this.whereNull('charge.id').orWhere('charge.status', 'ACTIVE') }).whereIn('obligation.branch_id', scope.branchIds).modify((query) => { if (scope.doctorId) query.where('agreement.responsible_doctor_id', scope.doctorId) })
  }
}
