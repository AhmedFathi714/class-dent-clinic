require('dotenv').config()

const { randomBytes, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')

const backendRoot = path.resolve(__dirname, '..')
const frontendRoot = path.resolve(backendRoot, '../frontend')
const apiPort = 3313
const webPort = 4174

function quoteIdentifier(value) { return `"${value.replaceAll('"', '""')}"` }
function start(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: 'inherit' })
  child.once('error', (error) => { throw error })
  return child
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
function runPlaywright(environment) {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', ['exec', '--', 'playwright', 'test', '--config=playwright.fullstack.config.ts'], { cwd: frontendRoot, env: environment, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Full-stack Playwright exited with code ${code}`)))
  })
}

async function seedFixture(db, databaseName) {
  const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first()
  const branch = await db('branches').where({ clinic_id: clinic.id, code: 'MAIN' }).first()
  const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
  const doctor = await db('doctor_profiles').where({ clinic_id: clinic.id, status: 'ACTIVE' }).first()
  const services = await db('services').insert([
    { clinic_id: clinic.id, name: `Synthetic approved finance treatment ${randomBytes(4).toString('hex')}`, category: 'GENERAL', reference_price: '2500.00', pricing_mode: 'APPROVED_DEFAULT', pricing_unit: 'PER_CASE', status: 'ACTIVE' },
    { clinic_id: clinic.id, name: `Synthetic approved finance follow-up ${randomBytes(4).toString('hex')}`, category: 'GENERAL', reference_price: '500.00', pricing_mode: 'APPROVED_DEFAULT', pricing_unit: 'PER_CASE', status: 'ACTIVE' },
  ]).returning('*')
  const patient04 = randomUUID(), patient05 = randomUUID(), patientRequests = randomUUID(), patientRefund = randomUUID(), patientBilling = randomUUID()
  await db('patients').insert([
    { id: patient04, clinic_id: clinic.id, file_number: `FS4-${randomBytes(4).toString('hex')}`, full_name: 'Synthetic Finance Gate Patient', phone: '01000000741', normalized_phone: '201000000741', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
    { id: patient05, clinic_id: clinic.id, file_number: `FS5-${randomBytes(4).toString('hex')}`, full_name: 'Synthetic Agreement Gate Patient', phone: '01000000751', normalized_phone: '201000000751', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
    { id: patientRequests, clinic_id: clinic.id, file_number: `FSR-${randomBytes(4).toString('hex')}`, full_name: 'Synthetic Request Semantics Patient', phone: '01000000761', normalized_phone: '201000000761', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
    { id: patientRefund, clinic_id: clinic.id, file_number: `FSF-${randomBytes(4).toString('hex')}`, full_name: 'Synthetic Exact Refund Patient', phone: '01000000771', normalized_phone: '201000000771', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
    { id: patientBilling, clinic_id: clinic.id, file_number: `FSB-${randomBytes(4).toString('hex')}`, full_name: 'Synthetic Treatment Billing Patient', phone: '01000000781', normalized_phone: '201000000781', status: 'ACTIVE', created_by: owner.id, updated_by: owner.id },
  ])
  const start = new Date('2026-10-15T09:00:00.000Z')
  const billingStart = new Date('2026-10-14T09:00:00.000Z')
  const billingAppointmentId = randomUUID(), billingVisitId = randomUUID()
  await db('appointments').insert({ id: billingAppointmentId, clinic_id: clinic.id, branch_id: branch.id, patient_id: patientBilling, doctor_id: doctor.id, planned_start_at: billingStart, planned_end_at: new Date(billingStart.getTime() + 1800000), planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'DENTAL_EXAM', journey_state: 'COMPLETED', idempotency_key: `fullstack-billing-${patientBilling}`, created_by: owner.id })
  await db('visits').insert({ id: billingVisitId, clinic_id: clinic.id, branch_id: branch.id, appointment_id: billingAppointmentId, patient_id: patientBilling, doctor_id: doctor.id, status: 'COMPLETED', version: 1, started_at: billingStart, ended_at: billingStart })
  const [billingPlan] = await db('treatment_plans').insert({ clinic_id: clinic.id, patient_id: patientBilling, doctor_id: doctor.id, source_visit_id: billingVisitId, status: 'PROPOSED', version: 1, created_by: owner.id }).returning('*')
  const [billingItem] = await db('treatment_plan_items').insert({ clinic_id: clinic.id, treatment_plan_id: billingPlan.id, service_id: services[0].id, description: 'Synthetic ordinary accepted treatment', sequence: 1, status: 'PROPOSED', priority: 'NORMAL', estimated_cost: '2500.00', approval_status: 'PENDING', execution_status: 'PLANNED' }).returning('*')
  const [billingItemTwo] = await db('treatment_plan_items').insert({ clinic_id: clinic.id, treatment_plan_id: billingPlan.id, service_id: services[1].id, description: 'Synthetic second approved treatment', sequence: 2, status: 'PROPOSED', priority: 'NORMAL', estimated_cost: '500.00', approval_status: 'PENDING', execution_status: 'PLANNED' }).returning('*')
  const appointmentId = randomUUID(), visitId = randomUUID(), lineId = randomUUID()
  await db('appointments').insert({ id: appointmentId, clinic_id: clinic.id, branch_id: branch.id, patient_id: patient04, doctor_id: doctor.id, planned_start_at: start, planned_end_at: new Date(start.getTime() + 1800000), planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'TREATMENT_SESSION', journey_state: 'COMPLETED', idempotency_key: `fullstack-finance-${patient04}`, created_by: owner.id })
  await db('appointments').insert({ id: randomUUID(), clinic_id: clinic.id, branch_id: branch.id, patient_id: patientRefund, doctor_id: doctor.id, planned_start_at: new Date('2026-10-13T09:00:00.000Z'), planned_end_at: new Date('2026-10-13T09:30:00.000Z'), planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'DENTAL_EXAM', journey_state: 'COMPLETED', idempotency_key: `fullstack-refund-${patientRefund}`, created_by: owner.id })
  await db('visits').insert({ id: visitId, clinic_id: clinic.id, branch_id: branch.id, appointment_id: appointmentId, patient_id: patient04, doctor_id: doctor.id, status: 'COMPLETED', version: 1, started_at: start, ended_at: start })
  await db('visit_service_lines').insert({ id: lineId, clinic_id: clinic.id, visit_id: visitId, service_id: services[0].id, service_name_snapshot: 'Synthetic Finance Gate Service', reference_price: '1000.00', actual_charge: '1000.00', tooth_numbers: [], surfaces: [] })
  await db('charges').insert({ clinic_id: clinic.id, patient_id: patient04, visit_id: visitId, service_line_id: lineId, doctor_id: doctor.id, service_id: services[0].id, service_name_snapshot: 'Synthetic Finance Gate Service', amount: '1000.00', finalized_at: start, source: 'PERFORMED_SERVICE' })
  const caseId = randomUUID()
  await db('orthodontic_cases').insert({ id: caseId, clinic_id: clinic.id, patient_id: patient05, origin_branch_id: branch.id, responsible_doctor_id: doctor.id, diagnosis_summary: 'Synthetic orthodontic gate case', estimated_duration_months: 12, status: 'ACTIVE', created_by: owner.id })
  const requestCaseId = randomUUID()
  await db('orthodontic_cases').insert({ id: requestCaseId, clinic_id: clinic.id, patient_id: patientRequests, origin_branch_id: branch.id, responsible_doctor_id: doctor.id, diagnosis_summary: 'Synthetic request-list gate case', estimated_duration_months: 20, status: 'ACTIVE', created_by: owner.id })
  await db('cash_days').insert({ clinic_id: clinic.id, branch_id: branch.id, business_date: '2026-10-15', opening_cash: '0.00', status: 'OPEN', version: 1, opened_by: owner.id, opened_at: start })
  return { databaseName, clinicId: clinic.id, branchId: branch.id, patient04, patient05, patientRequests, patientRefund, patientBilling, billingItemId: billingItem.id, billingItemTwoId: billingItemTwo.id, caseId, requestCaseId, serviceIds: services.map((row) => row.id) }
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Full-stack gate cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true to run the isolated full-stack gate')
  const databaseName = `class_dent_fullstack_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const baseEnvironment = { ...process.env, NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true', DB_NAME: databaseName, TEST_DATABASE_NAME: databaseName, PORT: String(apiPort), JWT_ACCESS_SECRET: 'synthetic-fullstack-access-secret-32-characters', JWT_REFRESH_SECRET: 'synthetic-fullstack-refresh-secret-32-characters', JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL_DAYS: '7', DEV_OWNER_PASSWORD: 'SyntheticOwnerPassword1!', DEV_RECEPTION_PASSWORD: 'SyntheticReceptionPassword1!', DEV_TEAM_PASSWORD: 'SyntheticTeamPassword1!' }
  assertSafeTestDatabase(baseEnvironment)
  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  let db, backend, frontend, created = false
  try {
    await admin.connect(); await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`); created = true
    db = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database: databaseName }, pool: { min: 0, max: 4 } })
    await db.migrate.latest(); Object.assign(process.env, baseEnvironment); await db.seed.run()
    const fixture = await seedFixture(db, databaseName)
    const evidenceRoot = process.env.FULLSTACK_FINANCE_EVIDENCE_ROOT
      ? path.resolve(process.env.FULLSTACK_FINANCE_EVIDENCE_ROOT)
      : path.resolve(backendRoot, '../.uat-evidence/fin-ui-agreement-001', new Date().toISOString().replaceAll(':', '-'))
    fs.mkdirSync(evidenceRoot, { recursive: true })
    const fixtureEnvironment = { ...baseEnvironment, FULLSTACK_BASE_URL: `http://127.0.0.1:${webPort}`, FULLSTACK_FIXTURE: JSON.stringify(fixture), FULLSTACK_AGREEMENT_SCREENSHOT: path.join(evidenceRoot, 'owner-patient-account.png') }
    frontend = start('npm', ['exec', '--', 'vite', '--host', '127.0.0.1', '--port', String(webPort)], { cwd: frontendRoot, env: { ...fixtureEnvironment, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}` } })
    const initialNow = '2026-10-15T09:00:00.000Z'
    backend = start('npm', ['exec', '--', 'tsx', 'src/server.ts'], { cwd: backendRoot, env: { ...fixtureEnvironment, TEST_NOW_ISO: initialNow } })
    await Promise.all([waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`), waitFor(`http://127.0.0.1:${webPort}/login`)])
    await runPlaywright({ ...fixtureEnvironment, FULLSTACK_PHASE: 'INITIAL', FULLSTACK_NOW_ISO: initialNow })
    await stop(backend); backend = undefined
    const dueDateNow = '2026-11-30T09:00:00.000Z'
    backend = start('npm', ['exec', '--', 'tsx', 'src/server.ts'], { cwd: backendRoot, env: { ...fixtureEnvironment, TEST_NOW_ISO: dueDateNow } })
    await waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`)
    await runPlaywright({ ...fixtureEnvironment, FULLSTACK_PHASE: 'DUE_DATE', FULLSTACK_NOW_ISO: dueDateNow })
    const [agreement] = await db('orthodontic_financial_agreements').where({ patient_id: fixture.patient05 })
    const obligationCount = Number((await db('orthodontic_agreement_obligations').where({ agreement_id: agreement.id }).count({ count: '*' }).first()).count)
    const agreementChargeCount = Number((await db('charges').where({ patient_id: fixture.patient05, source: 'AGREEMENT_OBLIGATION' }).count({ count: '*' }).first()).count)
    const executionCount = Number((await db('finance_approval_requests').where({ patient_id: fixture.patient05, request_type: 'PAYMENT_REFUND', status: 'EXECUTED' }).count({ count: '*' }).first()).count)
    const task04ExecutionCount = Number((await db('finance_approval_requests').where({ patient_id: fixture.patient04, request_type: 'CREDIT_REFUND', status: 'EXECUTED' }).count({ count: '*' }).first()).count)
    const requestAgreement = await db('orthodontic_financial_agreements').where({ patient_id: fixture.patientRequests }).first()
    const requestObligationCount = Number((await db('orthodontic_agreement_obligations').where({ agreement_id: requestAgreement.id }).count({ count: '*' }).first()).count)
    const requestCount = Number((await db('finance_approval_requests').where({ patient_id: fixture.patientRequests, status: 'PENDING' }).count({ count: '*' }).first()).count)
    const exactRefundExecutionCount = Number((await db('finance_approval_requests').where({ patient_id: fixture.patientRefund, request_type: 'CREDIT_REFUND', status: 'EXECUTED' }).count({ count: '*' }).first()).count)
    const receipts = Number((await db('patient_credits').whereIn('patient_id', [fixture.patient04, fixture.patient05, fixture.patientRefund]).count({ count: '*' }).first()).count)
    if (obligationCount !== 13 || agreementChargeCount !== 13 || executionCount !== 1 || task04ExecutionCount !== 1 || exactRefundExecutionCount !== 1 || requestObligationCount !== 20 || requestCount !== 1 || receipts !== 4) throw new Error('Full-stack database reconciliation failed')
    console.log(`Full-stack reconciliation passed: obligations=${obligationCount}, requestListObligations=${requestObligationCount}, actualRequests=${requestCount}, canonicalCharges=${agreementChargeCount}, executedRefunds=${executionCount + task04ExecutionCount + exactRefundExecutionCount}, prepaymentReceipts=${receipts}`)
    console.log(`FIN_UI_AGREEMENT_EVIDENCE=${evidenceRoot}`)
  } finally {
    await stop(backend); await stop(frontend); if (db) await db.destroy()
    if (created) { await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName]); await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`) }
    await admin.end().catch(() => undefined)
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'Full-stack gate failed'); process.exitCode = 1 })
