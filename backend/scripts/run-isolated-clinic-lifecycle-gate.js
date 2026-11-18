require('dotenv').config()

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomBytes, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')
const { prepareTestMalwareScanner } = require('./test-malware-scanner-fixture')

const backendRoot = path.resolve(__dirname, '..')
const frontendRoot = path.resolve(backendRoot, '../frontend')
const apiPort = 3315
const webPort = 4176

function quoteIdentifier(value) { return `"${value.replaceAll('"', '""')}"` }
function start(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: 'inherit' })
  child.once('error', (error) => { throw error })
  return child
}
function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = start(command, args, options)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)))
  })
}
async function stop(child) {
  if (!child || child.exitCode !== null) return
  child.kill('SIGTERM')
  await new Promise((resolve) => { child.once('exit', resolve); setTimeout(resolve, 3000) })
  if (child.exitCode === null) child.kill('SIGKILL')
}
async function waitFor(url) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { const response = await fetch(url); if (response.ok) return } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}
async function count(db, table, where) {
  const row = await db(table).where(where).count({ count: '*' }).first()
  return Number(row?.count ?? 0)
}

async function verifyDatabaseIdentity(connection, databaseName) {
  const { rows: [identity] } = await connection('SELECT current_database() AS name, inet_server_port() AS port')
  if (identity.name !== databaseName || identity.port !== Number(baseConfig.connection.port)) {
    throw new Error('Isolated lifecycle database identity mismatch')
  }
}

async function seedReceptionHandoffBrowserFixtures(db, fixture) {
  const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first()
  const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
  const service = await db('services').where({ clinic_id: clinic.id, status: 'ACTIVE' }).orderBy('created_at').first()
  if (!clinic || !owner || !service) throw new Error('Reception handoff browser fixture references are incomplete')

  const foreignBranchId = randomUUID(), foreignPatientId = randomUUID()
  await db('branches').insert({ id: foreignBranchId, clinic_id: clinic.id, name: 'فرع اختبار عزل صناعي', code: `ISO_${foreignBranchId.slice(0, 8)}`, is_active: true })
  await db('patients').insert({ id: foreignPatientId, clinic_id: clinic.id, full_name: 'مريض فرع غير مصرح صناعي', phone: '01009999322', normalized_phone: '201009999322', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id })
  await db('patient_registration_origins').insert({ clinic_id: clinic.id, patient_id: foreignPatientId, branch_id: foreignBranchId, registered_by: owner.id, idempotency_key: `reception-handoff-foreign-${foreignPatientId}` })

  const start = new Date(`${fixture.businessDate}T00:00:00+03:00`)
  const scenarios = [
    { key: 'account', name: 'مريض تسليم حساب 321 صناعي', phone: '01009999321', amount: '121.00', olderAmount: '200.00', rawHandoffAmount: '999.00' },
    { key: 'zero', name: 'مريض تسليم حساب صفري صناعي', phone: '01009999320', amount: null, rawHandoffAmount: '888.00' },
  ]
  const result = { foreign: { patientId: foreignPatientId, patientName: 'مريض فرع غير مصرح صناعي' } }
  for (const [index, scenario] of scenarios.entries()) {
    const patientId = randomUUID(), appointmentId = randomUUID(), visitId = randomUUID()
    const plannedStart = new Date(start.getTime() + index * 30 * 60_000)
    const plannedEnd = new Date(plannedStart.getTime() + 30 * 60_000)
    await db('patients').insert({ id: patientId, clinic_id: clinic.id, file_number: `RH-${randomBytes(4).toString('hex')}`, full_name: scenario.name, phone: scenario.phone, normalized_phone: `2${scenario.phone}`, status: 'ACTIVE', created_by: owner.id, updated_by: owner.id })
    await db('appointments').insert({ id: appointmentId, clinic_id: clinic.id, branch_id: fixture.branch.id, patient_id: patientId, doctor_id: fixture.doctor.id, planned_start_at: plannedStart, planned_end_at: plannedEnd, planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'GENERAL_FOLLOW_UP', journey_state: 'READY_FOR_CHECKOUT', idempotency_key: `reception-handoff-browser-${scenario.key}-${patientId}`, created_by: owner.id })
    await db('visits').insert({ id: visitId, clinic_id: clinic.id, branch_id: fixture.branch.id, appointment_id: appointmentId, patient_id: patientId, doctor_id: fixture.doctor.id, status: 'COMPLETED', version: 1, administrative_handoff_note: 'رسالة تشغيلية صناعية آمنة', started_at: plannedStart, ended_at: plannedEnd })
    let oldestChargeId = null
    if (scenario.olderAmount) {
      const oldLineId = randomUUID()
      await db('visit_service_lines').insert({ id: oldLineId, clinic_id: clinic.id, visit_id: visitId, service_id: service.id, service_name_snapshot: 'استحقاق أقدم صناعي', reference_price: scenario.olderAmount, actual_charge: scenario.olderAmount, tooth_numbers: [], surfaces: [] })
      const [oldestCharge] = await db('charges').insert({ clinic_id: clinic.id, patient_id: patientId, visit_id: visitId, service_line_id: oldLineId, doctor_id: fixture.doctor.id, service_id: service.id, service_name_snapshot: 'استحقاق أقدم صناعي', amount: scenario.olderAmount, finalized_at: new Date(plannedStart.getTime() - 24 * 60 * 60_000), source: 'PERFORMED_SERVICE' }).returning('*')
      oldestChargeId = oldestCharge.id
    }
    if (scenario.amount) {
      const lineId = randomUUID()
      await db('visit_service_lines').insert({ id: lineId, clinic_id: clinic.id, visit_id: visitId, service_id: service.id, service_name_snapshot: 'خدمة تسليم صناعية', reference_price: scenario.amount, actual_charge: scenario.amount, tooth_numbers: [], surfaces: [] })
      await db('charges').insert({ clinic_id: clinic.id, patient_id: patientId, visit_id: visitId, service_line_id: lineId, doctor_id: fixture.doctor.id, service_id: service.id, service_name_snapshot: 'خدمة تسليم صناعية', amount: scenario.amount, finalized_at: plannedEnd, source: 'PERFORMED_SERVICE' })
    }
    const [handoff] = await db('reception_handoffs').insert({ clinic_id: clinic.id, branch_id: fixture.branch.id, visit_id: visitId, appointment_id: appointmentId, patient_id: patientId, doctor_id: fixture.doctor.id, diagnosis_summary: 'ملخص إداري صناعي', visit_summary: 'تسليم صناعي مكتمل', amount_due: scenario.rawHandoffAmount, payment_notes: 'ملاحظة مالية خام لا يجب عرضها', created_by: owner.id }).returning('*')
    result[scenario.key] = { patientId, patientName: scenario.name, appointmentId, visitId, handoffId: handoff.id, expected: scenario.amount ?? '0.00', oldestChargeId, rawHandoffAmount: scenario.rawHandoffAmount }
  }
  return result
}

async function seedDoctorAvailabilitySafetyBrowserFixture(db, fixture) {
  const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first()
  const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
  const doctor = await db('doctor_profiles').where({ clinic_id: clinic.id, id: fixture.doctor.id }).first()
  const employee = await db('employees').where({ clinic_id: clinic.id, id: doctor.employee_id }).first()
  if (!clinic || !owner || !doctor || !employee) throw new Error('Doctor availability browser fixture references are incomplete')

  let slot
  for (let offset = 1; offset <= 21 && !slot; offset += 1) {
    const candidate = new Date('2098-07-01T12:00:00Z')
    candidate.setUTCDate(candidate.getUTCDate() + offset)
    const date = candidate.toISOString().slice(0, 10)
    const weekdayIso = candidate.getUTCDay() || 7
    const version = await db('doctor_schedule_versions')
      .where({ clinic_id: clinic.id, doctor_id: doctor.id })
      .whereNull('cancelled_at')
      .andWhere('effective_from', '<=', date)
      .orderBy('effective_from', 'desc')
      .first()
    if (!version) continue
    const interval = await db('doctor_weekly_intervals')
      .where({ clinic_id: clinic.id, schedule_version_id: version.id, branch_id: fixture.branch.id, weekday_iso: weekdayIso })
      .andWhereRaw('end_minute - start_minute >= 60')
      .orderBy('start_minute')
      .first()
    if (interval) slot = { date, startMinute: Number(interval.start_minute) + 15 }
  }
  if (!slot) throw new Error('No synthetic future Doctor slot is available for the safety browser fixture')
  const hhmm = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  const startsLocal = `${slot.date}T${hhmm(slot.startMinute)}`
  const startsAt = new Date(`${startsLocal}:00+03:00`)
  const endsAt = new Date(startsAt.getTime() + 30 * 60_000)
  const patientId = randomUUID(), appointmentId = randomUUID()
  await db('patients').insert({ id: patientId, clinic_id: clinic.id, full_name: 'مريض أمان جدول الطبيب صناعي', phone: '01009999319', normalized_phone: '201009999319', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id })
  await db('appointments').insert({ id: appointmentId, clinic_id: clinic.id, branch_id: fixture.branch.id, patient_id: patientId, doctor_id: doctor.id, planned_start_at: startsAt, planned_end_at: endsAt, planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'DENTAL_EXAM', idempotency_key: `doctor-safety-browser-${appointmentId}`, created_by: owner.id })
  return {
    employeeId: employee.id,
    doctorId: doctor.id,
    patientId,
    appointmentId,
    appointmentVersion: 1,
    date: slot.date,
    exceptionStart: hhmm(slot.startMinute + 5),
    exceptionEnd: hhmm(slot.startMinute + 20),
  }
}

async function seedFractionalPaymentFixtures(db, fixture) {
  const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first()
  const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
  const services = await db('services').where({ clinic_id: clinic.id, status: 'ACTIVE' }).orderBy('created_at').orderBy('id').limit(2)
  if (!owner || services.length !== 2) throw new Error('Fractional payment fixture references are incomplete')
  const scenarios = [
    { key: 'full', charges: ['10.10', '20.20'], total: '30.30', payment: '30.30', allocated: ['10.10', '20.20'], remaining: '0.00', method: 'INSTAPAY', externalReference: 'SYNTHETIC-FRACTIONAL-3030' },
    { key: 'small', charges: ['0.10', '0.20'], total: '0.30', payment: '0.30', allocated: ['0.10', '0.20'], remaining: '0.00', method: 'CARD', externalReference: 'SYNTHETIC-FRACTIONAL-030' },
    { key: 'partial', charges: ['10.10', '20.20'], total: '30.30', payment: '30.29', allocated: ['10.10', '20.19'], remaining: '0.01', method: 'CASH', externalReference: null },
  ]
  const businessStart = new Date(`${fixture.businessDate}T08:00:00+03:00`).getTime()
  const results = []
  for (const [index, scenario] of scenarios.entries()) {
    const patientId = randomUUID(), appointmentId = randomUUID(), visitId = randomUUID()
    const plannedStart = new Date(businessStart - (index + 10) * 86_400_000)
    const plannedEnd = new Date(plannedStart.getTime() + 30 * 60_000)
    const phone = `0100999940${index}`
    await db('patients').insert({ id: patientId, clinic_id: clinic.id, file_number: `FR-${index + 1}`, full_name: `مريض تحصيل بالقروش صناعي ${index + 1}`, phone, normalized_phone: `2${phone}`, status: 'ACTIVE', created_by: owner.id, updated_by: owner.id })
    await db('patient_registration_origins').insert({ clinic_id: clinic.id, patient_id: patientId, branch_id: fixture.branch.id, registered_by: owner.id, idempotency_key: `fractional-origin-${patientId}` })
    await db('appointments').insert({ id: appointmentId, clinic_id: clinic.id, branch_id: fixture.branch.id, patient_id: patientId, doctor_id: fixture.doctor.id, planned_start_at: plannedStart, planned_end_at: plannedEnd, planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'GENERAL_FOLLOW_UP', journey_state: 'COMPLETED', idempotency_key: `fractional-appointment-${patientId}`, created_by: owner.id })
    await db('visits').insert({ id: visitId, clinic_id: clinic.id, branch_id: fixture.branch.id, appointment_id: appointmentId, patient_id: patientId, doctor_id: fixture.doctor.id, status: 'COMPLETED', started_at: plannedStart, ended_at: plannedEnd })
    const chargeIds = []
    for (const [order, amount] of scenario.charges.entries()) {
      const lineId = randomUUID()
      const service = services[order]
      const name = `استحقاق صناعي ${order + 1}`
      await db('visit_service_lines').insert({ id: lineId, clinic_id: clinic.id, visit_id: visitId, service_id: service.id, service_name_snapshot: name, reference_price: amount, actual_charge: amount, tooth_numbers: [], surfaces: [] })
      const [charge] = await db('charges').insert({ clinic_id: clinic.id, patient_id: patientId, visit_id: visitId, service_line_id: lineId, doctor_id: fixture.doctor.id, service_id: service.id, service_name_snapshot: name, amount, finalized_at: new Date(plannedEnd.getTime() - (1 - order) * 60_000), source: 'PERFORMED_SERVICE' }).returning('id')
      chargeIds.push(charge.id)
    }
    results.push({ ...scenario, patientId, chargeIds })
  }
  return results
}

async function reconcileFractionalPayments(db, scenarios, browserResults) {
  const reconciliation = []
  for (const scenario of scenarios) {
    const result = browserResults.find((row) => row.key === scenario.key)
    const payments = await db('payments').where({ patient_id: scenario.patientId })
    const [payment] = payments
    if (payments.length !== 1 || payment.id !== result?.paymentId || payment.status !== 'POSTED' || payment.amount !== scenario.payment || payment.method !== scenario.method || payment.external_reference !== scenario.externalReference || payment.idempotency_key !== result.idempotencyKey) {
      throw new Error(`Fractional ${scenario.key} payment did not reconcile`)
    }
    const allocations = await db('payment_allocations').where({ payment_id: payment.id }).select('id', 'charge_id', 'amount')
    const orderedAmounts = scenario.chargeIds.map((chargeId) => allocations.find((row) => row.charge_id === chargeId)?.amount)
    const allocationIds = allocations.map((row) => row.id).sort()
    const [allocationSum] = await db('payment_allocations').where({ payment_id: payment.id }).sum({ total: 'amount' })
    if (allocations.length !== scenario.allocated.length || orderedAmounts.some((amount, index) => amount !== scenario.allocated[index]) || allocationIds.join(',') !== result.allocationIds.sort().join(',') || allocationSum.total !== payment.amount) {
      throw new Error(`Fractional ${scenario.key} allocations did not reconcile`)
    }
    const balance = await db('patient_financial_balances').where({ patient_id: scenario.patientId }).first()
    const envelopes = await db('financial_recovery_envelopes').where({ resource_type: 'PATIENT', resource_id: scenario.patientId }).select('id', 'idempotency_key', 'status')
    if (balance?.outstanding_amount !== scenario.remaining || envelopes.length !== 1 || envelopes[0].id !== result.recoveryId || envelopes[0].idempotency_key !== result.idempotencyKey || envelopes[0].status !== 'COMPLETED') {
      throw new Error(`Fractional ${scenario.key} balance or recovery did not reconcile`)
    }
    const policy = await db('finance_refund_source_policies').where({ source_payment_id: payment.id, revision: 1 }).first()
    const expectedRestriction = { CASH: 'CASH_ONLY', INSTAPAY: 'INSTAPAY_ONLY', CARD: 'UNKNOWN' }[payment.method]
    if (policy?.restriction !== expectedRestriction || policy?.collection_method !== payment.method) {
      throw new Error(`Fractional ${scenario.key} source refund policy did not reconcile`)
    }
    reconciliation.push({ scenario: scenario.key, paymentRows: payments.length, paid: payment.amount, allocationRows: allocations.length, allocations: orderedAmounts, allocationTotal: allocationSum.total, balance: balance.outstanding_amount, recoveryEnvelopes: envelopes.length, preservedCommandKey: true, preservedExternalReference: true, refundRestriction: policy.restriction })
  }
  console.log(JSON.stringify({ fractionalPaymentReconciliation: reconciliation }))
}

async function reconcile(db, fixture, generalResult) {
  const generalAppointment = await db('appointments').where({ id: generalResult.appointmentId, patient_id: generalResult.patientId }).first()
  const generalVisit = await db('visits').where({ id: generalResult.visitId, patient_id: generalResult.patientId }).first()
  const generalCharge = await db('charges').where({ id: generalResult.chargeId, patient_id: generalResult.patientId }).first()
  const generalPayment = await db('payments').where({ id: generalResult.paymentId, patient_id: generalResult.patientId }).first()
  const generalPatient = await db('patients').where({ id: generalResult.patientId }).first()
  const allocationCount = await count(db, 'payment_allocations', { payment_id: generalResult.paymentId, charge_id: generalResult.chargeId })
  const pendingRequestCount = await count(db, 'finance_approval_requests', { id: generalResult.refundRequestId, status: 'PENDING' })
  const treatmentBillingUnit = await db('treatment_billing_units').where({ id: generalResult.billingUnitId, patient_id: generalResult.patientId, status: 'ACTIVE' }).first()
  const treatmentCharge = await db('charges as charge')
    .join('treatment_payment_terms as term', 'term.id', 'charge.treatment_payment_term_id')
    .where({ 'term.billing_unit_id': generalResult.billingUnitId, 'charge.source': 'TREATMENT_PAYMENT_TERM' })
    .select('charge.*').first()
  const treatmentPayment = await db('payments').where({ id: generalResult.treatmentPaymentId, patient_id: generalResult.patientId, status: 'POSTED' }).first()
  const treatmentExecution = await db('clinical_executions').where({ visit_id: generalResult.visitId, treatment_plan_item_id: treatmentBillingUnit?.treatment_plan_item_id }).first()
  const directPerformedCharges = await count(db, 'charges', { visit_id: generalResult.visitId, source: 'PERFORMED_SERVICE' })
  const waitingAfterRejectedStart = await db('appointments').where({ id: generalResult.occupancyAppointmentId }).first()
  const downAgreement = await db('orthodontic_financial_agreements').where({ id: fixture.downPayment.agreementId }).first()
  const activeVersion = await db('orthodontic_agreement_versions').where({ agreement_id: downAgreement.id, status: 'ACTIVE' }).first()
  const downLine = await db('visit_service_lines').where({ visit_id: fixture.downPayment.visitId }).first()
  const downService = await db('services').where({ id: fixture.downPayment.serviceId }).first()
  const coveredCount = await count(db, 'orthodontic_agreement_covered_services', { visit_service_line_id: downLine.id })
  const performedChargeCount = await count(db, 'charges', { service_line_id: downLine.id, source: 'PERFORMED_SERVICE' })
  const attachmentCount = await count(db, 'patient_attachments', { patient_id: fixture.downPayment.patientId, orthodontic_case_id: fixture.downPayment.caseId, availability_status: 'AVAILABLE' })
  const finalizedNoteCount = await count(db, 'orthodontic_follow_up_notes', { visit_id: fixture.downPayment.visitId, status: 'FINALIZED' })
  const planCountRow = await db('treatment_plans').where({ patient_id: fixture.downPayment.patientId }).whereIn('status', ['PROPOSED', 'IN_PROGRESS']).count({ count: '*' }).first()
  const planCount = Number(planCountRow?.count ?? 0)
  const planRevisionCount = Number((await db('treatment_plan_revisions as revision').join('treatment_plans as plan', 'plan.id', 'revision.treatment_plan_id').where({ 'plan.patient_id': fixture.downPayment.patientId }).count({ count: '*' }).first())?.count ?? 0)
  const followUpTaskCount = await count(db, 'follow_up_tasks', { source_visit_id: fixture.downPayment.visitId })
  const downObligations = await count(db, 'orthodontic_agreement_obligations', { agreement_id: fixture.downPayment.agreementId })
  const downPayments = await db('payments').where({ patient_id: fixture.downPayment.patientId, status: 'POSTED' }).sum({ amount: 'amount' }).first()
  const qualifyingObligations = await count(db, 'orthodontic_agreement_obligations', { agreement_id: fixture.qualifyingFollowUp.agreementId })

  const failures = []
  if (generalAppointment?.journey_state !== 'COMPLETED') failures.push('General appointment did not complete')
  if (generalVisit?.status !== 'COMPLETED') failures.push('General visit did not complete')
  if (!generalPatient?.file_number) failures.push('General patient file number was not issued at check-in')
  if (String(generalCharge?.amount) !== '150.00' || generalCharge?.source !== 'INITIAL_EXAMINATION') failures.push('General exam charge reconciliation failed')
  if (String(generalPayment?.amount) !== '150.00' || generalPayment?.status !== 'POSTED' || allocationCount !== 1) failures.push('General payment reconciliation failed')
  if (String(treatmentBillingUnit?.agreed_total) !== '4000.00' || String(treatmentCharge?.amount) !== '4000.00' || String(treatmentPayment?.amount) !== '4000.00') failures.push('General additional-treatment agreement or settlement reconciliation failed')
  if (!treatmentExecution || treatmentExecution.outcome !== 'COMPLETE' || directPerformedCharges !== 0) failures.push('General additional-treatment clinical execution or duplicate billing reconciliation failed')
  if (waitingAfterRejectedStart?.journey_state !== 'WAITING') failures.push('Concurrent Doctor start did not preserve the second patient in WAITING')
  if (pendingRequestCount !== 1) failures.push('Pending refund request was not preserved as non-financial review work')
  if (!activeVersion || downObligations !== 13 || String(downPayments?.amount ?? '0') !== '900.00') failures.push('Orthodontic agreement reconciliation failed')
  if (!downLine || downLine.service_id !== downService.id || String(downLine.reference_price) !== String(downService.reference_price)) failures.push('Catalog identity or price snapshot was not preserved')
  if (coveredCount !== 1 || performedChargeCount !== 0) failures.push('Agreement-covered performed service created an incorrect duplicate charge')
  if (attachmentCount !== 1 || finalizedNoteCount !== 1 || planCount !== 1 || planRevisionCount < 1 || followUpTaskCount !== 1) failures.push('Orthodontic clinical persistence reconciliation failed')
  if (qualifyingObligations !== 13) failures.push('Qualifying attendance obligation count is incorrect')
  if (failures.length) throw new Error(`Lifecycle database reconciliation failed: ${failures.join('; ')}`)

  console.log(JSON.stringify({
    general: { appointment: generalAppointment.journey_state, visit: generalVisit.status, examCharge: generalCharge.amount, examPayment: generalPayment.amount, additionalTreatmentCharge: treatmentCharge.amount, additionalTreatmentPayment: treatmentPayment.amount, clinicalExecution: treatmentExecution.outcome, duplicatePerformedCharges: directPerformedCharges, secondPatientAfterRejectedStart: waitingAfterRejectedStart.journey_state, refundRequest: 'PENDING' },
    orthodontic: { obligations: downObligations, settled: downPayments.amount, coveredServices: coveredCount, duplicatePerformedCharges: performedChargeCount, attachments: attachmentCount, finalizedNotes: finalizedNoteCount, activePlans: planCount, planRevisions: planRevisionCount, followUps: followUpTaskCount },
    persistentDatabaseChanged: false,
  }, null, 2))
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Lifecycle gate cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true to run the isolated lifecycle gate')
  const databaseName = `class_dent_lifecycle_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'class-dent-lifecycle-'))
  const scannerFixture = prepareTestMalwareScanner(temporaryRoot)
  const fixtureFile = path.join(temporaryRoot, 'fixture.json')
  const generalResultFile = path.join(temporaryRoot, 'general-result.json')
  const orthoResultFile = path.join(temporaryRoot, 'ortho-result.json')
  const fractionalResultFile = path.join(temporaryRoot, 'fractional-result.json')
  const environment = {
    ...process.env,
    NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true',
    DB_NAME: databaseName, TEST_DATABASE_NAME: databaseName, PORT: String(apiPort),
    JWT_ACCESS_SECRET: 'synthetic-lifecycle-access-secret-32-characters',
    JWT_REFRESH_SECRET: 'synthetic-lifecycle-refresh-secret-32-characters',
    JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL_DAYS: '7',
    FINANCE_EVIDENCE_ENCRYPTION_KEY: Buffer.alloc(32, 11).toString('base64'),
    DEV_OWNER_PASSWORD: 'SyntheticOwnerPassword1!', DEV_RECEPTION_PASSWORD: 'SyntheticReceptionPassword1!', DEV_TEAM_PASSWORD: 'SyntheticTeamPassword1!',
    PAYMENT_GATEWAY_ENABLED: 'false', TEST_NOW_ISO: '2026-10-19T09:00:00.000Z',
    PRIVATE_STORAGE_ROOT: path.join(temporaryRoot, 'private-storage'),
    ALLOW_UNSCANNED_DOCUMENT_UPLOADS: 'false', CLAMAV_BINARY: scannerFixture.binary, CLAMAV_DATABASE_DIRECTORY: scannerFixture.signatures,
    CONFIRMED_UAT_ISOLATED: 'true', CONFIRMED_UAT_VARIANT: 'proof', CONFIRMED_UAT_FIXTURE_FILE: fixtureFile,
    FULLSTACK_LIFECYCLE: 'true', FULLSTACK_BASE_URL: `http://127.0.0.1:${webPort}`,
    FULLSTACK_EVIDENCE_ROOT: path.join(temporaryRoot, 'evidence'), FULLSTACK_RESULT_PATH: orthoResultFile,
    FULLSTACK_GENERAL_RESULT_PATH: generalResultFile,
    FULLSTACK_FRACTIONAL_RESULT_PATH: fractionalResultFile,
  }
  assertSafeTestDatabase(environment)
  const maintenanceDatabase = process.env.DB_MAINTENANCE_NAME || 'postgres'
  const admin = new Client({ ...baseConfig.connection, database: maintenanceDatabase })
  let db, backend, frontend, created = false
  try {
    await admin.connect()
    await verifyDatabaseIdentity(admin.query.bind(admin), maintenanceDatabase)
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`)
    created = true
    db = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database: databaseName }, pool: { min: 0, max: 4 } })
    const verifyFixtureDatabase = () => verifyDatabaseIdentity(db.raw.bind(db), databaseName)
    await verifyFixtureDatabase()
    await db.migrate.latest()
    Object.assign(process.env, environment)
    await verifyFixtureDatabase()
    await db.seed.run()
    await verifyFixtureDatabase()
    await run('npm', ['exec', '--', 'tsx', 'scripts/seed-confirmed-billing-uat.ts'], { cwd: backendRoot, env: environment })
    const fixture = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'))
    await verifyFixtureDatabase()
    fixture.receptionHandoffBrowser = await seedReceptionHandoffBrowserFixtures(db, fixture)
    fixture.doctorAvailabilitySafetyBrowser = await seedDoctorAvailabilitySafetyBrowserFixture(db, fixture)
    if (process.env.OPERATIONAL_UI_ONLY !== 'true') fixture.fractionalPayments = await seedFractionalPaymentFixtures(db, fixture)
    const browserEnvironment = { ...environment, FULLSTACK_FIXTURE: JSON.stringify(fixture) }
    frontend = start('npm', ['exec', '--', 'vite', '--host', '127.0.0.1', '--port', String(webPort)], { cwd: frontendRoot, env: { ...browserEnvironment, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`, VITE_ENVIRONMENT_LABEL: 'بيئة اختبار معزولة — بيانات صناعية' } })
    backend = start('npm', ['exec', '--', 'tsx', 'src/server.ts'], { cwd: backendRoot, env: browserEnvironment })
    await Promise.all([waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`), waitFor(`http://127.0.0.1:${webPort}/login`)])
    await verifyFixtureDatabase()
    await run('npm', ['exec', '--', 'playwright', 'test', process.env.OPERATIONAL_UI_ONLY==='true'?'--config=playwright.operational-ui.config.ts':'--config=playwright.lifecycle.config.ts'], { cwd: frontendRoot, env: browserEnvironment })
    if(process.env.OPERATIONAL_UI_ONLY==='true') {
      const results=JSON.parse(fs.readFileSync(path.join(temporaryRoot,'evidence','operational-ui-result.json'),'utf8'))
      const exception=await db('doctor_schedule_exceptions').where({id:results.exceptionId}).first()
      const booking=await db('appointments').where({id:results.bookingId}).first()
      const withdrawnVersion=await db('doctor_schedule_versions').where({id:results.withdrawnVersionId}).first()
      const versionAudit=await db('audit_logs').where({entity_type:'DOCTOR_SCHEDULE',entity_id:results.withdrawnVersionId,action:'DOCTOR_SCHEDULE_VERSION_CANCELLED'}).first()
      if(!withdrawnVersion.cancelled_at||!versionAudit)throw new Error('Future schedule version withdrawal/audit reconciliation failed')
      const protectedOverride=await db('doctor_schedule_exceptions').where({id:results.protectedOverrideId}).first()
      const protectedBooking=await db('appointments').where({id:results.protectedBookingId}).first()
      if(protectedOverride.status!=='ACTIVE'||protectedOverride.version!==1||protectedBooking.version!==1||protectedBooking.outcome)throw new Error('Availability withdrawal did not preserve booking')
      const audits=await db('audit_logs').where({entity_type:'DOCTOR_SCHEDULE',entity_id:results.exceptionId}).select('action')
      if(exception.status!=='CANCELLED'||!booking||booking.outcome||!['DOCTOR_SCHEDULE_EXCEPTION_CREATED','DOCTOR_SCHEDULE_EXCEPTION_UPDATED','DOCTOR_SCHEDULE_EXCEPTION_CANCELLED'].every(action=>audits.some(row=>row.action===action)))throw new Error('Operational UI schedule/audit reconciliation failed')
      if(process.env.OPERATIONAL_UI_EVIDENCE_ROOT){fs.mkdirSync(process.env.OPERATIONAL_UI_EVIDENCE_ROOT,{recursive:true});for(const name of ['availability-wide.png','availability-narrow.png'])fs.copyFileSync(path.join(temporaryRoot,'evidence',name),path.join(process.env.OPERATIONAL_UI_EVIDENCE_ROOT,name))}
      console.log(JSON.stringify({operationalUiReconciliation:{exception:exception.status,bookingUnchanged:booking.version===1,mandatoryAuditActions:audits.length,persistentDatabaseChanged:false}}))
      return
    }
    const generalResult = JSON.parse(fs.readFileSync(generalResultFile, 'utf8'))
    await reconcile(db, fixture, generalResult)
    await reconcileFractionalPayments(db, fixture.fractionalPayments, JSON.parse(fs.readFileSync(fractionalResultFile, 'utf8')))
    if (process.env.FRACTIONAL_PAYMENT_EVIDENCE_ROOT) {
      const target = process.env.FRACTIONAL_PAYMENT_EVIDENCE_ROOT
      fs.mkdirSync(target, { recursive: true })
      for (const name of ['fractional-review.png', 'fractional-success.png', 'fractional-partial-success.png']) {
        fs.copyFileSync(path.join(environment.FULLSTACK_EVIDENCE_ROOT, name), path.join(target, name))
      }
    }
  } finally {
    await stop(backend)
    await stop(frontend)
    if (db) await db.destroy()
    if (created) {
      await verifyDatabaseIdentity(admin.query.bind(admin), maintenanceDatabase)
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName])
      await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`)
    }
    await admin.end().catch(() => undefined)
    fs.rmSync(temporaryRoot, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack || error.message || 'Lifecycle gate failed') : 'Lifecycle gate failed')
  process.exitCode = 1
})
