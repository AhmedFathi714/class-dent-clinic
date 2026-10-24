const path = require('node:path')
require('dotenv').config({ path: path.resolve(__dirname, '../.env.uat.local') })
const knex = require('knex')
const config = require('../knexfile')

const EXPECTED_DATABASE = 'class_dent_v1_human_uat'

function assertSafeTarget() {
  const localHosts = new Set(['localhost', '127.0.0.1', '::1'])
  if (process.env.NODE_ENV !== 'uat') throw new Error('Doctor-hours inspection requires NODE_ENV=uat')
  if (process.env.DB_NAME !== EXPECTED_DATABASE) throw new Error(`Doctor-hours inspection requires DB_NAME=${EXPECTED_DATABASE}`)
  if (!localHosts.has(String(process.env.DB_HOST).toLowerCase())) throw new Error('Doctor-hours inspection requires localhost PostgreSQL')
  if (process.env.ALLOW_TEST_DB_RESET === 'true' || process.env.TEST_NOW_ISO) throw new Error('Destructive test flags and test clocks are forbidden')
}

function cairoDate(value = new Date()) {
  return value.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
}

function databaseDate(value) {
  if (!(value instanceof Date)) return String(value).slice(0, 10)
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

async function main() {
  assertSafeTarget()
  const db = knex(config)
  try {
    const effectiveFrom = cairoDate()
    const rows = await db('doctor_schedule_versions as version')
      .join('doctor_profiles as profile', 'profile.id', 'version.doctor_id')
      .join('employees as employee', 'employee.id', 'profile.employee_id')
      .leftJoin('doctor_weekly_intervals as interval', 'interval.schedule_version_id', 'version.id')
      .select('profile.id as doctorId', 'employee.full_name as doctorName', 'version.id as versionId', 'version.revision', 'version.effective_from as effectiveFrom', 'version.cancelled_at as cancelledAt', 'interval.branch_id as branchId', 'interval.weekday_iso as weekdayIso', 'interval.start_minute as startMinute', 'interval.end_minute as endMinute')
      .where({ 'profile.status': 'ACTIVE' })
      .whereNull('version.cancelled_at')
      .orderBy(['employee.full_name', 'version.effective_from', 'version.revision', 'interval.weekday_iso'])

    const conflicts = await db('appointments')
      .count({ count: '*' })
      .whereNull('outcome')
      .andWhere('planned_start_at', '>=', new Date())
      .andWhere(function outsideHours() {
        this.whereRaw("(planned_start_at at time zone 'Africa/Cairo')::time < time '16:00'")
          .orWhereRaw("(planned_end_at at time zone 'Africa/Cairo')::time > time '22:00'")
      })
      .first()

    const versions = new Map()
    for (const row of rows) {
      const key = row.versionId
      if (!versions.has(key)) versions.set(key, { doctorId: row.doctorId, doctorName: row.doctorName, versionId: row.versionId, revision: Number(row.revision), effectiveFrom: databaseDate(row.effectiveFrom), intervals: [] })
      if (row.branchId) versions.get(key).intervals.push({ branchId: row.branchId, weekdayIso: Number(row.weekdayIso), startMinute: Number(row.startMinute), endMinute: Number(row.endMinute) })
    }
    const grouped = new Map()
    for (const version of versions.values()) {
      const list = grouped.get(version.doctorId) ?? []
      list.push(version)
      grouped.set(version.doctorId, list)
    }
    const relevantVersions = [...grouped.values()].flatMap((list) => {
      const current = [...list].filter((row) => row.effectiveFrom <= effectiveFrom).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
      return [...(current ? [current] : []), ...list.filter((row) => row.effectiveFrom > effectiveFrom)]
    })
    const bilalHistory = await db('doctor_schedule_versions as version')
      .join('doctor_profiles as profile', 'profile.id', 'version.doctor_id')
      .join('employees as employee', 'employee.id', 'profile.employee_id')
      .leftJoin('users as creator', 'creator.id', 'version.created_by')
      .leftJoin('audit_logs as audit', function joinAudit() {
        this.on('audit.entity_id', '=', 'version.id').andOnVal('audit.entity_type', '=', 'DOCTOR_SCHEDULE')
      })
      .select('version.id as versionId', 'version.revision', 'version.effective_from as effectiveFrom', 'version.created_at as createdAt', 'version.cancelled_at as cancelledAt', 'creator.username as createdBy', 'audit.action as auditAction', 'audit.created_at as auditCreatedAt', 'audit.metadata')
      .where('employee.full_name', 'د. بلال سيد')
      .orderBy(['version.revision', 'audit.created_at'])
    console.log(JSON.stringify({ database: EXPECTED_DATABASE, inspectedAt: new Date().toISOString(), relevantActiveVersions: relevantVersions, bilalScheduleHistory: bilalHistory.map((row) => ({ ...row, effectiveFrom: databaseDate(row.effectiveFrom) })), futureActiveAppointmentsOutside1600To2200: Number(conflicts?.count ?? 0) }, null, 2))
  } finally {
    await db.destroy()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
