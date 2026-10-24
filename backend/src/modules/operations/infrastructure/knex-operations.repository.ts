import type { Knex } from 'knex'
import { db } from '../../../shared/database/knex'

type Connection = Knex | Knex.Transaction

export class KnexOperationsRepository {
  constructor(private readonly connection: Connection = db) {}

  employeeForUser(clinicId: string, userId: string) {
    return this.connection('employees').select('id').where({ clinic_id: clinicId, user_id: userId, employment_status: 'ACTIVE' }).first()
  }

  clinicTimezone(clinicId: string) {
    return this.connection('clinics').select('timezone').where({ id: clinicId }).first()
  }

  followUps(clinicId: string, branchIds: string[], employeeId: string | null, includeAll: boolean) {
    const query = this.connection('follow_up_tasks as task')
      .select('task.*', 'patient.full_name as patient_name', 'patient.file_number', 'employee.full_name as assignee_name', 'attempt.result as latest_result', 'attempt.occurred_at as latest_action_at')
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'task.patient_id').andOn('patient.clinic_id', '=', 'task.clinic_id') })
      .leftJoin('employees as employee', function joinEmployee() { this.on('employee.id', '=', 'task.assigned_employee_id').andOn('employee.clinic_id', '=', 'task.clinic_id') })
      .leftJoin(this.connection.raw(`lateral (
        select result, occurred_at from contact_attempts
        where clinic_id = task.clinic_id and follow_up_task_id = task.id
        order by occurred_at desc, id desc limit 1
      ) attempt on true`))
      .where('task.clinic_id', clinicId).whereIn('task.branch_id', branchIds)
      .whereIn('task.status', ['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'])
      .orderBy('task.due_date').orderBy('task.created_at').orderBy('task.id')
    if (!includeAll) query.andWhere('task.assigned_employee_id', employeeId ?? '00000000-0000-0000-0000-000000000000')
    return query
  }

  receptionHandoffs(clinicId: string, branchIds: string[]) {
    return this.connection('reception_handoffs as handoff')
      .select('handoff.*', 'patient.full_name as patient_name', 'patient.file_number', 'doctor_employee.full_name as doctor_name')
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'handoff.patient_id').andOn('patient.clinic_id', '=', 'handoff.clinic_id') })
      .join('doctor_profiles as doctor', function joinDoctor() { this.on('doctor.id', '=', 'handoff.doctor_id').andOn('doctor.clinic_id', '=', 'handoff.clinic_id') })
      .join('employees as doctor_employee', function joinEmployee() { this.on('doctor_employee.id', '=', 'doctor.employee_id').andOn('doctor_employee.clinic_id', '=', 'doctor.clinic_id') })
      .where('handoff.clinic_id', clinicId).whereIn('handoff.branch_id', branchIds)
      .orderBy('handoff.created_at', 'desc').limit(100)
  }

  financeRequests(clinicId: string, branchIds: string[]) {
    return this.connection('finance_approval_requests as request')
      .select('request.*', 'patient.full_name as patient_name', 'patient.file_number', 'requester.display_name as requester_name')
      .leftJoin('patients as patient', function joinPatient() { this.on('patient.id', '=', 'request.patient_id').andOn('patient.clinic_id', '=', 'request.clinic_id') })
      .join('users as requester', function joinRequester() { this.on('requester.id', '=', 'request.requested_by').andOn('requester.clinic_id', '=', 'request.clinic_id') })
      .where('request.clinic_id', clinicId).whereIn('request.branch_id', branchIds)
      .whereIn('request.status', ['PENDING', 'APPROVED', 'READY_TO_EXECUTE', 'EXECUTED', 'REJECTED'])
      .orderBy('request.created_at', 'desc').limit(100)
  }

  doctorWaiting(clinicId: string, branchIds: string[], userId: string) {
    return this.connection('appointments as appointment')
      .select('appointment.id', 'appointment.branch_id', 'appointment.patient_id', 'appointment.version', 'appointment.planned_start_at', 'appointment.journey_state', 'patient.full_name as patient_name', 'patient.file_number')
      .join('doctor_profiles as doctor', function joinDoctor() { this.on('doctor.id', '=', 'appointment.doctor_id').andOn('doctor.clinic_id', '=', 'appointment.clinic_id') })
      .join('employees as employee', function joinEmployee() { this.on('employee.id', '=', 'doctor.employee_id').andOn('employee.clinic_id', '=', 'doctor.clinic_id') })
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'appointment.patient_id').andOn('patient.clinic_id', '=', 'appointment.clinic_id') })
      .where({ 'appointment.clinic_id': clinicId, 'employee.user_id': userId, 'appointment.journey_state': 'WAITING' })
      .whereIn('appointment.branch_id', branchIds).whereNull('appointment.outcome')
      .orderBy('appointment.planned_start_at').orderBy('appointment.id')
  }

  lowStock(clinicId: string, branchIds: string[]) {
    return this.connection('inventory_items as item')
      .select('item.id', 'item.name', 'item.minimum_level', 'balance.branch_id', 'balance.quantity', 'balance.updated_at')
      .join('inventory_balances as balance', function joinBalance() { this.on('balance.item_id', '=', 'item.id').andOn('balance.clinic_id', '=', 'item.clinic_id') })
      .where({ 'item.clinic_id': clinicId, 'item.status': 'ACTIVE' }).whereIn('balance.branch_id', branchIds)
      .andWhereRaw('balance.quantity <= item.minimum_level').orderBy('item.name').orderBy('item.id')
  }

  messageFailures(clinicId: string, branchIds: string[]) {
    return this.connection('outbound_message_jobs as job')
      .select('job.*', 'patient.full_name as patient_name', 'patient.file_number')
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'job.patient_id').andOn('patient.clinic_id', '=', 'job.clinic_id') })
      .where('job.clinic_id', clinicId).whereIn('job.branch_id', branchIds)
      .whereIn('job.status', ['FAILED', 'UNKNOWN_RECONCILIATION', 'BLOCKED_CONFIGURATION'])
      .orderBy('job.updated_at', 'desc').limit(100)
  }

  laboratoryWork(clinicId: string, branchIds: string[], userId: string, doctorOnly: boolean) {
    const query = this.connection('laboratory_work_orders as work')
      .select('work.*', 'patient.full_name as patient_name', 'patient.file_number', 'supplier.name as laboratory_name', 'employee.full_name as doctor_name', 'employee.user_id as doctor_user_id')
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'work.patient_id').andOn('patient.clinic_id', '=', 'work.clinic_id') })
      .join('suppliers as supplier', function joinSupplier() { this.on('supplier.id', '=', 'work.supplier_id').andOn('supplier.clinic_id', '=', 'work.clinic_id') })
      .join('doctor_profiles as doctor', function joinDoctor() { this.on('doctor.id', '=', 'work.doctor_id').andOn('doctor.clinic_id', '=', 'work.clinic_id') })
      .join('employees as employee', function joinEmployee() { this.on('employee.id', '=', 'doctor.employee_id').andOn('employee.clinic_id', '=', 'doctor.clinic_id') })
      .where('work.clinic_id', clinicId).whereIn('work.branch_id', branchIds)
      .whereNotIn('work.status', ['COMPLETED', 'CANCELLED'])
    if (doctorOnly) query.where('employee.user_id', userId)
    return query.orderBy('work.expected_date').orderBy('work.created_at').orderBy('work.id')
  }

  waitlistWork(clinicId: string, branchIds: string[]) {
    return this.connection('appointment_waitlist_requests as request')
      .select('request.*', 'patient.full_name as patient_name', 'patient.file_number', 'employee.full_name as doctor_name')
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'request.patient_id').andOn('patient.clinic_id', '=', 'request.clinic_id') })
      .leftJoin('doctor_profiles as doctor', function joinDoctor() { this.on('doctor.id', '=', 'request.required_doctor_id').andOn('doctor.clinic_id', '=', 'request.clinic_id') })
      .leftJoin('employees as employee', function joinEmployee() { this.on('employee.id', '=', 'doctor.employee_id').andOn('employee.clinic_id', '=', 'doctor.clinic_id') })
      .where('request.clinic_id', clinicId).whereIn('request.branch_id', branchIds).whereIn('request.status', ['OPEN', 'OFFERED'])
      .orderBy('request.created_at').orderBy('request.id')
  }

  treatmentReviews(clinicId: string, branchIds: string[], userId: string, includeAll: boolean) {
    const query = this.connection('orthodontic_cases as case')
      .select('case.id', 'case.patient_id', 'case.origin_branch_id as branch_id', 'case.version', 'case.updated_at', 'patient.full_name as patient_name', 'patient.file_number', 'employee.full_name as doctor_name')
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'case.patient_id').andOn('patient.clinic_id', '=', 'case.clinic_id') })
      .join('doctor_profiles as doctor', function joinDoctor() { this.on('doctor.id', '=', 'case.responsible_doctor_id').andOn('doctor.clinic_id', '=', 'case.clinic_id') })
      .join('employees as employee', function joinEmployee() { this.on('employee.id', '=', 'doctor.employee_id').andOn('employee.clinic_id', '=', 'doctor.clinic_id') })
      .where({ 'case.clinic_id': clinicId, 'case.status': 'ACTIVE' }).whereIn('case.origin_branch_id', branchIds)
      .whereNotExists(function openFollowUp() { this.select(db.raw('1')).from('follow_up_tasks as task').whereRaw('task.clinic_id = "case".clinic_id and task.patient_id = "case".patient_id').whereIn('task.status', ['OPEN', 'IN_PROGRESS']) })
      .whereNotExists(function futureAppointment() { this.select(db.raw('1')).from('appointments as appointment').whereRaw('appointment.clinic_id = "case".clinic_id and appointment.patient_id = "case".patient_id').whereNull('appointment.outcome').whereIn('appointment.journey_state', ['NOT_STARTED', 'ARRIVED', 'WAITING', 'WITH_DOCTOR', 'READY_FOR_CHECKOUT']) })
    if (!includeAll) query.where('employee.user_id', userId)
    return query.orderBy('case.updated_at').orderBy('case.id')
  }

  snoozes(clinicId: string, userId: string) {
    return this.connection('operational_task_snoozes').where({ clinic_id: clinicId, user_id: userId })
  }

  async upsertSnooze(input: Record<string, unknown>) {
    const [row] = await this.connection('operational_task_snoozes').insert(input)
      .onConflict(['clinic_id', 'user_id', 'source_type', 'source_id'])
      .merge({ source_version: input.source_version, snoozed_until: input.snoozed_until, reason: input.reason })
      .returning('*')
    return row
  }

  async audit(clinicId: string, actor: string, sourceType: string, sourceId: string, metadata: Record<string, unknown>) {
    await this.connection('audit_logs').insert({ clinic_id: clinicId, actor_user_id: actor, action: 'OPERATIONAL_TASK_SNOOZED', entity_type: sourceType, entity_id: sourceId, metadata: JSON.stringify(metadata) })
  }
}
