import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const ownerPassword = process.env.DEV_OWNER_PASSWORD!
const teamPassword = process.env.DEV_TEAM_PASSWORD!
test.skip(!process.env.FULLSTACK_PHASE, 'runs only through the guarded isolated full-stack runner')

async function login(request: APIRequestContext, identifier: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { identifier, password } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data.accessToken as string
}

async function report(request: APIRequestContext, token: string, path: string) {
  const response = await request.get(path, { headers: { Authorization: `Bearer ${token}` } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data
}

async function browserLogin(page: Page) {
  await page.context().clearCookies()
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('owner')
  await page.getByLabel('كلمة المرور', { exact: true }).fill(ownerPassword)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).toHaveURL(/dashboard/)
}

test('real reports reconcile headline, details, privacy, URL context, and mobile layout', async ({ page }, testInfo) => {
  const owner = await login(page.request, 'owner', ownerPassword)
  const date = process.env.FULLSTACK_PHASE === 'DUE_DATE' ? '2026-11-30' : '2026-10-15'
  const overview = await report(page.request, owner, `/api/reports/overview?from=${date}&to=${date}`)
  expect(overview.finance.outstanding).toBeNull()
  expect(overview.limitations.patientOutstanding).toEqual(expect.any(String))
  const unavailableOutstanding = await page.request.get(`/api/reports/details?kind=OUTSTANDING_BALANCE&from=${date}&to=${date}&page=1&limit=100`, { headers: { Authorization: `Bearer ${owner}` } })
  expect(unavailableOutstanding.status()).toBe(409)
  expect((await unavailableOutstanding.json()).error.code).toBe('REPORT_METRIC_UNAVAILABLE')
  const receipts = await report(page.request, owner, `/api/reports/details?kind=RECEIPT&from=${date}&to=${date}&page=1&limit=100`)
  const applications = await report(page.request, owner, `/api/reports/details?kind=CREDIT_APPLICATION&from=${date}&to=${date}&page=1&limit=100`)
  expect(receipts.items.reduce((sum: number, row: { amount: string }) => sum + Number(row.amount), 0)).toBeCloseTo(Number(overview.financeEvents.moneyReceived), 2)
  expect(applications.items.reduce((sum: number, row: { amount: string }) => sum + Number(row.amount), 0)).toBeCloseTo(Number(overview.financeEvents.creditApplied), 2)
  const reconciledNet = Number(overview.financeEvents.moneyReceived) - Number(overview.financeEvents.paymentReversals) - Number(overview.financeEvents.refunds) - Number(overview.financeEvents.creditRefunds)
  expect(Number(overview.financeEvents.netRetained)).toBeCloseTo(reconciledNet, 2)
  expect(Number(overview.agreements.remaining)).toBeCloseTo(Number(overview.agreements.dueNow) + Number(overview.agreements.futureRemaining), 2)
  if (process.env.FULLSTACK_PHASE === 'DUE_DATE') {
    expect(Number(overview.financeEvents.netRetained)).toBeLessThan(0)
    expect(Number(overview.agreements.dueNow)).toBeCloseTo(2099, 2)
    expect(Number(overview.agreements.futureRemaining)).toBeCloseTo(28900, 2)
  }
  expect(overview.payroll.supported).toBe(false)

  await browserLogin(page)
  await page.goto(`/reports?from=${date}&to=${date}&tab=finance`)
  await expect(page.getByRole('heading', { name: 'التقارير' })).toBeVisible()
  await expect(page.getByText(/إجمالي أرصدة المرضى غير متاح مؤقتًا/)).toBeVisible()
  await expect(page.getByText('إجمالي المقبوض', { exact: true })).toBeVisible()
  await expect(page.getByText('طلبات معتمدة تنتظر التنفيذ', { exact: true })).toBeVisible()
  await expect(page.getByText(/أثر مالي صفر/)).toBeVisible()
  await expect(page.getByText('استردادات منفذة', { exact: true })).toBeVisible()
  const receivedMetric = page.getByRole('button', { name: /إجمالي المقبوض/ })
  const canonicalReceived = `${Number(overview.financeEvents.moneyReceived).toFixed(2)} ج.م`
  await expect(receivedMetric.getByText(canonicalReceived, { exact: true })).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  expect(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
  await expect(receivedMetric.getByText(canonicalReceived, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /إجمالي المقبوض/ }).click()
  await expect(page).toHaveURL(/detail=RECEIPT/)
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByText(/إجمالي السجلات:/)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath(`reports-${process.env.FULLSTACK_PHASE}-desktop.png`), fullPage: true })
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`from=${date}.*to=${date}`))

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/reports?from=${date}&to=${date}&tab=patients`)
  await expect(page.getByText('أحداث المريض المنفصلة')).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
  expect(overflow).toBe(false)
  await page.screenshot({ path: testInfo.outputPath(`reports-${process.env.FULLSTACK_PHASE}-mobile.png`), fullPage: true })

  const callCenter = await login(page.request, 'callcenter', teamPassword)
  const denied = await page.request.get(`/api/reports/overview?from=${date}&to=${date}`, { headers: { Authorization: `Bearer ${callCenter}` } })
  expect(denied.status()).toBe(403)
})
