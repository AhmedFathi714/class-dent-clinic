const path = require('node:path')
const { randomUUID } = require('node:crypto')
require('dotenv').config({ path: path.resolve(__dirname, '../.env.uat.local') })
const knex = require('knex')
const config = require('../knexfile')

const EXPECTED_DATABASE = 'class_dent_v1_human_uat'
const EXPECTED_DOCTOR_ID = 'b46040d1-6243-4f62-a315-b0e40cd0be58'
const EXPECTED_VERSION_ID = '2c749e71-54b0-4be1-b0a7-f8eec73b2a88'
const EXPECTED_EFFECTIVE_FROM = '2026-10-20'
const EXPECTED_REVISION = 2
const START_MINUTE = 960
const END_MINUTE = 1320

function assertSafeTarget() {
  const host = String(config.connection.host || '').toLowerCase()
  if (process.env.NODE_ENV !== 'uat') throw new Error('Ahmed Salem schedule update requires NODE_ENV=uat')
  if (config.connection.database !== EXPECTED_DATABASE) throw new Error(`Ahmed Salem schedule update requires DB_NAME=${EXPECTED_DATABASE}`)
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Ahmed Salem schedule update requires localhost PostgreSQL')
  if (process.env.ALLOW_TEST_DB_RESET === 'true' || process.env.TEST_NOW_ISO) throw new Error('Destructive test flags and test clocks are forbidden')
}

function databaseDate(value) {
  if (!(value instanceof Date)) return String(value).slice(0, 10)
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

async function invariantCounts(db) {
  const tables = ['appointments', 'doctor_schedule_exceptions', 'payments', 'visits']
  const result = {}
  for (const table of tables) result[table] = Number((await db(table).count({ count: '*' }).first()).count)
  return result
}

async function main() {
  assertSafeTarget()
  const db = knex(config)
  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw("select pg_advisory_xact_lock(hashtextextended('class-dent:uat:ahmed-salem:revision-2', 0))")
      const identity = await trx.raw('select current_database() as database')
      if (identity.rows[0].database !== EXPECTED_DATABASE) throw new Error('Database identity changed')

      const doctor = await trx('doctor_profiles as profile')
        .join('employees as employee', 'employee.id', 'profile.employee_id')
        .join('users as user', 'user.id', 'employee.user_id')
        .select('profile.id', 'profile.clinic_id', 'employee.full_name', 'user.id as user_id', 'user.username', 'user.email')
        .where({ 'profile.id': EXPECTED_DOCTOR_ID, 'employee.full_name': 'د. أحمد سالم', 'user.username': 'doctor', 'user.email': 'doctor@classdent.local', 'profile.status': 'ACTIVE' })
        .forUpdate('profile')
        .first()
      if (!doctor) throw new Error('Synthetic Ahmed Salem identity no longer matches the approved target')

      const alreadyApplied = await trx('doctor_schedule_versions as version')
        .join('doctor_weekly_intervals as interval', 'interval.schedule_version_id', 'version.id')
        .where({ 'version.doctor_id': EXPECTED_DOCTOR_ID, 'version.effective_from': EXPECTED_EFFECTIVE_FROM })
        .whereNull('version.cancelled_at')
        .groupBy('version.id')
        .havingRaw('bool_and(interval.start_minute = ? and interval.end_minute = ?)', [START_MINUTE, END_MINUTE])
        .select('version.id', 'version.revision')
        .first()
      const priorAudit = await trx('audit_logs').where({ clinic_id: doctor.clinic_id, action: 'DOCTOR_HOURS_POLICY_RECONCILED', entity_type: 'DOCTOR_SCHEDULE' }).whereRaw("metadata ->> 'supersededVersionId' = ?", [EXPECTED_VERSION_ID]).first()
      if (alreadyApplied && priorAudit) return { status: 'ALREADY_APPLIED', newVersionId: alreadyApplied.id, revision: Number(alreadyApplied.revision) }

      const target = await trx('doctor_schedule_versions')
        .where({ id: EXPECTED_VERSION_ID, doctor_id: EXPECTED_DOCTOR_ID, revision: EXPECTED_REVISION, effective_from: EXPECTED_EFFECTIVE_FROM })
        .whereNull('cancelled_at')
        .forUpdate()
        .first()
      if (!target) throw new Error('Approved revision 2 changed; refusing to update Human UAT')
      const latest = await trx('doctor_schedule_versions').where({ doctor_id: EXPECTED_DOCTOR_ID }).max({ revision: 'revision' }).first()
      if (Number(latest.revision) !== EXPECTED_REVISION) throw new Error('Ahmed Salem latest revision is no longer 2; refusing to update Human UAT')

      const intervals = await trx('doctor_weekly_intervals').where({ schedule_version_id: target.id }).orderBy(['branch_id', 'weekday_iso']).forUpdate()
      if (intervals.length !== 7 || new Set(intervals.map((row) => Number(row.weekday_iso))).size !== 7 || intervals.some((row) => Number(row.start_minute) !== 720 || Number(row.end_minute) !== 1320)) throw new Error('Approved revision 2 intervals changed; refusing to update Human UAT')
      const activeAtDate = await trx('doctor_schedule_versions').where({ doctor_id: EXPECTED_DOCTOR_ID, effective_from: EXPECTED_EFFECTIVE_FROM }).whereNull('cancelled_at').forUpdate()
      if (activeAtDate.length !== 1 || activeAtDate[0].id !== target.id) throw new Error('Unexpected active schedule version exists for the approved date')

      const before = await invariantCounts(trx)
      const changed = await trx('doctor_schedule_versions').where({ id: target.id, doctor_id: EXPECTED_DOCTOR_ID }).whereNull('cancelled_at').update({ cancelled_at: new Date(), cancelled_by: target.created_by })
      if (changed !== 1) throw new Error('Approved revision could not be cancelled safely')
      const versionId = randomUUID()
      const revision = EXPECTED_REVISION + 1
      await trx('doctor_schedule_versions').insert({ id: versionId, clinic_id: target.clinic_id, doctor_id: target.doctor_id, effective_from: EXPECTED_EFFECTIVE_FROM, revision, created_by: target.created_by })
      await trx('doctor_weekly_intervals').insert(intervals.map((row) => ({ id: randomUUID(), clinic_id: row.clinic_id, schedule_version_id: versionId, branch_id: row.branch_id, weekday_iso: row.weekday_iso, start_minute: START_MINUTE, end_minute: END_MINUTE })))
      await trx('audit_logs').insert([
        { clinic_id: target.clinic_id, actor_user_id: target.created_by, action: 'DOCTOR_SCHEDULE_VERSION_CANCELLED', entity_type: 'DOCTOR_SCHEDULE', entity_id: target.id, metadata: JSON.stringify({ reason: 'Approved Human UAT doctor-hours correction', replacementVersionId: versionId }) },
        { clinic_id: target.clinic_id, actor_user_id: target.created_by, action: 'DOCTOR_HOURS_POLICY_RECONCILED', entity_type: 'DOCTOR_SCHEDULE', entity_id: versionId, metadata: JSON.stringify({ effectiveFrom: EXPECTED_EFFECTIVE_FROM, startMinute: START_MINUTE, endMinute: END_MINUTE, preservedWeekdayAssignments: intervals.length, supersededVersionId: target.id }) },
      ])
      const after = await invariantCounts(trx)
      if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('Protected clinical/financial/appointment counts changed; rolling back')
      const activeAfter = await trx('doctor_schedule_versions').where({ doctor_id: EXPECTED_DOCTOR_ID, effective_from: EXPECTED_EFFECTIVE_FROM }).whereNull('cancelled_at')
      if (activeAfter.length !== 1 || activeAfter[0].id !== versionId) throw new Error('Replacement version uniqueness verification failed')
      return { status: 'APPLIED', newVersionId: versionId, revision }
    })
    console.log(`AHMED_SALEM_UAT_SCHEDULE_${result.status} database=${EXPECTED_DATABASE} effectiveFrom=${EXPECTED_EFFECTIVE_FROM} revision=${result.revision} hours=16:00-22:00`)
  } finally {
    await db.destroy()
  }
}

main().catch((error) => {
  console.error(`AHMED_SALEM_UAT_SCHEDULE_FAILED: ${error.message}`)
  process.exitCode = 1
})
