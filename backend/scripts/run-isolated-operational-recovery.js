require('dotenv').config()
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID, randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const { Client } = require('pg')
const net = require('node:net')
const knex = require('knex')
const bcrypt = require('bcrypt')
const config = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')
const backendRoot = path.resolve(__dirname, '..')
const frontendRoot = path.resolve(backendRoot, '../frontend')
const apiPort = 3328, webPort = 4188
const start = (command, args, cwd, env) => spawn(command, args, { cwd, env, stdio: 'inherit' })
const run = (command, args, cwd, env) => new Promise((resolve, reject) => {
  const child = start(command, args, cwd, env)
  child.on('error', reject)
  child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Recovery subprocess failed: ${code}`)))
})
async function stop(child) {
  if (!child || child.exitCode !== null) return
  child.kill('SIGTERM')
  await new Promise(resolve => child.once('exit', resolve))
}
async function assertFreePort(port) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', () => reject(new Error(`Disposable runner port ${port} is already in use`)))
    probe.listen(port, '127.0.0.1', () => probe.close(resolve))
  })
}
async function ready(url, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error('Isolated application exited before readiness')
    try { if ((await fetch(url)).ok) return } catch {}
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('Isolated application readiness failed')
}
async function main() {
  if (process.env.ALLOW_TEST_DB_RESET !== 'true' || process.env.NODE_ENV === 'production') throw new Error('Explicit disposable test authorization required')
  await assertFreePort(apiPort); await assertFreePort(webPort)
  const name = `classdent_recovery_${randomBytes(8).toString('hex')}_test`
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'classdent-recovery-gate-'))
  const env = { ...process.env, NODE_ENV: 'test', CLASS_DENT_ENVIRONMENT: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true', DB_NAME: name, TEST_DATABASE_NAME: name, PORT: String(apiPort), JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), JWT_REFRESH_SECRET: randomBytes(48).toString('hex'), JWT_ACCESS_TTL: '15m', DEV_OWNER_PASSWORD: randomBytes(20).toString('hex') + 'Aa1!', DEV_TEAM_PASSWORD: randomBytes(20).toString('hex') + 'Aa1!', DEV_RECEPTION_PASSWORD: randomBytes(20).toString('hex') + 'Aa1!', FINANCE_EVIDENCE_ENCRYPTION_KEY: randomBytes(32).toString('base64'), PRIVATE_STORAGE_ROOT: path.join(root, 'storage'), ALLOW_UNSCANNED_DOCUMENT_UPLOADS: 'false', RECOVERY_FULLSTACK: 'true', RECOVERY_BASE_URL: `http://127.0.0.1:${webPort}` }
  // The browser uses fixed business dates while JWT timestamps use the real clock.
  env.JWT_ACCESS_TTL = '30d'
  assertSafeTestDatabase(env)
  const admin = new Client({ ...config.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  let db, backend, frontend, created = false
  try {
    await admin.connect(); await admin.query(`CREATE DATABASE "${name}"`); created = true
    db = knex({ ...config, connection: { ...config.connection, database: name } })
    const { rows: [identity] } = await db.raw('SELECT current_database() AS name, inet_server_port() AS port')
    if (identity.name !== name || identity.port !== Number(config.connection.port)) throw new Error('Disposable database identity mismatch')
    await db.migrate.latest(); Object.assign(process.env, env); await db.seed.run()
    const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first()
    const branch = await db('branches').where({ clinic_id: clinic.id, code: 'MAIN' }).first()
    const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
    const userId = randomUUID(), employeeId = randomUUID(), doctorId = randomUUID()
    await db('users').insert({ id: userId, clinic_id: clinic.id, username: 'recovery.doctor', email: 'recovery.doctor@example.invalid', display_name: 'طبيب استعادة صناعي', password_hash: await bcrypt.hash(env.DEV_TEAM_PASSWORD, 4), status: 'ACTIVE' })
    await db('employees').insert({ id: employeeId, clinic_id: clinic.id, user_id: userId, full_name: 'طبيب استعادة صناعي', employment_status: 'ACTIVE' })
    await db('employee_branches').insert({ clinic_id: clinic.id, employee_id: employeeId, branch_id: branch.id })
    await db('user_branches').insert({ clinic_id: clinic.id, user_id: userId, branch_id: branch.id })
    const role = await db('roles').where({ clinic_id: clinic.id, code: 'DOCTOR' }).first()
    await db('user_roles').insert({ clinic_id: clinic.id, user_id: userId, role_id: role.id })
    await db('doctor_profiles').insert({ id: doctorId, clinic_id: clinic.id, employee_id: employeeId, status: 'ACTIVE', specialty: 'SYNTHETIC_TEST_ONLY' })
    const fixtures = []
    for (const [index, date] of ['2026-11-16', '2026-11-17', '2026-11-17', '2026-11-18', '2026-11-19'].entries()) {
      const patientId = randomUUID(), appointmentId = randomUUID()
      await db('patients').insert({ id: patientId, clinic_id: clinic.id, full_name: `مريض استعادة صناعي ${index}`, phone: `0100777700${index}`, normalized_phone: `20100777700${index}`, created_by: owner.id, updated_by: owner.id, status: 'ACTIVE' })
      await db('appointments').insert({ id: appointmentId, clinic_id: clinic.id, branch_id: branch.id, patient_id: patientId, doctor_id: doctorId, planned_start_at: `${date}T${index === 2 ? '15' : '14'}:00:00Z`, planned_end_at: `${date}T${index === 2 ? '15' : '14'}:10:00Z`, planned_duration_minutes: 10, purpose: index === 2 ? 'ORTHODONTIC_FOLLOW_UP' : index >= 3 ? 'DENTAL_EXAM' : 'GENERAL_FOLLOW_UP', source: 'RECEPTION', journey_state: 'WAITING', created_by: owner.id, idempotency_key: randomUUID() })
      await db('patient_medical_safety').insert({ clinic_id: clinic.id, patient_id: patientId, version: 1, questionnaire: '{}', updated_by: userId, reviewed_by: userId, reviewed_at: `${date}T13:00:00Z` })
      if (index === 2) {
        const [plan] = await db('treatment_plans').insert({ clinic_id: clinic.id, patient_id: patientId, doctor_id: doctorId, created_by: userId }).returning('*')
        const [caseRow] = await db('orthodontic_cases').insert({ clinic_id: clinic.id, patient_id: patientId, origin_branch_id: branch.id, responsible_doctor_id: doctorId, treatment_plan_id: plan.id, diagnosis_summary: 'Synthetic final orthodontic course', clinical_progress_status: 'ACTIVE_TREATMENT', status: 'ACTIVE', created_by: userId }).returning('*')
        await db('orthodontic_case_proposals').insert({ clinic_id: clinic.id, case_id: caseRow.id, version: 1, proposed_treatment: 'Synthetic clinical proposal', expected_duration_months: 12, follow_up_interval_days: 28, follow_up_duration_minutes: 15, created_by_doctor_id: doctorId })
        for (let historyIndex = 1; historyIndex <= 12; historyIndex++) {
          const day = `2026-10-${String(historyIndex).padStart(2, '0')}`
          const [oldAppointment] = await db('appointments').insert({ clinic_id: clinic.id, branch_id: branch.id, patient_id: patientId, doctor_id: doctorId, planned_start_at: `${day}T14:00Z`, planned_end_at: `${day}T14:15Z`, planned_duration_minutes: 15, purpose: 'ORTHODONTIC_FOLLOW_UP', source: 'RECEPTION', journey_state: 'COMPLETED', created_by: owner.id, idempotency_key: randomUUID() }).returning('*')
          const [oldVisit] = await db('visits').insert({ clinic_id: clinic.id, branch_id: branch.id, patient_id: patientId, doctor_id: doctorId, appointment_id: oldAppointment.id, started_at: `${day}T14:00Z`, ended_at: `${day}T14:15Z`, status: 'COMPLETED' }).returning('*')
          await db('orthodontic_follow_up_notes').insert({ clinic_id: clinic.id, case_id: caseRow.id, visit_id: oldVisit.id, author_doctor_id: doctorId, main_note: `Synthetic historical note ${historyIndex}`, status: 'FINALIZED', finalized_at: `${day}T14:15Z` })
        }
      }
      let contextAppointmentId
      if (index === 4) {
        contextAppointmentId = randomUUID()
        await db('appointments').insert({ id: contextAppointmentId, clinic_id: clinic.id, branch_id: branch.id, patient_id: patientId, doctor_id: doctorId, planned_start_at: '2026-11-27T15:00:00Z', planned_end_at: '2026-11-27T15:10:00Z', planned_duration_minutes: 10, purpose: 'DENTAL_EXAM', source: 'RECEPTION', journey_state: 'NOT_STARTED', created_by: owner.id, idempotency_key: randomUUID() })
      }
      fixtures.push({ patientId, appointmentId, contextAppointmentId, name: `مريض استعادة صناعي ${index}` })
    }
    env.RECOVERY_FIXTURE = JSON.stringify(fixtures)
    frontend = start(process.execPath, [path.join(frontendRoot, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], frontendRoot, { ...env, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}` })
    await ready(`http://127.0.0.1:${webPort}/login`, frontend)
    for (const [phase, instant] of [
      ['OPEN', '2026-11-16T14:00:00Z'], ['RECOVER', '2026-11-17T14:00:00Z'], ['ORTHO', '2026-11-17T15:00:00Z'],
      ['CREATE_COMPLETE', '2026-11-18T14:00:00Z'], ['CREATE_DISCONTINUE', '2026-11-19T14:00:00Z'],
    ]) {
      const phaseEnv = { ...env, TEST_NOW_ISO: instant, RECOVERY_PHASE: phase }
      backend = start(process.execPath, ['--import', 'tsx', 'src/server.ts'], backendRoot, phaseEnv)
      await ready(`http://127.0.0.1:${apiPort}/api/health/ready`, backend)
      await run(process.execPath, [path.join(frontendRoot, 'node_modules/@playwright/test/cli.js'), 'test', '--config=playwright.operational-recovery.config.ts'], frontendRoot, phaseEnv)
      await stop(backend); backend = null
    }
    const visits = await db('visits').whereIn('patient_id', fixtures.map(row => row.patientId)).orderBy('started_at')
    if (visits.length !== 17 || visits.some(row => row.status !== 'COMPLETED')) throw new Error('Visit reconciliation failed')
    for (const table of ['charges', 'payments']) {
      const rows = await db(table).whereIn('patient_id', fixtures.map(row => row.patientId))
      if (rows.length) throw new Error(`Unexpected ${table} created by recovery`)
    }
    const caseRow = await db('orthodontic_cases').where({ patient_id: fixtures[2].patientId }).first()
    const notes = await db('orthodontic_follow_up_notes').where({ case_id: caseRow.id })
    const transitions = await db('audit_logs').where({ entity_id: caseRow.id, action: 'ORTHODONTIC_CASE_PROGRESS_CHANGED' })
    if (caseRow.status !== 'COMPLETED' || notes.length !== 13 || notes.some(row => row.status !== 'FINALIZED') || transitions.length !== 1) throw new Error('Case/note/audit reconciliation failed')
    console.log('Recovery reconciliation PASS: 5 new unique completed visits + 12 historical; 13 finalized notes; 1 explicit-follow-up case transition audit; zero Charges and Payments.')
    for (const [index, fixture] of fixtures.slice(3).entries()) {
      const source = await db('appointments').where({ id: fixture.appointmentId }).first()
      const [visit] = visits.filter(row => row.appointment_id === fixture.appointmentId)
      const creationCase = await db('orthodontic_cases').where({ patient_id: fixture.patientId }).first()
      const diagnostic = await db('orthodontic_diagnostic_requests').where({ case_id: creationCase.id, status: 'REVIEWED' }).first()
      const expected = index === 0 ? { status: 'COMPLETED', progress: 'COMPLETED' } : { status: 'CANCELLED', progress: 'DISCONTINUED' }
      if (source.purpose !== 'DENTAL_EXAM' || source.journey_state !== 'READY_FOR_CHECKOUT' || visit?.id !== creationCase.source_visit_id ||
        creationCase.status !== expected.status || creationCase.clinical_progress_status !== expected.progress || !diagnostic) throw new Error('Creation visit lifecycle reconciliation failed')
      const audits = await db('audit_logs').where({ entity_id: creationCase.id, action: 'ORTHODONTIC_CASE_PROGRESS_CHANGED' })
      const proposals = await db('orthodontic_case_proposals').where({ case_id: creationCase.id })
      const reviews = await db('orthodontic_diagnostic_reviews').where({ request_id: diagnostic.id })
      if (audits.length !== 2 || proposals.length !== 1 || reviews.length !== 1) throw new Error('Creation visit clinical record reconciliation failed')
      for (const table of ['clinical_executions', 'orthodontic_agreement_obligations']) {
        if (await db(table).where({ patient_id: fixture.patientId }).first()) throw new Error(`Unexpected ${table} created by case closure`)
      }
    }
    console.log('Creation visit reconciliation PASS: 2 linked completed dental examinations, 2 preserved reviews and proposals, 4 valid progress audit events, zero clinical executions or agreement obligations.')
    // Isolated representative historical inconsistency; the application must not repair it silently.
    const historicalPatient = randomUUID(), historicalAppointment = randomUUID()
    await db('patients').insert({ id: historicalPatient, clinic_id: clinic.id, full_name: 'حالة قديمة صناعية', phone: '01007777999', normalized_phone: '201007777999', created_by: owner.id, status: 'ACTIVE' })
    await db('appointments').insert({ id: historicalAppointment, clinic_id: clinic.id, branch_id: branch.id, patient_id: historicalPatient, doctor_id: doctorId, planned_start_at: '2026-11-17T16:00Z', planned_end_at: '2026-11-17T16:15Z', planned_duration_minutes: 15, purpose: 'ORTHODONTIC_FOLLOW_UP', source: 'RECEPTION', journey_state: 'READY_TO_RETURN_TO_DOCTOR', created_by: owner.id, idempotency_key: randomUUID() })
    await db('orthodontic_cases').insert({ clinic_id: clinic.id, patient_id: historicalPatient, origin_branch_id: branch.id, responsible_doctor_id: doctorId, diagnosis_summary: 'Synthetic historical inconsistent case', clinical_progress_status: 'COMPLETED', status: 'COMPLETED', created_by: userId })
    const [historicalVisit] = await db('visits').insert({ clinic_id: clinic.id, branch_id: branch.id, patient_id: historicalPatient, doctor_id: doctorId, appointment_id: historicalAppointment, started_at: '2026-11-17T16:00Z', status: 'DRAFT' }).returning('*')
    const beforeHistoricalRead = JSON.stringify(historicalVisit)
    const historyEnv = { ...env, TEST_NOW_ISO: '2026-11-17T16:00:00Z', RECOVERY_PHASE: 'STRANDED', RECOVERY_FIXTURE: JSON.stringify([...fixtures.slice(0, 2), { patientId: historicalPatient, appointmentId: historicalAppointment }]) }
    backend = start(process.execPath, ['--import', 'tsx', 'src/server.ts'], backendRoot, historyEnv)
    await ready(`http://127.0.0.1:${apiPort}/api/health/ready`, backend)
    await run(process.execPath, [path.join(frontendRoot, 'node_modules/@playwright/test/cli.js'), 'test', '--config=playwright.operational-recovery.config.ts'], frontendRoot, historyEnv)
    if (JSON.stringify(await db('visits').where({ id: historicalVisit.id }).first()) !== beforeHistoricalRead) throw new Error('Historical state was unexpectedly changed')
    console.log('Historical inconsistency PASS: explicit guidance, no silent repair.')
  } finally {
    await stop(backend); await stop(frontend)
    if (db) await db.destroy()
    if (created) { await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name]); await admin.query(`DROP DATABASE "${name}"`) }
    await admin.end(); fs.rmSync(root, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
