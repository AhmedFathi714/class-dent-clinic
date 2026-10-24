import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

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

const evidenceDirectory = path.resolve('../.uat-evidence/screenshots/doctor-hours')

async function login(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(email)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

test.beforeAll(() => fs.mkdirSync(evidenceDirectory, { recursive: true }))

test('Owner sees Ahmed Salem effective schedule after the database commit', async ({ page }) => {
  await login(page, 'owner@classdent.local', environment.DEV_OWNER_PASSWORD)
  await page.goto('/doctors/b46040d1-6243-4f62-a315-b0e40cd0be58?tab=schedule')
  await expect(page.getByRole('heading', { name: 'د. أحمد سالم' })).toBeVisible()
  await expect(page.getByText('16:00 — 22:00', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('تم حفظ Version الجدول بنجاح.')).toHaveCount(0)
  await page.screenshot({ path: path.join(evidenceDirectory, 'owner-ahmed-effective-schedule.png'), fullPage: true })
})

test('Call Center sees Ahmed Salem future hours and purpose durations', async ({ page }) => {
  await login(page, 'callcenter@classdent.local', environment.DEV_TEAM_PASSWORD)
  await page.goto('/call-center/schedule')
  await page.getByLabel('اختيار تاريخ').fill('2026-10-20')

  const ahmedCard = page.getByRole('heading', { name: 'د. أحمد سالم' }).locator('xpath=ancestor::div[contains(@class,"p-5")][1]')
  await expect(ahmedCard).toContainText('ساعات العمل: 16:00 — 22:00')
  await expect(ahmedCard).toContainText('كشف أسنان · 30 دقيقة')
  await expect(ahmedCard).toContainText('مريض تجريبي UAT جدول')
  await page.screenshot({ path: path.join(evidenceDirectory, 'call-center-ahmed-exam-30.png'), fullPage: true })

  await page.getByLabel('غرض الموعد').selectOption('GENERAL_FOLLOW_UP')
  await expect(ahmedCard).toContainText('متابعة عامة · 10 دقيقة')
  await page.screenshot({ path: path.join(evidenceDirectory, 'call-center-ahmed-followup-10.png'), fullPage: true })
})

test('Reception sees the persisted future bookings without changing them', async ({ page }) => {
  await login(page, 'reception@classdent.local', environment.DEV_RECEPTION_PASSWORD)
  await page.goto('/reception/appointments?date=2026-10-20')
  await expect(page.getByRole('heading', { name: 'الحجوزات' })).toBeVisible()
  const persistedBooking = page.locator('article').filter({ hasText: 'مريض تجريبي UAT جدول' }).first()
  await expect(persistedBooking).toContainText('د. أحمد سالم')
  await page.screenshot({ path: path.join(evidenceDirectory, 'reception-ahmed-bookings.png'), fullPage: true })
})
