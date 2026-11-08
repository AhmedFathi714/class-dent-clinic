import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const persistentUat = process.env.PERSISTENT_UAT === 'true'

test.skip(!persistentUat, 'Runs only against the persistent local UAT')

const environmentPath = path.resolve('../backend/.env.uat.local')
const fixturePath = path.resolve('../backend/.uat-evidence/persistent-uat-records.json')
const evidenceRoot = path.resolve('../.uat-evidence/screenshots')

function environment() {
  const values: Record<string, string> = {}
  for (const line of fs.readFileSync(environmentPath, 'utf8').split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator > 0) values[line.slice(0, separator)] = line.slice(separator + 1)
  }
  return values
}

const credentials: Record<string, string> = persistentUat ? environment() : {}
const fixture = persistentUat ? JSON.parse(fs.readFileSync(fixturePath, 'utf8')) : {}

async function apiLogin(request: APIRequestContext, identifier: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { identifier, password } })
  expect(response.ok()).toBeTruthy()
  return (await response.json()).data.accessToken as string
}

async function login(page: Page, identifier: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

test.beforeAll(() => fs.mkdirSync(evidenceRoot, { recursive: true }))

test('connected operations routes are live, role aware, and retain idempotent synthetic evidence', async ({ page, request }) => {
  const callCenterToken = await apiLogin(request, 'callcenter@classdent.local', credentials.DEV_TEAM_PASSWORD)
  const journeyResponse = await request.get(`/api/patients/${fixture.patients.orthodontic}/journey`, { headers: { Authorization: `Bearer ${callCenterToken}` } })
  expect(journeyResponse.ok()).toBeTruthy()
  const appointment = (await journeyResponse.json()).data.appointments[0]
  expect(appointment).toBeTruthy()
  const waitlistResponse = await request.post('/api/waitlist', { headers: { Authorization: `Bearer ${callCenterToken}` }, data: { branchId: appointment.branchId, patientId: fixture.patients.orthodontic, purpose: 'ORTHODONTIC_FOLLOW_UP', durationMinutes: 10, requiredDoctorId: appointment.doctorId, desiredFrom: '2026-10-17', desiredTo: '2026-10-31', eligibleWeekdays: [], eligibleTimePeriods: [], administrativeNote: 'طلب UAT تجريبي محفوظ للمراجعة البشرية', idempotencyKey: 'persistent-uat-connected-waitlist-v1' } })
  expect(waitlistResponse.ok(), await waitlistResponse.text()).toBeTruthy()

  await login(page, 'callcenter@classdent.local', credentials.DEV_TEAM_PASSWORD)
  await page.goto('/operations/work-center')
  await expect(page.getByRole('heading', { name: 'المطلوب منك' })).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-connected-work-center-call-center.png'), fullPage: true })
  await page.goto('/call-center/waitlist')
  await expect(page.getByRole('heading', { name: 'في انتظار موعد مناسب' })).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-connected-waitlist.png'), fullPage: true })
  await expect(page.getByRole('link', { name: 'المعمل' })).toHaveCount(0)

  await page.context().clearCookies()
  await page.evaluate(() => localStorage.clear())
  await login(page, 'owner@classdent.local', credentials.DEV_OWNER_PASSWORD)
  await page.goto('/reception/accounts')
  await expect(page.getByRole('heading', { name: 'الحسابات اليومية' })).toBeVisible()
  await expect(page.getByText('مركز التحصيل')).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-connected-collection-center.png'), fullPage: true })
})
