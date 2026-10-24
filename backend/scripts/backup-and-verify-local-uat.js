const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const { Client } = require('pg')

require('dotenv').config({ path: path.resolve(__dirname, '../.env.uat.local') })
const config = require('../knexfile')

const EXPECTED_DATABASE = 'class_dent_v1_human_uat'

function assertSafeTarget() {
  const host = String(config.connection.host || '').toLowerCase()
  if (process.env.NODE_ENV !== 'uat') throw new Error('Human UAT backup requires NODE_ENV=uat')
  if (config.connection.database !== EXPECTED_DATABASE) throw new Error(`Human UAT backup requires DB_NAME=${EXPECTED_DATABASE}`)
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Human UAT backup requires localhost PostgreSQL')
  if (process.env.ALLOW_TEST_DB_RESET === 'true' || process.env.TEST_NOW_ISO) throw new Error('Destructive test flags and test clocks are forbidden')
}

function findBinary(name) {
  const candidates = [process.env[name === 'pg_dump' ? 'PG_DUMP_PATH' : 'PG_RESTORE_PATH'], `/Library/PostgreSQL/18/bin/${name}`, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, name].filter(Boolean)
  return candidates.find((candidate) => candidate === name || fs.existsSync(candidate))
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, PGPASSWORD: String(config.connection.password || '') }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} exited with code ${code}: ${stderr.trim()}`)))
  })
}

function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`
}

async function counts(client) {
  const tables = ['clinics', 'users', 'doctor_schedule_versions', 'doctor_weekly_intervals', 'doctor_schedule_exceptions', 'appointments', 'visits', 'payments', 'audit_logs']
  const result = {}
  for (const table of tables) result[table] = Number((await client.query(`select count(*)::int as count from ${quoteIdentifier(table)}`)).rows[0].count)
  return result
}

async function main() {
  assertSafeTarget()
  const pgDump = findBinary('pg_dump')
  const pgRestore = findBinary('pg_restore')
  if (!pgDump || !pgRestore) throw new Error('pg_dump and pg_restore are required')

  const backupDirectory = path.resolve(__dirname, '../.db-backups')
  fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 })
  const timestamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
  const backupFile = path.join(backupDirectory, `human-uat-${timestamp}.dump`)
  const rehearsalDatabase = `class_dent_uat_restore_${Date.now()}_${randomBytes(3).toString('hex')}_test`
  const admin = new Client({ ...config.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  const source = new Client(config.connection)
  let created = false
  try {
    await run(pgDump, ['--host', String(config.connection.host), '--port', String(config.connection.port), '--username', String(config.connection.user), '--dbname', EXPECTED_DATABASE, '--format', 'custom', '--file', backupFile, '--no-password'])
    fs.chmodSync(backupFile, 0o600)
    const stat = fs.statSync(backupFile)
    if (!stat.isFile() || stat.size === 0) throw new Error('Human UAT backup is missing or empty')

    await admin.connect()
    const existing = await admin.query('select 1 from pg_database where datname = $1', [rehearsalDatabase])
    if (existing.rowCount) throw new Error('Generated rehearsal database already exists')
    await admin.query(`create database ${quoteIdentifier(rehearsalDatabase)}`)
    created = true
    await run(pgRestore, ['--host', String(config.connection.host), '--port', String(config.connection.port), '--username', String(config.connection.user), '--dbname', rehearsalDatabase, '--no-owner', '--no-privileges', '--exit-on-error', backupFile])

    await source.connect()
    const restored = new Client({ ...config.connection, database: rehearsalDatabase })
    await restored.connect()
    try {
      const [sourceCounts, restoredCounts] = await Promise.all([counts(source), counts(restored)])
      if (JSON.stringify(sourceCounts) !== JSON.stringify(restoredCounts)) throw new Error('Restore rehearsal row-count verification failed')
      const identity = await restored.query('select current_database() as database')
      if (identity.rows[0].database !== rehearsalDatabase) throw new Error('Restore rehearsal database identity mismatch')
      console.log(`HUMAN_UAT_BACKUP_VERIFIED file=${backupFile} bytes=${stat.size} restoredTables=${Object.keys(restoredCounts).length}`)
    } finally {
      await restored.end()
    }
  } finally {
    await source.end().catch(() => undefined)
    if (created) {
      await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()', [rehearsalDatabase]).catch(() => undefined)
      await admin.query(`drop database ${quoteIdentifier(rehearsalDatabase)}`).catch(() => undefined)
    }
    await admin.end().catch(() => undefined)
  }
}

main().catch((error) => {
  console.error(`HUMAN_UAT_BACKUP_FAILED: ${error.message}`)
  process.exitCode = 1
})
