import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const fixture = JSON.parse(process.env.FINANCE_VIEWER_FIXTURE ?? '{}') as {
  viewerId: string
  viewerUsername: string
  branchA: string
  branchB: string
}
const viewerPassword = process.env.FINANCE_VIEWER_PASSWORD!
const ownerPassword = process.env.DEV_OWNER_PASSWORD!

test.skip(
  !process.env.FINANCE_VIEWER_FIXTURE,
  'requires the isolated Finance Viewer PostgreSQL fixture runner',
)

async function token(request: APIRequestContext, identifier: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { identifier, password } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data.accessToken as string
}

async function login(page: Page) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(fixture.viewerUsername)
  await page.locator('input[type="password"]').fill(viewerPassword)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).toHaveURL(/\/finance\/viewer/)
}

test('Finance Viewer is read-only, branch-scoped, and reacts to live revocation', async ({ page, request }) => {
  const viewerToken = await token(request, fixture.viewerUsername, viewerPassword)
  const ownerToken = await token(request, 'owner', ownerPassword)

  await expect((await request.get('/api/reports/overview?from=2026-11-03&to=2026-11-03', { headers: { Authorization: `Bearer ${viewerToken}` } })).status()).toBe(403)
  await expect((await request.get('/api/patients', { headers: { Authorization: `Bearer ${viewerToken}` } })).status()).toBe(403)
  await expect((await request.post('/api/finance/payments', { headers: { Authorization: `Bearer ${viewerToken}` }, data: {} })).status()).toBe(403)

  await page.setViewportSize({ width: 1366, height: 900 })
  await login(page)
  await expect(page.getByRole('heading', { name: 'نظرة مالية' })).toBeVisible()
  await page.getByLabel('من').fill('2026-11-03')
  await page.getByLabel('إلى').fill('2026-11-03')
  await page.getByRole('button', { name: 'تطبيق' }).click()
  await expect(page.getByText('Synthetic Viewer Patient')).toBeVisible()
  await expect(page.getByText('FV-TEST-001')).toBeVisible()
  await expect(page.getByRole('link', { name: 'نظرة مالية' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'التقارير' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'الحسابات' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /اعتماد|استرداد|تعديل|حذف/ })).toHaveCount(0)
  await page.screenshot({ path: '/tmp/class-dent-finance-viewer-desktop.png', fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(400)
  await expect(page.getByRole('heading', { name: 'نظرة مالية' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: '/tmp/class-dent-finance-viewer-mobile.png', fullPage: true })

  const revokedAt = Date.now()
  const update = await request.put(`/api/auth/users/${fixture.viewerId}/branches`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: { branchIds: [fixture.branchB] },
  })
  expect(update.ok(), await update.text()).toBeTruthy()
  await expect(page.getByText('Synthetic Viewer Patient')).toHaveCount(0, { timeout: 3_000 })
  expect(Date.now() - revokedAt).toBeLessThan(3_000)

  const revokedScope = await request.get(`/api/finance-viewer/overview?from=2026-11-03&to=2026-11-03&branchId=${fixture.branchA}`, { headers: { Authorization: `Bearer ${viewerToken}` } })
  expect(revokedScope.status()).toBe(403)
  await expect(page.getByRole('heading', { name: 'نظرة مالية' })).toBeVisible()
  await expect(page.getByText('لا توجد عمليات مالية مصرح بها في الفترة.')).toBeVisible()
  await expect(page.getByText('تعذر تحميل النظرة المالية')).toHaveCount(0)
})
