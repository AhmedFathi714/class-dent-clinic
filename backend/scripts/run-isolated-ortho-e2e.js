require('dotenv').config()

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')
const { prepareTestMalwareScanner } = require('./test-malware-scanner-fixture')

const backendRoot = path.resolve(__dirname, '..')
const frontendRoot = path.resolve(backendRoot, '../frontend')
const suppliesScenario = process.argv.includes('--supplies')
const fiberScenario = process.argv.includes('--fiber')
const apiPort = 3317
const webPort = 4177
const quoteIdentifier = (value) => `"${value.replaceAll('"', '""')}"`
const start = (command, args, options) => spawn(command, args, { ...options, stdio: 'inherit' })
const run = (command, args, options) => new Promise((resolve, reject) => {
  const child = start(command, args, options)
  child.once('error', reject)
  child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)))
})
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
async function baseFixture(db, database) {
  const clinic = await db('clinics').where({ name: 'Class Dent' }).first()
  const branch = await db('branches').where({ clinic_id: clinic.id }).orderBy('created_at').first()
  const doctor = await db('doctor_profiles as doctor')
    .select('doctor.id', 'employee.full_name as name')
    .join('employees as employee', function joinEmployee() { this.on('employee.id', '=', 'doctor.employee_id').andOn('employee.clinic_id', '=', 'doctor.clinic_id') })
    .join('users as user', function joinUser() { this.on('user.id', '=', 'employee.user_id').andOn('user.clinic_id', '=', 'employee.clinic_id') })
    .where({ 'doctor.clinic_id': clinic.id, 'user.username': 'dr.belal' }).first()
  const service = await db('services').where({ clinic_id: clinic.id, name: 'تقويم', status: 'ACTIVE' }).first()
  let additionalService = await db('services').where({ clinic_id: clinic.id, name: 'تركيب مؤقت', status: 'ACTIVE' }).first()
  let fiberService
  if (fiberScenario) {
    const [row] = await db('services').insert({ clinic_id: clinic.id, name: 'Fiber Post + حشو ليزر', category: 'RESTORATIVE', business_code: 'FIBER_POST_LASER_FILLING', reference_price: '1000.00', pricing_unit: 'PER_TOOTH', status: 'ACTIVE', pricing_mode: 'MANUAL_REQUIRED' }).returning('*')
    fiberService = { id: row.id, name: row.name }
    ;[additionalService] = await db('services').insert({ clinic_id: clinic.id, name: 'حشو مستقل — اختبار صناعي', category: 'RESTORATIVE', reference_price: '1221.00', pricing_unit: 'PER_TOOTH', status: 'ACTIVE', pricing_mode: 'MANUAL_REQUIRED' }).returning('*')
  }
  if (!clinic || !branch || !doctor || !service || !additionalService) throw new Error('Base UAT references are incomplete')
  const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
  await db('doctor_schedule_exceptions').insert({ clinic_id: clinic.id, doctor_id: doctor.id, branch_id: branch.id,
    exception_type: 'AVAILABLE_OVERRIDE', starts_at: '2026-10-23T18:30:00Z', ends_at: '2026-10-23T19:00:00Z',
    reason: 'Synthetic 30-minute availability for clinical-duration exception acceptance', created_by: owner.id })
  return { database, clinic: { id: clinic.id }, branch: { id: branch.id, name: branch.name }, doctor, fiberService, service: { id: service.id, name: service.name }, additionalService: { id: additionalService.id, name: additionalService.name } }
}
async function reconcile(db, result) {
  const patient = await db('patients').where({ id: result.patientId }).first()
  const appointment = await db('appointments').where({ id: result.appointmentId, patient_id: result.patientId }).first()
  const clinicalCase = await db('orthodontic_cases').where({ patient_id: result.patientId }).first()
  const agreement = await db('orthodontic_financial_agreements').where({ patient_id: result.patientId }).first()
  if (result.stage === 'ACCEPTANCE_POLICY_PENDING') {
    const version = agreement ? await db('orthodontic_agreement_versions').where({ agreement_id: agreement.id, version: agreement.current_version }).first() : null
    const obligations = agreement ? await db('orthodontic_agreement_obligations').where({ agreement_id: agreement.id }) : []
    const agreementCharges = agreement ? await db('charges').whereIn('agreement_obligation_id', obligations.map((row) => row.id)) : []
    const activationAudits = agreement ? await db('audit_logs').where({ entity_id: agreement.id }).whereIn('action', ['ORTHODONTIC_AGREEMENT_ACCEPTANCE_RECORDED', 'ORTHODONTIC_AGREEMENT_ACTIVATED']) : []
    const failures = []
    if (!patient?.file_number) failures.push('patient file number missing')
    if (!clinicalCase || clinicalCase.clinical_progress_status !== 'ACTIVE_TREATMENT') failures.push('clinical case did not enter active treatment')
    if (agreement?.status !== 'REVIEW') failures.push(`agreement status is ${agreement?.status ?? 'missing'}, expected REVIEW`)
    if (version?.acceptance_policy_status !== 'UNRESOLVED') failures.push('agreement version is not fail-closed for unresolved acceptance')
    if (!version?.clinical_proposal_id || !version?.clinical_proposal_version) failures.push('clinical proposal provenance missing')
    if (obligations.length || agreementCharges.length) failures.push('pending agreement created debt')
    if (activationAudits.length) failures.push('pending agreement recorded fabricated acceptance or activation')
    if (failures.length) throw new Error(`ORTHO-E2E pending-policy reconciliation failed: ${failures.join('; ')}`)
    console.log(JSON.stringify({ patientId: patient.id, clinicalProgress: clinicalCase.clinical_progress_status, agreement: agreement.status, acceptancePolicy: version.acceptance_policy_status, proposalVersion: version.clinical_proposal_version, obligations: 0, agreementCharges: 0, activationAudits: 0, persistentDatabaseChanged: false }, null, 2))
    return
  }
  const executions = Number((await db('clinical_executions').where({ patient_id: result.patientId }).count({ count: '*' }).first())?.count ?? 0)
  const payments = await db('payments').where({ patient_id: result.patientId, status: 'POSTED' }).sum({ total: 'amount' }).first()
  const performedCharges = Number((await db('charges').where({ patient_id: result.patientId, source: 'PERFORMED_SERVICE' }).count({ count: '*' }).first())?.count ?? 0)
  const attendanceEvents = Number((await db('orthodontic_obligation_due_events as event').join('orthodontic_agreement_obligations as obligation', function joinObligation() { this.on('obligation.id', '=', 'event.obligation_id').andOn('obligation.clinic_id', '=', 'event.clinic_id') }).where('obligation.agreement_id', agreement?.id).count({ count: '*' }).first())?.count ?? 0)
  const followUps = Number((await db('follow_up_tasks').where({ patient_id: result.patientId }).count({ count: '*' }).first())?.count ?? 0)
  const followUpAppointment = await db('appointments').where({ id: result.followUpAppointmentId, patient_id: result.patientId, purpose: 'ORTHODONTIC_FOLLOW_UP' }).first()
  const followUpVisit = await db('visits').where({ id: result.followUpVisitId, appointment_id: result.followUpAppointmentId, patient_id: result.patientId }).first()
  const additionalUnit = await db('treatment_billing_units').where({ id: result.additionalBillingUnitId, patient_id: result.patientId, agreed_total: '1221.00', status: 'ACTIVE' }).first()
  const additionalCharges = Number((await db('charges as charge').join('treatment_payment_terms as term', function joinTerm() { this.on('term.id', '=', 'charge.treatment_payment_term_id').andOn('term.clinic_id', '=', 'charge.clinic_id') }).where({ 'term.billing_unit_id': result.additionalBillingUnitId, 'charge.source': 'TREATMENT_PAYMENT_TERM', 'charge.amount': '1221.00' }).count({ count: '*' }).first())?.count ?? 0)
  const additionalExecution = await db('clinical_executions').where({ visit_id: result.followUpVisitId, treatment_billing_unit_id: result.additionalBillingUnitId, outcome: 'COMPLETE' }).first()
  const unapprovedItem = await db('treatment_plan_items').where({ treatment_plan_id: clinicalCase?.treatment_plan_id, description: result.unapprovedProposal, approval_status: 'PENDING' }).first()
  const unapprovedUnits = Number((await db('treatment_billing_units').where({ treatment_plan_item_id: unapprovedItem?.id }).count({ count: '*' }).first())?.count ?? 0)
  const overlappingAppointments = Number((await db('appointments as candidate').where({ 'candidate.doctor_id': followUpAppointment?.doctor_id }).whereNot('candidate.id', followUpAppointment?.id).whereNull('candidate.outcome').andWhere('candidate.planned_start_at', '<', followUpAppointment?.planned_end_at).andWhere('candidate.planned_end_at', '>', followUpAppointment?.planned_start_at).count({ count: '*' }).first())?.count ?? 0)
  const failures = []
  if (!patient?.file_number) failures.push('patient file number missing')
  if (appointment?.journey_state !== 'COMPLETED') failures.push('initial appointment not completed')
  if (!clinicalCase) failures.push('orthodontic case missing')
  if (agreement?.status !== 'ACTIVE') failures.push('agreement not active')
  if (executions < 2) failures.push('covered or additional clinical execution missing')
  if (String(payments?.total ?? '0') !== '3171.00') failures.push(`settled amount is ${payments?.total ?? '0'}, expected 3171.00`)
  if (performedCharges !== 0) failures.push('agreement-covered execution created a performed-service charge')
  if (attendanceEvents !== 1) failures.push(`attendance maturity count is ${attendanceEvents}`)
  if (followUps < 1) failures.push('follow-up task missing')
  if (!followUpAppointment) failures.push('orthodontic follow-up appointment missing')
  if (followUpAppointment?.journey_state !== 'COMPLETED') failures.push('orthodontic follow-up appointment not completed')
  if (followUpAppointment?.planned_duration_minutes !== 15) failures.push(`orthodontic follow-up duration is ${followUpAppointment?.planned_duration_minutes}, expected 15`)
  if (followUpVisit?.status !== 'COMPLETED') failures.push('same follow-up visit was not completed')
  if (!additionalUnit) failures.push('independent additional treatment billing unit missing')
  if (additionalCharges !== 1) failures.push(`additional treatment charge count is ${additionalCharges}, expected 1`)
  if (!additionalExecution) failures.push('additional treatment execution is not linked to the same follow-up visit and billing unit')
  if (!unapprovedItem) failures.push('unapproved clinical proposal missing')
  if (unapprovedUnits !== 0) failures.push('unapproved clinical proposal created a financial obligation')
  if (overlappingAppointments !== 0) failures.push(`follow-up appointment overlaps ${overlappingAppointments} active appointment(s)`)
  if (failures.length) throw new Error(`ORTHO-E2E-001 reconciliation failed: ${failures.join('; ')}`)
  console.log(JSON.stringify({ patientId: patient.id, appointment: appointment.journey_state, followUpAppointment: followUpAppointment?.journey_state, followUpDurationMinutes: followUpAppointment?.planned_duration_minutes, followUpVisit: followUpVisit?.status, agreement: agreement.status, executions, settled: payments.total, performedCharges, additionalCharges, unapprovedUnits, attendanceEvents, followUps, overlappingAppointments, persistentDatabaseChanged: false }, null, 2))
}
async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('ORTHO-E2E-001 cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true')
  const database = `class_dent_ortho_e2e_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'class-dent-ortho-e2e-'))
  const resultPath = path.join(temporaryRoot, 'result.json')
  const evidenceRoot = path.join(temporaryRoot, 'evidence')
  const scannerFixture = prepareTestMalwareScanner(temporaryRoot)
  const environment = { ...process.env, NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true', DB_NAME: database, TEST_DATABASE_NAME: database, PORT: String(apiPort), JWT_ACCESS_SECRET: 'synthetic-ortho-e2e-access-secret-32-characters', JWT_REFRESH_SECRET: 'synthetic-ortho-e2e-refresh-secret-32-characters', JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL_DAYS: '7', DEV_OWNER_PASSWORD: 'SyntheticOwnerPassword1!', DEV_RECEPTION_PASSWORD: 'SyntheticReceptionPassword1!', DEV_TEAM_PASSWORD: 'SyntheticTeamPassword1!', PAYMENT_GATEWAY_ENABLED: 'false', TEST_NOW_ISO: '2026-10-20T09:00:00.000Z', PRIVATE_STORAGE_ROOT: path.join(temporaryRoot, 'private-storage'), ALLOW_UNSCANNED_DOCUMENT_UPLOADS: 'false', CLAMAV_BINARY: scannerFixture.binary, CLAMAV_DATABASE_DIRECTORY: scannerFixture.signatures, ORTHO_E2E: 'true', ORTHO_E2E_BASE_URL: `http://127.0.0.1:${webPort}`, ORTHO_E2E_RESULT_PATH: resultPath, ORTHO_E2E_EVIDENCE_ROOT: evidenceRoot }
  assertSafeTestDatabase(environment)
  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  let db, backend, frontend, created = false
  try {
    await admin.connect()
    await admin.query(`CREATE DATABASE ${quoteIdentifier(database)}`)
    created = true
    db = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database }, pool: { min: 0, max: 4 } })
    await db.migrate.latest()
    Object.assign(process.env, environment)
    await db.seed.run()
    const fixture = await baseFixture(db, database)
    const browserEnvironment = { ...environment, ORTHO_E2E_FIXTURE: JSON.stringify(fixture) }
    frontend = start('npm', ['exec', '--', 'vite', '--host', '127.0.0.1', '--port', String(webPort)], { cwd: frontendRoot, env: { ...browserEnvironment, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`, VITE_ENVIRONMENT_LABEL: 'ORTHO-E2E-001 — قاعدة اختبار معزولة' } })
    backend = start('npm', ['exec', '--', 'tsx', 'src/server.ts'], { cwd: backendRoot, env: browserEnvironment })
    await Promise.all([waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`), waitFor(`http://127.0.0.1:${webPort}/login`)])
    await run('npm', ['exec', '--', 'playwright', 'test', '--config=playwright.ortho-e2e.config.ts', '--grep', fiberScenario ? 'Fiber Post multi-tooth' : suppliesScenario ? 'daily supplies request' : 'ORTHO-E2E-001 runs'], { cwd: frontendRoot, env: browserEnvironment })
    if (fiberScenario) {
      const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
      const items = await db('treatment_plan_items as i').join('treatment_plans as p', 'p.id', 'i.treatment_plan_id').where('p.patient_id', result.patientId).select('i.*')
      const units = await db('treatment_billing_units').where({ patient_id: result.patientId })
      const charges = await db('charges').where({ patient_id: result.patientId, source: 'TREATMENT_PAYMENT_TERM' })
      const executions = await db('clinical_executions').where({ treatment_plan_item_id: result.itemId }).orderBy('created_at')
      if (items.length !== 2 || units.length !== 2 || charges.length !== 2 || executions.length !== 2 || executions[0].outcome !== 'PARTIAL' || executions[1].outcome !== 'COMPLETE' || items.find(i=>i.id===result.itemId)?.execution_status !== 'COMPLETED') throw new Error('Fiber clinical/financial reconciliation failed')
      if ((await db('services').where({ id: fixture.fiberService.id }).first()).reference_price !== '1000.00') throw new Error('Fiber reference price changed')
      if (charges.map(c=>c.amount).sort().join(',') !== '1000.00,1221.00' || units.map(u=>u.agreed_total).sort().join(',') !== '1000.00,1221.00') throw new Error('Fiber authorized amount mismatch')
      fs.writeFileSync(path.join(evidenceRoot, 'fiber-reconciliation.json'), JSON.stringify({ items: 2, billingUnits: 2, charges: charges.map(c=>c.amount), executionOutcomes: executions.map(e=>e.outcome), referencePrice: '1000.00', noImplicitFanout: true, persistentDatabaseChanged: false }, null, 2))
      console.log('FIBER_RECONCILIATION_PASS items=2 units=2 charges=2 executions=PARTIAL,COMPLETE referencePrice=1000.00')
    } else if (suppliesScenario) {
      const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
      const request = await db('inventory_supply_requests').where({ id: result.requestId }).first()
      const line = await db('inventory_supply_lines').where({ request_id: request.id }).first()
      const balance = await db('inventory_balances').where({ branch_id: request.branch_id, item_id: line.item_id }).first()
      if (request.status !== 'PARTIALLY_ISSUED' || line.requested_quantity !== '8.000' || line.issued_quantity !== '4.000' || line.returned_quantity !== '2.000' || balance.quantity !== '8.000') throw new Error('Daily supplies reconciliation failed')
      console.log('DAILY_SUPPLIES_RECONCILIATION_PASS requested=8 issued=4 returned=2 stock=8 persistentDatabaseChanged=false')
    } else await reconcile(db, JSON.parse(fs.readFileSync(resultPath, 'utf8')))
    const evidenceTarget = process.env.ORTHO_E2E_EVIDENCE_TARGET
      ? path.resolve(process.env.ORTHO_E2E_EVIDENCE_TARGET)
      : path.resolve(backendRoot, '../.uat-evidence/ortho-e2e-001', new Date().toISOString().replaceAll(':', '-'))
    fs.mkdirSync(path.dirname(evidenceTarget), { recursive: true })
    fs.cpSync(evidenceRoot, evidenceTarget, { recursive: true })
    console.log(`ORTHO_E2E_EVIDENCE=${evidenceTarget}`)
  } finally {
    await stop(backend); await stop(frontend)
    if (db) await db.destroy()
    if (created) { await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [database]); await admin.query(`DROP DATABASE ${quoteIdentifier(database)}`) }
    await admin.end().catch(() => undefined)
    if (process.exitCode) console.error(`ORTHO_E2E_ARTIFACTS_RETAINED=${temporaryRoot}`)
    else fs.rmSync(temporaryRoot, { recursive: true, force: true })
  }
}
main().catch((error) => { console.error(error instanceof Error ? error.stack || error.message : error); process.exitCode = 1 })
