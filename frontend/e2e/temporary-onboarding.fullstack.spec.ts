import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { test, expect, type Page } from '@playwright/test'

test.skip(process.env.TEMPORARY_ONBOARDING_TEST !== 'true', 'Requires isolated temporary onboarding test runtime')
// Independent cases share one synthetic runtime, but must not inherit each other's
// IP-based throttling buckets. Production rate limits remain enabled within every case.
test.beforeEach(async () => {
  const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url))
  backendRequire('./scripts/test-database-guard').assertSafeTestDatabase()
  if (process.env.DB_NAME !== process.env.TEST_DATABASE_NAME || process.env.DB_HOST !== '127.0.0.1' || process.env.CLASS_DENT_ENVIRONMENT !== 'test') throw new Error('ISOLATED_BROWSER_FIXTURE_REQUIRED')
  const { Client } = backendRequire('pg')
  const db = new Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD })
  try {
    await db.connect()
    if ((await db.query('select current_database() as name')).rows[0].name !== process.env.TEST_DATABASE_NAME) throw new Error('DATABASE_IDENTITY_MISMATCH')
    await db.query("delete from auth_rate_limits where action in ('LOGIN','CHANGE_PASSWORD','ISSUE_TEMPORARY_CREDENTIAL','REFRESH')")
  } finally { await db.end() }
})

async function login(page: Page, identifier: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier)
  await page.getByLabel('كلمة المرور', { exact: true }).fill(password)
  const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  const r = await response
  expect(r.status()).toBe(200)
  return (await r.json()).data.accessToken as string
}

async function manualAccountSnapshot(userId: string) {
  const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url))
  backendRequire('./scripts/test-database-guard').assertSafeTestDatabase()
  if (process.env.DB_NAME !== process.env.TEST_DATABASE_NAME || process.env.DB_HOST !== '127.0.0.1' || process.env.CLASS_DENT_ENVIRONMENT !== 'test') throw new Error('ISOLATED_BROWSER_FIXTURE_REQUIRED')
  const { Client } = backendRequire('pg')
  const db = new Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD })
  try {
    await db.connect()
    const user = (await db.query('select password_hash, temporary_password_expires_at, must_change_password, status, onboarding_method from users where id=$1', [userId])).rows[0]
    const counts: Record<string, number> = {}
    for (const table of ['auth_invitations', 'password_reset_tokens', 'auth_sessions']) counts[table] = Number((await db.query(`select count(*) as n from ${table} where user_id=$1`, [userId])).rows[0].n)
    const smtpCount = fs.readdirSync(process.env.FULLSTACK_MAIL_CAPTURE_ROOT!).filter(name => name.endsWith('.eml')).length
    return { user, counts, smtpCount }
  } finally { await db.end() }
}

test('Owner creates manual account, hands off temporary credential once, employee changes password before any workspace', async ({ page, browser, request }, testInfo) => {
  const id = randomUUID().slice(0, 8)
  const originalUsername = `temporary.${id}`
  await login(page, 'owner', process.env.DEV_OWNER_PASSWORD!)
  await page.goto('/team')
  await page.getByRole('button', { name: 'إضافة موظف' }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('الاسم الكامل', { exact: true }).fill(`موظف اختبار مؤقت ${id}`)
  await expect(form.getByLabel('البريد الإلكتروني (اختياري)', { exact: true })).toHaveValue('')
  await form.getByLabel('اسم المستخدم', { exact: true }).fill(originalUsername)
  for (const title of ['فروع العمل', 'فروع الدخول للنظام']) await form.locator('fieldset').filter({ hasText: title }).getByRole('checkbox').first().check()
  await form.locator('fieldset').filter({ hasText: 'الأدوار' }).getByLabel('الاستقبال', { exact: true }).check()
  await expect(form.getByText('هوية دخول داخلية:')).toBeVisible()
  await expect(form.getByLabel('طريقة بدء الاستخدام')).toHaveCount(0)
  const createdResponse = page.waitForResponse(r => r.url().endsWith('/api/employees') && r.request().method() === 'POST')
  await form.getByRole('button', { name: 'إنشاء الحساب المعلّق' }).click()
  const created = await createdResponse
  expect(created.status()).toBe(201)
  const employee = (await created.json()).data.employee
  await expect(page).toHaveURL(new RegExp(`/team/${employee.id}$`))
  const initial = await manualAccountSnapshot(employee.account.id)
  expect(initial.counts.auth_invitations).toBe(0)
  expect(initial.user.onboarding_method).toBe('TEMPORARY_PASSWORD')
  await page.getByLabel('اسم المستخدم المصحح').fill(`temporary.corrected.${id}`)
  const corrected = page.waitForResponse(r => r.url().endsWith('/invited-identity') && r.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'حفظ التصحيح', exact: true }).click()
  expect((await corrected).status()).toBe(200)
  expect(JSON.stringify(await manualAccountSnapshot(employee.account.id)) === JSON.stringify(initial)).toBe(true)
  await expect(page.getByRole('button', { name: 'إعادة إرسال الدعوة', exact: true })).toHaveCount(0)
  async function issue(button: string) {
    await page.getByRole('button', { name: button, exact: true }).click()
    const d = page.getByRole('dialog', { name: 'تسليم كلمة مرور مؤقتة' })
    await expect(d.getByRole('button', { name: 'إصدار وعرض مرة واحدة' })).toBeDisabled()
    await d.getByLabel('تحققت من هوية الموظف قبل تسليم بيانات الدخول').check()
    await d.getByLabel('سأسلّمها للموظف عبر قناة خاصة، بدون حفظها في ملفات أو تقارير').check()
    await d.getByLabel('سبب الإصدار').fill('Synthetic verified protected handoff')
    const response = page.waitForResponse(r => r.url().endsWith('/temporary-credential'))
    await d.getByRole('button', { name: 'إصدار وعرض مرة واحدة' }).click()
    const r = await response
    expect(r.status()).toBe(200)
    expect(r.headers()['cache-control']).toContain('no-store')
    const payload = (await r.json()).data
    expect(typeof payload.temporaryPassword === 'string' && payload.temporaryPassword.length === 24).toBe(true)
    await expect(d.getByRole('button', { name: 'إظهار الكلمة للتسليم' })).toBeVisible()
    await d.getByRole('button', { name: 'إنهاء التسليم وإخفاء الكلمة' }).click()
    expect(await page.locator('input[type=password]').count()).toBe(0)
    return payload.temporaryPassword as string
  }
  const old = await issue('إصدار كلمة مرور مؤقتة')
  const temporary = await issue('إعادة إصدار كلمة مرور مؤقتة')
  const issuedSnapshot = await manualAccountSnapshot(employee.account.id)
  expect(issuedSnapshot.user.must_change_password).toBe(true)
  await page.getByLabel('اسم المستخدم المصحح').fill(`temporary.final.${id}`)
  const renamed = page.waitForResponse(r => r.url().endsWith('/invited-identity') && r.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'حفظ التصحيح', exact: true }).click()
  expect((await renamed).status()).toBe(200)
  await page.getByRole('button', { name: 'تعديل الملف', exact: true }).click()
  await page.getByLabel('الاسم', { exact: true }).fill(`موظف اختبار مصحح ${id}`)
  await page.getByLabel('القسم', { exact: true }).fill('Synthetic onboarding regression')
  const profileSaved = page.waitForResponse(r => r.url().endsWith(`/api/employees/${employee.id}`) && r.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'حفظ التغييرات', exact: true }).click()
  expect((await profileSaved).status()).toBe(200)
  expect(JSON.stringify(await manualAccountSnapshot(employee.account.id)) === JSON.stringify(issuedSnapshot)).toBe(true)
  const ownerSession = await request.post('/api/auth/login', { data: { identifier: 'owner', password: process.env.DEV_OWNER_PASSWORD! } })
  expect(ownerSession.status()).toBe(200)
  const ownerToken = (await ownerSession.json()).data.accessToken
  const inviteDenied = await request.post(`/api/auth/users/${employee.account.id}/invitation`, { headers: { Authorization: `Bearer ${ownerToken}` } })
  expect(inviteDenied.status()).toBe(409)
  expect(JSON.stringify(await manualAccountSnapshot(employee.account.id)) === JSON.stringify(issuedSnapshot)).toBe(true)
  await expect(page.getByRole('button', { name: 'إعادة تعيين كلمة المرور', exact: true })).toHaveCount(0)
  const rejected = await request.post('/api/auth/login', { data: { identifier: 'temporary.final.' + id, password: old } })
  expect(rejected.status()).toBe(401)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const employeePage = await ctx.newPage()
  const token = await login(employeePage, `temporary.final.${id}`, temporary)
  await expect(employeePage.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
  for (const endpoint of ['/api/patients', '/api/appointments', '/api/finance/daily-summary']) {
    const r = await request.get(endpoint, { headers: { Authorization: `Bearer ${token}` } })
    expect(r.status()).toBe(403)
    expect((await r.json()).error.code).toBe('AUTH_PASSWORD_CHANGE_REQUIRED')
  }
  await employeePage.goto('/reports')
  await expect(employeePage.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
  await employeePage.reload()
  await expect(employeePage.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
  expect(await employeePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const password = `مفتاح خاص وتجربة آمنة ${randomUUID()}`
  // Capture only the empty form: no credential, token, or real identity is visible.
  await employeePage.screenshot({ path: testInfo.outputPath('forced-change-empty-mobile.png'), fullPage: true, animations: 'disabled' })
  await employeePage.getByLabel('كلمة المرور الحالية', { exact: true }).fill(temporary)
  await employeePage.getByLabel('كلمة المرور الجديدة', { exact: true }).fill(password)
  await employeePage.getByLabel('تأكيد كلمة المرور الجديدة', { exact: true }).fill(password)
  await employeePage.getByRole('button', { name: 'تغيير كلمة المرور', exact: true }).click()
  const change = employeePage.waitForResponse(r => r.url().endsWith('/change-password'))
  await employeePage.getByRole('button', { name: 'حفظ كلمة المرور', exact: true }).click()
  expect((await change).status()).toBe(204)
  await expect(employeePage).toHaveURL(/\/login$/)
  expect((await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })).status()).toBe(401)
  const finalAccess = await login(employeePage, `temporary.final.${id}`, password)
  await expect(employeePage).toHaveURL(/\/reception\/today$/)
  await expect(employeePage.getByText('لا يوجد مرضى داخل العيادة الآن.')).toBeVisible()
  await employeePage.screenshot({ path: testInfo.outputPath('authorized-empty-reception.png'), fullPage: true, animations: 'disabled' })
  await page.reload()
  await expect(page.getByText('لا يوجد تغيير إلزامي لكلمة المرور', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'إصدار كلمة مرور مؤقتة جديدة', exact: true })).toBeVisible()
  const recoveredTemporary = await issue('إصدار كلمة مرور مؤقتة جديدة')
  expect((await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${finalAccess}` } })).status()).toBe(401)
  expect((await request.post('/api/auth/login', { data: { identifier: `temporary.final.${id}`, password } })).status()).toBe(401)
  await login(employeePage, `temporary.final.${id}`, recoveredTemporary)
  await expect(employeePage.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
  await ctx.close()
})

const operationalRoles = [
  ['OWNER', 'owner-a', '/dashboard'], ['OWNER', 'owner-b', '/dashboard'],
  ['DOCTOR', 'doctor-a', '/doctor'], ['DOCTOR', 'doctor-b', '/doctor'], ['DOCTOR', 'doctor-c', '/doctor'],
  ['CALL_CENTER', 'orthodontic-calls', '/call-center'], ['RECEPTION', 'reception-shift', '/reception/today'],
  ['CALL_CENTER', 'prosthodontic-calls', '/call-center'],
  ['CONFIRMATION_AGENT', 'confirmation', '/call-center?section=confirmations'],
  ['FINANCE_VIEWER', 'viewer', '/finance/viewer'],
] as const
for (const [role, identity, destination] of operationalRoles) {
  test(`synthetic ${identity} completes restricted login and opens its empty authorized workspace`, async ({ page, request }) => {
    // Fixture setup uses the same authorized HTTP operations; the first test covers Owner UI creation.
    const initial = await request.post('/api/auth/login', { data: { identifier: 'owner', password: process.env.DEV_OWNER_PASSWORD! } })
    expect(initial.status()).toBe(200)
    const headers = { Authorization: `Bearer ${(await initial.json()).data.accessToken}` }
    const referenceResponse = await request.get('/api/auth/account-reference-data', { headers })
    expect(referenceResponse.status()).toBe(200)
    const reference = (await referenceResponse.json()).data
    const id = randomUUID().slice(0, 8), email = `${identity}.${id}@example.invalid`
    const roleId = reference.roles.find((r: { code: string }) => r.code === role).id
    const branchId = reference.branches[0].id
    const created = await request.post('/api/employees', { headers, data: {
      fullName: `Synthetic ${identity} ${id}`, email, username: `${identity}.${id}`,
      roleIds: [roleId], workBranchIds: [branchId], accessBranchIds: [branchId], onboardingMethod: 'TEMPORARY_PASSWORD',
    } })
    expect(created.status()).toBe(201)
    const employee = (await created.json()).data.employee
    if (role === 'DOCTOR') expect((await request.post('/api/doctors', { headers, data: { employeeId: employee.id, specialty: 'Synthetic clinical test' } })).status()).toBe(201)
    const issued = await request.post(`/api/auth/users/${employee.account.id}/temporary-credential`, { headers, data: { identityVerified: true, handoffConfirmed: true, reason: 'Synthetic independent role handoff' } })
    expect(issued.status()).toBe(200)
    const temporary = (await issued.json()).data.temporaryPassword
    const restricted = await login(page, email, temporary)
    expect((await request.get('/api/patients', { headers: { Authorization: `Bearer ${restricted}` } })).status()).toBe(403)
    await expect(page.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
    const chosen = `unique mountain lantern ${randomUUID()}`
    await page.getByLabel('كلمة المرور الحالية', { exact: true }).fill(temporary)
    await page.getByLabel('كلمة المرور الجديدة', { exact: true }).fill(chosen)
    await page.getByLabel('تأكيد كلمة المرور الجديدة', { exact: true }).fill(chosen)
    await page.getByRole('button', { name: 'تغيير كلمة المرور', exact: true }).click()
    const changed = page.waitForResponse(r => r.url().endsWith('/change-password'))
    await page.getByRole('button', { name: 'حفظ كلمة المرور', exact: true }).click()
    expect((await changed).status()).toBe(204)
    await expect(page).toHaveURL(/\/login$/)
    const access = await login(page, email, chosen)
    await expect(page).toHaveURL(destination)
    const me = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${access}` } })
    expect(me.status()).toBe(200)
    const context = (await me.json()).data
    expect(context.user.id).toBe(employee.account.id)
    expect(context.roles).toEqual([role])
    expect(context.branches.map((b: { id: string }) => b.id)).toEqual([branchId])
    if (role === 'DOCTOR') {
      await expect(page.getByText('لا توجد حالات نشطة في هذا التصنيف.')).toBeVisible()
      expect((await request.get('/api/finance/daily-summary', { headers: { Authorization: `Bearer ${access}` } })).status()).toBe(403)
      expect(await page.getByRole('link', { name: 'الحسابات', exact: true }).count()).toBe(0)
    } else if (role === 'RECEPTION') await expect(page.getByText('لا يوجد مرضى داخل العيادة الآن.')).toBeVisible()
    else if (role === 'CONFIRMATION_AGENT') await expect(page.getByText('لا توجد مواعيد تحتاج تواصل في هذا الفلتر.')).toBeVisible()
    else if (role === 'FINANCE_VIEWER') await expect(page.getByText('لا توجد عمليات مالية مصرح بها في الفترة.')).toBeVisible()
    else if (role === 'CALL_CENTER') await expect(page.getByText('لا توجد متابعات في القائمة دي.')).toBeVisible()
    else await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(destination)
    await expect(page.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toHaveCount(0)
  })
}


test('real API throttling still rejects the eleventh identical login attempt', async ({ request }) => {
  const identifier = `nonexistent.${randomUUID()}@example.invalid`
  for (let index = 0; index < 10; index++) expect((await request.post('/api/auth/login', { data: { identifier, password: 'synthetic incorrect credential' } })).status()).toBe(401)
  const rejected = await request.post('/api/auth/login', { data: { identifier, password: 'synthetic incorrect credential' } })
  expect(rejected.status()).toBe(429)
  expect(Number(rejected.headers()['retry-after'])).toBeGreaterThan(0)
})
