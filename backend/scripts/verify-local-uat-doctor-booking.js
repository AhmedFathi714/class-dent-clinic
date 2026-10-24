const path = require('node:path')
require('dotenv').config({ path: path.resolve(__dirname, '../.env.uat.local') })
const knex = require('knex')
const config = require('../knexfile')

const EXPECTED_DATABASE = 'class_dent_v1_human_uat'
const DOCTOR_ID = 'b46040d1-6243-4f62-a315-b0e40cd0be58'
const TARGET_DATE = '2026-10-20'
const BASE_URL = 'http://127.0.0.1:3108/api'

function assertSafeTarget() {
  if (process.env.NODE_ENV !== 'uat' || config.connection.database !== EXPECTED_DATABASE) throw new Error('Exact Human UAT database is required')
  if (!['localhost', '127.0.0.1', '::1'].includes(String(config.connection.host).toLowerCase())) throw new Error('Human UAT verification requires localhost PostgreSQL')
  if (process.env.ALLOW_TEST_DB_RESET === 'true' || process.env.TEST_NOW_ISO) throw new Error('Destructive flags and test clocks are forbidden')
}

async function api(method, route, token, body) {
  const response = await fetch(`${BASE_URL}${route}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const payload = await response.json().catch(() => ({}))
  return { status: response.status, data: payload.data, error: payload.error }
}

async function login(identifier, password) {
  const result = await api('POST', '/auth/login', null, { identifier, password })
  if (result.status !== 200 || !result.data?.accessToken) throw new Error(`Login failed safely for ${identifier}: ${result.error?.code ?? result.status}`)
  return result.data.accessToken
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function localTime(value) {
  return new Date(value).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' })
}

async function main() {
  assertSafeTarget()
  const health = await api('GET', '/health')
  assert(health.status === 200, 'Human UAT backend health check failed')
  const [owner, reception, callCenter] = await Promise.all([
    login('owner@classdent.local', process.env.DEV_OWNER_PASSWORD),
    login('reception@classdent.local', process.env.DEV_RECEPTION_PASSWORD),
    login('callcenter@classdent.local', process.env.DEV_TEAM_PASSWORD),
  ])
  const [ownerMe, receptionMe, callCenterMe] = await Promise.all([
    api('GET', '/auth/me', owner), api('GET', '/auth/me', reception), api('GET', '/auth/me', callCenter),
  ])
  assert(ownerMe.status === 200 && receptionMe.status === 200 && callCenterMe.status === 200, '/auth/me failed for a required role')
  const branchId = ownerMe.data.branches[0]?.id
  assert(branchId, 'Owner has no Human UAT branch')

  const schedule = await api('GET', `/doctors/${DOCTOR_ID}/schedule?date=${TARGET_DATE}`, owner)
  assert(schedule.status === 200, 'Owner could not read Ahmed Salem schedule')
  assert(schedule.data.effectiveRevision === 3, 'Owner schedule did not resolve revision 3')
  assert(schedule.data.intervals.length === 7 && schedule.data.intervals.every((row) => row.startMinute === 960 && row.endMinute === 1320), 'Owner schedule is not 16:00-22:00 on the preserved days')

  const [receptionExam, callCenterFollowUp] = await Promise.all([
    api('GET', `/appointments/availability?date=${TARGET_DATE}&doctorId=${DOCTOR_ID}&branchId=${branchId}&purpose=DENTAL_EXAM`, reception),
    api('GET', `/appointments/availability?date=${TARGET_DATE}&doctorId=${DOCTOR_ID}&branchId=${branchId}&purpose=GENERAL_FOLLOW_UP`, callCenter),
  ])
  assert(receptionExam.status === 200 && receptionExam.data.durationMinutes === 30, 'Reception examination availability did not enforce 30 minutes')
  assert(callCenterFollowUp.status === 200 && callCenterFollowUp.data.durationMinutes === 10, 'Call Center follow-up availability did not enforce 10 minutes')
  assert(receptionExam.data.intervals.some((row) => localTime(row.start) === '16:00' && localTime(row.end) === '22:00'), 'Reception did not receive the 16:00-22:00 interval')
  assert(callCenterFollowUp.data.intervals.some((row) => localTime(row.start) === '16:00' && localTime(row.end) === '22:00'), 'Call Center did not receive the 16:00-22:00 interval')

  const db = knex(config)
  try {
    const beforeAppointments = await db('appointments').select('id', 'planned_start_at', 'planned_end_at', 'planned_duration_minutes', 'journey_state', 'outcome', 'version').orderBy('id')
    const beforeProtected = {
      exceptions: Number((await db('doctor_schedule_exceptions').count({ count: '*' }).first()).count),
      payments: Number((await db('payments').count({ count: '*' }).first()).count),
      visits: Number((await db('visits').count({ count: '*' }).first()).count),
    }
    const stamp = String(Date.now()).slice(-7)
    const patientInputs = [1, 2, 3].map((index) => ({ fullName: `مريض تجريبي UAT جدول ${stamp}-${index}`, phone: `010${stamp}${index}` }))
    const patients = []
    for (const input of patientInputs) {
      const created = await api('POST', '/patients', owner, input)
      assert(created.status === 201, `Synthetic UAT patient creation failed: ${created.error?.code ?? created.status}`)
      patients.push(created.data.patient)
    }
    const examInput = { branchId, patientId: patients[0].id, doctorId: DOCTOR_ID, startsLocal: `${TARGET_DATE}T16:00`, source: 'RECEPTION', purpose: 'DENTAL_EXAM', idempotencyKey: `uat-hours-exam-${stamp}` }
    const exam = await api('POST', '/appointments', reception, examInput)
    assert(exam.status === 201 && exam.data.durationMinutes === 30, 'Real Reception examination booking did not persist 30 minutes')
    const examRetry = await api('POST', '/appointments', reception, examInput)
    assert(examRetry.status === 201 && examRetry.data.id === exam.data.id, 'Examination booking idempotency failed')
    const followUp = await api('POST', '/appointments', callCenter, { branchId, patientId: patients[1].id, doctorId: DOCTOR_ID, startsLocal: `${TARGET_DATE}T16:30`, source: 'CALL_CENTER', purpose: 'GENERAL_FOLLOW_UP', patientAgreed: true, idempotencyKey: `uat-hours-followup-${stamp}` })
    assert(followUp.status === 201 && followUp.data.durationMinutes === 10, 'Real Call Center follow-up booking did not persist 10 minutes')
    const overlap = await api('POST', '/appointments', reception, { branchId, patientId: patients[2].id, doctorId: DOCTOR_ID, startsLocal: `${TARGET_DATE}T16:20`, source: 'RECEPTION', purpose: 'GENERAL_FOLLOW_UP', idempotencyKey: `uat-hours-overlap-${stamp}` })
    assert(overlap.status === 409 && ['APPOINTMENT_TIME_CONFLICT', 'APPOINTMENT_TIME_UNAVAILABLE', 'APPOINTMENT_SLOT_UNAVAILABLE'].includes(overlap.error?.code), 'Overlapping booking was not rejected safely')

    const createdIds = new Set([exam.data.id, followUp.data.id])
    const afterAppointments = await db('appointments').select('id', 'planned_start_at', 'planned_end_at', 'planned_duration_minutes', 'journey_state', 'outcome', 'version').orderBy('id')
    const preservedAfter = afterAppointments.filter((row) => !createdIds.has(row.id))
    assert(JSON.stringify(beforeAppointments) === JSON.stringify(preservedAfter), 'An existing appointment changed during Human UAT verification')
    const afterProtected = {
      exceptions: Number((await db('doctor_schedule_exceptions').count({ count: '*' }).first()).count),
      payments: Number((await db('payments').count({ count: '*' }).first()).count),
      visits: Number((await db('visits').count({ count: '*' }).first()).count),
    }
    assert(JSON.stringify(beforeProtected) === JSON.stringify(afterProtected), 'Protected exception, payment, or clinical history changed')
    console.log(`HUMAN_UAT_DOCTOR_BOOKING_VERIFIED database=${EXPECTED_DATABASE} ownerSchedule=PASS receptionExam=30 callCenterFollowUp=10 overlapRejected=PASS existingAppointmentsPreserved=${beforeAppointments.length}`)
  } finally {
    await db.destroy()
  }
}

main().catch((error) => {
  console.error(`HUMAN_UAT_DOCTOR_BOOKING_FAILED: ${error.message}`)
  process.exitCode = 1
})
