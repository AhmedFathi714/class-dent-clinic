// Real pre-87 API creation -> upgrade -> current React/Express lifecycle regression.
// No production compatibility shim: the old application comes from its committed tree.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const cp = require('node:child_process'), assert = require('node:assert/strict')
const { randomUUID, randomBytes, createHash } = require('node:crypto')
const { createRequire } = require('node:module')
require('dotenv').config()
const backend = path.resolve(__dirname, '..'), frontend = path.resolve(backend, '../frontend')
const { Client } = require('pg'), knex = require('knex'), config = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')
const historicalRevision = '668ef5eebc87130dd8ca1c89628dab7ed55481a7'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'classdent-legacy-upgrade-'))
const evidence = process.env.LEGACY_EVIDENCE_ROOT || root
fs.mkdirSync(evidence, { recursive: true })
const old = path.join(root, 'backend'), name = `classdent_legacy_${randomBytes(8).toString('hex')}_test`
const password = randomBytes(24).toString('hex') + 'Aa1!'
const apiPort = 3338, webPort = 4198, base = `http://127.0.0.1:${apiPort}/api`, ui = `http://127.0.0.1:${webPort}`
const now = '2026-11-18T09:00:00Z'
const env = { ...process.env, NODE_ENV: 'test', CLASS_DENT_ENVIRONMENT: 'test', ALLOW_TEST_DB_RESET: 'true', RUN_DB_INTEGRATION: 'true', DB_NAME: name, TEST_DATABASE_NAME: name, PORT: String(apiPort), TEST_NOW_ISO: now, JWT_ACCESS_TTL: '15m', JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), JWT_REFRESH_SECRET: randomBytes(48).toString('hex'), DEV_OWNER_PASSWORD: password, DEV_TEAM_PASSWORD: password, DEV_RECEPTION_PASSWORD: password, PRIVATE_STORAGE_ROOT: path.join(root, 'private'), ALLOW_UNSCANNED_DOCUMENT_UPLOADS: 'false', FINANCE_EVIDENCE_ENCRYPTION_KEY: randomBytes(32).toString('base64'), SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', SMTP_FROM: '' }
let db, admin, server, web, browser, created = false
const results = []
const nativePrecision = process.env.LEGACY_NATIVE_PRECISION === 'true', chronology = []
function proc(args, cwd, variables, log) {
  const fd = fs.openSync(path.join(evidence, log), 'a')
  const child = cp.spawn(process.execPath, args, { cwd, env: variables, stdio: ['ignore', fd, fd] })
  fs.closeSync(fd); return child
}
async function stop(child) { if (child && child.exitCode === null && child.signalCode === null) { const exited = new Promise(r => child.once('exit', r)); child.kill('SIGTERM'); await exited } }
async function ready(url, child) { for (let i = 0; i < 120; i++) { if (child.exitCode !== null) throw Error('Isolated server exited'); try { if ((await fetch(url)).ok) return } catch {} await new Promise(r => setTimeout(r, 150)) } throw Error('Isolated server readiness failed') }
async function http(route, token, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const json = await res.json(); return { status: res.status, data: json.data, error: json.error }
}
async function ok(...args) { const res = await http(...args); assert.ok(res.status < 300, `${args[0]} ${res.status} ${res.error?.code}`); return res.data }
async function login(username) { return (await ok('/auth/login', null, { identifier: username, password })).accessToken }
async function snapshot() {
  const tables = (await db('information_schema.tables').where({ table_schema: 'public', table_type: 'BASE TABLE' }).pluck('table_name')).filter(t => !t.startsWith('knex_')).sort()
  const output = {}
  for (const t of tables) {
    const rows = (await db(t)).map(row => { if (t === 'orthodontic_cases') delete row.source_visit_id; return JSON.stringify(Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))) }).sort()
    output[t] = { count: rows.length, hash: createHash('sha256').update(JSON.stringify(rows)).digest('hex') }
  }
  return output
}
async function startCurrent() { server = proc(['--import', 'tsx', 'src/server.ts'], backend, env, 'current-api.log'); await ready(base + '/health/ready', server) }
async function nativePrecisionFixture(clinic, branch, owner, doctor, token, reception, label) {
  // Only this disposable fixture has a synthetic completed historical examination.
  // The competing new booking and case use real86 APIs and untouched DB defaults.
  // Sample a bounded natural scheduling race; never rewrite timestamps to get a hit.
  let offset = -1
  const originDay = env.TEST_NOW_ISO.slice(0, 10)
  for (let attempt = 0; attempt < 80; attempt++) {
    const date = new Date(originDay + 'T12:00:00Z'); date.setUTCDate(date.getUTCDate() + 7 * Math.floor(attempt / 18))
    const day = date.toISOString().slice(0, 10), hour = 13 + Math.floor((attempt % 18) / 2), minute = attempt % 2 ? '30' : '00'
    const patient = (await ok('/patients', reception, { fullName: `Synthetic native precision ${label} ${attempt}`, phone: `010065${label}${String(attempt).padStart(4, '0')}`, registrationBranchId: branch.id, idempotencyKey: randomUUID() })).patient
    const starts = new Date(Date.UTC(2024, label, attempt + 1, 10)), ends = new Date(+starts + 1800000)
    const [original] = await db('appointments').insert({ clinic_id: clinic.id, branch_id: branch.id, patient_id: patient.id, doctor_id: doctor.id, planned_start_at: starts, planned_end_at: ends, planned_duration_minutes: 30, purpose: 'DENTAL_EXAM', source: 'RECEPTION', journey_state: 'COMPLETED', created_by: owner.id, idempotency_key: randomUUID() }).returning('*')
    await db('visits').insert({ clinic_id: clinic.id, branch_id: branch.id, patient_id: patient.id, doctor_id: doctor.id, appointment_id: original.id, status: 'COMPLETED', started_at: starts, ended_at: ends, diagnosis: 'Synthetic previous completed examination' })
    const booking = () => ok('/appointments', reception, { patientId: patient.id, doctorId: doctor.id, branchId: branch.id, startsLocal: `${day}T${hour}:${minute}`, purpose: 'DENTAL_EXAM', source: 'RECEPTION', idempotencyKey: randomUUID() })
    const createCase = () => ok('/appointments/' + original.id + '/orthodontic-case', token, { diagnosisSummary: 'Synthetic native precision assessment' })
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    let bookingRequest, caseRequest
    if (offset < 0) { bookingRequest = booking(); await pause(-offset); caseRequest = createCase() }
    else { caseRequest = createCase(); if (offset) await pause(offset); bookingRequest = booking() }
    const [appointment, caseRow] = await Promise.all([bookingRequest, caseRequest])
    const facts = (await db.raw(`SELECT a.created_at::text AS appointment_time, c.created_at::text AS case_time,
      extract(epoch FROM (c.created_at-a.created_at))*1000000 AS microseconds,
      a.created_at <= c.created_at AND extract(epoch FROM (c.created_at-a.created_at))*1000000 < mod(extract(microseconds FROM c.created_at),1000) AS boundary
      FROM appointments a JOIN orthodontic_cases c ON c.clinic_id=a.clinic_id AND c.patient_id=a.patient_id
      WHERE a.id=? AND c.id=?`, [appointment.id, caseRow.id])).rows[0]
    // Sample the driver's lossy submillisecond boundary without altering either
    // stored timestamp. The production predicate compares only stored columns.
    console.log(JSON.stringify({ nativeTimestampAttempt: label, attempt, ...facts }))
    if (facts.boundary) {
      chronology.push({ appointmentId: appointment.id, caseId: caseRow.id, ...facts })
      if (day !== env.TEST_NOW_ISO.slice(0, 10)) {
        await stop(server); env.TEST_NOW_ISO = day + 'T09:00:00Z'
        server = proc(['--import', 'tsx', 'src/server.ts'], old, env, 'migration86-api.log'); await ready(base + '/health/ready', server)
      }
      return { patient, appointment, caseRow }
    }
    if (Number(facts.microseconds) < 0) offset = Math.max(-8, offset - 1)
    if (Number(facts.microseconds) > 900) offset = Math.min(8, offset + 1)
  }
  throw Error('No native submillisecond boundary sampled in80 attempts; browser gate NOT VERIFIED')
}
async function main() {
  assert.equal(process.env.ALLOW_TEST_DB_RESET, 'true')
  assert.notEqual(process.env.NODE_ENV, 'production')
  assertSafeTestDatabase(env)
  for (const port of [apiPort, webPort]) await new Promise((resolve, reject) => { const s = require('node:net').createServer(); s.once('error', reject); s.listen(port, '127.0.0.1', () => s.close(resolve)) })
  cp.execFileSync('tar', ['-xf', '-', '-C', root], { input: cp.execFileSync('git', ['archive', historicalRevision, 'backend'], { cwd: path.dirname(backend), maxBuffer: 32 * 1024 * 1024 }) })
  fs.symlinkSync(path.join(backend, 'node_modules'), path.join(old, 'node_modules'), 'dir')
  Object.assign(process.env, env)
  admin = new Client({ ...config.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' }); await admin.connect()
  assert.equal((await admin.query('select inet_server_port() port')).rows[0].port, Number(config.connection.port))
  await admin.query(`CREATE DATABASE "${name}"`); created = true
  db = knex({ ...config, connection: { ...config.connection, database: name } })
  assert.equal((await db.raw('select current_database() name')).rows[0].name, name)
  await db.migrate.latest({ directory: path.join(old, 'database/migrations') }); assert.equal((await db('knex_migrations')).length, 86)
  await db.seed.run({ directory: path.join(old, 'database/seeds') })
  const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first(), branch = await db('branches').where({ clinic_id: clinic.id, code: 'MAIN' }).first(), owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
  // Synthetic test-only schedule foundation; patient/appointment/clinical facts below use APIs.
  for (const username of ['dr.salma', 'dr.belal']) {
    const doctor = await db('doctor_profiles as d').join('employees as e', 'e.id', 'd.employee_id').join('users as u', 'u.id', 'e.user_id').where('u.username', username).select('d.id').first()
    const [schedule] = await db('doctor_schedule_versions').insert({ clinic_id: clinic.id, doctor_id: doctor.id, effective_from: '2026-11-01', revision: 20, created_by: owner.id }).returning('*')
    await db('doctor_weekly_intervals').insert([1, 2, 3, 4, 5, 6, 7].map(day => ({ clinic_id: clinic.id, schedule_version_id: schedule.id, branch_id: branch.id, weekday_iso: day, start_minute: 600, end_minute: 1320 })))
  }
  server = proc(['--import', 'tsx', 'src/server.ts'], old, env, 'migration86-api.log'); await ready(base + '/health/ready', server)
  const reception = await login('reception'), cases = []
  await ok('/finance/cash-days/open', reception, { branchId: branch.id, date: '2026-11-18', openingCash: '100.00' })
  for (const [i, username] of ['dr.salma', 'dr.salma', 'dr.belal'].entries()) {
    const doctor = await db('doctor_profiles as d').join('employees as e', 'e.id', 'd.employee_id').join('users as u', 'u.id', 'e.user_id').where('u.username', username).select('d.id').first(), token = await login(username)
    const precise = nativePrecision && i > 0 ? await nativePrecisionFixture(clinic, branch, owner, doctor, token, reception, i) : null
    const patient = precise?.patient || (await ok('/patients', reception, { fullName: `Synthetic legacy patient ${i}`, phone: `0100555122${i}`, registrationBranchId: branch.id, idempotencyKey: randomUUID() })).patient
    const appointment = precise?.appointment || await ok('/appointments', reception, { patientId: patient.id, doctorId: doctor.id, branchId: branch.id, startsLocal: `2026-11-18T${12 + i}:00`, purpose: 'DENTAL_EXAM', source: 'RECEPTION', idempotencyKey: randomUUID() })
    const route = '/appointments/' + appointment.id
    await ok('/patients/' + patient.id + '/medical-safety', token, { expectedVersion: 0, questionnaire: {} }, 'PUT')
    await ok(route + '/check-in', reception, { expectedVersion: appointment.version, initialExamHistoryDecision: precise ? 'PRIOR_COMPLETED_EXAM' : 'NO_PRIOR_COMPLETED_EXAM' })
    if (!precise) {
      const charge = await db('charges').where({ patient_id: patient.id }).first(); assert.equal(charge.amount, '150.00')
      await ok('/finance/payments', reception, { patientId: patient.id, branchId: branch.id, method: 'CASH', amount: '150.00', allocations: [{ chargeId: charge.id, amount: '150.00' }], idempotencyKey: randomUUID() })
    }
    const waiting = await ok(route + '/waiting', reception, { expectedVersion: (await db('appointments').where({ id: appointment.id }).first()).version })
    const visit = await ok(route + '/visits/start', token, { expectedVersion: waiting.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })
    const draft = await ok('/visits/' + visit.id + '/draft', token, { expectedVersion: visit.version, diagnosis: 'تقييم كشف صناعي قديم محفوظ', outcome: 'CONSULTATION_NO_PROCEDURE', needsFollowUp: false, serviceLines: [] }, 'PUT')
    const c = precise?.caseRow || await ok(route + '/orthodontic-case', token, { diagnosisSummary: 'Synthetic legacy orthodontic diagnosis' })
    const version = async () => (await db('orthodontic_cases').where({ id: c.id }).first()).version
    const diagnostic = await ok(route + '/orthodontic-diagnostics', token, { expectedCaseVersion: await version(), requestedStudy: 'Synthetic examination', clinicalReason: 'Synthetic clinical reason' })
    await ok(route + '/orthodontic-diagnostics/' + diagnostic.id + '/paper-results', token, { expectedCaseVersion: await version(), title: 'Synthetic paper result' })
    await ok(route + '/orthodontic-diagnostics/' + diagnostic.id + '/review', token, { expectedCaseVersion: await version(), findings: 'Synthetic preserved findings' })
    await ok(route + '/orthodontic-proposals', token, { expectedCaseVersion: await version(), proposedTreatment: 'Synthetic preserved clinical proposal', expectedDurationMonths: 12, followUpIntervalDays: 28, followUpDurationMinutes: 15 })
    await ok(route + '/orthodontic-case/progress', token, { expectedCaseVersion: await version(), clinicalProgressStatus: 'ACTIVE_TREATMENT', reason: 'Synthetic reviewed decision' })
    if (i === 0) await ok('/visits/' + visit.id + '/complete', token, { expectedVisitVersion: draft.version, expectedAppointmentVersion: (await db('appointments').where({ id: appointment.id }).first()).version })
    cases.push({ username, appointmentId: appointment.id, patientId: patient.id, visitId: visit.id, caseId: c.id })
  }
  await stop(server); server = null
  const before = await snapshot()
  await db.migrate.latest({ directory: path.join(backend, 'database/migrations') })
  assert.equal((await db('knex_migrations')).length, 87); assert.deepEqual(await snapshot(), before)
  const nullSources = Number((await db('orthodontic_cases').whereNull('source_visit_id').count('* as n').first()).n)
  assert.equal(nullSources, before.orthodontic_cases.count)
  for (const fact of chronology) {
    const stored = (await db.raw('SELECT a.created_at::text AS appointment_time, c.created_at::text AS case_time FROM appointments a, orthodontic_cases c WHERE a.id=? AND c.id=?', [fact.appointmentId, fact.caseId])).rows[0]
    assert.equal(stored.appointment_time, fact.appointment_time); assert.equal(stored.case_time, fact.case_time)
  }
  fs.writeFileSync(path.join(evidence, 'upgrade-integrity.json'), JSON.stringify({ tables: before, migrationCount: 87, nullSources, chronology, historicalRevision, unchanged: true }, null, 2))
  await startCurrent()
  web = proc(['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], frontend, { ...env, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}` }, 'browser-server.log'); await ready(ui + '/login', web)
  const { chromium, expect } = createRequire(path.join(frontend, 'package.json'))('@playwright/test')
  browser = await chromium.launch()
  for (const [index, fixture] of cases.slice(1).entries()) {
    const context = await browser.newContext({ locale: 'ar-EG' }), page = await context.newPage()
    page.setDefaultTimeout(10000)
    await page.goto(ui + '/login'); await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(fixture.username); await page.locator('input[type=password]').fill(password); await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click(); await page.waitForURL(/doctor/)
    await page.goto(ui + '/doctor/orthodontics/' + fixture.appointmentId)
    const action = index ? 'إيقاف الحالة' : 'إتمام الحالة إكلينيكيًا'
    const transition = async () => { await page.getByRole('button', { name: action, exact: true }).click(); await page.getByLabel('سبب التغيير *').fill('قرار اختبار صناعي'); const response = page.waitForResponse(r => r.url().endsWith('/orthodontic-case/progress') && r.request().method() === 'POST'); await page.getByRole('button', { name: 'حفظ الحالة', exact: true }).click(); return response }
    const immutable = await snapshot(), response = await transition()
    const result = { scenario: index ? 'legacy-discontinuation' : 'legacy-completion', expected: 409, actual: response.status(), case: (await db('orthodontic_cases').where({ id: fixture.caseId }).first()).status, visit: (await db('visits').where({ id: fixture.visitId }).first()).status, appointment: (await db('appointments').where({ id: fixture.appointmentId }).first()).journey_state }
    console.log(JSON.stringify(result)); results.push(result)
    await page.screenshot({ path: path.join(evidence, `legacy-${index}.png`), fullPage: true })
    if (response.status() !== 409) { await context.close(); continue }
    assert.equal((await response.json()).error.code, 'ORTHODONTIC_CASE_LEGACY_VISIT_UNRESOLVED')
    const after = await snapshot()
    for (const table of ['orthodontic_cases', 'visits', 'appointments', 'orthodontic_diagnostic_reviews', 'orthodontic_case_proposals', 'charges', 'payments', 'payment_allocations', 'clinical_executions', 'audit_logs']) assert.deepEqual(after[table], immutable[table], table)
    const error = page.getByRole('alert').filter({ hasText: 'غير محسوم' }); await expect(error).toBeVisible()
    await expect(error.getByRole('link', { name: 'استكمال وإنهاء الزيارة أولًا' })).toHaveAttribute('href', '/doctor/appointments/' + fixture.appointmentId)
    // A real API restart and page refresh must not erase the guard or clinical draft.
    await stop(server); await startCurrent(); await page.reload(); assert.equal((await transition()).status(), 409)
    await page.getByRole('alert').filter({ hasText: 'غير محسوم' }).getByRole('link').click()
    await expect(page.getByRole('textbox', { name: 'التشخيص / التقييم الإكلينيكي *', exact: true })).toHaveValue('تقييم كشف صناعي قديم محفوظ')
    await page.getByRole('button', { name: 'إنهاء الجلسة', exact: true }).click()
    const finish = page.waitForResponse(r => r.url().endsWith('/complete') && r.request().method() === 'POST')
    await page.getByRole('dialog').getByRole('button', { name: 'إنهاء الزيارة', exact: true }).click(); assert.equal((await finish).status(), 200)
    await page.waitForURL(/\/doctor(?:\?.*)?$/); await page.goto(ui + '/doctor/orthodontics/' + fixture.appointmentId)
    assert.equal((await transition()).status(), 200)
    const finalCase = await db('orthodontic_cases').where({ id: fixture.caseId }).first()
    assert.equal(finalCase.source_visit_id, null)
    assert.equal(finalCase.status, index ? 'CANCELLED' : 'COMPLETED')
    assert.equal(finalCase.clinical_progress_status, index ? 'DISCONTINUED' : 'COMPLETED')
    const finalVisit = await db('visits').where({ id: fixture.visitId }).first()
    assert.equal(finalVisit.status, 'COMPLETED'); assert.equal(finalVisit.diagnosis, 'تقييم كشف صناعي قديم محفوظ')
    assert.equal((await db('appointments').where({ id: fixture.appointmentId }).first()).journey_state, 'READY_FOR_CHECKOUT')
    assert.equal(Number((await db('audit_logs').where({ entity_id: fixture.caseId, action: 'ORTHODONTIC_CASE_PROGRESS_CHANGED' }).count('* as n').first()).n), 2)
    Object.assign(result, { rejectionImmutable: true, restartAndRefresh: 'PASS', visitRecovery: 'PASS', terminalAfterVisit: finalCase.status, sourceRemainsNull: true })
    await page.screenshot({ path: path.join(evidence, `legacy-${index}-finished.png`), fullPage: true }); await context.close()
  }
  const closed = cases[0], token = await login(closed.username)
  const comparison = await http('/appointments/' + closed.appointmentId + '/orthodontic-case/progress', token, { expectedCaseVersion: (await db('orthodontic_cases').where({ id: closed.caseId }).first()).version, clinicalProgressStatus: 'COMPLETED', reason: 'Synthetic closed legacy comparison' })
  assert.equal(comparison.status, 200); results.push({ scenario: 'closed-legacy-control', expected: 200, actual: comparison.status })
  const final = await snapshot()
  for (const table of ['charges', 'payments', 'payment_allocations', 'refunds', 'clinical_executions', 'orthodontic_agreement_obligations', 'orthodontic_diagnostic_reviews', 'orthodontic_case_proposals']) assert.deepEqual(final[table], before[table], table)
  fs.writeFileSync(path.join(evidence, 'reconciliation.json'), JSON.stringify({ before, after: final }, null, 2))
  assert.equal(final.visits.count, before.visits.count); assert.equal(final.orthodontic_cases.count, before.orthodontic_cases.count)
  assert.ok(results.every(r => r.actual === r.expected), 'Legacy terminal lifecycle bypass reproduced')
  console.log('PASS: upgrade, two real browser legacy recoveries, closed control, clinical and financial reconciliation')
}
main().catch(error => { console.error(error.message); process.exitCode = 1 }).finally(async () => {
  fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify(results, null, 2))
  await browser?.close(); await stop(web); await stop(server); await db?.destroy()
  if (created) { assert.ok(name.endsWith('_test')); await admin.query(`DROP DATABASE "${name}"`) }
  await admin?.end()
})
