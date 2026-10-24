import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const persistentUat = process.env.PERSISTENT_UAT === 'true'

test.skip(!persistentUat, 'Runs only against the persistent local Human UAT')

const environment: Record<string, string> = persistentUat
  ? Object.fromEntries(
      fs.readFileSync(path.resolve('../backend/.env.uat.local'), 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const index = line.indexOf('=')
          return [line.slice(0, index), line.slice(index + 1)]
        }),
    )
  : {}

const accounts = [
  { role: 'Owner / Admin', username: 'owner', email: 'owner@classdent.local', password: environment.DEV_OWNER_PASSWORD, expectedRole: 'OWNER', permission: 'reports.view', path: '/dashboard', name: 'مدير Class Dent' },
  { role: 'Reception', username: 'reception', email: 'reception@classdent.local', password: environment.DEV_RECEPTION_PASSWORD, expectedRole: 'RECEPTION', permission: 'appointments.check_in', path: '/reception/today', name: 'سارة محمد' },
  { role: 'General Dentist', username: 'doctor', email: 'doctor@classdent.local', password: environment.DEV_TEAM_PASSWORD, expectedRole: 'DOCTOR', permission: 'visits.start', path: '/doctor', name: 'د. أحمد سالم' },
  { role: 'Orthodontic Dentist', username: 'dr.safi', email: 'dr.safi@classdent.local', password: environment.DEV_TEAM_PASSWORD, expectedRole: 'DOCTOR', permission: 'visits.start', path: '/doctor', name: 'د. صافي الشوربجي' },
  { role: 'Call Center — Orthodontics', username: 'callcenter', email: 'callcenter@classdent.local', password: environment.DEV_TEAM_PASSWORD, expectedRole: 'CALL_CENTER', permission: 'followups.manage', path: '/call-center', name: 'منى عادل' },
  { role: 'Call Center — Other Services', username: 'callcenter.other', email: 'callcenter.other@classdent.local', password: environment.DEV_TEAM_PASSWORD, expectedRole: 'CALL_CENTER', permission: 'followups.manage', path: '/call-center', name: 'كول سنتر — الخدمات الأخرى والتركيبات' },
] as const

async function apiLogin(request: APIRequestContext, account: typeof accounts[number]) {
  const response = await request.post('/api/auth/login', { data: { identifier: account.email, password: account.password } })
  expect(response.ok(), `${account.role} API login`).toBeTruthy()
  const session = (await response.json()).data
  const me = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${session.accessToken}` } })
  expect(me.ok(), `${account.role} /auth/me`).toBeTruthy()
  const identity = (await me.json()).data
  expect(identity.user.username).toBe(account.username)
  expect(identity.roles).toContain(account.expectedRole)
  expect(identity.permissions).toContain(account.permission)
  expect(identity.branches.length).toBeGreaterThan(0)
  const logout = await request.post('/api/auth/logout', { headers: { Authorization: `Bearer ${session.accessToken}` } })
  expect(logout.ok(), `${account.role} API logout`).toBeTruthy()
}

async function browserLogin(page: Page, account: typeof accounts[number]) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(account.email)
  await page.locator('input[type="password"]').fill(account.password)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).toHaveURL(new RegExp(`${account.path.replaceAll('/', '\\/')}$`))
  await expect(page.getByText(account.name, { exact: true }).first()).toBeVisible()
  await expect(page.getByText('تعذر تسجيل الدخول الآن. حاول مرة أخرى.')).toHaveCount(0)
}

async function browserLogout(page: Page, previousName: string) {
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click()
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).last().click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText(previousName, { exact: true })).toHaveCount(0)
}

test('all six Human UAT identities authenticate through the real API with scoped roles', async ({ request }) => {
  for (const account of accounts) await apiLogin(request, account)
  const incorrect = await request.post('/api/auth/login', { data: { identifier: 'owner', password: 'Definitely-Wrong-UAT-Password-1!' } })
  expect(incorrect.status()).toBe(401)
  expect((await incorrect.json()).error.code).toBe('AUTH_INVALID_CREDENTIALS')
})

test('one browser can log out and switch through every role without identity leakage', async ({ page }) => {
  for (const account of accounts) {
    await browserLogin(page, account)
    await browserLogout(page, account.name)
  }
})
