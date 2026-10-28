require('dotenv').config()

const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')

const backendRoot = require('node:path').resolve(__dirname, '..')
const frontendRoot = require('node:path').resolve(backendRoot, '../frontend')
const apiPort = 3326
const webPort = 4178
const quoteIdentifier = (value) => `"${value.replaceAll('"', '""')}"`
const start = (command, args, options) => spawn(command, args, { ...options, stdio: 'inherit' })
async function stop(child) { if (!child || child.exitCode !== null) return; child.kill('SIGTERM'); await new Promise((resolve) => { child.once('exit', resolve); setTimeout(resolve, 3_000) }); if (child.exitCode === null) child.kill('SIGKILL') }
async function waitFor(url) { for (let attempt = 0; attempt < 100; attempt += 1) { try { const response = await fetch(url); if (response.ok) return } catch {} await new Promise((resolve) => setTimeout(resolve, 250)) } throw new Error(`Timed out waiting for ${url}`) }
function runPlaywright(environment) { return new Promise((resolve, reject) => { const child = spawn('npm', ['exec', '--', 'playwright', 'test', '--config=playwright.crm.config.ts'], { cwd: frontendRoot, env: environment, stdio: 'inherit' }); child.once('error', reject); child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`CRM Playwright exited with code ${code}`))) }) }

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('CRM gate cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true to run the isolated CRM gate')
  const databaseName = `class_dent_crm_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const environment = {
    ...process.env,
    NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true', DB_NAME: databaseName, TEST_DATABASE_NAME: databaseName,
    PORT: String(apiPort), JWT_ACCESS_SECRET: 'synthetic-crm-access-secret-32-characters', JWT_REFRESH_SECRET: 'synthetic-crm-refresh-secret-32-characters',
    JWT_ACCESS_TTL: '15m', JWT_REFRESH_TTL_DAYS: '7', BCRYPT_SALT_ROUNDS: '4',
    DEV_OWNER_PASSWORD: 'SyntheticOwnerPassword1!', DEV_RECEPTION_PASSWORD: 'SyntheticReceptionPassword1!', DEV_TEAM_PASSWORD: 'SyntheticTeamPassword1!',
    FULLSTACK_BASE_URL: `http://127.0.0.1:${webPort}`, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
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
    backend = start('npm', ['exec', '--', 'tsx', 'src/server.ts'], { cwd: backendRoot, env: environment })
    frontend = start('npm', ['exec', '--', 'vite', '--host', '127.0.0.1', '--port', String(webPort)], { cwd: frontendRoot, env: environment })
    await Promise.all([waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`), waitFor(`http://127.0.0.1:${webPort}/login`)])
    await runPlaywright(environment)
    const lead = await database('crm_leads').where({ normalized_phone: '201000007771' }).first()
    if (!lead || lead.status !== 'CONVERTED' || !lead.patient_id) throw new Error('CRM browser gate did not persist the converted Lead')
    const [patients, appointments, visits, charges, outcomes] = await Promise.all([
      database('patients').where({ id: lead.patient_id }).count({ count: '*' }).first(),
      database('appointments').where({ patient_id: lead.patient_id }).count({ count: '*' }).first(),
      database('visits').where({ patient_id: lead.patient_id }).count({ count: '*' }).first(),
      database('charges').where({ patient_id: lead.patient_id }).count({ count: '*' }).first(),
      database('crm_lead_communications').where({ lead_id: lead.id }).orderBy('occurred_at').pluck('outcome'),
    ])
    if (Number(patients.count) !== 1 || Number(appointments.count) !== 1 || Number(visits.count) !== 0 || Number(charges.count) !== 0) throw new Error('CRM browser gate reconciliation failed')
    if (!outcomes.includes('FOLLOW_UP_REQUIRED') || !outcomes.includes('BOOKED')) throw new Error('CRM communication history is incomplete')
    console.log(`CRM full-stack gate passed: leads=1 patients=1 appointments=1 visits=0 charges=0 outcomes=${outcomes.join(',')}`)
  } finally {
    await stop(backend); await stop(frontend)
    if (database) await database.destroy()
    if (created) { await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName]); await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`) }
    await admin.end().catch(() => undefined)
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'CRM gate failed'); process.exitCode = 1 })
