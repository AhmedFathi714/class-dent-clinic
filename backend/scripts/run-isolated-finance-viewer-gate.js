require('dotenv').config()

const { randomBytes, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const path = require('node:path')
const bcrypt = require('bcrypt')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')

const backendRoot = path.resolve(__dirname, '..')
const frontendRoot = path.resolve(backendRoot, '../frontend')
const apiPort = 3331
const webPort = 4181
const quoteIdentifier = (value) => `"${value.replaceAll('"', '""')}"`
const start = (command, args, options) => spawn(command, args, { ...options, stdio: 'inherit' })
async function stop(child) { if (!child || child.exitCode !== null) return; child.kill('SIGTERM'); await new Promise((resolve) => { child.once('exit', resolve); setTimeout(resolve, 3_000) }); if (child.exitCode === null) child.kill('SIGKILL') }
async function waitFor(url) { for (let attempt = 0; attempt < 100; attempt += 1) { try { const response = await fetch(url); if (response.ok) return } catch {} await new Promise((resolve) => setTimeout(resolve, 250)) } throw new Error(`Timed out waiting for ${url}`) }
function runPlaywright(environment) { return new Promise((resolve, reject) => { const child = spawn('npm', ['exec', '--', 'playwright', 'test', '--config=playwright.finance-viewer.config.ts'], { cwd: frontendRoot, env: environment, stdio: 'inherit' }); child.once('error', reject); child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Finance Viewer Playwright exited with code ${code}`))) }) }
function runFrontendBuild(environment) { return new Promise((resolve, reject) => { const child = spawn('npm', ['run', 'build'], { cwd: frontendRoot, env: environment, stdio: 'inherit' }); child.once('error', reject); child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Finance Viewer frontend build exited with code ${code}`))) }) }
const secret = () => `${randomBytes(32).toString('base64url')}Aa1`

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Finance Viewer gate cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true to run the isolated Finance Viewer gate')
  const databaseName = `class_dent_finance_viewer_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const ownerPassword = secret()
  const viewerPassword = secret()
  const environment = {
    ...process.env,
    NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true', DB_NAME: databaseName, TEST_DATABASE_NAME: databaseName,
    PORT: String(apiPort), JWT_ACCESS_SECRET: secret(), JWT_REFRESH_SECRET: secret(), JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL_DAYS: '7', BCRYPT_SALT_ROUNDS: '4',
    DEV_OWNER_PASSWORD: ownerPassword, DEV_RECEPTION_PASSWORD: secret(), DEV_TEAM_PASSWORD: secret(), FINANCE_VIEWER_PASSWORD: viewerPassword,
    FINANCE_VIEWER_BASE_URL: `http://127.0.0.1:${webPort}`, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
  }
  assertSafeTestDatabase(environment)
  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  let database
  let backend
  let frontend
  let created = false
  try {
    await admin.connect()
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`)
    created = true
    database = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database: databaseName }, pool: { min: 0, max: 4 } })
    await database.migrate.latest()
    Object.assign(process.env, environment)
    await database.seed.run()

    const clinic = await database('clinics').where({ code: 'CLASS_DENT' }).first()
    const branchA = await database('branches').where({ clinic_id: clinic.id, code: 'MAIN' }).first()
    const owner = await database('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
    const viewerRole = await database('roles').where({ clinic_id: clinic.id, code: 'FINANCE_VIEWER' }).first()
    const viewerId = randomUUID()
    const employeeId = randomUUID()
    const branchB = randomUUID()
    const patientId = randomUUID()
    const categoryId = randomUUID()
    const viewerUsername = `finance.viewer.${randomBytes(4).toString('hex')}`
    await database('branches').insert({ id: branchB, clinic_id: clinic.id, name: 'Viewer Branch B', code: `FVB_${randomBytes(3).toString('hex')}` })
    await database('users').insert({ id: viewerId, clinic_id: clinic.id, username: viewerUsername, email: `${viewerUsername}@example.invalid`, display_name: 'Synthetic Finance Viewer', password_hash: await bcrypt.hash(viewerPassword, 4), status: 'ACTIVE' })
    await database('employees').insert({ id: employeeId, clinic_id: clinic.id, user_id: viewerId, full_name: 'Synthetic Finance Viewer', employment_status: 'ACTIVE', created_by: owner.id, updated_by: owner.id })
    await database('employee_branches').insert([{ clinic_id: clinic.id, employee_id: employeeId, branch_id: branchA.id }, { clinic_id: clinic.id, employee_id: employeeId, branch_id: branchB }])
    await database('user_roles').insert({ clinic_id: clinic.id, user_id: viewerId, role_id: viewerRole.id })
    await database('user_branches').insert([{ clinic_id: clinic.id, user_id: viewerId, branch_id: branchA.id }, { clinic_id: clinic.id, user_id: viewerId, branch_id: branchB }])
    await database('patients').insert({ id: patientId, clinic_id: clinic.id, file_number: 'FV-TEST-001', full_name: 'Synthetic Viewer Patient', phone: '01000000001', normalized_phone: '201000000001', status: 'ACTIVE', created_by: owner.id })
    await database('patient_credits').insert({ id: randomUUID(), clinic_id: clinic.id, branch_id: branchA.id, patient_id: patientId, amount: '150.00', method: 'CARD', reference_number: `FV-${randomBytes(4).toString('hex')}`, idempotency_key: `fv-credit-${randomUUID()}`, status: 'POSTED', business_date: '2026-11-03', created_by: owner.id, occurred_at: '2026-11-03T10:00:00Z' })
    await database('expense_categories').insert({ id: categoryId, clinic_id: clinic.id, name: 'Synthetic Viewer Expense', status: 'ACTIVE' })
    await database('expenses').insert({ id: randomUUID(), clinic_id: clinic.id, branch_id: branchA.id, category_id: categoryId, amount: '25.00', method: 'CARD', description: 'Synthetic expense', status: 'POSTED', reference_number: `EXP-${randomBytes(4).toString('hex')}`, idempotency_key: `fv-expense-${randomUUID()}`, created_by: owner.id, occurred_at: '2026-11-03T11:00:00Z' })
    await database('cash_days').insert({ id: randomUUID(), clinic_id: clinic.id, branch_id: branchA.id, business_date: '2026-11-03', opening_cash: '10.00', status: 'OPEN', version: 1, opened_by: owner.id, opened_at: '2026-11-03T08:00:00Z' })
    await database('finance_approval_requests').insert({ id: randomUUID(), clinic_id: clinic.id, branch_id: branchA.id, requested_by: owner.id, amount: '25.00', category_id: categoryId, payment_method: 'CARD', description: 'Synthetic pending approval', requested_business_date: '2026-11-03', status: 'PENDING', idempotency_key: `fv-request-${randomUUID()}`, request_type: 'CLOSED_DAY_EXPENSE' })

    const businessCounts = async () => ({
      credits: Number((await database('patient_credits').where({ clinic_id: clinic.id }).count({ count: '*' }).first()).count),
      expenses: Number((await database('expenses').where({ clinic_id: clinic.id }).count({ count: '*' }).first()).count),
      cashDays: Number((await database('cash_days').where({ clinic_id: clinic.id }).count({ count: '*' }).first()).count),
      approvals: Number((await database('finance_approval_requests').where({ clinic_id: clinic.id }).count({ count: '*' }).first()).count),
    })
    const before = await businessCounts()
    environment.FINANCE_VIEWER_FIXTURE = JSON.stringify({ viewerId, viewerUsername, branchA: branchA.id, branchB })
    await runFrontendBuild(environment)
    backend = start('npm', ['exec', '--', 'tsx', 'src/server.ts'], { cwd: backendRoot, env: environment })
    frontend = start('npm', ['exec', '--', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(webPort)], { cwd: frontendRoot, env: environment })
    await Promise.all([waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`), waitFor(`http://127.0.0.1:${webPort}/login`)])
    await runPlaywright(environment)
    const after = await businessCounts()
    if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error('Finance Viewer GET/browser gate mutated financial business rows')
    console.log('Finance Viewer full-stack gate passed without financial writes')
  } finally {
    await stop(backend); await stop(frontend)
    if (database) await database.destroy()
    if (created) { await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName]); await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`) }
    await admin.end().catch(() => undefined)
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'Finance Viewer gate failed'); process.exitCode = 1 })
