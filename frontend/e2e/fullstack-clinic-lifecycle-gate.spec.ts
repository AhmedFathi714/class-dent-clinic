/* eslint-disable @typescript-eslint/no-explicit-any -- This gate validates dynamic real API envelopes. */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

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
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

async function clickAndCapture(page: Page, matcher: (response: import('@playwright/test').Response) => boolean, click: () => Promise<void>) {
  const pending = page.waitForResponse(matcher)
  await click()
  const response = await pending
  expect(response.ok(), `${response.request().method()} ${response.url()}: ${await response.text()}`).toBeTruthy()
  return (await response.json()).data
}

test('General Dentistry stays connected from Call Center booking through reports and safe checkout retry', async ({ page, request }, testInfo) => {
  await page.clock.setFixedTime(new Date(`${fixture.businessDate}T09:00:00+03:00`))
  const callCenter = await login(request, 'callcenter', teamPassword)
  const reception = await login(request, 'reception', receptionPassword)
  const doctor = await login(request, 'dr.safi', teamPassword)
  const owner = await login(request, 'owner', ownerPassword)

  const registration = await api(request, callCenter, 'post', '/api/patients', { fullName: 'مريض أسنان عام صناعي معزول', phone: '01009999123' })
  const patient = registration.patient
  expect(patient.fileNumber).toBeNull()
  expect(patient).toMatchObject({ fullName: 'مريض أسنان عام صناعي معزول', phone: '01009999123' })

  const availability = await api(request, callCenter, 'get', `/api/appointments/nearest-availability?fromDate=${fixture.businessDate}&doctorId=${fixture.doctor.id}&branchId=${fixture.branch.id}&purpose=DENTAL_EXAM&lookahead=30`)
  const slot = availability.slots[0]
  expect(slot).toBeTruthy()
  const startsLocal = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(slot.start)).reduce((parts: Record<string,string>, part) => ({ ...parts, [part.type]: part.value }), {})
  const local = `${startsLocal.year}-${startsLocal.month}-${startsLocal.day}T${startsLocal.hour}:${startsLocal.minute}`
  const bookingInput = { branchId: fixture.branch.id, patientId: patient.id, doctorId: fixture.doctor.id, startsLocal: local, source: 'CALL_CENTER', purpose: 'DENTAL_EXAM', patientAgreed: true, idempotencyKey: 'isolated-general-first-exam-booking' }
  const [booked, duplicateBooking] = await Promise.all([
    api(request, callCenter, 'post', '/api/appointments', bookingInput),
    api(request, callCenter, 'post', '/api/appointments', bookingInput),
  ])
  expect(duplicateBooking.id).toBe(booked.id)

  const invalidSchedule = await request.post('/api/appointments', { headers: { Authorization: `Bearer ${callCenter}` }, data: { ...bookingInput, startsLocal: `${fixture.businessDate}T23:59`, idempotencyKey: 'isolated-invalid-schedule' } })
  expect(invalidSchedule.status()).toBe(409)
  expect(['DOCTOR_UNAVAILABLE', 'APPOINTMENT_OUTSIDE_SCHEDULE', 'APPOINTMENT_SLOT_UNAVAILABLE', 'APPOINTMENT_TIME_UNAVAILABLE']).toContain((await invalidSchedule.json()).error.code)
  const deniedFinance = await request.get(`/api/finance/patient-accounts/${patient.id}`, { headers: { Authorization: `Bearer ${callCenter}` } })
  expect(deniedFinance.status()).toBe(403)

  await api(request, reception, 'patch', `/api/patients/${patient.id}`, { address: 'عنوان صناعي للاختبار', emergencyContactName: 'جهة اتصال صناعية', emergencyContactPhone: '01009999124', emergencyContactRelationship: 'قريب' })
  const intake = await api(request, reception, 'post', `/api/patients/${patient.id}/health-intakes`, { appointmentId: booked.id, complaint: 'ألم أسنان صناعي للاختبار', changeStatus: 'FIRST_VISIT', questionnaire: { HAS_ALLERGIES: { answer: 'UNKNOWN', details: null } } })
  const confirmed = await api(request, doctor, 'post', `/api/patients/${patient.id}/health-intakes/${intake.id}/confirm`, { expectedMedicalVersion: 0, allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null })
  expect(confirmed.medicalSafety.version).toBe(1)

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

  const paymentInput = { patientId: patient.id, branchId: fixture.branch.id, amount: '150.00', method: 'CARD', externalReference: 'SYNTHETIC-GENERAL-150', allocations: [{ chargeId: charge.id, amount: '150.00' }], idempotencyKey: 'isolated-general-payment' }
  const [payment, paymentRetry] = await Promise.all([
    api(request, reception, 'post', '/api/finance/payments', paymentInput),
    api(request, reception, 'post', '/api/finance/payments', paymentInput),
  ])
  expect(paymentRetry.id).toBe(payment.id)

  await api(request, reception, 'post', `/api/appointments/${booked.id}/waiting`, { expectedVersion: arrived.version })
  const occupancyRegistration = await api(request, callCenter, 'post', '/api/patients', { fullName: 'مريض انتظار متزامن صناعي', phone: '01009999125' })
  const occupancyPatient = occupancyRegistration.patient
  const occupancySlot = availability.slots.find((candidate: any) => new Date(candidate.start).getTime() >= new Date(slot.end).getTime())
  expect(occupancySlot).toBeTruthy()
  const occupancyBooking = await api(request, callCenter, 'post', '/api/appointments', { ...bookingInput, patientId: occupancyPatient.id, startsLocal: (() => { const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(occupancySlot.start)); const value = Object.fromEntries(parts.map((part) => [part.type, part.value])); return `${value.year}-${value.month}-${value.day}T${value.hour}:${value.minute}` })(), idempotencyKey: 'isolated-general-second-waiting' })
  const occupancyIntake = await api(request, reception, 'post', `/api/patients/${occupancyPatient.id}/health-intakes`, { appointmentId: occupancyBooking.id, complaint: 'بيانات صناعية لاختبار إشغال الطبيب', changeStatus: 'FIRST_VISIT', questionnaire: {} })
  await api(request, doctor, 'post', `/api/patients/${occupancyPatient.id}/health-intakes/${occupancyIntake.id}/confirm`, { expectedMedicalVersion: 0, allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null })
  const occupancyArrived = await api(request, reception, 'post', `/api/appointments/${occupancyBooking.id}/check-in`, { expectedVersion: occupancyBooking.version, initialExamHistoryDecision: 'NO_PRIOR_COMPLETED_EXAM' })
  const occupancyAccount = await api(request, reception, 'get', `/api/finance/patient-accounts/${occupancyPatient.id}`)
  const occupancyExamCharge = occupancyAccount.outstandingCharges.find((row: any) => row.source === 'INITIAL_EXAMINATION')
  await api(request, reception, 'post', '/api/finance/payments', { patientId: occupancyPatient.id, branchId: fixture.branch.id, amount: '150.00', method: 'CARD', externalReference: 'SYNTHETIC-OCCUPANCY-150', allocations: [{ chargeId: occupancyExamCharge.id, amount: '150.00' }], idempotencyKey: 'isolated-occupancy-exam-payment' })
  await api(request, reception, 'post', `/api/appointments/${occupancyBooking.id}/waiting`, { expectedVersion: occupancyArrived.version })

  await browserLogin(page, 'dr.safi', teamPassword)
  await page.goto('/doctor')
  await expect(page.getByText(patient.fullName, { exact: true })).toBeVisible()
  await expect(page.getByText(occupancyPatient.fullName, { exact: true })).toBeVisible()
  const primaryWaiting = page.getByText(patient.fullName, { exact: true }).locator('..').locator('..').locator('..').locator('..')
  await primaryWaiting.getByRole('button', { name: 'فتح الحالة' }).click()
  const primaryPreflight = page.getByRole('dialog')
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
  await expect(page.getByText(/150/).first()).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('general-doctor-paid-exam.png'), fullPage: true })

  await page.getByLabel('سبب الزيارة / الشكوى (اختياري)').fill('كشف أول عام صناعي')
  await page.getByLabel('التشخيص / التقييم الإكلينيكي *').fill('احتياج لتركيب مؤقت إضافي')
  await page.getByRole('button', { name: 'إضافة بند' }).click()
  await page.getByLabel('خدمة بند خطة العلاج').last().selectOption(fixture.additionalService.id)
  await page.getByPlaceholder('وصف الإجراء المقترح').last().fill('تركيب مؤقت إضافي معتمد')
  await page.getByLabel('السعر المعتمد للحالة').last().fill('1221')
  await page.getByLabel('قرار المريض المبدئي').last().selectOption('PENDING')
  await page.getByRole('button', { name: 'انتهاء التقييم — لا يوجد علاج إضافي بدأ الآن' }).click()
  visit = await clickAndCapture(page, (response) => response.url().endsWith(`/api/visits/${visit.id}/draft`) && response.request().method() === 'PUT', () => page.getByRole('button', { name: 'حفظ المسودة' }).click())
  await expect(page.getByText('لم يسجل الاستقبال قبولًا ماليًا بعد')).toBeVisible()

  await browserLogin(page, 'reception', receptionPassword)
  await page.goto(`/patients/${patient.id}?tab=account`)
  const activation = page.locator('div').filter({ hasText: 'تركيب مؤقت إضافي معتمد' }).filter({ has: page.getByRole('button', { name: 'تسجيل القبول وشروط السداد' }) }).last()
  await activation.getByRole('button', { name: 'تسجيل القبول وشروط السداد' }).click()
  const activationDialog = page.getByRole('dialog')
  await activationDialog.getByLabel('مرجع القبول — اختياري').fill('GENERAL-E2E-1221-ACCEPTANCE')
  const billingUnit = await clickAndCapture(page, (response) => response.url().includes('/api/treatment-billing/items/') && response.url().endsWith('/activate') && response.request().method() === 'POST', () => activationDialog.getByRole('button', { name: 'تأكيد القبول والتفعيل' }).click())

  await browserLogin(page, 'dr.safi', teamPassword)
  await page.goto(`/doctor/appointments/${booked.id}`)
  await page.getByRole('button', { name: 'تحصيل الدفعة قبل العلاج' }).click()
  await clickAndCapture(page, (response) => response.url().endsWith(`/api/visits/${visit.id}/send-to-cashier`) && response.request().method() === 'POST', () => page.getByRole('button', { name: 'إرسال للاستقبال' }).click())

  await browserLogin(page, 'reception', receptionPassword)
  await page.goto(`/patients/${patient.id}?tab=account`)
  await page.getByRole('button', { name: 'تسجيل تحصيل' }).click()
  const treatmentPaymentDialog = page.getByRole('dialog')
  await treatmentPaymentDialog.getByLabel('طريقة الدفع').selectOption('CARD')
  await treatmentPaymentDialog.getByLabel('المرجع الخارجي').fill('GENERAL-E2E-1221')
  await treatmentPaymentDialog.getByRole('button', { name: 'مراجعة العملية' }).click()
  const treatmentPayment = await clickAndCapture(page, (response) => response.url().endsWith('/api/finance/payments') && response.request().method() === 'POST', () => treatmentPaymentDialog.getByRole('button', { name: 'تأكيد وتسجيل العملية' }).click())
  await treatmentPaymentDialog.getByRole('button', { name: 'إغلاق' }).click()
  await page.goto('/reception/today')
  const cashierRow = page.locator('tr').filter({ hasText: patient.fullName })
  await clickAndCapture(page, (response) => response.url().endsWith(`/api/appointments/${booked.id}/confirm-cashier-payment`) && response.request().method() === 'POST', () => cashierRow.getByRole('button', { name: 'تأكيد السداد وإرجاعه للطبيب' }).click())

  await browserLogin(page, 'dr.safi', teamPassword)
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
  visit = await clickAndCapture(page, (response) => response.url().endsWith(`/api/visits/${visit.id}/draft`) && response.request().method() === 'PUT', () => page.getByRole('button', { name: 'حفظ المسودة' }).click())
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
  await summaryLink.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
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

  await page.clock.setFixedTime(new Date(`${fixture.businessDate}T09:00:00+03:00`))
  await browserLogin(page, 'reception', receptionPassword)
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
  expect(account.summary).toMatchObject({ charges: '1371.00', payments: '1371.00', remaining: '0.00' })
  expect(account.payments).toHaveLength(2)
  expect(account.outstandingCharges).toHaveLength(0)
  const daily = await api(request, reception, 'get', `/api/finance/daily-summary?branchId=${fixture.branch.id}&date=${fixture.businessDate}`)
  expect(Number(daily.paymentMethods.CARD ?? 0)).toBeGreaterThanOrEqual(1371)
  const report = await api(request, owner, 'get', `/api/reports/overview?from=${fixture.businessDate}&to=${fixture.businessDate}`)
  expect(Number(report.financeEvents.moneyReceived)).toBeGreaterThanOrEqual(1371)

  const paymentAllocation = account.payments[0].allocations.find((row: any) => row.chargeId === charge.id)
  expect(paymentAllocation).toBeTruthy()
  const refundRequest = await api(request, reception, 'post', '/api/finance/requests', { type: 'PAYMENT_REFUND', patientId: patient.id, branchId: fixture.branch.id, paymentId: payment.id, amount: '10.00', method: 'CARD', allocations: [{ paymentAllocationId: paymentAllocation.id, amount: '10.00' }], correctObligation: false, reason: 'طلب صناعي يظل للمراجعة فقط', idempotencyKey: 'isolated-general-refund-request' })
  expect(refundRequest.status).toBe('PENDING')
  const afterRequest = await api(request, owner, 'get', `/api/finance/patient-accounts/${patient.id}`)
  expect(afterRequest.summary).toMatchObject({ charges: '1371.00', payments: '1371.00', remaining: '0.00' })

  fs.writeFileSync(process.env.FULLSTACK_GENERAL_RESULT_PATH!, JSON.stringify({ patientId: patient.id, appointmentId: booked.id, visitId: visit.id, paymentId: payment.id, chargeId: charge.id, refundRequestId: refundRequest.id, billingUnitId: billingUnit.id, treatmentPaymentId: treatmentPayment.id, occupancyAppointmentId: occupancyBooking.id, businessDate: fixture.businessDate }))
})
