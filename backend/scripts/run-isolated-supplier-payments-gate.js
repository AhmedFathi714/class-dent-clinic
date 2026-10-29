require('dotenv').config()

const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const path = require('node:path')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')

const backendRoot = path.resolve(__dirname, '..')
const frontendRoot = path.resolve(backendRoot, '../frontend')
const apiPort = 3317
const webPort = 4177
const quoteIdentifier = (value) => `"${value.replaceAll('"', '""')}"`

function start(command, args, options) {
  return spawn(command, args, { ...options, stdio: 'inherit' })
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
async function runPlaywright(environment) {
  await new Promise((resolve, reject) => {
    const child = spawn('npm', ['exec', '--', 'playwright', 'test', '--config=playwright.suppliers.config.ts'], { cwd: frontendRoot, env: environment, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Supplier Playwright exited with code ${code}`)))
  })
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Supplier gate cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true')
  const databaseName = `class_dent_suppliers_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const environment = {
    ...process.env,
    NODE_ENV: 'test',
    RUN_DB_INTEGRATION: 'true',
    ALLOW_TEST_DB_RESET: 'true',
    DB_NAME: databaseName,
    TEST_DATABASE_NAME: databaseName,
    PORT: String(apiPort),
    JWT_ACCESS_SECRET: 'synthetic-supplier-access-secret-32-characters',
    JWT_REFRESH_SECRET: 'synthetic-supplier-refresh-secret-32-characters',
    JWT_ACCESS_TTL: '15m',
    JWT_REFRESH_TTL_DAYS: '7',
    DEV_OWNER_PASSWORD: 'SyntheticOwnerPassword1!',
    DEV_RECEPTION_PASSWORD: 'SyntheticReceptionPassword1!',
    DEV_TEAM_PASSWORD: 'SyntheticTeamPassword1!',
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
    const branch = await database('branches').where({ clinic_id: clinic.id, code: 'MAIN' }).first()
    const owner = await database('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
    await database('cash_days').insert({ clinic_id: clinic.id, branch_id: branch.id, business_date: '2026-10-29', opening_cash: '1000.00', status: 'OPEN', version: 1, opened_by: owner.id, opened_at: new Date('2026-10-29T08:00:00+02:00') })
    const screenshot = path.join('/tmp', `class-dent-supplier-phase-b-${Date.now()}.png`)
    const fixture = { branchId: branch.id, supplierName: `مورد اختبار ${randomBytes(3).toString('hex')}` }
    const browserEnvironment = { ...environment, SUPPLIER_PHASE_B: 'true', SUPPLIER_PHASE_B_BASE_URL: `http://127.0.0.1:${webPort}`, SUPPLIER_PHASE_B_FIXTURE: JSON.stringify(fixture), SUPPLIER_PHASE_B_SCREENSHOT: screenshot }
    frontend = start('npm', ['exec', '--', 'vite', '--host', '127.0.0.1', '--port', String(webPort)], { cwd: frontendRoot, env: { ...browserEnvironment, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}` } })
    backend = start('npm', ['exec', '--', 'tsx', 'src/server.ts'], { cwd: backendRoot, env: { ...browserEnvironment, TEST_NOW_ISO: '2026-10-29T10:00:00.000Z' } })
    await Promise.all([waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`), waitFor(`http://127.0.0.1:${webPort}/login`)])
    await runPlaywright(browserEnvironment)
    const supplier = await database('suppliers').where({ clinic_id: clinic.id, name: fixture.supplierName }).first()
    const [payments, allocations, refunds, expenses, movements] = await Promise.all([
      database('supplier_payments').where({ supplier_id: supplier.id }),
      database('supplier_payment_allocations').where({ supplier_id: supplier.id }),
      database('supplier_refunds').where({ supplier_id: supplier.id }),
      database('expenses').where({ paid_to: supplier.id }),
      database('cash_movements').where({ branch_id: branch.id }),
    ])
    if (payments.length !== 2 || allocations.length !== 1 || refunds.length !== 1 || expenses.length !== 0 || movements.length !== 0) throw new Error('Supplier full-stack reconciliation failed')
    console.log(`Supplier Phase B reconciliation passed: payments=${payments.length}, allocations=${allocations.length}, refunds=${refunds.length}, expenses=${expenses.length}, cashMovements=${movements.length}`)
    console.log(`SUPPLIER_PHASE_B_SCREENSHOT=${screenshot}`)
  } finally {
    await stop(backend); await stop(frontend)
    if (database) await database.destroy()
    if (created) {
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName])
      await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`)
    }
    await admin.end().catch(() => undefined)
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'Supplier gate failed'); process.exitCode = 1 })
