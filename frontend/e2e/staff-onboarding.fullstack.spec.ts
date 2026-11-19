import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test'

test.skip(process.env.FULLSTACK_STAFF_ONBOARDING !== 'true', 'Runs only through the isolated onboarding verification runtime')
test.setTimeout(120_000)

const fixture = JSON.parse(process.env.FULLSTACK_ONBOARDING_FIXTURE ?? '{}') as {
  branchA: { id: string; name: string }
  branchB: { id: string; name: string }
}
const ownerPassword = process.env.DEV_OWNER_PASSWORD!
const mailRoot = process.env.FULLSTACK_MAIL_CAPTURE_ROOT!

test.beforeEach(async () => {
  const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url))
  backendRequire('./scripts/test-database-guard').assertSafeTestDatabase()
  if (process.env.DB_HOST !== '127.0.0.1') throw new Error('LOCAL_SYNTHETIC_FIXTURE_REQUIRED')
  const { Client } = backendRequire('pg')
  const db = new Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD })
  try {
    await db.connect()
    expect((await db.query('select current_database() as name')).rows[0].name).toBe(process.env.DB_NAME)
    // Cases use independent identities but share localhost; isolate only cross-case rate buckets.
    // Production limits remain active within each scenario, with a separate 429 regression.
    await db.query("delete from auth_rate_limits where action in ('LOGIN','ACCEPT_INVITATION','REFRESH')")
  } finally { await db.end() }
})

async function apiLogin(request: APIRequestContext, identifier: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { identifier, password } })
  expect(response.status()).toBe(200)
  return (await response.json()).data.accessToken as string
}

async function browserLogin(page: Page, identifier: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier)
  await page.getByLabel('كلمة المرور', { exact: true }).fill(password)
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  const response = await responsePromise
  expect(response.status()).toBe(200)
  await expect(page).not.toHaveURL(/\/login$/)
}

function capturedMail(recipient: string) {
  if (!fs.existsSync(mailRoot)) return []
  return fs.readdirSync(mailRoot)
    .filter(name => name.endsWith('.eml'))
    .map(name => {
      const file = path.join(mailRoot, name)
      return { content: fs.readFileSync(file, 'utf8'), modifiedAt: fs.statSync(file).mtimeMs }
    })
    .filter(message => message.content.toLowerCase().includes(recipient.toLowerCase()))
    .sort((left, right) => left.modifiedAt - right.modifiedAt)
}

async function waitForMail(recipient: string, priorCount: number) {
  await expect.poll(() => capturedMail(recipient).length, { timeout: 10_000 }).toBeGreaterThan(priorCount)
  return capturedMail(recipient).at(-1)!.content
}

function invitationLink(message: string) {
  const sections = message.split(/\r?\n\r?\n/)
  const body = sections.slice(1).join('\n\n')
  const base64Encoded = /Content-Transfer-Encoding:\s*base64/i.test(message)
  const decodedBody = base64Encoded
    ? Buffer.from(body.replace(/\s/g, ''), 'base64').toString('utf8')
    : body
  const unfolded = base64Encoded
    ? decodedBody
    : decodedBody
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_match, hexadecimal) => String.fromCharCode(Number.parseInt(hexadecimal, 16)))
  const match = unfolded.match(/http:\/\/127\.0\.0\.1:\d+\/accept-invitation\?token=[^\s<]+/)
  if (!match) throw new Error(`Synthetic invitation link was not captured (rawRoute=${message.includes('accept-invitation')}; decodedRoute=${unfolded.includes('accept-invitation')}; base64=${/Content-Transfer-Encoding:\s*base64/i.test(message)})`)
  return match[0]
}

async function modelPreMigrationInvitation(userId: string) {
  const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url))
  backendRequire('./scripts/test-database-guard').assertSafeTestDatabase()
  if (process.env.DB_HOST !== '127.0.0.1') throw new Error('LOCAL_SYNTHETIC_FIXTURE_REQUIRED')
  const { Client } = backendRequire('pg')
  const db = new Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD })
  try {
    await db.connect()
    expect((await db.query('select current_database() as name')).rows[0].name).toBe(process.env.DB_NAME)
    // Only model the nullable marker of a historical invitation; no credential or permission shortcut.
    const result = await db.query("update users set onboarding_method=null where id=$1 and status='INVITED' and exists (select 1 from auth_invitations where user_id=$1)", [userId])
    expect(result.rowCount).toBe(1)
  } finally { await db.end() }
}

async function activate(browser: Browser, link: string, password: string, accepted: boolean) {
  const context = await browser.newContext({ locale: 'ar-EG' })
  const page = await context.newPage()
  await page.goto(link)
  await page.getByLabel('كلمة المرور الجديدة').fill(password)
  await page.getByLabel('تأكيد كلمة المرور').fill(password)
  const activationResponse = page.waitForResponse(response => response.url().endsWith('/api/auth/invitations/accept') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'تفعيل الحساب' }).click()
  const result = await activationResponse
  if (accepted) {
    expect(result.status()).toBe(204)
    await expect(page.getByText('تم تفعيل حسابك بنجاح')).toBeVisible()
  } else {
    expect(result.status()).toBe(400)
    await expect(page.getByRole('alert')).toBeVisible()
  }
  await context.close()
}

test('invited identity correction, activation and live two-branch authorization transition remain connected', async ({ browser, page, request }) => {
  const suffix = `${Date.now()}`
  const initialIdentity = { username: `staff.old.${suffix}`, email: `staff.old.${suffix}@example.invalid` }
  const correctedIdentity = { username: `staff.corrected.${suffix}`, email: `staff.corrected.${suffix}@example.invalid` }
  const employeePassword = `SyntheticStaff${suffix}Aa1`
  const ownerToken = await apiLogin(request, 'owner', ownerPassword)

  await browserLogin(page, 'owner', ownerPassword)
  await page.goto('/team')
  await page.getByRole('button', { name: 'إضافة موظف' }).click()
  await page.getByLabel('الاسم الكامل').fill(`موظف دعوات تجريبي ${suffix}`)
  await page.getByLabel('البريد الإلكتروني').fill(initialIdentity.email)
  await page.getByLabel('اسم المستخدم').fill(initialIdentity.username)
  await page.locator('fieldset').filter({ hasText: 'فروع العمل' }).getByLabel(fixture.branchA.name).check()
  await page.locator('fieldset').filter({ hasText: 'فروع الدخول للنظام' }).getByLabel(fixture.branchA.name).check()
  await page.locator('fieldset').filter({ hasText: 'الأدوار' }).getByLabel('الاستقبال').check()
  const initialMailCount = capturedMail(initialIdentity.email).length
  const createResponsePromise = page.waitForResponse(response => response.url().endsWith('/api/employees') && response.request().method() === 'POST')
  await page.getByLabel('طريقة بدء الاستخدام').selectOption('INVITATION')
  await page.getByRole('button', { name: 'إضافة وإرسال الدعوة' }).click()
  const createResponse = await createResponsePromise
  expect(createResponse.status(), await createResponse.text()).toBe(201)
  const created = (await createResponse.json()).data.employee
  const firstInvite = invitationLink(await waitForMail(initialIdentity.email, initialMailCount))
  await modelPreMigrationInvitation(created.account.id)

  await page.goto(`/team/${created.id}`)
  const correctedMailCount = capturedMail(correctedIdentity.email).length
  await page.getByLabel('البريد الإلكتروني المصحح').fill(correctedIdentity.email)
  await page.getByLabel('اسم المستخدم المصحح').fill(correctedIdentity.username)
  const correctionResponsePromise = page.waitForResponse(response => response.url().endsWith(`/api/auth/users/${created.account.id}/invited-identity`) && response.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'حفظ التصحيح', exact: true }).click()
  expect((await correctionResponsePromise).ok()).toBe(true)
  expect(capturedMail(correctedIdentity.email)).toHaveLength(correctedMailCount)
  await page.getByRole('button', { name: 'إعادة إرسال الدعوة', exact: true }).click()
  await page.getByRole('button', { name: 'إرسال الدعوة', exact: true }).click()
  const replacementInvite = invitationLink(await waitForMail(correctedIdentity.email, correctedMailCount))

  await activate(browser, firstInvite, `Rejected${suffix}Aa1`, false)
  await activate(browser, replacementInvite, employeePassword, true)
  const employeeToken = await apiLogin(request, correctedIdentity.username, employeePassword)

  const patientResponse = await request.post('/api/patients', {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: {
      fullName: `مريض فرع أ التجريبي ${suffix}`,
      phone: `010${suffix.slice(-8)}`,
      registrationBranchId: fixture.branchA.id,
      idempotencyKey: `staff-onboarding-${suffix}`,
    },
  })
  expect(patientResponse.status(), await patientResponse.text()).toBe(201)
  const patientId = (await patientResponse.json()).data.patient.id as string
  expect((await request.get(`/api/patients/${patientId}`, { headers: { Authorization: `Bearer ${employeeToken}` } })).status()).toBe(200)

  const employeeContext = await browser.newContext({ locale: 'ar-EG' })
  const employeePage = await employeeContext.newPage()
  await browserLogin(employeePage, correctedIdentity.username, employeePassword)
  await expect(employeePage).toHaveURL(/\/reception\/today$/)

  await page.goto(`/team/${created.id}`)
  await page.getByRole('button', { name: 'تعديل الملف' }).click()
  await page.locator('fieldset').filter({ hasText: 'فروع العمل' }).getByLabel(fixture.branchB.name).check()
  await page.getByRole('button', { name: 'حفظ التغييرات' }).click()
  await expect(page.getByText('تم حفظ بيانات الموظف')).toBeVisible()

  const accessBranches = page.locator('fieldset').filter({ hasText: 'فروع الدخول للنظام' })
  await accessBranches.getByLabel(fixture.branchA.name).uncheck()
  await accessBranches.getByLabel(fixture.branchB.name).check()
  await page.getByRole('button', { name: 'حفظ فروع الدخول' }).click()
  await page.getByRole('button', { name: 'حفظ التغيير' }).click()
  await expect(employeePage.getByText(fixture.branchB.name, { exact: true })).toBeVisible({ timeout: 3_000 })
  await expect(employeePage.getByText(`مريض فرع أ التجريبي ${suffix}`)).toHaveCount(0)

  const reassignedToken = await apiLogin(request, correctedIdentity.username, employeePassword)
  const deniedPatient = await request.get(`/api/patients/${patientId}`, { headers: { Authorization: `Bearer ${reassignedToken}` } })
  expect([403, 404]).toContain(deniedPatient.status())
  const deniedFinance = await request.get(`/api/finance/patient-accounts/${patientId}`, { headers: { Authorization: `Bearer ${reassignedToken}` } })
  expect([403, 404]).toContain(deniedFinance.status())

  const roles = page.locator('fieldset').filter({ hasText: 'الأدوار' })
  await roles.getByLabel('الاستقبال').uncheck()
  await roles.getByLabel('مسؤول تأكيد المواعيد').check()
  await page.getByRole('button', { name: 'حفظ الأدوار' }).click()
  await page.getByRole('button', { name: 'حفظ التغيير' }).click()
  await expect(employeePage).toHaveURL(/\/call-center\?section=confirmations$/, { timeout: 3_000 })
  await expect(employeePage.getByText(`مريض فرع أ التجريبي ${suffix}`)).toHaveCount(0)

  await employeeContext.close()
})

test('an A-only Owner cannot correct a B-only invited employee identity or invalidate its invitation', async ({ browser, page, request }) => {
  const suffix = `${Date.now()}`
  const branchOwner = {
    username: `owner.branch.a.${suffix}`,
    email: `owner.branch.a.${suffix}@example.invalid`,
    password: `SyntheticOwner${suffix}Aa1`,
  }
  const branchTarget = {
    username: `staff.branch.b.${suffix}`,
    email: `staff.branch.b.${suffix}@example.invalid`,
    password: `SyntheticTarget${suffix}Aa1`,
  }
  const attemptedEmail = `unauthorized.branch.b.${suffix}@example.invalid`

  await browserLogin(page, 'owner', ownerPassword)
  await page.goto('/team')
  await page.getByRole('button', { name: 'إضافة موظف' }).click()
  await page.getByLabel('الاسم الكامل').fill(`مالك فرع أ تجريبي ${suffix}`)
  await page.getByLabel('البريد الإلكتروني').fill(branchOwner.email)
  await page.getByLabel('اسم المستخدم').fill(branchOwner.username)
  await page.locator('fieldset').filter({ hasText: 'فروع العمل' }).getByLabel(fixture.branchA.name).check()
  await page.locator('fieldset').filter({ hasText: 'فروع الدخول للنظام' }).getByLabel(fixture.branchA.name).check()
  await page.locator('fieldset').filter({ hasText: 'الأدوار' }).getByLabel('المالك / الإدارة').check()
  const ownerMailCount = capturedMail(branchOwner.email).length
  const createOwnerPromise = page.waitForResponse(response => response.url().endsWith('/api/employees') && response.request().method() === 'POST')
  await page.getByLabel('طريقة بدء الاستخدام').selectOption('INVITATION')
  await page.getByRole('button', { name: 'إضافة وإرسال الدعوة' }).click()
  const createOwnerResponse = await createOwnerPromise
  expect(createOwnerResponse.status(), await createOwnerResponse.text()).toBe(201)
  const ownerInvite = invitationLink(await waitForMail(branchOwner.email, ownerMailCount))
  await activate(browser, ownerInvite, branchOwner.password, true)
  const branchOwnerToken = await apiLogin(request, branchOwner.username, branchOwner.password)
  const ownerContext = await browser.newContext({ locale: 'ar-EG' })
  const scopedOwnerPage = await ownerContext.newPage()
  await browserLogin(scopedOwnerPage, branchOwner.username, branchOwner.password)
  await scopedOwnerPage.goto('/team')
  await scopedOwnerPage.getByRole('button', { name: 'إضافة موظف', exact: true }).click()
  for (const title of ['فروع العمل', 'فروع الدخول للنظام']) {
    const selector = scopedOwnerPage.getByRole('dialog').locator('fieldset').filter({ hasText: title })
    await expect(selector.getByLabel(fixture.branchA.name)).toBeVisible()
    await expect(selector.getByLabel(fixture.branchB.name)).toHaveCount(0)
  }
  const scopedReferenceResponse = await request.get('/api/auth/account-reference-data', { headers: { Authorization: `Bearer ${branchOwnerToken}` } })
  expect(scopedReferenceResponse.status()).toBe(200)
  const scopedReference = (await scopedReferenceResponse.json()).data
  expect(scopedReference.branches.map((branch: { id: string }) => branch.id)).toEqual([fixture.branchA.id])
  const roleId = scopedReference.roles.find((role: { code: string }) => role.code === 'RECEPTION').id
  const ownerRoleId = scopedReference.roles.find((role: { code: string }) => role.code === 'OWNER').id
  for (const [workBranchIds, accessBranchIds] of [
    [[fixture.branchB.id], [fixture.branchB.id]],
    [[fixture.branchA.id], [fixture.branchB.id]],
    [[fixture.branchA.id, fixture.branchB.id], [fixture.branchA.id]],
  ]) {
    const deniedCreation = await request.post('/api/employees', {
      headers: { Authorization: `Bearer ${branchOwnerToken}` },
      // Owner targets legitimately support work/access differences; test scope rejection rather than malformed Reception assignments.
      data: { fullName: 'Synthetic denied employee', username: `forged.${suffix}`, email: `forged.${suffix}@example.invalid`, roleIds: [accessBranchIds.some(id => !workBranchIds.includes(id)) ? ownerRoleId : roleId], workBranchIds, accessBranchIds, onboardingMethod: 'INVITATION' },
    })
    expect(deniedCreation.status()).toBe(403)
    expect(capturedMail(`forged.${suffix}@example.invalid`)).toHaveLength(0)
  }
  await ownerContext.close()

  await page.goto('/team')
  await page.getByRole('button', { name: 'إضافة موظف' }).click()
  await page.getByLabel('الاسم الكامل').fill(`موظف فرع ب مدعو ${suffix}`)
  await page.getByLabel('البريد الإلكتروني').fill(branchTarget.email)
  await page.getByLabel('اسم المستخدم').fill(branchTarget.username)
  await page.locator('fieldset').filter({ hasText: 'فروع العمل' }).getByLabel(fixture.branchB.name).check()
  await page.locator('fieldset').filter({ hasText: 'فروع الدخول للنظام' }).getByLabel(fixture.branchB.name).check()
  await page.locator('fieldset').filter({ hasText: 'الأدوار' }).getByLabel('الاستقبال').check()
  const targetMailCount = capturedMail(branchTarget.email).length
  const createTargetPromise = page.waitForResponse(response => response.url().endsWith('/api/employees') && response.request().method() === 'POST')
  await page.getByLabel('طريقة بدء الاستخدام').selectOption('INVITATION')
  await page.getByRole('button', { name: 'إضافة وإرسال الدعوة' }).click()
  const createTargetResponse = await createTargetPromise
  expect(createTargetResponse.status(), await createTargetResponse.text()).toBe(201)
  const target = (await createTargetResponse.json()).data.employee
  const originalTargetInvite = invitationLink(await waitForMail(branchTarget.email, targetMailCount))
  const unauthorizedMailCount = capturedMail(attemptedEmail).length

  const denied = await request.patch(`/api/auth/users/${target.account.id}/invited-identity`, {
    headers: { Authorization: `Bearer ${branchOwnerToken}` },
    data: { username: `unauthorized.branch.b.${suffix}`, email: attemptedEmail },
  })
  expect(denied.status()).toBe(404)
  expect((await denied.json()).error.code).toBe('AUTH_USER_NOT_FOUND')
  expect(capturedMail(attemptedEmail)).toHaveLength(unauthorizedMailCount)

  await activate(browser, originalTargetInvite, branchTarget.password, true)
  await expect(apiLogin(request, branchTarget.username, branchTarget.password)).resolves.toEqual(expect.any(String))
})
