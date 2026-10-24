require('dotenv').config()

const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { Client } = require('pg')
const knexFactory = require('knex')
const config = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')

const migration59 = '202610200001_attendance_charge_recognition.js'
const migration60 = '202610200002_treatment_billing_and_clinical_executions.js'
const migration61 = '202610200003_finance_authority_and_maturity.js'
const financialTables = [
  'charges', 'payments', 'payment_allocations', 'refunds', 'refund_allocations',
  'patient_credits', 'financial_adjustments', 'expenses', 'cash_movements',
  'cash_day_events', 'patient_credit_applications',
  'patient_credit_application_allocations', 'patient_credit_refunds',
  'orthodontic_financial_agreements', 'orthodontic_agreement_versions',
  'orthodontic_agreement_obligations', 'orthodontic_agreement_scope_items',
  'orthodontic_agreement_covered_services', 'orthodontic_due_date_amendments',
  'orthodontic_obligation_due_events',
]

const quoteIdentifier = (value) => `"${value.replaceAll('"', '""')}"`
const hash = (value) => createHash('sha256').update(value).digest('hex')
const findBinary = (name) => [process.env.PG_RESTORE_PATH, `/Library/PostgreSQL/18/bin/${name}`, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, name]
  .filter(Boolean).find((candidate) => candidate === name || fs.existsSync(candidate))
const run = (command, args) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { env: { ...process.env, PGPASSWORD: String(config.connection.password || '') }, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += String(chunk) })
  child.once('error', reject)
  child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}: ${stderr.trim()}`)))
})

async function tableFingerprint(db, table) {
  const exists = await db.schema.hasTable(table)
  if (!exists) return null
  const rows = await db(table).select('*')
  const ignoredColumns = table === 'charges' ? new Set(['treatment_payment_term_id']) : new Set()
  const canonical = rows.map((row) => {
    const stableRow = Object.fromEntries(Object.entries(row).filter(([key]) => !ignoredColumns.has(key)))
    return JSON.stringify(stableRow, Object.keys(stableRow).sort())
  }).sort()
  return { rows: rows.length, sha256: hash(canonical.join('\n')) }
}

async function snapshot(db) {
  const tables = {}
  for (const table of financialTables) tables[table] = await tableFingerprint(db, table)
  const [charges, payments, refunds, patientBalances] = await Promise.all([
    db('charges').count({ count: '*' }).sum({ amount: 'amount' }).first(),
    db('payments').where({ status: 'POSTED' }).count({ count: '*' }).sum({ amount: 'amount' }).first(),
    db('refunds').where({ status: 'POSTED' }).count({ count: '*' }).sum({ amount: 'amount' }).first(),
    db('patient_financial_balances').sum({ effectiveCharges: 'effective_charges', netPaid: 'net_paid', outstanding: 'outstanding_amount' }).first(),
  ])
  return { tables, totals: { charges, payments, refunds, patientBalances } }
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Migration rehearsal cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true')
  const backupFile = path.resolve(process.env.MIGRATION_REHEARSAL_BACKUP || path.resolve(__dirname, '../.db-backups/human-uat-2026-10-19T20-53-05-549Z.dump'))
  const backupRoot = path.resolve(__dirname, '../.db-backups')
  if (!backupFile.startsWith(`${backupRoot}${path.sep}`) || !fs.existsSync(backupFile)) throw new Error('A verified local backup inside backend/.db-backups is required')
  const pgRestore = findBinary('pg_restore')
  if (!pgRestore) throw new Error('pg_restore was not found')
  const database = `class_dent_migration_58_61_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const environment = { ...process.env, NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true', DB_NAME: database, TEST_DATABASE_NAME: database }
  assertSafeTestDatabase(environment)
  const admin = new Client({ ...config.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  let db
  let created = false
  try {
    await admin.connect()
    await admin.query(`CREATE DATABASE ${quoteIdentifier(database)}`)
    created = true
    await run(pgRestore, ['--host', String(config.connection.host), '--port', String(config.connection.port), '--username', String(config.connection.user), '--dbname', database, '--no-owner', '--no-privileges', '--exit-on-error', backupFile])
    db = knexFactory({ ...config, connection: { ...config.connection, database }, pool: { min: 0, max: 4 } })
    const historyBefore = await db('knex_migrations').select('name').orderBy('id')
    if (historyBefore.length !== 58 || historyBefore.at(-1)?.name !== '202610170006_catalog_v2_restoration_pricing.js') throw new Error(`Expected restored migration 58, found ${historyBefore.length}:${historyBefore.at(-1)?.name}`)
    const before = await snapshot(db)
    await db.migrate.up({ name: migration59 })
    await db.migrate.up({ name: migration60 })
    await db.migrate.up({ name: migration61 })
    const historyAfter = await db('knex_migrations').select('name').orderBy('id')
    if (historyAfter.length !== 61 || historyAfter.at(-1)?.name !== migration61) throw new Error('Migration history did not reach 61')
    const after = await snapshot(db)
    const changedHistory = Object.keys(before.tables).filter((table) => JSON.stringify(before.tables[table]) !== JSON.stringify(after.tables[table]))
    if (changedHistory.length) throw new Error(`Canonical financial history changed: ${changedHistory.join(', ')}`)
    const result = { restoredFromMigration: 58, applied: [migration59, migration60, migration61], finalMigrationCount: 61, financialHistoryPreserved: true, canonicalFinancialTables: Object.keys(before.tables).filter((table) => before.tables[table]), balanceBefore: before.totals, balanceAfter: after.totals, persistentDatabaseChanged: false }
    const evidenceRoot = path.resolve(__dirname, '../../.uat-evidence/migration-58-61', new Date().toISOString().replaceAll(':', '-'))
    fs.mkdirSync(evidenceRoot, { recursive: true })
    fs.writeFileSync(path.join(evidenceRoot, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 })
    console.log(JSON.stringify(result, null, 2))
    console.log(`MIGRATION_REHEARSAL_EVIDENCE=${evidenceRoot}`)
  } finally {
    if (db) await db.destroy()
    if (created) {
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [database])
      await admin.query(`DROP DATABASE ${quoteIdentifier(database)}`)
    }
    await admin.end().catch(() => undefined)
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.stack || error.message : error); process.exitCode = 1 })
