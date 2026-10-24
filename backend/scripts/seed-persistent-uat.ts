import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AuthContext } from '../src/modules/auth/auth.types'
import { createFinanceModule, createAgreementModule } from '../src/modules/finance/finance.factory'
import { createJourneyModule } from '../src/modules/journey/journey.factory'
import { db } from '../src/shared/database/knex'
import { addLocalDays, localDateAt, zonedLocalDateTimeToUtc } from '../src/modules/schedules/domain/clinic-time'

const FIXTURE_FILE = path.resolve('.uat-evidence/persistent-uat-records.json')
const expectedDatabase = 'class_dent_v1_human_uat'

function assertSafeTarget() {
  const host = String(process.env.DB_HOST ?? '').toLowerCase()
  if (process.env.NODE_ENV !== 'uat') throw new Error('Persistent fixture requires NODE_ENV=uat')
  if (process.env.DB_NAME !== expectedDatabase) throw new Error('Persistent fixture requires the exact human UAT database')
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Persistent fixture requires localhost PostgreSQL')
  if (process.env.ALLOW_TEST_DB_RESET === 'true' || process.env.TEST_NOW_ISO) throw new Error('Destructive test flags and test clocks are forbidden in persistent UAT')
  if (process.env.PAYMENT_GATEWAY_ENABLED === 'true') throw new Error('Payment gateway must remain disabled in persistent UAT')
  if (fs.existsSync(FIXTURE_FILE)) throw new Error('Persistent UAT fixture already exists; refusing to duplicate it')
}

function context(actor: any, clinic: any, branch: any, roles: string[], permissions: string[]): AuthContext {
  return {
    user: { id: actor.id, username: actor.username, email: actor.email, name: actor.display_name, initials: 'U', status: 'ACTIVE' },
    clinic: { id: clinic.id, name: clinic.name },
    branches: [{ id: branch.id, name: branch.name }], roles, permissions,
  }
}

async function main() {
  assertSafeTarget()
  const now = new Date()
  const today = localDateAt(now, 'Africa/Cairo')
  const previousDate = addLocalDays(today, -7)
  const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first()
  const branch = await db('branches').where({ clinic_id: clinic.id, code: 'MAIN' }).first()
  const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
  const reception = await db('users').where({ clinic_id: clinic.id, username: 'reception' }).first()
  const doctorUser = await db('users').where({ clinic_id: clinic.id, username: 'dr.safi' }).first()
  const doctor = await db('doctor_profiles as profile').select('profile.*').join('employees as employee', 'employee.id', 'profile.employee_id').where({ 'profile.clinic_id': clinic.id, 'employee.user_id': doctorUser.id }).first()
  const services = await db('services').where({ clinic_id: clinic.id, status: 'ACTIVE' }).orderBy('name').limit(2)
  const expenseCategory = await db('expense_categories').where({ clinic_id: clinic.id, status: 'ACTIVE' }).first()
  if (!clinic || !branch || !owner || !reception || !doctorUser || !doctor || services.length < 2 || !expenseCategory) throw new Error('Base seed is incomplete')

  const permissions = ['patient_accounts.view', 'payments.view', 'payments.create', 'patient_credits.create', 'patient_credits.apply', 'finance_requests.create', 'finance_requests.review', 'finance_requests.execute', 'expenses.create', 'reports.view']
  const ownerContext = context(owner, clinic, branch, ['OWNER'], permissions)
  const receptionContext = context(reception, clinic, branch, ['RECEPTION'], permissions)
  const doctorContext = context(doctorUser, clinic, branch, ['DOCTOR'], ['visits.view', 'visits.edit', 'visits.complete'])
  const patientA = randomUUID(), patientB = randomUUID(), patientC = randomUUID(), patientD = randomUUID()
  const appointmentA = randomUUID(), appointmentB = randomUUID(), appointmentPrevious = randomUUID(), appointmentD = randomUUID()
  const visitPrevious = randomUUID(), visitD = randomUUID(), caseB = randomUUID(), caseC = randomUUID(), planB = randomUUID()
  const at = (date: string, minute: number) => zonedLocalDateTimeToUtc(`${date}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`, 'Africa/Cairo')

  await db.transaction(async (trx) => {
    await trx('patients').insert([
      { id: patientA, clinic_id: clinic.id, file_number: null, full_name: 'تجريبي — تسجيل بدون ملف', phone: '01000008001', normalized_phone: '201000008001', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
      { id: patientB, clinic_id: clinic.id, file_number: 'UAT-ORTHO-001', full_name: 'تجريبي — متابعة تقويم', phone: '01000008002', normalized_phone: '201000008002', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
      { id: patientC, clinic_id: clinic.id, file_number: 'UAT-FIN-001', full_name: 'تجريبي — اتفاق مالي', phone: '01000008003', normalized_phone: '201000008003', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
      { id: patientD, clinic_id: clinic.id, file_number: 'UAT-INT-001', full_name: 'تجريبي — جلسة متوقفة', phone: '01000008004', normalized_phone: '201000008004', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
    ])
    const appointments = [
      { id: appointmentA, patient_id: patientA, start: at(today, 1260), duration: 10, purpose: 'FIRST_VISIT', state: 'NOT_STARTED', source: 'CALL_CENTER' },
      { id: appointmentB, patient_id: patientB, start: at(today, 1170), duration: 15, purpose: 'ORTHODONTIC_FOLLOW_UP', state: 'WAITING', source: 'RECEPTION' },
      { id: appointmentPrevious, patient_id: patientB, start: at(previousDate, 1200), duration: 20, purpose: 'ORTHODONTIC_FOLLOW_UP', state: 'COMPLETED', source: 'RECEPTION' },
      { id: appointmentD, patient_id: patientD, start: at(today, 1110), duration: 15, purpose: 'TREATMENT_SESSION', state: 'WITH_DOCTOR', source: 'RECEPTION' },
    ]
    await trx('appointments').insert(appointments.map((item) => ({ id: item.id, clinic_id: clinic.id, branch_id: branch.id, patient_id: item.patient_id, doctor_id: doctor.id, planned_start_at: item.start, planned_end_at: new Date(item.start.getTime() + item.duration * 60_000), planned_duration_minutes: item.duration, source: item.source, purpose: item.purpose, journey_state: item.state, version: 1, idempotency_key: `persistent-uat-${item.id}`, created_by: owner.id })))
    await trx('appointment_history').insert(appointments.map((item) => ({ clinic_id: clinic.id, appointment_id: item.id, event_type: 'CREATED', to_state: 'NOT_STARTED', actor_user_id: owner.id, created_at: item.start })))
    await trx('visits').insert([
      { id: visitPrevious, clinic_id: clinic.id, branch_id: branch.id, appointment_id: appointmentPrevious, patient_id: patientB, doctor_id: doctor.id, reason: 'متابعة تقويم تجريبية سابقة', diagnosis: 'حالة تقويم تحت المتابعة — بيانات تجريبية', doctor_notes: 'تمت مراجعة التقدم في الجلسة السابقة — سجل تجريبي', outcome: 'CONSULTATION_NO_PROCEDURE', status: 'COMPLETED', completion_type: 'NORMAL', version: 2, started_at: at(previousDate, 1200), ended_at: at(previousDate, 1220) },
      { id: visitD, clinic_id: clinic.id, branch_id: branch.id, appointment_id: appointmentD, patient_id: patientD, doctor_id: doctor.id, reason: 'جلسة تجريبية قابلة للإيقاف', status: 'DRAFT', version: 1, started_at: at(today, 1110) },
    ])
    await trx('treatment_plans').insert({ id: planB, clinic_id: clinic.id, patient_id: patientB, doctor_id: doctor.id, source_visit_id: visitPrevious, status: 'IN_PROGRESS', notes: 'خطة تقويم تجريبية للمراجعة البشرية', version: 1, created_by: doctorUser.id })
    await trx('orthodontic_cases').insert([
      { id: caseB, clinic_id: clinic.id, patient_id: patientB, origin_branch_id: branch.id, responsible_doctor_id: doctor.id, treatment_plan_id: planB, diagnosis_summary: 'تقويم ثابت — سياق تشخيصي تجريبي', actual_start_date: previousDate, clinical_stage: 'مرحلة المحاذاة', estimated_duration_months: 12, status: 'ACTIVE', created_by: owner.id },
      { id: caseC, clinic_id: clinic.id, patient_id: patientC, origin_branch_id: branch.id, responsible_doctor_id: doctor.id, diagnosis_summary: 'حالة مالية تقويمية تجريبية', actual_start_date: today, estimated_duration_months: 12, status: 'ACTIVE', created_by: owner.id },
    ])
    await trx('treatment_plan_items').insert({ clinic_id: clinic.id, treatment_plan_id: planB, service_id: services[0].id, description: 'متابعة وضبط التقويم', sequence: 1, status: 'IN_PROGRESS', approval_status: 'APPROVED', execution_status: 'PLANNED', tooth_number: null, surfaces: [] })
    await trx('orthodontic_follow_up_notes').insert({ clinic_id: clinic.id, case_id: caseB, visit_id: visitPrevious, author_doctor_id: doctor.id, main_note: 'متابعة سابقة مكتملة — نص تجريبي', patient_instructions: 'تعليمات تجريبية: الالتزام بالنظافة', next_step_note: 'المراجعة في الموعد التالي', status: 'FINALIZED', version: 2, finalized_at: at(previousDate, 1220) })
    await trx('patient_medical_safety').insert({ clinic_id: clinic.id, patient_id: patientB, allergies: null, chronic_conditions: null, current_medications: null, important_medical_notes: 'تمت مراجعة التاريخ الصحي — بيانات UAT تجريبية', questionnaire: {}, version: 1, updated_by: owner.id, reviewed_by: owner.id, reviewed_at: now })
    await trx('patient_medical_safety_history').insert({ clinic_id: clinic.id, patient_id: patientB, allergies: null, chronic_conditions: null, current_medications: null, important_medical_notes: 'تمت مراجعة التاريخ الصحي — بيانات UAT تجريبية', questionnaire: {}, version: 1, reviewed_by: owner.id, reviewed_at: now })
  })

  const journey = createJourneyModule()
  await journey.interruptVisit(doctorContext, visitD, { expectedVisitVersion: 1, expectedAppointmentVersion: 1, reason: 'توقف تجريبي بسبب عدم ارتياح المريض' })

  const agreements = createAgreementModule()
  const finance = createFinanceModule()
  const draft: any = await agreements.createDraft(receptionContext, { patientId: patientC, orthodonticCaseId: caseC, branchId: branch.id, pricingMethod: 'FIXED_MONTHLY', downPaymentAmount: '5000.00', downPaymentDueDate: today, firstInstallmentDate: addLocalDays(today, 30), monthlyInstallmentCount: 6, monthlyInstallmentAmount: '1000.00', finalPaymentAmount: '0.00', scopeItems: [{ serviceId: services[0].id, description: 'متابعة تقويم تجريبية مشمولة', billingRelationship: 'INCLUDED_IN_AGREEMENT' }] })
  await agreements.submitReview(receptionContext, draft.id, { expectedVersion: 1 })
  await agreements.recordAcceptance(receptionContext, draft.id, { expectedVersion: 1, method: 'UAT_ADMINISTRATIVE_RECORD_ONLY', reference: 'SYNTHETIC-NOT-PATIENT-SIGNABLE' })
  await agreements.activate(ownerContext, draft.id, { expectedVersion: 1, idempotencyKey: 'persistent-uat-agreement-activation' })
  const active: any = (await agreements.patientAgreements(ownerContext, patientC)).agreements[0]
  const down = active.obligations.find((row: any) => row.type === 'DOWN_PAYMENT')
  const credit: any = await finance.receivePrepayment(receptionContext, { patientId: patientC, branchId: branch.id, amount: '6000.00', method: 'BANK_TRANSFER', externalReference: 'SYNTHETIC-UAT-TRANSFER', note: 'رصيد مقدم تجريبي', idempotencyKey: 'persistent-uat-credit' })
  const creditApplication: any = await finance.applyPrepayment(receptionContext, { patientId: patientC, branchId: branch.id, amount: '4000.00', sources: [{ creditId: credit.id, amount: '4000.00' }], allocations: [{ chargeId: down.chargeId, amount: '4000.00' }], idempotencyKey: 'persistent-uat-credit-application' })
  const payment: any = await finance.postPayment(receptionContext, { patientId: patientC, branchId: branch.id, amount: '500.00', method: 'CARD', allocations: [{ chargeId: down.chargeId, amount: '500.00' }], idempotencyKey: 'persistent-uat-payment' })
  const expense: any = await journey.postExpense(ownerContext, { branchId: branch.id, categoryId: expenseCategory.id, amount: '125.00', method: 'BANK_TRANSFER', paidTo: 'مورد تجريبي', description: 'مصروف UAT تجريبي', idempotencyKey: 'persistent-uat-expense' })

  const result = {
    environment: 'LOCAL_PERSISTENT_UAT', database: expectedDatabase, branch: branch.name, createdAt: now.toISOString(), businessDate: today,
    patients: { noFile: patientA, orthodontic: patientB, financial: patientC, interrupted: patientD },
    appointments: { noFileBooking: appointmentA, orthodonticWaiting: appointmentB, previousFinalized: appointmentPrevious, interrupted: appointmentD },
    visits: { previousFinalized: visitPrevious, interrupted: visitD },
    orthodonticCases: { clinical: caseB, financial: caseC }, agreement: { id: draft.id, number: draft.agreementNumber },
    references: { payment: payment.reference_number, credit: credit.reference_number, creditApplication: creditApplication.reference_number, expense: expense.reference_number },
    expected: { financialDueNow: '500.00', unusedCredit: '2000.00', noFilePatientHasOfficialFile: false, interruptedCompletionType: 'INTERRUPTED' },
  }
  fs.mkdirSync(path.dirname(FIXTURE_FILE), { recursive: true, mode: 0o700 })
  fs.writeFileSync(FIXTURE_FILE, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  console.log(`PERSISTENT_UAT_FIXTURE_READY patients=4 appointment=${appointmentB} agreement=${draft.agreementNumber} refs=${payment.reference_number},${credit.reference_number},${expense.reference_number}`)
  await db.destroy()
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : String(error))
  await db.destroy()
  process.exitCode = 1
})
