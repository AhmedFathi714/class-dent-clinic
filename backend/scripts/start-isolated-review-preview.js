require('dotenv').config({ quiet: true })
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const { Client } = require('pg')
const knex = require('knex')
const config = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')

const root = path.resolve(__dirname, '../..')
const directory = path.join(root, '.uat-evidence/isolated-review-preview')
const apiPort = 3110
const webPort = 5190
const children = []
const quote = value => `"${value.replaceAll('"', '""')}"`

async function available(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => server.close(resolve))
  })
}
async function ready(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return } catch {}
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('Isolated preview readiness timed out')
}
function start(args, cwd, env, log) {
  const output = fs.openSync(path.join(directory, log), 'a', 0o600)
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', output, output] })
  fs.closeSync(output)
  children.push(child)
  return child
}

async function main() {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Explicit isolated-test permission is required')
  await Promise.all([available(apiPort), available(webPort)])
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const statePath = path.join(directory, 'state.json')
  const resume = process.argv.includes('--resume')
  if (fs.existsSync(statePath) && !resume) throw new Error('An isolated preview manifest already exists; use --resume after stopping its processes')
  const previous = resume ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : null
  if (resume && (previous?.syntheticOnly !== true || !/^class_dent_review_\d+_[a-f0-9]{8}_test$/.test(previous.database))) throw new Error('Invalid isolated preview identity')
  const database = previous?.database ?? `class_dent_review_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const password = () => `Review1!${randomBytes(15).toString('hex')}`
  const ownerPassword = password(), receptionPassword = password(), teamPassword = password()
  const env = { ...process.env, NODE_ENV: 'test', DB_NAME: database, TEST_DATABASE_NAME: database, ALLOW_TEST_DB_RESET: 'true', PORT: String(apiPort), JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), JWT_REFRESH_SECRET: randomBytes(48).toString('hex'), DEV_OWNER_PASSWORD: ownerPassword, DEV_RECEPTION_PASSWORD: receptionPassword, DEV_TEAM_PASSWORD: teamPassword, PAYMENT_GATEWAY_ENABLED: 'false' }
  delete env.TEST_NOW_ISO
  env.RUN_DB_INTEGRATION = 'true'
  assertSafeTestDatabase(env)
  const admin = new Client({ ...config.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  if (!resume) {
    await admin.connect()
    try { await admin.query(`CREATE DATABASE ${quote(database)}`) } finally { await admin.end() }
  }
  const connection = knex({ ...config, connection: { ...config.connection, database }, pool: { min: 0, max: 4 } })
  fs.writeFileSync(statePath, JSON.stringify({ database, apiPort, webPort, status: 'PREPARING', syntheticOnly: true }, null, 2), { mode: 0o600 })
  try {
    if (resume) {
      const identity = await connection.raw('SELECT current_database() AS name')
      if (identity.rows[0].name !== database) throw new Error('Preview database identity mismatch')
      const [, pending] = await connection.migrate.list()
      if (pending.length) throw new Error('Preview resume never applies migrations; pending migrations need review')
    } else {
    await connection.migrate.latest()
    Object.assign(process.env, env)
    await connection.seed.run()
    const users = await connection('users').select('id', 'email', 'username').where({ status: 'ACTIVE' })
    const assignments = await connection('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').select('ur.user_id', 'r.code')
    const logins = users.map(user => ({ email: user.email, username: user.username, roles: assignments.filter(row => row.user_id === user.id).map(row => row.code), password: user.username === 'owner' ? ownerPassword : user.username === 'reception' ? receptionPassword : teamPassword }))
    fs.writeFileSync(path.join(directory, 'credentials.local.json'), JSON.stringify({ warning: 'ISOLATED SYNTHETIC REVIEW ONLY — NOT PRODUCTION', url: `http://127.0.0.1:${webPort}/login`, accounts: logins }, null, 2), { mode: 0o600 })
    }
  } finally { await connection.destroy() }
  const backend = start([path.join(root, 'backend/node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], path.join(root, 'backend'), env, 'backend.log')
  const frontend = start([path.join(root, 'frontend/node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], path.join(root, 'frontend'), { ...env, VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`, VITE_ENVIRONMENT_LABEL: 'نسخة مراجعة معزولة — بيانات صناعية فقط — ليست Human UAT' }, 'frontend.log')
  await Promise.all([ready(`http://127.0.0.1:${apiPort}/api/health`), ready(`http://127.0.0.1:${webPort}/login`)])
  fs.writeFileSync(statePath, JSON.stringify({ database, apiPort, webPort, status: 'RUNNING', syntheticOnly: true, backendPid: backend.pid, frontendPid: frontend.pid }, null, 2), { mode: 0o600 })
  console.log(`ISOLATED_REVIEW_READY http://127.0.0.1:${webPort}/login`)
  console.log('Credentials: node backend/scripts/show-isolated-review-logins.js')
}
function stop() { for (const child of children) child.kill('SIGTERM') }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
main().catch(() => { stop(); console.error('Isolated preview setup failed; inspect the local preview manifest/logs. No persistent database was targeted.'); process.exitCode = 1 })
