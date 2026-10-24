import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const persistentUat = process.env.PERSISTENT_UAT === 'true'

test.skip(!persistentUat, 'Runs only against the separately prepared persistent local UAT')

const backendEnvPath = path.resolve('../backend/.env.uat.local')
const fixturePath = path.resolve('../backend/.uat-evidence/persistent-uat-records.json')
const evidenceRoot = path.resolve('../.uat-evidence/screenshots')

function environment() {
  const values: Record<string, string> = {}
  for (const line of fs.readFileSync(backendEnvPath, 'utf8').split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator > 0) values[line.slice(0, separator)] = line.slice(separator + 1)
  }
  return values
}

const credentials: Record<string, string> = persistentUat ? environment() : {}
const fixture = persistentUat ? JSON.parse(fs.readFileSync(fixturePath, 'utf8')) : {}

type AppointmentSummary = {
  id: string
  doctorId: string
  branchId: string
}

type FinanceRequestSummary = {
  id: string
  source_credit_id: string | null
  payment_method: string | null
}

async function login(page: Page, username: string, password: string) {
  await page.goto('/login')
  await expect(page.getByText('بيئة UAT محلية — بيانات تجريبية فقط')).toBeVisible()
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(username)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

async function logout(page: Page) {
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).first().click()
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).last().click()
  await expect(page).toHaveURL(/\/login$/)
}

test.beforeAll(() => fs.mkdirSync(evidenceRoot, { recursive: true }))

test('real persistent UAT exposes role workspaces, records, reference search, reports and print routes', async ({ page }) => {
  await login(page, 'callcenter@classdent.local', credentials.DEV_TEAM_PASSWORD)
  await page.goto('/call-center/booking')
  await page.getByRole('textbox', { name: 'رقم الهاتف، الاسم أو رقم الملف' }).fill('01000008001')
  await expect(page.getByText('تجريبي — تسجيل بدون ملف')).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-call-center-booking.png'), fullPage: true })
  await logout(page)

  await login(page, 'reception@classdent.local', credentials.DEV_RECEPTION_PASSWORD)
  await page.goto('/reception/today')
  await expect(page.getByText('تجريبي — متابعة تقويم').first()).toBeVisible()
  await expect(page.getByText('تجريبي — جلسة متوقفة').first()).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-reception-today.png'), fullPage: true })
  await logout(page)

  await login(page, 'owner@classdent.local', credentials.DEV_OWNER_PASSWORD)
  await page.goto('/reception/accounts')
  await expect(page.getByRole('heading', { name: 'الحسابات اليومية' })).toBeVisible()
  const referenceSearch = page.getByPlaceholder('مثال PAY-… أو CRD-… أو EXP-… أو مرجع خارجي')
  await referenceSearch.fill(fixture.references.payment)
  await expect(page.getByText(fixture.references.payment, { exact: true }).first()).toBeVisible()
  await referenceSearch.fill(fixture.references.credit)
  await expect(page.getByText(fixture.references.credit, { exact: true }).first()).toBeVisible()
  await referenceSearch.fill(fixture.references.expense)
  await expect(page.getByText(fixture.references.expense, { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-finance-reference-search.png'), fullPage: true })
  await page.goto('/reports')
  await expect(page.getByRole('heading', { name: 'التقارير' })).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-reports.png'), fullPage: true })
  await page.goto(`/patients/${fixture.patients.financial}`)
  await expect(page.getByText('تجريبي — اتفاق مالي').first()).toBeVisible()
  for (const area of ['ملخص المريض', 'العلاج والمتابعات', 'الحساب والدفع', 'المستندات والطباعة']) {
    await expect(page.getByRole('tab', { name: area, exact: true })).toBeVisible()
  }
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-owner-patient-file.png'), fullPage: true })
  await page.getByRole('tab', { name: 'الحساب والدفع', exact: true }).click()
  await expect(page.getByText('حركة حساب المريض')).toBeVisible()
  const collect = page.getByRole('button', { name: 'تسجيل تحصيل', exact: true })
  if (await collect.isVisible()) {
    await collect.click()
    await expect(page.getByRole('heading', { name: 'مساحة الدفع والتحصيل' })).toBeVisible()
    await page.screenshot({ path: path.join(evidenceRoot, 'uat-payment-workspace.png'), fullPage: true })
    await page.getByRole('button', { name: 'إغلاق' }).click()
  }
  await page.goto(`/patients/${fixture.patients.financial}/print?type=ACCOUNT_STATEMENT`)
  await expect(page.locator('body')).toContainText('تجريبي — اتفاق مالي')
})

test('doctor uses the dedicated real orthodontic workspace, saves, reloads and finalizes', async ({ page, request }) => {
  const receptionLogin = await request.post('/api/auth/login', { data: { identifier: 'reception@classdent.local', password: credentials.DEV_RECEPTION_PASSWORD } })
  expect(receptionLogin.ok()).toBeTruthy()
  const receptionToken = (await receptionLogin.json()).data.accessToken
  const receptionHeaders = { Authorization: `Bearer ${receptionToken}` }
  const journeyResponse = await request.get(`/api/patients/${fixture.patients.orthodontic}/journey`, { headers: receptionHeaders })
  expect(journeyResponse.ok()).toBeTruthy()
  const journey = (await journeyResponse.json()).data
  const sourceAppointment = (journey.appointments as AppointmentSummary[]).find((item) => item.id === fixture.appointments.orthodonticWaiting)
  expect(sourceAppointment).toBeTruthy()
  if (!sourceAppointment) throw new Error('The persistent UAT orthodontic appointment is missing')
  const availabilityResponse = await request.get(`/api/appointments/nearest-availability?fromDate=${fixture.businessDate}&doctorId=${sourceAppointment.doctorId}&branchId=${sourceAppointment.branchId}&durationMinutes=10&lookahead=14`, { headers: receptionHeaders })
  expect(availabilityResponse.ok()).toBeTruthy()
  const slot = (await availabilityResponse.json()).data.slots[0]
  expect(slot).toBeTruthy()
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(slot.start)).map((item) => [item.type, item.value]))
  const createResponse = await request.post('/api/appointments', { headers: receptionHeaders, data: { branchId: sourceAppointment.branchId, patientId: fixture.patients.orthodontic, doctorId: sourceAppointment.doctorId, startsLocal: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', patientAgreed: true, idempotencyKey: `actual-uat-correction-${fixture.businessDate}` } })
  expect(createResponse.ok(), await createResponse.text()).toBeTruthy()
  let appointment = (await createResponse.json()).data
  if (appointment.journeyState === 'NOT_STARTED') { const response = await request.post(`/api/appointments/${appointment.id}/check-in`, { headers: receptionHeaders, data: { expectedVersion: appointment.version } }); expect(response.ok()).toBeTruthy(); appointment = (await response.json()).data }
  if (appointment.journeyState === 'ARRIVED') { const response = await request.post(`/api/appointments/${appointment.id}/waiting`, { headers: receptionHeaders, data: { expectedVersion: appointment.version } }); expect(response.ok()).toBeTruthy(); appointment = (await response.json()).data }

  const doctorLogin = await request.post('/api/auth/login', { data: { identifier: 'dr.safi@classdent.local', password: credentials.DEV_TEAM_PASSWORD } })
  expect(doctorLogin.ok()).toBeTruthy()
  const doctorToken = (await doctorLogin.json()).data.accessToken
  const doctorHeaders = { Authorization: `Bearer ${doctorToken}` }
  if (appointment.journeyState === 'WAITING') { const response = await request.post(`/api/appointments/${appointment.id}/visits/start`, { headers: doctorHeaders, data: { expectedVersion: appointment.version, healthHistoryChanged: false, medicalHistoryVersion: 1 } }); expect(response.ok(), await response.text()).toBeTruthy() }

  await login(page, 'dr.safi@classdent.local', credentials.DEV_TEAM_PASSWORD)
  await page.goto(`/doctor/appointments/${appointment.id}`)
  const completedSummary = page.getByRole('heading', { name: 'ملخص الزيارة' })
  const followUpWorkspace = page.getByTestId('orthodontic-follow-up-workspace')
  await expect(completedSummary.or(followUpWorkspace)).toBeVisible()
  if (await completedSummary.isVisible()) { await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-doctor-completed.png'), fullPage: true }); return }
  await expect(followUpWorkspace).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'مراحل الجلسة' })).toHaveCount(0)
  await expect(page.locator('#visit-diagnosis')).toHaveCount(0)
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-doctor-default.png') })
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-doctor-full-page.png'), fullPage: true })
  await page.getByRole('button', { name: 'خريطة الأسنان' }).click()
  await expect(page.getByTestId('orthodontic-tool-chart')).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-doctor-tool.png'), fullPage: true })
  const note = page.getByLabel('ملاحظة متابعة اليوم')
  await note.fill('ملاحظة UAT مخصصة لمساحة متابعة التقويم — بعد تحديث API')
  await page.getByRole('button', { name: 'حفظ المتابعة' }).click()
  await expect(page.getByText(/آخر حفظ/)).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('ملاحظة متابعة اليوم')).toHaveValue('ملاحظة UAT مخصصة لمساحة متابعة التقويم — بعد تحديث API')
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-doctor-saved-reloaded.png'), fullPage: true })
  await page.getByRole('button', { name: 'راجعته — بدون تغيير' }).click()
  await page.getByRole('button', { name: 'راجعته — بدون تغيير' }).last().click()
  await expect(page.getByText('تمت مراجعة النسخة الحالية')).toBeVisible()
  await page.getByRole('button', { name: 'مراجعة وإنهاء الجلسة' }).click()
  await page.getByRole('button', { name: 'إنهاء الزيارة' }).click()
  await expect(page).toHaveURL(/\/doctor$/)
  await page.goto(`/doctor/appointments/${appointment.id}`)
  await expect(page.getByRole('heading', { name: 'ملخص الزيارة' })).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-doctor-completed.png'), fullPage: true })
  fs.writeFileSync(path.resolve('../.uat-evidence/actual-uat-correction.json'), `${JSON.stringify({ appointmentId: appointment.id, patientId: fixture.patients.orthodontic, doctorUrl: `http://127.0.0.1:5188/doctor/appointments/${appointment.id}` }, null, 2)}\n`, { mode: 0o600 })
})

test('real UAT shows clean request semantics, exact installment target and same-method refund', async ({ page, request }) => {
  const auth = await request.post('/api/auth/login', { data: { identifier: 'reception@classdent.local', password: credentials.DEV_RECEPTION_PASSWORD } })
  expect(auth.ok()).toBeTruthy()
  const token = (await auth.json()).data.accessToken
  const headers = { Authorization: `Bearer ${token}` }
  const accountResponse = await request.get(`/api/finance/patient-accounts/${fixture.patients.financial}`, { headers })
  expect(accountResponse.ok()).toBeTruthy()
  const branchId = (await accountResponse.json()).data.credits[0].branchId
  const creditResponse = await request.post('/api/finance/prepayments', { headers, data: { patientId: fixture.patients.financial, branchId, amount: '9700.00', method: 'BANK_TRANSFER', idempotencyKey: 'actual-uat-correction-credit-9700' } })
  expect(creditResponse.ok(), await creditResponse.text()).toBeTruthy()
  const credit = (await creditResponse.json()).data
  const ownerAuth = await request.post('/api/auth/login', { data: { identifier: 'owner@classdent.local', password: credentials.DEV_OWNER_PASSWORD } })
  expect(ownerAuth.ok()).toBeTruthy()
  const ownerHeaders = { Authorization: `Bearer ${(await ownerAuth.json()).data.accessToken}` }
  const pendingBefore = await request.get(`/api/finance/requests?status=PENDING&patientId=${fixture.patients.financial}`, { headers: ownerHeaders })
  for (const item of ((await pendingBefore.json()).data as FinanceRequestSummary[]).filter((row) => row.source_credit_id === credit.id && row.payment_method === 'CARD')) { const rejected = await request.post(`/api/finance/requests/${item.id}/reject`, { headers: ownerHeaders, data: { reason: 'Rejected after UAT exposed stale API process' } }); expect(rejected.ok()).toBeTruthy() }
  const invalid = await request.post('/api/finance/requests', { headers, data: { type: 'CREDIT_REFUND', patientId: fixture.patients.financial, branchId, creditId: credit.id, amount: '9700.00', method: 'CARD', reason: 'Synthetic cross-method proof', idempotencyKey: 'actual-uat-correction-invalid-cross-method-v2' } })
  expect(invalid.status()).toBe(409)
  expect((await invalid.json()).error.code).toBe('REFUND_METHOD_NOT_ALLOWED')
  const activeRequestsResponse = await request.get(`/api/finance/requests?status=PENDING&patientId=${fixture.patients.financial}`, { headers })
  expect(activeRequestsResponse.ok()).toBeTruthy()
  const activeCreditRequests = ((await activeRequestsResponse.json()).data as FinanceRequestSummary[]).filter((item) => item.source_credit_id === credit.id)
  for (const duplicate of activeCreditRequests.slice(1)) {
    const rejected = await request.post(`/api/finance/requests/${duplicate.id}/reject`, { headers: ownerHeaders, data: { reason: 'Duplicate synthetic request created by a repeated UAT run' } })
    expect(rejected.ok()).toBeTruthy()
  }
  const existingCreditRequest = activeCreditRequests[0]
  await login(page, 'reception@classdent.local', credentials.DEV_RECEPTION_PASSWORD)
  await page.goto(`/patients/${fixture.patients.financial}?tab=account`)
  if (activeCreditRequests.length) await expect(page.getByText(credit.id, { exact: false })).toBeVisible()
  else await expect(page.getByText('لا توجد طلبات معلقة')).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-clean-request-list.png'), fullPage: true })
  await page.getByRole('button', { name: /تسديد القسط الحالي|تسديد مبكر للقسط/ }).click()
  await expect(page.getByRole('dialog').getByRole('checkbox', { checked: true })).toHaveCount(1)
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-installment-payment.png'), fullPage: true })
  await page.getByRole('dialog').getByRole('button', { name: 'إغلاق' }).click()
  const creditRow = page.getByText(new RegExp(`${credit.reference_number}.*9700`)).locator('..')
  await creditRow.getByRole('button', { name: 'طلب استرداد رصيد' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('في V1 الاسترداد يرجع بنفس وسيلة استلام الرصيد؛ تغيير الوسيلة يحتاج سياسة مالية معتمدة.')).toBeVisible()
  await expect(dialog.getByRole('combobox')).toHaveCount(0)
  await dialog.getByLabel('المبلغ').fill('9700')
  await dialog.getByLabel('السبب').fill('طلب UAT تجريبي للاسترداد بنفس الوسيلة')
  await page.screenshot({ path: path.join(evidenceRoot, 'uat-correction-refund-same-method.png'), fullPage: true })
  if (existingCreditRequest) await dialog.getByRole('button', { name: 'إلغاء' }).click()
  else {
    await dialog.getByRole('button', { name: 'إرسال للمراجعة' }).click()
    await expect(page.getByText('تم إرسال طلب استرداد الرصيد للمالك بدون تغيير الحساب')).toBeVisible()
  }
  const requests = await request.get(`/api/finance/requests?status=PENDING&patientId=${fixture.patients.financial}`, { headers })
  expect(requests.ok()).toBeTruthy()
  const rows = (await requests.json()).data
  expect((rows as FinanceRequestSummary[]).filter((item) => item.source_credit_id === credit.id)).toHaveLength(1)
  const outputPath = path.resolve('../.uat-evidence/actual-uat-correction.json')
  const current = fs.existsSync(outputPath) ? JSON.parse(fs.readFileSync(outputPath, 'utf8')) : {}
  const refundRequest = (rows as FinanceRequestSummary[]).find((item) => item.source_credit_id === credit.id)
  expect(refundRequest).toBeTruthy()
  if (!refundRequest) throw new Error('The same-method UAT refund request is missing')
  fs.writeFileSync(outputPath, `${JSON.stringify({ ...current, financePatientId: fixture.patients.financial, financeUrl: `http://127.0.0.1:5188/patients/${fixture.patients.financial}?tab=account`, refundRequestId: refundRequest.id }, null, 2)}\n`, { mode: 0o600 })
})
