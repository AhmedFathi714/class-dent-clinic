import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcrypt'
import type { AuthContext } from '../src/modules/auth/auth.types'
import { createFinanceModule, createAgreementModule } from '../src/modules/finance/finance.factory'
import { createJourneyModule } from '../src/modules/journey/journey.factory'
import { PatientService } from '../src/modules/patients/application/patient.service'
import { KnexPatientRepository } from '../src/modules/patients/infrastructure/knex-patient.repository'
import { KnexPatientUnitOfWork } from '../src/modules/patients/infrastructure/knex-patient-unit-of-work'
import { PostgresPatientHistoryReader } from '../src/modules/patients/infrastructure/postgres-patient-history-reader'
import { db } from '../src/shared/database/knex'
import { addLocalDays, localDateAt } from '../src/modules/schedules/domain/clinic-time'
import { calculateAgreementSchedule } from '../src/modules/finance/agreements/agreement-schedule'

const { assertSafeTestDatabase } = require('./test-database-guard') as { assertSafeTestDatabase: (environment: NodeJS.ProcessEnv) => void }

const VARIANT = process.env.CONFIRMED_UAT_VARIANT === 'proof' ? 'proof' : 'review'
const ISOLATED = process.env.CONFIRMED_UAT_ISOLATED === 'true'
const FIXTURE_FILE = path.resolve(process.env.CONFIRMED_UAT_FIXTURE_FILE || (VARIANT === 'proof' ? '.uat-evidence/confirmed-billing-uat-proof-records.json' : '.uat-evidence/confirmed-billing-uat-records.json'))
const EXPECTED_DATABASE = 'class_dent_v1_human_uat'
const ownerPermissions = [
  'patients.create', 'patients.view', 'patients.update', 'patients.view_clinical',
  'appointments.view', 'appointments.create', 'appointments.check_in', 'appointments.mark_waiting', 'appointments.mark_left_before_seen',
  'visits.view', 'visits.start', 'visits.edit', 'visits.complete',
  'payments.view', 'payments.create', 'patient_accounts.view',
  'finance_requests.create', 'finance_requests.review', 'finance_requests.execute',
]

function assertSafeTarget() {
  if (ISOLATED) {
    assertSafeTestDatabase(process.env)
    if (process.env.NODE_ENV !== 'test') throw new Error('Isolated confirmed billing fixture requires NODE_ENV=test')
    if (process.env.PAYMENT_GATEWAY_ENABLED === 'true') throw new Error('Payment gateway must remain disabled')
    if (fs.existsSync(FIXTURE_FILE)) throw new Error('Isolated confirmed billing fixture file already exists')
    return
  }
  const host = String(process.env.DB_HOST ?? '').toLowerCase()
  if (process.env.NODE_ENV !== 'uat') throw new Error('Confirmed billing fixture requires NODE_ENV=uat')
  if (process.env.DB_NAME !== EXPECTED_DATABASE) throw new Error('Confirmed billing fixture requires the exact persistent UAT database')
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Confirmed billing fixture requires localhost PostgreSQL')
  if (process.env.ALLOW_TEST_DB_RESET === 'true' || process.env.TEST_NOW_ISO) throw new Error('Test reset flags and test clocks are forbidden')
  if (process.env.PAYMENT_GATEWAY_ENABLED === 'true') throw new Error('Payment gateway must remain disabled')
  if (fs.existsSync(FIXTURE_FILE)) throw new Error('Confirmed billing UAT fixture already exists; refusing to duplicate it')
}

function context(actor: any, clinic: any, branch: any, roles: string[], permissions = ownerPermissions): AuthContext {
  return {
    user: { id: actor.id, username: actor.username, email: actor.email, name: actor.display_name, initials: 'U', status: 'ACTIVE' },
    clinic: { id: clinic.id, name: clinic.name }, branches: [{ id: branch.id, name: branch.name }], roles, permissions,
  }
}

function cairoLocal(value: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(value).map((part) => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

async function main() {
  assertSafeTarget()
  const now = ISOLATED && process.env.TEST_NOW_ISO ? new Date(process.env.TEST_NOW_ISO) : new Date()
  if (Number.isNaN(now.getTime())) throw new Error('Invalid controlled test clock')
  const today = localDateAt(now, 'Africa/Cairo')
  const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first()
  const branch = await db('branches').where({ clinic_id: clinic?.id, code: 'MAIN' }).first()
  const owner = await db('users').where({ clinic_id: clinic?.id, username: 'owner' }).first()
  const reception = await db('users').where({ clinic_id: clinic?.id, username: 'reception' }).first()
  let doctorUser = await db('users').where({ clinic_id: clinic?.id, username: 'dr.safi' }).first()
  let doctor = await db('doctor_profiles as profile').select('profile.*')
    .join('employees as employee', 'employee.id', 'profile.employee_id')
    .where({ 'profile.clinic_id': clinic?.id, 'employee.user_id': doctorUser?.id }).first()
  if (ISOLATED && clinic && branch && owner) {
    const userId = randomUUID()
    const employeeId = randomUUID()
    const doctorId = randomUUID()
    const scheduleVersionId = randomUUID()
    const username = `lifecycle.doctor.${userId.slice(0, 8)}`
    const password = process.env.DEV_TEAM_PASSWORD
    if (!password) throw new Error('DEV_TEAM_PASSWORD is required for the isolated lifecycle Doctor fixture')
    ;[doctorUser] = await db('users').insert({
      id: userId,
      clinic_id: clinic.id,
      username,
      email: `${username}@example.invalid`,
      display_name: 'Synthetic Lifecycle Doctor',
      password_hash: await bcrypt.hash(password, 4),
      status: 'ACTIVE',
    }).returning('*')
    await db('employees').insert({
      id: employeeId,
      clinic_id: clinic.id,
      user_id: userId,
      full_name: 'Synthetic Lifecycle Doctor',
      employment_status: 'ACTIVE',
    })
    await db('employee_branches').insert({ clinic_id: clinic.id, employee_id: employeeId, branch_id: branch.id })
    await db('user_branches').insert({ clinic_id: clinic.id, user_id: userId, branch_id: branch.id })
    const doctorRole = await db('roles').where({ clinic_id: clinic.id, code: 'DOCTOR' }).first()
    if (!doctorRole) throw new Error('DOCTOR role is missing from isolated lifecycle fixture')
    await db('user_roles').insert({ clinic_id: clinic.id, user_id: userId, role_id: doctorRole.id })
    ;[doctor] = await db('doctor_profiles').insert({
      id: doctorId,
      clinic_id: clinic.id,
      employee_id: employeeId,
      specialty: 'SYNTHETIC_TEST_ONLY',
      status: 'ACTIVE',
    }).returning('*')
    await db('doctor_schedule_versions').insert({
      id: scheduleVersionId,
      clinic_id: clinic.id,
      doctor_id: doctorId,
      effective_from: '2026-10-01',
      revision: 1,
      created_by: owner.id,
    })
    await db('doctor_weekly_intervals').insert([1, 4].map((weekdayIso) => ({
      clinic_id: clinic.id,
      schedule_version_id: scheduleVersionId,
      branch_id: branch.id,
      weekday_iso: weekdayIso,
      start_minute: 960,
      end_minute: 1320,
    })))
  }
  const service = await db('services').where({ clinic_id: clinic?.id, status: 'ACTIVE' }).orderBy('name').first()
  let additionalService = await db('services').where({ clinic_id: clinic?.id, status: 'ACTIVE', name: 'تركيب مؤقت' }).first()
  if (ISOLATED && clinic) {
    ;[additionalService] = await db('services').insert({
      clinic_id: clinic.id,
      name: `Synthetic approved additional treatment ${randomUUID().slice(0, 8)}`,
      category: 'RESTORATIVE',
      reference_price: '4000.00',
      pricing_mode: 'APPROVED_DEFAULT',
      pricing_unit: 'PER_TOOTH',
      status: 'ACTIVE',
    }).returning('*')
  }
  if (!clinic || !branch || !owner || !reception || !doctorUser || !doctor || !service || !additionalService) throw new Error('Persistent UAT base seed is incomplete')

  const ownerContext = context(owner, clinic, branch, ['OWNER'])
  const receptionContext = context(reception, clinic, branch, ['RECEPTION'])
  const doctorContext = context(doctorUser, clinic, branch, ['DOCTOR'], [
    'visits.view', 'visits.start', 'visits.edit', 'visits.complete', 'patients.view_clinical',
  ])
  const patientService = new PatientService(new KnexPatientRepository(db), new KnexPatientUnitOfWork(db), new PostgresPatientHistoryReader(db))
  const journey = createJourneyModule()
  const finance = createFinanceModule()
  const agreements = createAgreementModule()

  let phoneSequence = VARIANT === 'proof' ? 8210 : 8110
  async function patient(name: string) {
    const marker = VARIANT === 'proof' ? 'إثبات آلي' : 'مراجعة يدوية'
    const created = await patientService.create(ownerContext, { fullName: `تجريبي مؤكد — ${marker} — ${name}`, phone: `0100000${phoneSequence++}` })
    return created.patient.id as string
  }

  async function book(patientId: string, purpose: 'DENTAL_EXAM' | 'ORTHODONTIC_FOLLOW_UP') {
    const availability: any = await journey.nearestAvailability(ownerContext, { fromDate: today, doctorId: doctor.id, branchId: branch.id, purpose, lookahead: '30' })
    const slot = availability.slots[0]
    if (!slot) throw new Error('No valid doctor availability for persistent UAT')
    const appointment = await journey.createAppointment(ownerContext, {
      branchId: branch.id, patientId, doctorId: doctor.id, startsLocal: cairoLocal(new Date(slot.start)),
      source: 'RECEPTION', purpose, patientAgreed: true,
      idempotencyKey: `confirmed-billing-uat-${patientId}-${purpose}`,
    })
    const medicalSafety = await patientService.medicalSafety(doctorContext, patientId)
    if (medicalSafety.version === 0) {
      await patientService.saveMedicalSafety(doctorContext, patientId, { expectedVersion: 0, allergies: 'لا توجد حساسية معروفة — بيانات UAT تجريبية', questionnaire: {} })
    }
    return appointment
  }

  async function orthodonticCase(patientId: string, label: string) {
    const id = randomUUID()
    await db('orthodontic_cases').insert({
      id, clinic_id: clinic.id, patient_id: patientId, origin_branch_id: branch.id,
      responsible_doctor_id: doctor.id, diagnosis_summary: `${label} — بيانات UAT تجريبية`,
      actual_start_date: today, estimated_duration_months: 12, status: 'ACTIVE', created_by: owner.id,
    })
    return id
  }

  async function activateAgreement(patientId: string, caseId: string, paymentMode: 'FULL_PAYMENT' | 'DOWN_PAYMENT_INSTALLMENTS') {
    const input = paymentMode === 'FULL_PAYMENT'
      ? { paymentMode, dueBasis: 'CALENDAR_DATE', pricingMethod: 'AGREED_TOTAL', agreedTotal: '11700.00', downPaymentDueDate: today }
      : { paymentMode, dueBasis: 'QUALIFYING_ATTENDANCE', pricingMethod: 'FIXED_MONTHLY', agreedTotal: '11700.00', downPaymentAmount: '900.00', downPaymentDueDate: today, monthlyInstallmentCount: 12, monthlyInstallmentAmount: '900.00', finalPaymentAmount: '0.00', finalDueType: 'NONE' }
    if (ISOLATED) {
      const calculation = calculateAgreementSchedule(input)
      const agreementId = randomUUID(), versionId = randomUUID()
      await db.transaction(async (trx) => {
        await trx('orthodontic_financial_agreements').insert({ id: agreementId, clinic_id: clinic.id, branch_id: branch.id, patient_id: patientId, orthodontic_case_id: caseId, responsible_doctor_id: doctor.id, agreement_number: `LEGACY-PROOF-${agreementId.slice(0, 8)}`, status: 'ACTIVE', current_version: 1, activation_idempotency_key: `confirmed-billing-activate-${patientId}`, created_by: owner.id })
        await trx('orthodontic_agreement_versions').insert({ id: versionId, clinic_id: clinic.id, agreement_id: agreementId, version: 1, status: 'ACTIVE', currency: 'EGP', pricing_method: calculation.pricingMethod, payment_mode: calculation.paymentMode, due_basis: calculation.dueBasis, agreed_total: calculation.agreedTotal, down_payment_amount: calculation.downPaymentAmount, down_payment_due_date: calculation.downPaymentDueDate, down_payment_percentage: calculation.downPaymentPercentage, first_installment_date: calculation.firstInstallmentDate, monthly_installment_count: calculation.monthlyInstallmentCount, monthly_installment_amount: calculation.monthlyInstallmentAmount, monthly_anchor_day: calculation.monthlyAnchorDay, final_payment_amount: calculation.finalPaymentAmount, final_due_type: calculation.finalDueType, final_due_date: calculation.finalDueDate, final_milestone_code: calculation.finalMilestoneCode, submitted_for_review_by: owner.id, submitted_for_review_at: new Date(), acceptance_method: 'UAT_ADMINISTRATIVE_RECORD_ONLY', acceptance_reference: 'SYNTHETIC-CONFIRMED-BILLING-UAT', acceptance_recorded_by: owner.id, accepted_at: new Date(), approved_by: owner.id, approved_at: new Date(), activated_at: new Date(), acceptance_policy_status: 'LEGACY_WORKFLOW', created_by: owner.id })
        await trx('orthodontic_agreement_scope_items').insert({ clinic_id: clinic.id, agreement_version_id: versionId, service_id: service.id, description: 'نطاق تقويم تاريخي تجريبي للمراجعة', billing_relationship: 'INCLUDED_IN_AGREEMENT' })
        for (const row of calculation.rows) {
          const [obligation] = await trx('orthodontic_agreement_obligations').insert({ clinic_id: clinic.id, branch_id: branch.id, patient_id: patientId, agreement_id: agreementId, agreement_version_id: versionId, obligation_type: row.type, sequence: row.sequence, label: row.label, amount: row.amount, due_type: row.dueType, due_date: row.dueDate, milestone_code: row.milestoneCode }).returning('*')
          if (row.dueType !== 'ATTENDANCE') await trx('charges').insert({ clinic_id: clinic.id, patient_id: patientId, visit_id: null, service_line_id: null, doctor_id: null, service_id: null, service_name_snapshot: row.label, tooth_numbers: [], surfaces: [], source: 'AGREEMENT_OBLIGATION', agreement_obligation_id: obligation.id, amount: row.amount, finalized_at: new Date(), status: 'ACTIVE' })
        }
      })
      return (await agreements.patientAgreements(ownerContext, patientId)).agreements[0]
    }
    const draft: any = await agreements.createDraft(receptionContext, {
      patientId, orthodonticCaseId: caseId, branchId: branch.id, ...input,
      scopeItems: [{ serviceId: service.id, description: 'نطاق تقويم تجريبي معتمد للمراجعة', billingRelationship: 'INCLUDED_IN_AGREEMENT' }],
    })
    await agreements.submitReview(receptionContext, draft.id, { expectedVersion: 1 })
    await agreements.recordAcceptance(receptionContext, draft.id, { expectedVersion: 1, method: 'UAT_ADMINISTRATIVE_RECORD_ONLY', reference: 'SYNTHETIC-CONFIRMED-BILLING-UAT' })
    await agreements.activate(ownerContext, draft.id, { expectedVersion: 1, idempotencyKey: `confirmed-billing-activate-${patientId}` })
    return (await agreements.patientAgreements(ownerContext, patientId)).agreements[0]
  }

  async function pay(patientId: string, chargeId: string, amount: string, key: string, method: 'CARD' | 'INSTAPAY' = 'CARD') {
    return finance.postPayment(receptionContext, {
      patientId, branchId: branch.id, amount, method,
      externalReference: `SYNTHETIC-${key.toUpperCase()}`,
      allocations: [{ chargeId, amount }], idempotencyKey: key,
    })
  }

  const examBookingPatient = await patient('حجز كشف جديد للمراجعة اليدوية')
  const examBooking = await book(examBookingPatient, 'DENTAL_EXAM')

  const downPatient = await patient('مقدم تقويم بانتظار التحصيل')
  const downCase = await orthodonticCase(downPatient, 'اتفاق مقدم ودفعات')
  const downAgreement: any = await activateAgreement(downPatient, downCase, 'DOWN_PAYMENT_INSTALLMENTS')
  const downAppointment: any = await book(downPatient, 'ORTHODONTIC_FOLLOW_UP')
  const downArrived: any = await journey.checkIn(receptionContext, downAppointment.id, { expectedVersion: downAppointment.version })
  const downWaiting: any = await journey.markWaiting(receptionContext, downAppointment.id, { expectedVersion: downArrived.version })
  const downVisit: any = await journey.startVisit(doctorContext, downAppointment.id, { expectedVersion: downWaiting.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })
  const downCurrent: any = (await journey.listAppointments(doctorContext, { date: cairoLocal(new Date(downAppointment.plannedStartAt)).slice(0, 10) })).items.find((row: any) => row.id === downAppointment.id)
  const downCashier: any = await journey.sendVisitToCashier(doctorContext, downVisit.id, { expectedVisitVersion: downVisit.version, expectedAppointmentVersion: downCurrent.version })

  // Build cashier-handoff fixtures before leaving the Doctor with the one intentional active consultation.
  const examPaidPatient = await patient('كشف مدفوع جاهز للطبيب')
  const examPaidAppointment: any = await book(examPaidPatient, 'DENTAL_EXAM')
  const examArrived: any = await journey.checkIn(receptionContext, examPaidAppointment.id, { expectedVersion: examPaidAppointment.version, initialExamHistoryDecision: 'NO_PRIOR_COMPLETED_EXAM' })
  const examAccount: any = await finance.patientAccount(receptionContext, examPaidPatient)
  const examCharge = examAccount.outstandingCharges.find((row: any) => row.source === 'INITIAL_EXAMINATION')
  const examPayment: any = await pay(examPaidPatient, examCharge.id, '150.00', `confirmed-exam-${examPaidPatient}`)
  const examWaiting: any = await journey.markWaiting(receptionContext, examPaidAppointment.id, { expectedVersion: examArrived.version })
  const examVisit: any = await journey.startVisit(doctorContext, examPaidAppointment.id, { expectedVersion: examWaiting.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })

  const followUpPatient = await patient('متابعة تقويم مؤهلة لقسط واحد')
  const followUpCase = await orthodonticCase(followUpPatient, 'اتفاق حضور فعلي')
  const followUpAgreement: any = await activateAgreement(followUpPatient, followUpCase, 'DOWN_PAYMENT_INSTALLMENTS')
  const followUpDown = followUpAgreement.obligations.find((row: any) => row.type === 'DOWN_PAYMENT')
  await pay(followUpPatient, followUpDown.chargeId, '900.00', `confirmed-followup-down-${followUpPatient}`)
  const priorAppointment = randomUUID(), priorVisit = randomUUID()
  const priorDate = addLocalDays(today, VARIANT === 'proof' ? -8 : -7)
  const priorHour = VARIANT === 'proof' ? '03' : '02'
  const priorStart = new Date(`${priorDate}T${priorHour}:00:00.000Z`)
  await db.transaction(async (trx) => {
    await trx('appointments').insert({ id: priorAppointment, clinic_id: clinic.id, branch_id: branch.id, patient_id: followUpPatient, doctor_id: doctor.id, planned_start_at: priorStart, planned_end_at: new Date(priorStart.getTime() + 20 * 60_000), planned_duration_minutes: 20, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journey_state: 'COMPLETED', version: 1, idempotency_key: `confirmed-prior-${followUpPatient}`, created_by: owner.id })
    await trx('appointment_history').insert({ clinic_id: clinic.id, appointment_id: priorAppointment, event_type: 'CREATED', to_state: 'NOT_STARTED', actor_user_id: owner.id })
    await trx('visits').insert({ id: priorVisit, clinic_id: clinic.id, branch_id: branch.id, appointment_id: priorAppointment, patient_id: followUpPatient, doctor_id: doctor.id, reason: 'تركيب أولي تجريبي', status: 'COMPLETED', completion_type: 'NORMAL', version: 1, started_at: priorStart, ended_at: new Date(priorStart.getTime() + 20 * 60_000) })
    await trx('orthodontic_follow_up_notes').insert({ clinic_id: clinic.id, case_id: followUpCase, visit_id: priorVisit, author_doctor_id: doctor.id, main_note: 'تم التركيب الأولي — سجل UAT تجريبي', status: 'FINALIZED', version: 1, finalized_at: new Date(priorStart.getTime() + 20 * 60_000) })
  })
  const followUpAppointment: any = await book(followUpPatient, 'ORTHODONTIC_FOLLOW_UP')
  await db('follow_up_tasks').insert({
    clinic_id: clinic.id,
    branch_id: branch.id,
    patient_id: followUpPatient,
    source_visit_id: priorVisit,
    source_appointment_id: priorAppointment,
    preferred_doctor_id: doctor.id,
    linked_appointment_id: followUpAppointment.id,
    orthodontic_case_id: followUpCase,
    specialization: 'ORTHODONTICS',
    booking_purpose: 'ORTHODONTIC_FOLLOW_UP',
    request_source: 'DOCTOR_RECOMMENDATION',
    suggested_duration_minutes: 15,
    due_date: today,
    reason_type: 'CLINICAL_RECOMMENDATION',
    reason: 'استكمال حالة التقويم التجريبية المؤهلة',
    status: 'COMPLETED',
    created_by: doctorUser.id,
    completed_by: reception.id,
    completed_at: now,
  })

  const fullPatient = await patient('اتفاق تقويم مدفوع بالكامل')
  const fullCase = await orthodonticCase(fullPatient, 'اتفاق دفع كامل')
  const fullAgreement: any = await activateAgreement(fullPatient, fullCase, 'FULL_PAYMENT')
  const fullObligation = fullAgreement.obligations[0]
  const fullPayment: any = await pay(fullPatient, fullObligation.chargeId, '11700.00', `confirmed-full-${fullPatient}`)
  const fullAppointment: any = await book(fullPatient, 'ORTHODONTIC_FOLLOW_UP')

  const refundPatient = await patient('كشف مدفوع لم يتم واسترداده معلق')
  const refundAppointment: any = await book(refundPatient, 'DENTAL_EXAM')
  const refundArrived: any = await journey.checkIn(receptionContext, refundAppointment.id, { expectedVersion: refundAppointment.version, initialExamHistoryDecision: 'NO_PRIOR_COMPLETED_EXAM' })
  const refundAccount: any = await finance.patientAccount(receptionContext, refundPatient)
  const refundCharge = refundAccount.outstandingCharges.find((row: any) => row.source === 'INITIAL_EXAMINATION')
  const refundPayment: any = await pay(refundPatient, refundCharge.id, '150.00', `confirmed-refund-${refundPatient}`, 'INSTAPAY')
  const refundWaiting: any = await journey.markWaiting(receptionContext, refundAppointment.id, { expectedVersion: refundArrived.version })
  await journey.markLeftBeforeSeen(receptionContext, refundAppointment.id, { expectedVersion: refundWaiting.version, reason: 'PATIENT_REQUEST' })

  const payload = {
    environment: ISOLATED ? 'ISOLATED_TEST' : 'LOCAL_PERSISTENT_UAT', database: process.env.DB_NAME ?? EXPECTED_DATABASE, variant: VARIANT, createdAt: now.toISOString(), businessDate: today,
    branch: { id: branch.id, name: branch.name }, doctor: { id: doctor.id, userId: doctorUser.id, username: doctorUser.username }, additionalService: { id: additionalService.id, name: additionalService.name },
    examBooking: { patientId: examBookingPatient, appointmentId: examBooking.id, state: 'NOT_STARTED', expectedCharge: '150.00' },
    examPaid: { patientId: examPaidPatient, appointmentId: examPaidAppointment.id, visitId: examVisit.id, paymentId: examPayment.id, state: 'WITH_DOCTOR', expectedAdditionalDue: '0.00' },
    downPayment: { patientId: downPatient, caseId: downCase, serviceId: service.id, agreementId: downAgreement.id, agreementNumber: downAgreement.agreementNumber, appointmentId: downAppointment.id, visitId: downVisit.id, state: downCashier.appointment.journeyState, agreedTotal: '11700.00', dueNow: '900.00', remaining: '11700.00' },
    qualifyingFollowUp: { patientId: followUpPatient, caseId: followUpCase, agreementId: followUpAgreement.id, agreementNumber: followUpAgreement.agreementNumber, appointmentId: followUpAppointment.id, state: 'NOT_STARTED', settled: '900.00', remaining: '10800.00' },
    fullPayment: { patientId: fullPatient, caseId: fullCase, agreementId: fullAgreement.id, agreementNumber: fullAgreement.agreementNumber, appointmentId: fullAppointment.id, paymentId: fullPayment.id, settled: '11700.00', remaining: '0.00' },
    refund: { patientId: refundPatient, appointmentId: refundAppointment.id, paymentId: refundPayment.id, chargeId: refundCharge.id, state: 'LEFT_BEFORE_SEEN', refundable: '150.00' },
  }
  fs.mkdirSync(path.dirname(FIXTURE_FILE), { recursive: true, mode: 0o700 })
  fs.writeFileSync(FIXTURE_FILE, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  console.log(`CONFIRMED_BILLING_UAT_READY variant=${VARIANT} patients=6 agreements=3 date=${today}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}).finally(async () => db.destroy())
