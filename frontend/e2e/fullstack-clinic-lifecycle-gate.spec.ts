/* eslint-disable @typescript-eslint/no-explicit-any -- This gate validates dynamic real API envelopes. */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { setHistoricalBusinessClock } from './support/historicalBusinessClock'

test.skip(process.env.FULLSTACK_LIFECYCLE !== 'true', 'Runs only through the guarded isolated lifecycle runner')
test.setTimeout(120_000)

const fixture = JSON.parse(process.env.FULLSTACK_FIXTURE ?? '{}')
const ownerPassword = process.env.DEV_OWNER_PASSWORD!
const receptionPassword = process.env.DEV_RECEPTION_PASSWORD!
const teamPassword = process.env.DEV_TEAM_PASSWORD!

async function login(request: APIRequestContext, identifier: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { identifier, password } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data.accessToken as string
}

async function api(request: APIRequestContext, token: string, method: 'get'|'post'|'put'|'patch', route: string, data?: unknown) {
  const response = await request[method](route, { headers: { Authorization: `Bearer ${token}` }, ...(data === undefined ? {} : { data }) })
  expect(response.ok(), `${method.toUpperCase()} ${route}: ${await response.text()}`).toBeTruthy()
  return (await response.json()).data
}

async function browserLogin(page: Page, identifier: string, password: string) {
  await page.context().clearCookies()
  await page.goto('/login')
  await page.evaluate(() => localStorage.clear())
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier)
  await page.locator('input[type="password"]').fill(password)
  const responsePromise = page.waitForResponse((response) => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  const response = await responsePromise
  expect(response.ok(), `POST ${response.url()}: ${await response.text()}`).toBeTruthy()
  await expect(page).not.toHaveURL(/\/login$/)
}

async function clickAndCapture(page: Page, matcher: (response: import('@playwright/test').Response) => boolean, click: () => Promise<void>) {
  const pending = page.waitForResponse(matcher)
  await click()
  const response = await pending
  expect(response.ok(), `${response.request().method()} ${response.url()}: ${await response.text()}`).toBeTruthy()
  return (await response.json()).data
}

async function navigateWithinApp(page: Page, route: string) {
  await page.evaluate((nextRoute) => {
    window.history.pushState({}, '', nextRoute)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, route)
  await expect(page).toHaveURL(new RegExp(`${route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
}

test('Reception handoff uses the canonical patient account and remains safe across retry, patient change and acknowledgement', async ({ page, request }) => {
  const primary = fixture.receptionHandoffBrowser.account
  const zero = fixture.receptionHandoffBrowser.zero
  const foreign = fixture.receptionHandoffBrowser.foreign
  const reception = await login(request, 'reception', receptionPassword)
  const callCenter = await login(request, 'callcenter', teamPassword)
  const denied = await request.get(`/api/finance/patient-accounts/${primary.patientId}`, { headers: { Authorization: `Bearer ${callCenter}` } })
  expect(denied.status()).toBe(403)
  const wrongBranch = await request.get(`/api/finance/patient-accounts/${foreign.patientId}`, { headers: { Authorization: `Bearer ${reception}` } })
  expect(wrongBranch.status()).toBe(404)
  expect(await wrongBranch.text()).not.toContain(foreign.patientName)

  const accountBefore = await api(request, reception, 'get', `/api/finance/patient-accounts/${primary.patientId}`)
  expect(accountBefore.summary).toMatchObject({ charges: '321.00', payments: '0.00', remaining: '321.00' })
  expect(accountBefore.outstandingCharges).toHaveLength(2)
  expect(accountBefore.outstandingCharges[0]).toMatchObject({ id: primary.oldestChargeId, remaining: '200.00' })
  expect(accountBefore.payments).toHaveLength(0)

  await setHistoricalBusinessClock(page, new Date(`${fixture.businessDate}T09:00:00+03:00`))
  await browserLogin(page, 'reception', receptionPassword)
  await page.goto('/reception/today')

  let primaryAccountRequests = 0
  page.on('request', (candidate) => {
    if (candidate.method() === 'GET' && candidate.url().endsWith(`/api/finance/patient-accounts/${primary.patientId}`)) primaryAccountRequests += 1
  })
  await page.route(`**/api/finance/patient-accounts/${primary.patientId}`, (route) => route.abort('failed'), { times: 1 })
  const primaryRow = page.locator('tr').filter({ hasText: primary.patientName })
  await primaryRow.getByRole('button', { name: 'فتح التسليم والحساب' }).click()
  let drawer = page.getByRole('dialog')
  await expect(drawer.getByRole('heading', { name: primary.patientName })).toBeVisible()
  await expect(drawer.getByText('تعذر تحميل حساب المريض.')).toBeVisible()
  await expect(drawer.getByText(`${primary.rawHandoffAmount} ج.م`, { exact: true })).toHaveCount(0)

  const canonicalResponse = page.waitForResponse((response) => response.url().endsWith(`/api/finance/patient-accounts/${primary.patientId}`) && response.request().method() === 'GET')
  await drawer.getByRole('button', { name: 'إعادة المحاولة' }).click()
  const loaded = await canonicalResponse
  expect(loaded.ok(), await loaded.text()).toBeTruthy()
  expect((await loaded.json()).data.summary).toMatchObject({ charges: '321.00', payments: '0.00', remaining: '321.00' })
  let accountSection = drawer.getByRole('heading', { name: 'إجمالي حساب المريض' }).locator('..')
  await expect(accountSection.getByText('321.00 ج.م', { exact: true })).toHaveCount(2)
  await expect(accountSection.getByText('0.00 ج.م', { exact: true })).toBeVisible()
  expect(primaryAccountRequests).toBe(2)
  await drawer.getByRole('button', { name: 'إغلاق' }).click()

  let releaseZeroResponse = () => undefined
  let markZeroRequestStarted = () => undefined
  const zeroRequestStarted = new Promise<void>((resolve) => { markZeroRequestStarted = resolve })
  const holdZeroResponse = new Promise<void>((resolve) => { releaseZeroResponse = resolve })
  await page.route(`**/api/finance/patient-accounts/${zero.patientId}`, async (route) => {
    markZeroRequestStarted()
    await holdZeroResponse
    await route.continue()
  }, { times: 1 })
  const zeroRow = page.locator('tr').filter({ hasText: zero.patientName })
  await zeroRow.getByRole('button', { name: 'فتح التسليم والحساب' }).click()
  await zeroRequestStarted
  drawer = page.getByRole('dialog')
  await expect(drawer.getByRole('heading', { name: zero.patientName })).toBeVisible()
  accountSection = drawer.getByRole('heading', { name: 'إجمالي حساب المريض' }).locator('..')
  await expect(accountSection.getByText('جاري تحميل حساب المريض…')).toBeVisible()
  await expect(accountSection.getByText('321.00 ج.م', { exact: true })).toHaveCount(0)
  releaseZeroResponse()
  await expect(accountSection.getByText('0.00 ج.م', { exact: true })).toHaveCount(3)
  await drawer.getByRole('button', { name: 'إغلاق' }).click()

  await primaryRow.getByRole('button', { name: 'فتح التسليم والحساب' }).click()
  drawer = page.getByRole('dialog')
  accountSection = drawer.getByRole('heading', { name: 'إجمالي حساب المريض' }).locator('..')
  await expect(accountSection.getByText('321.00 ج.م', { exact: true })).toHaveCount(2)
  let acknowledgeRequests = 0
  page.on('request', (candidate) => {
    if (candidate.method() === 'POST' && candidate.url().endsWith(`/api/operations/reception-handoffs/${primary.handoffId}/acknowledge`)) acknowledgeRequests += 1
  })
  await page.route(`**/api/operations/reception-handoffs/${primary.handoffId}/acknowledge`, (route) => route.abort('failed'), { times: 1 })
  await drawer.getByRole('button', { name: 'تأكيد استلام التسليم' }).click()
  await expect(drawer).toBeVisible()
  const stillPending = await api(request, reception, 'get', '/api/operations/reception-handoffs?status=PENDING')
  expect(stillPending.some((handoff: any) => handoff.id === primary.handoffId)).toBe(true)

  const handoffRefresh = page.waitForResponse((response) => response.url().includes('/api/operations/reception-handoffs?status=PENDING') && response.request().method() === 'GET')
  const acknowledgedResponse = page.waitForResponse((response) => response.url().endsWith(`/api/operations/reception-handoffs/${primary.handoffId}/acknowledge`) && response.request().method() === 'POST')
  await drawer.getByRole('button', { name: 'تأكيد استلام التسليم' }).click()
  expect((await acknowledgedResponse).ok()).toBeTruthy()
  await handoffRefresh
  await expect(drawer).toHaveCount(0)
  expect(acknowledgeRequests).toBe(2)
  const acknowledged = await api(request, reception, 'get', '/api/operations/reception-handoffs?status=ACKNOWLEDGED')
  expect(acknowledged.filter((handoff: any) => handoff.id === primary.handoffId)).toHaveLength(1)

  const accountAfterAcknowledgement = await api(request, reception, 'get', `/api/finance/patient-accounts/${primary.patientId}`)
  expect(accountAfterAcknowledgement.summary).toEqual(accountBefore.summary)
  expect(accountAfterAcknowledgement.outstandingCharges).toHaveLength(accountBefore.outstandingCharges.length)
  expect(accountAfterAcknowledgement.payments).toHaveLength(accountBefore.payments.length)

  await primaryRow.getByRole('button', { name: 'فتح التسليم والحساب' }).click()
  const checkout = page.getByRole('dialog')
  await expect(checkout.getByRole('button', { name: 'إتمام الزيارة' })).toBeEnabled()
  await expect(checkout.getByText('الأرقام دي تخص إجمالي حساب المريض في العيادة، مش الزيارة الحالية بس.')).toBeVisible()
  await expect(checkout.getByText('إجمالي رصيد المريض')).toBeVisible()
  await expect(checkout.getByText(/أي دفعة من الشاشة دي تتوزع تلقائيًا على أقدم استحقاقات المريض أولًا/)).toBeVisible()
  await checkout.getByRole('button',{name:'تسجيل دفعة على حساب المريض'}).click()
  const workspace=page.getByRole('dialog',{name:'مساحة الدفع والتحصيل'})
  await workspace.getByLabel('المبلغ').fill('100.00')
  await workspace.getByLabel('طريقة الدفع').selectOption('CARD')
  await workspace.getByLabel('المرجع الخارجي',{exact:true}).fill('SYNTHETIC-CHECKOUT-100')
  await workspace.getByRole('button',{name:'مراجعة العملية'}).click()
  await expect(workspace.getByText('راجع العملية قبل الحفظ')).toBeVisible()
  let executedRecoveryId = ''
  await page.route('**/api/financial-recovery-envelopes/*/execute', async (route) => {
    executedRecoveryId = route.request().url().split('/').at(-2) ?? ''
    const serverResponse = await route.fetch()
    expect(serverResponse.ok(), await serverResponse.text()).toBeTruthy()
    await route.abort('failed')
  }, { times: 1 })
  await workspace.getByRole('button', { name: 'تأكيد وتسجيل العملية' }).click()
  const uncertain = page.getByRole('dialog')
  await expect(uncertain.getByText('حالة العملية غير مؤكدة',{exact:true})).toBeVisible()
  await expect(uncertain.getByText(/راجع النتيجة قبل ما تسجل أي مبلغ تاني/)).toBeVisible()
  await uncertain.getByRole('button', { name: 'إغلاق مؤقتًا' }).click()

  await page.reload()
  const restoredRow = page.locator('tr').filter({ hasText: primary.patientName })
  await restoredRow.getByRole('button', { name: 'فتح التسليم والحساب' }).click()
  const restoredRecovery = page.getByRole('dialog')
  await restoredRecovery.getByRole('button',{name:'استرجاع محاولة التحصيل السابقة'}).click()
  await expect(page.getByRole('dialog').getByText('حالة العملية غير مؤكدة',{exact:true})).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'التحقق من العملية' }).click()
  await expect(page.getByRole('dialog').getByText('تم تسجيل الدفعة بنجاح.',{exact:true})).toBeVisible()
  await page.getByRole('dialog').locator('[data-dialog-footer]').getByRole('button',{name:'إغلاق',exact:true}).click()
  const recoveredCheckout = page.getByRole('dialog')
  const postedPayments = await api(request, reception, 'get', `/api/finance/patient-accounts/${primary.patientId}`)
  expect(postedPayments.payments).toEqual([expect.objectContaining({ amount: '100.00' })])
  expect(postedPayments.payments[0].allocations).toEqual([expect.objectContaining({ chargeId: primary.oldestChargeId, amount: '100.00' })])
  expect(postedPayments.summary).toMatchObject({ charges: '321.00', payments: '100.00', remaining: '221.00' })
  expect(executedRecoveryId).toMatch(/^[0-9a-f-]{36}$/)
  let checkoutAttempts=0
  await page.route(`**/api/appointments/${primary.appointmentId}/checkout`,async route=>{checkoutAttempts++;if(checkoutAttempts===1)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({success:false,error:{code:'SYNTHETIC_CHECKOUT_RETRY'}})});return route.continue()})
  await recoveredCheckout.getByRole('button',{name:'إعادة محاولة إتمام الخروج'}).click()
  await expect(recoveredCheckout.getByText(/تم تسجيل التحصيل، لكن تعذر إتمام الخروج/)).toBeVisible()
  const checkoutResponse = page.waitForResponse((response) => response.url().endsWith(`/api/appointments/${primary.appointmentId}/checkout`) && response.request().method() === 'POST')
  await recoveredCheckout.getByRole('button', { name: 'إعادة محاولة إتمام الخروج' }).click()
  expect((await checkoutResponse).ok()).toBeTruthy()
  await expect(recoveredCheckout).toHaveCount(0)
  const accountAfterCheckout = await api(request, reception, 'get', `/api/finance/patient-accounts/${primary.patientId}`)
  expect(accountAfterCheckout.summary).toMatchObject({ charges: '321.00', payments: '100.00', remaining: '221.00' })
  expect(accountAfterCheckout.outstandingCharges).toHaveLength(2)
  expect(accountAfterCheckout.payments).toHaveLength(1)
  expect(checkoutAttempts).toBe(2)
  expect(accountAfterCheckout.payments[0].externalReference).toBe('SYNTHETIC-CHECKOUT-100')
})

test('Owner resolves future bookings before withdrawing availability or deactivating a Doctor', async ({ page, request }) => {
  const safety = fixture.doctorAvailabilitySafetyBrowser
  const owner = await login(request, 'owner', ownerPassword)
  await setHistoricalBusinessClock(page, new Date(`${fixture.businessDate}T09:00:00+03:00`))
  await browserLogin(page, 'owner', ownerPassword)

  await navigateWithinApp(page, `/doctors/${safety.doctorId}?tab=schedule`)
  await page.getByLabel('التاريخ', { exact: true }).fill(safety.date)
  await page.getByLabel('من', { exact: true }).last().fill(safety.exceptionStart)
  await page.getByLabel('إلى', { exact: true }).last().fill(safety.exceptionEnd)
  await page.getByLabel('السبب', { exact: true }).fill('اختبار أمان تعارض المواعيد')
  const blockedScheduleResponse = page.waitForResponse((response) => response.url().endsWith(`/api/doctors/${safety.doctorId}/schedule/exceptions`) && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'تسجيل عدم الإتاحة' }).click()
  expect((await blockedScheduleResponse).status()).toBe(409)
  await expect(page.getByRole('alert')).toContainText('لم يتم تغيير أو إلغاء أي موعد')

  await navigateWithinApp(page, `/team/${safety.employeeId}`)
  await page.getByRole('button', { name: 'تعطيل صفة الطبيب' }).click()
  await page.getByRole('button', { name: 'تعطيل صفة الطبيب' }).last().click()
  await expect(page.getByText(/لم يتم تغيير أو إلغاء أي موعد/)).toBeVisible()
  await page.getByRole('button', { name: 'حسنًا' }).click()
  expect((await api(request, owner, 'get', `/api/doctors/${safety.doctorId}`)).status).toBe('ACTIVE')

  const cancelled = await api(request, owner, 'post', `/api/appointments/${safety.appointmentId}/cancel`, { expectedVersion: safety.appointmentVersion, reason: 'حل تعارض صناعي قبل تعديل الجدول' })
  expect(cancelled.outcome).toBe('CANCELLED')

  await navigateWithinApp(page, `/doctors/${safety.doctorId}?tab=schedule`)
  await page.getByLabel('التاريخ', { exact: true }).fill(safety.date)
  await page.getByLabel('من', { exact: true }).last().fill(safety.exceptionStart)
  await page.getByLabel('إلى', { exact: true }).last().fill(safety.exceptionEnd)
  await page.getByLabel('السبب', { exact: true }).fill('اختبار أمان بعد حل التعارض')
  const allowedScheduleResponse = page.waitForResponse((response) => response.url().endsWith(`/api/doctors/${safety.doctorId}/schedule/exceptions`) && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'تسجيل عدم الإتاحة' }).click()
  const allowedSchedule = await allowedScheduleResponse
  expect(allowedSchedule.ok(), await allowedSchedule.text()).toBeTruthy()
  const exception = (await allowedSchedule.json()).data

  await navigateWithinApp(page, `/team/${safety.employeeId}`)
  await page.getByRole('button', { name: 'تعطيل صفة الطبيب' }).click()
  const allowedDeactivationResponse = page.waitForResponse((response) => response.url().endsWith(`/api/doctors/${safety.doctorId}/deactivate`) && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'تعطيل صفة الطبيب' }).last().click()
  expect((await allowedDeactivationResponse).ok()).toBe(true)
  await expect(page.getByText('INACTIVE', { exact: true })).toBeVisible()

  await api(request, owner, 'post', `/api/doctors/${safety.doctorId}/reactivate`, {})
  await api(request, owner, 'post', `/api/doctors/${safety.doctorId}/schedule/exceptions/${exception.id}/cancel`, { expectedVersion: exception.version })
})

test('Call Center never shows booking success after live role revocation releases a delayed request', async ({ page, request }) => {
  const owner = await login(request, 'owner', ownerPassword)
  const callCenter = await login(request, 'callcenter', teamPassword)
  const patient = (await api(request, callCenter, 'post', '/api/patients', { fullName: 'مريض إلغاء صلاحية حجز صناعي', phone: '01009999331' })).patient
  const users = await api(request, owner, 'get', '/api/auth/users')
  const reference = await api(request, owner, 'get', '/api/auth/account-reference-data')
  const callCenterUser = users.find((candidate: any) => candidate.username === 'callcenter')
  const callCenterRole = reference.roles.find((candidate: any) => candidate.code === 'CALL_CENTER')
  const confirmationRole = reference.roles.find((candidate: any) => candidate.code === 'CONFIRMATION_AGENT')
  expect(callCenterUser?.id).toBeTruthy()
  expect(callCenterRole?.id).toBeTruthy()
  expect(confirmationRole?.id).toBeTruthy()

  await browserLogin(page, 'callcenter', teamPassword)
  await page.goto('/call-center/booking')
  await page.getByPlaceholder('رقم الهاتف، الاسم أو رقم الملف').fill(patient.phone)
  await page.getByRole('button', { name: new RegExp(patient.fullName) }).click()
  await page.getByLabel('تفضيل الطبيب').selectOption(fixture.doctor.id)
  const nearestAvailability = page.locator('section').filter({ has: page.getByRole('heading', { name: 'أقرب المواعيد المتاحة' }) })
  await nearestAvailability.locator('button').first().click()
  await expect(page.getByRole('button', { name: 'تأكيد الحجز' })).toBeEnabled()

  let releaseRequest!: () => void
  let markIntercepted!: () => void
  const requestReleased = new Promise<void>((resolve) => { releaseRequest = resolve })
  const requestIntercepted = new Promise<void>((resolve) => { markIntercepted = resolve })
  await page.route('**/api/appointments', async (route) => {
    markIntercepted()
    await requestReleased
    await route.continue()
  }, { times: 1 })
  const responsePromise = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/appointments'))
  await page.getByRole('button', { name: 'تأكيد الحجز' }).click()
  await requestIntercepted

  try {
    await api(request, owner, 'put', `/api/auth/users/${callCenterUser.id}/roles`, { roleIds: [confirmationRole.id] })
    releaseRequest()
    const response = await responsePromise
    expect(response.status(), await response.text()).toBe(403)
    await expect(page).not.toHaveURL(/\/call-center\/appointments$/)
    const journey = await api(request, owner, 'get', `/api/patients/${patient.id}/journey`)
    expect(journey.appointments).toHaveLength(0)
  } finally {
    releaseRequest()
    await api(request, owner, 'put', `/api/auth/users/${callCenterUser.id}/roles`, { roleIds: [callCenterRole.id] })
    await page.unroute('**/api/appointments')
  }
})

test('Owner and Reception register a patient and immediately open the authorized Patient 360 profile', async ({ page, request }, testInfo) => {
  const cases = [
    { role: 'owner', identifier: 'owner', password: ownerPassword, suffix: '11' },
    { role: 'reception', identifier: 'reception', password: receptionPassword, suffix: '12' },
  ] as const

  for (const account of cases) {
    await browserLogin(page, account.identifier, account.password)
    await page.goto('/patients')
    await page.getByRole('button', { name: 'تسجيل شخص جديد' }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('فرع التسجيل').selectOption(fixture.branch.id)
    const fullName = `مريض تسجيل ${account.role} صناعي`
    await dialog.getByLabel('الاسم الكامل *').fill(fullName)
    await dialog.getByLabel('رقم الهاتف *').fill(`010099992${account.suffix}`)
    const requestPromise = page.waitForRequest((candidate) => candidate.method() === 'POST' && candidate.url().endsWith('/api/patients'))
    const responsePromise = page.waitForResponse((candidate) => candidate.request().method() === 'POST' && candidate.url().endsWith('/api/patients'))
    await dialog.getByRole('button', { name: 'تسجيل الشخص' }).click()
    const [submitted, response] = await Promise.all([requestPromise, responsePromise])
    expect(response.status(), await response.text()).toBe(201)
    expect(submitted.postDataJSON()).toMatchObject({ registrationBranchId: fixture.branch.id })
    expect(submitted.postDataJSON().idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    const patient = (await response.json()).data.patient
    await expect(page).toHaveURL(new RegExp(`/patients/${patient.id}$`))
    await expect(page.getByRole('heading', { name: fullName })).toBeVisible()

    const token = await login(request, account.identifier, account.password)
    const profile = await request.get(`/api/patients/${patient.id}`, { headers: { Authorization: `Bearer ${token}` } })
    expect(profile.status(), await profile.text()).toBe(200)
    expect((await profile.json()).data).toMatchObject({ id: patient.id, fullName, fileNumber: null })
  }

  await page.screenshot({ path: testInfo.outputPath('registration-to-patient-360.png'), fullPage: true })
})

test('General Dentistry stays connected from Call Center booking through reports and safe checkout retry', async ({ page, request }, testInfo) => {
  await setHistoricalBusinessClock(page, new Date(`${fixture.businessDate}T09:00:00+03:00`))
  const callCenter = await login(request, 'callcenter', teamPassword)
  const reception = await login(request, 'reception', receptionPassword)
  const doctor = await login(request, fixture.doctor.username, teamPassword)
  const owner = await login(request, 'owner', ownerPassword)

  const registration = await api(request, callCenter, 'post', '/api/patients', { fullName: 'مريض أسنان عام صناعي معزول', phone: '01009999123' })
  const patient = registration.patient
  expect(patient.fileNumber).toBeNull()
  expect(patient).toMatchObject({ fullName: 'مريض أسنان عام صناعي معزول', phone: '01009999123' })

  await browserLogin(page, 'callcenter', teamPassword)
  await page.goto('/call-center/booking')
  await page.getByPlaceholder('رقم الهاتف، الاسم أو رقم الملف').fill(patient.phone)
  await page.getByRole('button', { name: new RegExp(patient.fullName) }).click()
  await page.getByLabel('تفضيل الطبيب').selectOption(fixture.doctor.id)
  const nearestAvailability = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'أقرب المواعيد المتاحة' }),
  })
  const firstAvailableSlot = nearestAvailability.locator('button').first()
  await expect(firstAvailableSlot).toBeVisible()
  await firstAvailableSlot.click()
  await expect(page.getByRole('button', { name: 'تغيير' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'تأكيد الحجز' })).toBeEnabled()
  const bookingRequest = page.waitForRequest((candidate) =>
    candidate.method() === 'POST' && candidate.url().endsWith('/api/appointments'),
  )
  const bookingResponse = page.waitForResponse((candidate) =>
    candidate.request().method() === 'POST' && candidate.url().endsWith('/api/appointments'),
  )
  await page.getByRole('button', { name: 'تأكيد الحجز' }).click()
  const submittedBooking = await bookingRequest
  const submittedResponse = await bookingResponse
  expect(submittedResponse.ok(), await submittedResponse.text()).toBeTruthy()
  const bookingInput = submittedBooking.postDataJSON()
  const booked = (await submittedResponse.json()).data
  const duplicateBooking = await api(request, callCenter, 'post', '/api/appointments', bookingInput)
  expect(duplicateBooking.id).toBe(booked.id)

  const availability = await api(request, callCenter, 'get', `/api/appointments/nearest-availability?fromDate=${fixture.businessDate}&doctorId=${fixture.doctor.id}&branchId=${fixture.branch.id}&purpose=DENTAL_EXAM&lookahead=30`)
  const slot = { start: booked.plannedStartAt, end: booked.plannedEndAt }
  const cancellationRegistration = await api(request, callCenter, 'post', '/api/patients', { fullName: 'مريض طلب إلغاء صناعي معزول', phone: '01009999126' })
  const cancellationSlot = availability.slots.find((candidate: any) => candidate.start !== booked.plannedStartAt)
  expect(cancellationSlot).toBeTruthy()
  const cancellationStartsLocal = new Date(cancellationSlot.start).toLocaleString('sv-SE', { timeZone: 'Africa/Cairo' }).replace(' ', 'T').slice(0, 16)
  const cancellationBooking = await api(request, callCenter, 'post', '/api/appointments', {
    ...bookingInput,
    patientId: cancellationRegistration.patient.id,
    startsLocal: cancellationStartsLocal,
    idempotencyKey: 'confirmation-agent-cancellation-browser',
  })

  await browserLogin(page, 'confirmation', teamPassword)
  await expect(page).toHaveURL(/\/call-center\?section=confirmations/)
  const confirmationRow = page.locator('article').filter({ hasText: patient.fullName })
  await expect(confirmationRow).toBeVisible()
  await expect(confirmationRow.getByRole('link', { name: patient.fullName })).toHaveCount(0)
  await expect(confirmationRow).not.toContainText('150')
  await confirmationRow.getByRole('button', { name: 'سجل نتيجة التواصل' }).click()
  const contactDialog = page.getByRole('dialog')
  await contactDialog.getByLabel('نتيجة محاولة التواصل').selectOption('CONTACTED')
  await contactDialog.getByLabel('قرار الموعد').selectOption('CONFIRMED')
  const confirmedResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST' && response.url().endsWith(`/api/patients/${patient.id}/contact-attempts`),
  )
  await contactDialog.getByRole('button', { name: 'حفظ المحاولة' }).click()
  expect((await confirmedResponse).ok()).toBeTruthy()
  await expect(contactDialog).toHaveCount(0)
  await expect(confirmationRow).toHaveCount(0)

  const confirmationToken = await login(request, 'confirmation', teamPassword)
  const confirmationIdentity = await api(request, confirmationToken, 'get', '/api/auth/me')
  expect(confirmationIdentity.roles).toEqual(['CONFIRMATION_AGENT'])
  const confirmationAppointments = await api(request, confirmationToken, 'get', `/api/appointments?date=${fixture.businessDate}`)
  expect(confirmationAppointments.items.find((item: any) => item.id === booked.id)).toMatchObject({
    communicationStatus: 'CONFIRMED_BY_PATIENT',
    confirmationQueueBucket: 'NONE',
  })
  const deniedCreate = await request.post('/api/appointments', {
    headers: { Authorization: `Bearer ${confirmationToken}` },
    data: { ...bookingInput, idempotencyKey: 'confirmation-agent-must-not-create' },
  })
  expect(deniedCreate.status()).toBe(403)

  await page.reload()
  const cancellationRow = page.locator('article').filter({ hasText: cancellationRegistration.patient.fullName })
  await expect(cancellationRow).toBeVisible()
  await cancellationRow.getByRole('button', { name: 'سجل نتيجة التواصل' }).click()
  const cancellationContactDialog = page.getByRole('dialog')
  await cancellationContactDialog.getByLabel('نتيجة محاولة التواصل').selectOption('CONTACTED')
  await cancellationContactDialog.getByLabel('قرار الموعد').selectOption('CANCEL_REQUESTED')
  await cancellationContactDialog.getByLabel(/ملاحظة/).fill('طلب المريض الإلغاء في اختبار معزول')
  await clickAndCapture(
    page,
    (response) => response.request().method() === 'POST' && response.url().endsWith(`/api/patients/${cancellationRegistration.patient.id}/contact-attempts`),
    () => cancellationContactDialog.getByRole('button', { name: 'حفظ المحاولة' }).click(),
  )
  await cancellationRow.getByRole('button', { name: 'المزيد' }).click()
  await page.getByRole('menu').getByRole('menuitem', { name: 'إلغاء الموعد' }).click()
  await page.getByLabel('سبب الإلغاء').fill('طلب المريض الإلغاء صراحةً')
  const cancelledByAgent = await clickAndCapture(
    page,
    (response) => response.request().method() === 'POST' && response.url().endsWith(`/api/appointments/${cancellationBooking.id}/cancel`),
    () => page.getByRole('button', { name: 'تأكيد الإلغاء' }).click(),
  )
  expect(cancelledByAgent).toMatchObject({ id: cancellationBooking.id, outcome: 'CANCELLED' })
  await expect(cancellationRow).toHaveCount(0)
  await browserLogin(page, 'reception', receptionPassword)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/reception/appointments?date=${fixture.businessDate}&state=CANCELLED`)
  const cancellationAuditRow = page.locator('article').filter({ hasText: cancellationRegistration.patient.fullName })
  await expect(cancellationAuditRow.getByText('بيانات الإلغاء')).toBeVisible()
  await expect(cancellationAuditRow.getByText(confirmationIdentity.user.name, { exact: true })).toBeVisible()
  await expect(cancellationAuditRow.getByText('طلب المريض الإلغاء صراحةً', { exact: true })).toBeVisible()
  await page.reload()
  await expect(cancellationAuditRow.getByText('بيانات الإلغاء')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 1280, height: 900 })
  const deniedCorrection = await request.post(`/api/appointments/${cancellationBooking.id}/correct-outcome`, {
    headers: { Authorization: `Bearer ${confirmationToken}` },
    data: { expectedVersion: cancelledByAgent.version, reason: 'Agent cannot restore cancellation' },
  })
  expect(deniedCorrection.status()).toBe(403)

  const invalidSchedule = await request.post('/api/appointments', { headers: { Authorization: `Bearer ${callCenter}` }, data: { ...bookingInput, startsLocal: `${fixture.businessDate}T23:59`, idempotencyKey: 'isolated-invalid-schedule' } })
  expect(invalidSchedule.status()).toBe(409)
  expect(['DOCTOR_UNAVAILABLE', 'APPOINTMENT_OUTSIDE_SCHEDULE', 'APPOINTMENT_SLOT_UNAVAILABLE', 'APPOINTMENT_TIME_UNAVAILABLE']).toContain((await invalidSchedule.json()).error.code)
  const deniedFinance = await request.get(`/api/finance/patient-accounts/${patient.id}`, { headers: { Authorization: `Bearer ${callCenter}` } })
  expect(deniedFinance.status()).toBe(403)

  await api(request, reception, 'patch', `/api/patients/${patient.id}`, { address: 'عنوان صناعي للاختبار', emergencyContactName: 'جهة اتصال صناعية', emergencyContactPhone: '01009999124', emergencyContactRelationship: 'قريب' })
  const intake = await api(request, reception, 'post', `/api/patients/${patient.id}/health-intakes`, { appointmentId: booked.id, complaint: 'ألم أسنان صناعي للاختبار', changeStatus: 'FIRST_VISIT', questionnaire: { HAS_ALLERGIES: { answer: 'UNKNOWN', details: null } } })

  const [arrived, arrivedRetry] = await Promise.all([
    api(request, reception, 'post', `/api/appointments/${booked.id}/check-in`, { expectedVersion: booked.version, initialExamHistoryDecision: 'NO_PRIOR_COMPLETED_EXAM' }),
    api(request, reception, 'post', `/api/appointments/${booked.id}/check-in`, { expectedVersion: booked.version, initialExamHistoryDecision: 'NO_PRIOR_COMPLETED_EXAM' }),
  ])
  expect(arrivedRetry.id).toBe(arrived.id)
  expect(arrived.fileNumber).toMatch(/^CD-/)
  expect(arrived.initialExamination).toMatchObject({ feeAmount: '150.00', paid: '0.00', remaining: '150.00' })

  const beforePayment = await api(request, reception, 'get', `/api/finance/patient-accounts/${patient.id}`)
  const charge = beforePayment.outstandingCharges.find((row: any) => row.source === 'INITIAL_EXAMINATION')
  expect(charge).toMatchObject({ originalAmount: '150.00', paid: '0.00', remaining: '150.00' })
  const closedCash = await request.post('/api/finance/payments', { headers: { Authorization: `Bearer ${reception}` }, data: { patientId: patient.id, branchId: fixture.branch.id, amount: '150.00', method: 'CASH', allocations: [{ chargeId: charge.id, amount: '150.00' }], idempotencyKey: 'isolated-general-closed-cash' } })
  expect(closedCash.status()).toBe(409)
  expect((await closedCash.json()).error.code).toBe('CASH_DAY_NOT_OPEN')
  const overpayment = await request.post('/api/finance/payments', { headers: { Authorization: `Bearer ${reception}` }, data: { patientId: patient.id, branchId: fixture.branch.id, amount: '151.00', method: 'CARD', allocations: [{ chargeId: charge.id, amount: '151.00' }], idempotencyKey: 'isolated-general-overpayment' } })
  expect(overpayment.status()).toBe(409)

  const paymentInput = { patientId: patient.id, branchId: fixture.branch.id, amount: '150.00', method: 'INSTAPAY', externalReference: 'SYNTHETIC-GENERAL-150', allocations: [{ chargeId: charge.id, amount: '150.00' }], idempotencyKey: 'isolated-general-payment' }
  const [payment, paymentRetry] = await Promise.all([
    api(request, reception, 'post', '/api/finance/payments', paymentInput),
    api(request, reception, 'post', '/api/finance/payments', paymentInput),
  ])
  expect(paymentRetry.id).toBe(payment.id)

  await api(request, reception, 'post', `/api/appointments/${booked.id}/waiting`, { expectedVersion: arrived.version })
  const confirmed = await api(request, doctor, 'post', `/api/patients/${patient.id}/health-intakes/${intake.id}/confirm`, { expectedMedicalVersion: 0, allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null })
  expect(confirmed.medicalSafety.version).toBe(1)
  const occupancyRegistration = await api(request, callCenter, 'post', '/api/patients', { fullName: 'مريض انتظار متزامن صناعي', phone: '01009999125' })
  const occupancyPatient = occupancyRegistration.patient
  const occupancySlot = availability.slots.find((candidate: any) => candidate.start !== cancellationSlot.start && new Date(candidate.start).getTime() >= new Date(slot.end).getTime())
  expect(occupancySlot).toBeTruthy()
  const occupancyBooking = await api(request, callCenter, 'post', '/api/appointments', { ...bookingInput, patientId: occupancyPatient.id, startsLocal: (() => { const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(occupancySlot.start)); const value = Object.fromEntries(parts.map((part) => [part.type, part.value])); return `${value.year}-${value.month}-${value.day}T${value.hour}:${value.minute}` })(), idempotencyKey: 'isolated-general-second-waiting' })
  const occupancyIntake = await api(request, reception, 'post', `/api/patients/${occupancyPatient.id}/health-intakes`, { appointmentId: occupancyBooking.id, complaint: 'بيانات صناعية لاختبار إشغال الطبيب', changeStatus: 'FIRST_VISIT', questionnaire: {} })
  const occupancyArrived = await api(request, reception, 'post', `/api/appointments/${occupancyBooking.id}/check-in`, { expectedVersion: occupancyBooking.version, initialExamHistoryDecision: 'NO_PRIOR_COMPLETED_EXAM' })
  const occupancyAccount = await api(request, reception, 'get', `/api/finance/patient-accounts/${occupancyPatient.id}`)
  const occupancyExamCharge = occupancyAccount.outstandingCharges.find((row: any) => row.source === 'INITIAL_EXAMINATION')
  await api(request, reception, 'post', '/api/finance/payments', { patientId: occupancyPatient.id, branchId: fixture.branch.id, amount: '150.00', method: 'CARD', externalReference: 'SYNTHETIC-OCCUPANCY-150', allocations: [{ chargeId: occupancyExamCharge.id, amount: '150.00' }], idempotencyKey: 'isolated-occupancy-exam-payment' })
  await api(request, reception, 'post', `/api/appointments/${occupancyBooking.id}/waiting`, { expectedVersion: occupancyArrived.version })
  await api(request, doctor, 'post', `/api/patients/${occupancyPatient.id}/health-intakes/${occupancyIntake.id}/confirm`, { expectedMedicalVersion: 0, allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null })

  await browserLogin(page, fixture.doctor.username, teamPassword)
  await page.goto('/doctor')
  await expect(page.getByText(patient.fullName, { exact: true })).toBeVisible()
  await expect(page.getByText(occupancyPatient.fullName, { exact: true })).toBeVisible()
  const primaryWaiting = page.getByText(patient.fullName, { exact: true }).locator('..').locator('..').locator('..').locator('..')
  await primaryWaiting.getByRole('button', { name: 'فتح الحالة' }).click()
  let primaryPreflight = page.getByRole('dialog')
  await expect(page.locator('[data-dialog-overlay]')).toHaveCount(1)
  await expect(primaryPreflight.getByRole('button', { name: 'إغلاق' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(primaryPreflight).toHaveCount(0)
  await primaryWaiting.getByRole('button', { name: 'فتح الحالة' }).click()
  primaryPreflight = page.getByRole('dialog')
  const cdp = await page.context().newCDPSession(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
  await expect(primaryPreflight.getByRole('button', { name: 'إغلاق' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
  await cdp.detach()
  await page.setViewportSize({ width: 1280, height: 900 })
  await primaryPreflight.getByRole('button', { name: 'نعم، تحديث البيانات الصحية' }).click()
  await page.keyboard.press('Escape')
  await expect(primaryPreflight).toBeVisible()
  await primaryPreflight.getByRole('button', { name: 'لا، بدون تغيير' }).click()
  let visit = await clickAndCapture(page, (response) => response.url().endsWith(`/api/appointments/${booked.id}/visits/start`) && response.request().method() === 'POST', () => primaryPreflight.getByRole('button', { name: 'بدء الجلسة' }).click())
  await page.goto('/doctor')
  const secondWaiting = page.getByText(occupancyPatient.fullName, { exact: true }).locator('..').locator('..').locator('..').locator('..')
  await secondWaiting.getByRole('button', { name: 'فتح الحالة' }).click()
  const secondPreflight = page.getByRole('dialog')
  await secondPreflight.getByRole('button', { name: 'لا، بدون تغيير' }).click()
  const rejectedStart = page.waitForResponse((response) => response.url().endsWith(`/api/appointments/${occupancyBooking.id}/visits/start`) && response.request().method() === 'POST')
  await secondPreflight.getByRole('button', { name: 'بدء الجلسة' }).click()
  expect((await rejectedStart).status()).toBe(409)
  await expect(secondPreflight.getByText('يوجد مريض آخر مع الطبيب حاليًا. سيظل هذا المريض في قائمة الانتظار لحين انتهاء الجلسة الحالية.')).toBeVisible()
  await page.goto(`/doctor/appointments/${booked.id}`)
  await expect(page.getByText(patient.fullName, { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/ج\.م/)).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('general-doctor-paid-exam.png'), fullPage: true })

  let releaseForegroundAuthorization!: () => void
  let reportForegroundAuthorizationStarted!: () => void
  const foregroundAuthorizationStarted = new Promise<void>((resolve) => { reportForegroundAuthorizationStarted = resolve })
  const foregroundAuthorizationMayFinish = new Promise<void>((resolve) => { releaseForegroundAuthorization = resolve })
  await page.route('**/api/auth/status', async (route) => {
    const response = await route.fetch()
    reportForegroundAuthorizationStarted()
    await foregroundAuthorizationMayFinish
    await route.fulfill({ response })
  }, { times: 1 })
  let authorizationDraftWrites = 0
  const countAuthorizationDraftWrite = (candidate: import('@playwright/test').Request) => {
    if (candidate.method() === 'PUT' && candidate.url().endsWith(`/api/visits/${visit.id}/draft`)) authorizationDraftWrites += 1
  }
  page.on('request', countAuthorizationDraftWrite)
  const privateNote = page.getByLabel('ملاحظات الطبيب الخاصة (اختياري)')
  await privateNote.fill('مسودة سريرية صناعية أثناء إعادة التحقق')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await foregroundAuthorizationStarted
  await expect(page.getByText('جاري التحقق من صلاحية الوصول…')).toBeVisible()
  await expect(privateNote).toBeHidden()
  expect(authorizationDraftWrites).toBe(0)
  const preservedDraftSave = page.waitForResponse((response) => response.url().endsWith(`/api/visits/${visit.id}/draft`) && response.request().method() === 'PUT')
  releaseForegroundAuthorization()
  await expect(privateNote).toBeVisible()
  await expect(privateNote).toHaveValue('مسودة سريرية صناعية أثناء إعادة التحقق')
  const preservedDraftResponse = await preservedDraftSave
  expect(preservedDraftResponse.ok(), await preservedDraftResponse.text()).toBeTruthy()
  visit = (await preservedDraftResponse.json()).data
  await expect(page.getByText(/تم الحفظ الساعة/)).toBeVisible()
  expect(authorizationDraftWrites).toBe(1)
  page.off('request', countAuthorizationDraftWrite)

  const automaticDraftSave = page.waitForResponse((response) => response.url().endsWith(`/api/visits/${visit.id}/draft`) && response.request().method() === 'PUT')
  const chart = page.getByTestId('dental-chart-workspace')
  await chart.getByRole('button', { name: /السن رقم 31/ }).click()
  await chart.getByText('تسجيل إجراء تم اليوم', { exact: true }).click()
  await expect(chart.locator('[data-selected-service-id]')).toHaveCount(0)
  await chart.getByLabel('البحث عن خدمة').focus()
  await expect(chart.getByLabel('البحث عن خدمة')).toHaveValue('')
  await chart.locator(`[data-service-id="${fixture.additionalService.id}"]`).click()
  await expect(chart.locator(`[data-selected-service-id="${fixture.additionalService.id}"]`)).toBeVisible()
  await expect(page.locator('#visit-performed-services').locator(`[data-selected-service-id="${fixture.additionalService.id}"]`)).toBeVisible()
  await expect(chart.getByPlaceholder('أرقام الأسنان * مثال: 16, 17')).toHaveValue('31')
  await page.getByLabel('سبب الزيارة / الشكوى (اختياري)').fill('كشف أول عام صناعي')
  await page.getByLabel('التشخيص / التقييم الإكلينيكي *').fill('احتياج لتركيب مؤقت إضافي')
  const automaticDraftResponse = await automaticDraftSave
  expect(automaticDraftResponse.ok(), `PUT ${automaticDraftResponse.url()}: ${await automaticDraftResponse.text()}`).toBeTruthy()
  visit = (await automaticDraftResponse.json()).data
  await expect(page.getByText(/تم الحفظ الساعة/)).toBeVisible()
  const accountBeforeCompletion = await api(request, owner, 'get', `/api/finance/patient-accounts/${patient.id}`)
  expect(accountBeforeCompletion.outstandingCharges.filter((charge: any) => charge.visitId === visit.id)).toHaveLength(0)
  await page.reload()
  await expect(page.getByLabel('سبب الزيارة / الشكوى (اختياري)')).toHaveValue('كشف أول عام صناعي')
  await expect(page.getByLabel('التشخيص / التقييم الإكلينيكي *')).toHaveValue('احتياج لتركيب مؤقت إضافي')
  const mainPerformedEditor = page.locator('#visit-performed-services')
  await expect(mainPerformedEditor.locator(`[data-selected-service-id="${fixture.additionalService.id}"]`)).toBeVisible()
  await expect(mainPerformedEditor.getByText(/ج\.م/)).toHaveCount(0)
  await mainPerformedEditor.getByTitle('إزالة الخدمة').click()

  await page.getByLabel('سبب الزيارة / الشكوى (اختياري)').fill('كشف أول عام صناعي')
  await page.getByLabel('التشخيص / التقييم الإكلينيكي *').fill('احتياج لتركيب مؤقت إضافي')
  await page.getByRole('button', { name: 'إضافة بند' }).click()
  await page.getByLabel('خدمة بند خطة العلاج').last().selectOption(fixture.additionalService.id)
  await page.getByLabel('رقم السن').last().fill('31')
  await page.getByPlaceholder('وصف الإجراء المقترح').last().fill('تركيب مؤقت إضافي معتمد')
  await page.locator('#visit-performed-services').getByRole('button', { name: 'انتهاء التقييم — لا يوجد علاج إضافي بدأ الآن' }).click()
  visit = await clickAndCapture(page, (response) => response.url().endsWith(`/api/visits/${visit.id}/draft`) && response.request().method() === 'PUT', () => page.getByRole('button', { name: 'حفظ الآن' }).click())
  await expect(page.getByText('حالة قبول المريض: في انتظار الاستقبال')).toBeVisible()
  await expect(page.getByText(/ج\.م/)).toHaveCount(0)

  await browserLogin(page, 'reception', receptionPassword)
  await page.goto(`/patients/${patient.id}?tab=account`)
  const activation = page.locator('div').filter({ hasText: 'تركيب مؤقت إضافي معتمد' }).filter({ has: page.getByRole('button', { name: 'تسجيل القبول وشروط السداد' }) }).last()
  await activation.getByRole('button', { name: 'تسجيل القبول وشروط السداد' }).click()
  const activationDialog = page.getByRole('dialog')
  await expect(activationDialog.getByLabel('السعر المعتمد حاليًا من الكتالوج')).toHaveValue('4000.00')
  await expect(activationDialog.getByLabel('السعر المعتمد حاليًا من الكتالوج')).toHaveAttribute('readonly', '')
  await activationDialog.getByLabel('مرجع القبول — اختياري').fill('GENERAL-E2E-4000-ACCEPTANCE')
  const billingUnit = await clickAndCapture(page, (response) => response.url().includes('/api/treatment-billing/items/') && response.url().endsWith('/activate') && response.request().method() === 'POST', () => activationDialog.getByRole('button', { name: 'تأكيد القبول والتفعيل' }).click())

  await browserLogin(page, fixture.doctor.username, teamPassword)
  await page.goto(`/doctor/appointments/${booked.id}`)
  await page.getByRole('button', { name: 'تحصيل الدفعة قبل العلاج' }).click()
  await clickAndCapture(page, (response) => response.url().endsWith(`/api/visits/${visit.id}/send-to-cashier`) && response.request().method() === 'POST', () => page.getByRole('button', { name: 'إرسال للاستقبال' }).click())

  await browserLogin(page, 'reception', receptionPassword)
  await page.goto(`/patients/${patient.id}?tab=account`)
  await page.getByRole('button', { name: 'تسجيل تحصيل' }).click()
  const treatmentPaymentDialog = page.getByRole('dialog')
  await treatmentPaymentDialog.getByLabel('طريقة الدفع').selectOption('CARD')
  await treatmentPaymentDialog.getByLabel('المرجع الخارجي').fill('GENERAL-E2E-4000')
  await treatmentPaymentDialog.getByRole('button', { name: 'مراجعة العملية' }).click()
  const treatmentPaymentRecovery = await clickAndCapture(page, (response) => response.url().includes('/api/financial-recovery-envelopes/') && response.url().endsWith('/execute') && response.request().method() === 'POST', () => treatmentPaymentDialog.getByRole('button', { name: 'تأكيد وتسجيل العملية' }).click())
  const treatmentPayment = treatmentPaymentRecovery.outcome
  await treatmentPaymentDialog.getByRole('button', { name: 'إغلاق' }).click()
  await page.goto('/reception/today')
  const cashierRow = page.locator('tr').filter({ hasText: patient.fullName })
  await clickAndCapture(page, (response) => response.url().endsWith(`/api/appointments/${booked.id}/confirm-cashier-payment`) && response.request().method() === 'POST', () => cashierRow.getByRole('button', { name: 'تأكيد السداد وإرجاعه للطبيب' }).click())

  await browserLogin(page, fixture.doctor.username, teamPassword)
  await page.goto('/doctor')
  const returnCard = page.locator('article,div').filter({ hasText: patient.fullName }).filter({ has: page.getByRole('button', { name: 'استكمال نفس الزيارة بعد التحصيل' }) }).first()
  await returnCard.getByRole('button', { name: 'استكمال نفس الزيارة بعد التحصيل' }).click()
  const returnPreflight = page.getByRole('dialog')
  await returnPreflight.getByRole('button', { name: 'لا، بدون تغيير' }).click()
  const resumedVisit = await clickAndCapture(page, (response) => response.url().endsWith(`/api/appointments/${booked.id}/visits/start`) && response.request().method() === 'POST', () => returnPreflight.getByRole('button', { name: 'بدء الجلسة' }).click())
  expect(resumedVisit.id).toBe(visit.id)
  const planItem = page.getByPlaceholder('وصف الإجراء المقترح').filter({ hasValue: 'تركيب مؤقت إضافي معتمد' }).locator('..').locator('..')
  await planItem.getByRole('button', { name: 'تسجيل تنفيذ اليوم' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'إتمام البند' }).click()
  visit = await clickAndCapture(page, (response) => response.url().endsWith(`/api/visits/${visit.id}/draft`) && response.request().method() === 'PUT', () => page.getByRole('button', { name: 'حفظ الآن' }).click())
  await page.getByRole('button', { name: 'إنهاء الجلسة', exact: true }).click()
  const completed = await clickAndCapture(page, (response) => response.url().endsWith(`/api/visits/${visit.id}/complete`) && response.request().method() === 'POST', () => page.getByRole('dialog').getByRole('button', { name: 'إنهاء الزيارة', exact: true }).click())
  expect(completed.status).toBe('COMPLETED')
  await page.screenshot({ path: testInfo.outputPath('general-additional-treatment-complete.png'), fullPage: true })
  await page.goto('/doctor?filter=EXAM&workspace=ORDINARY')
  for (const width of [1280, 390]) {
  await page.setViewportSize({ width, height: 844 })
  const summaryLink = page.locator(`a[href="/doctor/appointments/${booked.id}"]`).filter({ hasText: 'عرض ملخص الزيارة' })
  await expect(summaryLink).toBeVisible()
  expect((await summaryLink.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  const patientLink = summaryLink.locator('xpath=..').getByRole('link', { name: 'فتح ملف المريض' })
  await patientLink.focus()
  await patientLink.press('Tab')
  await expect(summaryLink).toBeFocused()
  expect(await summaryLink.evaluate(element => getComputedStyle(element).boxShadow)).not.toBe('none')
  await testInfo.attach(`summary-target-${width}`, { body: JSON.stringify(await summaryLink.boundingBox()), contentType: 'application/json' })
  await page.screenshot({ path: testInfo.outputPath(`visit-summary-focus-${width}.png`), fullPage: true })
  await summaryLink.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/doctor/appointments/${booked.id}`))
  await expect(page.getByRole('heading', { name: 'الملخص الإكلينيكي', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath(`visit-summary-${width}.png`), fullPage: true })
  await page.getByRole('link', { name: 'العودة لمرضاي اليوم' }).click()
  await expect(page).toHaveURL(/\/doctor\?filter=EXAM&workspace=ORDINARY/)
  }
  await page.setViewportSize({ width: 1280, height: 900 })

  const beforeCheckout = await api(request, reception, 'get', `/api/patients/${patient.id}/journey`)
  const ready = beforeCheckout.appointments.find((row: any) => row.id === booked.id)
  const failedCheckout = await request.post(`/api/appointments/${booked.id}/checkout`, { headers: { Authorization: `Bearer ${reception}` }, data: { expectedAppointmentVersion: ready.version - 1, idempotencyKey: 'isolated-general-checkout' } })
  expect(failedCheckout.status()).toBe(409)

  await setHistoricalBusinessClock(page, new Date(`${fixture.businessDate}T09:00:00+03:00`))
  await browserLogin(page, 'reception', receptionPassword)
  for (const width of [1440, 430, 390, 360]) {
    await page.setViewportSize({ width, height: 900 })
    await navigateWithinApp(page, `/patients/${patient.id}?tab=account`)
    await expect(page.getByRole('heading', { name: patient.fullName })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'حركة حساب المريض' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`patient-360-account-${width}.png`), fullPage: true, animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/patients/${patient.id}`)
  await page.getByRole('button', { name: 'الحساب / إتمام الخروج' }).click()
  const checkoutDialog = page.getByRole('dialog')
  await expect(checkoutDialog.getByText('لا يوجد مبلغ مطلوب للتحصيل')).toBeVisible()
  await expect(checkoutDialog.getByText('الزيارة مسددة ويمكن إتمام الخروج بدون تسجيل دفعة جديدة.')).toBeVisible()
  await expect(checkoutDialog.getByLabel(/دفعة اختيارية/)).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('general-settled-checkout.png'), fullPage: true })

  const checkoutRequestPromise = page.waitForRequest((candidate) => candidate.method() === 'POST' && candidate.url().endsWith(`/api/appointments/${booked.id}/checkout`))
  const checkoutResponsePromise = page.waitForResponse((candidate) => candidate.request().method() === 'POST' && candidate.url().endsWith(`/api/appointments/${booked.id}/checkout`))
  await checkoutDialog.getByRole('button', { name: 'إتمام الزيارة' }).click()
  const checkoutRequest = await checkoutRequestPromise
  const checkoutResponse = await checkoutResponsePromise
  expect(checkoutResponse.ok(), await checkoutResponse.text()).toBeTruthy()
  await expect(checkoutDialog).toHaveCount(0)
  const checkoutPayload = checkoutRequest.postDataJSON() as { idempotencyKey: string }
  const checkedOut = (await checkoutResponse.json()).data
  const checkoutRetry = await api(request, reception, 'post', `/api/appointments/${booked.id}/checkout`, { expectedAppointmentVersion: ready.version, idempotencyKey: checkoutPayload.idempotencyKey })
  expect(checkoutRetry.id).toBe(checkedOut.id)

  const account = await api(request, owner, 'get', `/api/finance/patient-accounts/${patient.id}`)
  expect(account.summary).toMatchObject({ charges: '4150.00', payments: '4150.00', remaining: '0.00' })
  expect(account.payments).toHaveLength(2)
  expect(account.outstandingCharges).toHaveLength(0)
  const daily = await api(request, reception, 'get', `/api/finance/daily-summary?branchId=${fixture.branch.id}&date=${fixture.businessDate}`)
  expect(Number(daily.paymentMethods.CARD ?? 0) + Number(daily.paymentMethods.INSTAPAY ?? 0)).toBeGreaterThanOrEqual(4150)
  const report = await api(request, owner, 'get', `/api/reports/overview?from=${fixture.businessDate}&to=${fixture.businessDate}`)
  expect(Number(report.financeEvents.moneyReceived)).toBeGreaterThanOrEqual(4150)
  expect(Number(report.callCenter.attempts.CONTACTED ?? 0)).toBeGreaterThanOrEqual(1)
  expect(report.callCenter.employees.some((employee: any) => employee.employeeName === 'وكيل تأكيد تجريبي' && Number(employee.confirmed) >= 1)).toBe(true)
  await browserLogin(page, 'owner', ownerPassword)
  await page.getByRole('link', { name: 'التقارير', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'التقارير' })).toBeVisible()
  await page.getByLabel('من', { exact: true }).fill(fixture.businessDate)
  await page.getByLabel('إلى', { exact: true }).fill(fixture.businessDate)
  await page.getByRole('button', { name: 'تطبيق' }).click()
  await expect(page.getByRole('button', { name: 'فلوس استُلمت خلال الفترة — عرض التفاصيل' })).toBeVisible()
  await expect(page.getByText(`${Number(report.financeEvents.moneyReceived).toFixed(2)} ج.م`, { exact: true })).toBeVisible()

  const paymentAllocation = account.payments[0].allocations.find((row: any) => row.chargeId === charge.id)
  expect(paymentAllocation).toBeTruthy()
  const refundRequest = await api(request, reception, 'post', '/api/finance/requests', { type: 'PAYMENT_REFUND', patientId: patient.id, branchId: fixture.branch.id, paymentId: payment.id, amount: '10.00', method: 'INSTAPAY', allocations: [{ paymentAllocationId: paymentAllocation.id, amount: '10.00' }], correctObligation: false, reason: 'طلب صناعي يظل للمراجعة فقط', idempotencyKey: 'isolated-general-refund-request' })
  expect(refundRequest.status).toBe('PENDING')
  const afterRequest = await api(request, owner, 'get', `/api/finance/patient-accounts/${patient.id}`)
  expect(afterRequest.summary).toMatchObject({ charges: '4150.00', payments: '4150.00', remaining: '0.00' })

  fs.writeFileSync(process.env.FULLSTACK_GENERAL_RESULT_PATH!, JSON.stringify({ patientId: patient.id, appointmentId: booked.id, visitId: visit.id, paymentId: payment.id, chargeId: charge.id, refundRequestId: refundRequest.id, billingUnitId: billingUnit.id, treatmentPaymentId: treatmentPayment.id, occupancyAppointmentId: occupancyBooking.id, businessDate: fixture.businessDate }))
})

test('Fractional payments settle, allocate and retry against the real patient account', async ({ page, request }) => {
  const owner = await login(request, 'owner', ownerPassword)
  await setHistoricalBusinessClock(page, new Date(`${fixture.businessDate}T09:00:00+03:00`))
  await browserLogin(page, 'owner', ownerPassword)
  const evidenceRoot = process.env.FULLSTACK_EVIDENCE_ROOT!
  fs.mkdirSync(evidenceRoot, { recursive: true })
  const results = []
  for (const scenario of fixture.fractionalPayments) {
    const accountUrl = `/api/finance/patient-accounts/${scenario.patientId}`
    const before = await api(request, owner, 'get', accountUrl)
    expect(before.summary).toMatchObject({ charges: scenario.total, payments: '0.00', remaining: scenario.total })
    expect(before.outstandingCharges.map((row: any) => [row.id, row.remaining])).toEqual(scenario.chargeIds.map((id: string, index: number) => [id, scenario.charges[index]]))
    await navigateWithinApp(page, `/patients/${scenario.patientId}?tab=account`)
    const collect = page.getByRole('button', { name: 'تسجيل تحصيل', exact: true })
    await expect(collect).toBeVisible()
    await collect.click()
    const workspace = page.getByRole('dialog', { name: 'مساحة الدفع والتحصيل' })
    await workspace.getByLabel('طريقة الدفع').selectOption(scenario.method)
    if (scenario.externalReference) {
      await workspace.getByLabel('المرجع الخارجي', { exact: true }).fill(scenario.externalReference)
    } else {
      const daily = await api(request, owner, 'get', `/api/finance/daily-summary?branchId=${fixture.branch.id}&date=${fixture.businessDate}`)
      if (daily.cashDay?.status !== 'OPEN') {
        await workspace.getByRole('button', { name: 'فتح اليومية', exact: true }).click()
      }
    }

    const amount = workspace.getByRole('textbox', { name: 'المبلغ' })
    const review = workspace.getByRole('button', { name: 'مراجعة العملية' })
    await expect(amount).toHaveValue(scenario.total)
    await expect(review).toBeEnabled()
    await workspace.getByRole('checkbox', { name: /استحقاق صناعي 2/ }).check()
    await workspace.getByRole('checkbox', { name: /استحقاق صناعي 1/ }).check()
    if (scenario.key === 'partial') {
      for (const invalid of ['30.31', '0.101', '1e-1']) {
        await amount.fill(invalid)
        await expect(review).toBeDisabled()
      }
      await amount.fill('15.15')
      await expect(review).toBeEnabled()
      await amount.fill(scenario.payment)
    } else {
      await workspace.getByRole('button', { name: 'استخدام كامل المبلغ المتاح' }).click()
      await expect(amount).toHaveValue(scenario.payment)
    }
    await review.click()
    await expect(workspace.getByText(`${scenario.payment} ج.م`, { exact: true })).toBeVisible()
    await expect(workspace.getByText('استحقاق صناعي 1، استحقاق صناعي 2', { exact: true })).toBeVisible()
    const commandRequest = page.waitForRequest((candidate) => candidate.method() === 'POST' && candidate.url().endsWith('/api/financial-recovery-envelopes'))
    let firstExecution: { envelopeId: string; paymentId: string } | undefined
    if (scenario.key === 'full') {
      await page.screenshot({ path: `${evidenceRoot}/fractional-review.png`, animations: 'disabled' })
      // Commit through the real API and drop only the response delivered to the browser.
      await page.route('**/api/financial-recovery-envelopes/*/execute', async (route) => {
        const serverResponse = await route.fetch()
        expect(serverResponse.ok(), await serverResponse.text()).toBeTruthy()
        const data = (await serverResponse.json()).data
        firstExecution = { envelopeId: data.envelope.id, paymentId: data.outcome.id }
        await route.abort('failed')
      }, { times: 1 })
    }
    await workspace.getByRole('button', { name: 'تأكيد وتسجيل العملية' }).click()
    const payload = (await commandRequest).postDataJSON()
    const expectedAllocations = scenario.chargeIds.map((chargeId: string, index: number) => ({ chargeId, amount: scenario.allocated[index] }))
    expect(payload.command).toMatchObject({ patientId: scenario.patientId, method: scenario.method, amount: scenario.payment, allocations: expectedAllocations, externalReference: scenario.externalReference, idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) })

    let beforeRetry: any
    if (scenario.key === 'full') {
      const uncertain = page.getByRole('dialog', { name: 'حالة العملية غير مؤكدة' })
      await expect(uncertain).toBeVisible()
      expect(firstExecution?.envelopeId).toBe(payload.recoveryId)
      beforeRetry = (await api(request, owner, 'get', accountUrl)).payments
      expect(beforeRetry).toHaveLength(1)
      expect(firstExecution?.paymentId).toBe(beforeRetry[0].id)
      const retried = await clickAndCapture(page, (response) => response.url().endsWith(`/${payload.recoveryId}/execute`) && response.request().method() === 'POST', () => uncertain.getByRole('button', { name: 'إعادة إرسال نفس العملية' }).click())
      expect(retried.envelope.id).toBe(firstExecution?.envelopeId)
      expect(retried.outcome).toMatchObject({ status: 'RECORDED', result: { id: firstExecution?.paymentId } })
    }

    const success = page.getByRole('dialog', { name: 'تم تسجيل الدفعة بنجاح.' })
    await expect(success.getByText(`باقي على المريض ${scenario.remaining} جنيه.`, { exact: true })).toBeVisible()
    if (scenario.key !== 'small') {
      const filename = scenario.key === 'full' ? 'fractional-success.png' : 'fractional-partial-success.png'
      await page.screenshot({ path: `${evidenceRoot}/${filename}`, animations: 'disabled' })
    }
    const after = await api(request, owner, 'get', accountUrl)
    expect(after.summary).toMatchObject({ charges: scenario.total, payments: scenario.payment, remaining: scenario.remaining })
    expect(after.payments).toHaveLength(1)
    if (beforeRetry) expect(after.payments).toEqual(beforeRetry)
    const [payment] = after.payments
    expect(payment).toMatchObject({ method: scenario.method, amount: scenario.payment, externalReference: scenario.externalReference })
    expect(payment.allocations).toHaveLength(expectedAllocations.length)
    expect(payment.allocations).toEqual(expect.arrayContaining(expectedAllocations.map((allocation: object) => expect.objectContaining(allocation))))
    expect(after.outstandingCharges.map((row: any) => ({ chargeId: row.id, remaining: row.remaining }))).toEqual(scenario.key === 'partial' ? [{ chargeId: scenario.chargeIds[1], remaining: '0.01' }] : [])
    results.push({ key: scenario.key, paymentId: payment.id, allocationIds: payment.allocations.map((allocation: any) => allocation.id), recoveryId: payload.recoveryId, idempotencyKey: payload.command.idempotencyKey })

    await success.locator('[data-dialog-footer]').getByRole('button', { name: 'إغلاق', exact: true }).click()
    if (scenario.method !== 'CARD') {
      await page.getByRole('button', { name: 'استرداد (Refund)', exact: true }).click()
      const refund = page.getByRole('dialog', { name: 'تسجيل استرداد' })
      await expect(refund.getByRole('button', { name: scenario.method === 'CASH' ? 'نقدي' : 'إنستاباي', exact: true })).toBeVisible()
      await expect(refund.getByRole('button', { name: scenario.method === 'CASH' ? 'إنستاباي' : 'نقدي', exact: true })).toHaveCount(0)
      await refund.getByRole('button', { name: 'إلغاء', exact: true }).click()
    }
  }
  fs.writeFileSync(process.env.FULLSTACK_FRACTIONAL_RESULT_PATH!, JSON.stringify(results))
})
