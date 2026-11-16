/* eslint-disable @typescript-eslint/no-explicit-any -- The smoke test validates dynamic API envelopes at runtime. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const isolatedLifecycle = process.env.FULLSTACK_LIFECYCLE === 'true'
const persistentUat = process.env.PERSISTENT_UAT === 'true'
test.skip(!isolatedLifecycle && !persistentUat, 'Runs only against guarded isolated full-stack or verified persistent local UAT')

const envPath = path.resolve('../backend/.env.uat.local')
const fixturePath = path.resolve('../backend/.uat-evidence/confirmed-billing-uat-proof-records.json')
const evidenceRoot = path.resolve(process.env.FULLSTACK_EVIDENCE_ROOT || '../.uat-evidence/screenshots/confirmed-billing')
const resultPath = path.resolve(process.env.FULLSTACK_RESULT_PATH || '../.uat-evidence/confirmed-billing-browser-results.json')

function environment() {
  const values: Record<string, string> = {}
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator > 0) values[line.slice(0, separator)] = line.slice(separator + 1)
  }
  return values
}

const credentials: Record<string, string | undefined> = isolatedLifecycle
  ? process.env
  : persistentUat
    ? environment()
    : {}
const fixture = process.env.FULLSTACK_FIXTURE
  ? JSON.parse(process.env.FULLSTACK_FIXTURE)
  : persistentUat
    ? JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
    : {}
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

function metadata(value: Record<string, unknown>) { return Buffer.from(JSON.stringify(value)).toString('base64url') }

async function token(request: APIRequestContext, identifier: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { identifier, password } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data.accessToken as string
}

async function api(request: APIRequestContext, accessToken: string, method: 'get'|'post'|'put', url: string, data?: unknown) {
  const response = await request[method](url, { headers: { Authorization: `Bearer ${accessToken}` }, ...(data === undefined ? {} : { data }) })
  expect(response.ok(), `${method.toUpperCase()} ${url}: ${await response.text()}`).toBeTruthy()
  return (await response.json()).data
}

async function login(page: Page, identifier: string, password: string) {
  await page.context().clearCookies()
  await page.goto('/login')
  await page.evaluate(() => localStorage.clear())
  await page.goto('/login')
  await expect(page.getByText(isolatedLifecycle ? 'بيئة اختبار معزولة — بيانات صناعية' : 'بيئة UAT محلية — بيانات تجريبية فقط')).toBeVisible()
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

test.beforeAll(() => fs.mkdirSync(evidenceRoot, { recursive: true }))

test('persistent UAT proves confirmed billing journeys without consuming manual review records', async ({ page, request }) => {
  const doctorIdentifier = isolatedLifecycle ? fixture.doctor.username : 'dr.safi@classdent.local'
  const reception = await token(request, 'reception@classdent.local', credentials.DEV_RECEPTION_PASSWORD)
  const owner = await token(request, 'owner@classdent.local', credentials.DEV_OWNER_PASSWORD)
  const doctor = await token(request, doctorIdentifier, credentials.DEV_TEAM_PASSWORD)
  const callCenter = await token(request, 'callcenter@classdent.local', credentials.DEV_TEAM_PASSWORD)

  const callCenterFinance = await request.get(`/api/finance/patient-accounts/${fixture.examPaid.patientId}`, { headers: { Authorization: `Bearer ${callCenter}` } })
  expect(callCenterFinance.status()).toBe(403)
  const callCenterAgreements = await request.get(`/api/orthodontic-agreements/patients/${fixture.downPayment.patientId}`, { headers: { Authorization: `Bearer ${callCenter}` } })
  expect(callCenterAgreements.status()).toBe(403)

  await login(page, doctorIdentifier, credentials.DEV_TEAM_PASSWORD)
  await page.goto(`/doctor/appointments/${fixture.examPaid.appointmentId}`)
  await expect(page.getByText('تجريبي مؤكد — إثبات آلي — كشف مدفوع جاهز للطبيب').first()).toBeVisible()
  await expect(page.getByText('سبب زيارة اليوم')).toBeVisible()
  await expect(page.getByText(/ج\.م/)).toHaveCount(0)
  await page.screenshot({ path: path.join(evidenceRoot, '01-doctor-first-exam-paid.png'), fullPage: true })
  let examVisit = await api(request, doctor, 'get', `/api/appointments/${fixture.examPaid.appointmentId}/visit`)
  if (examVisit.status === 'DRAFT') {
    examVisit = await api(request, doctor, 'put', `/api/visits/${fixture.examPaid.visitId}/draft`, {
      expectedVersion: examVisit.version, reason: 'كشف أسنان أول تجريبي', diagnosis: 'فحص تجريبي بدون علاج إضافي',
      doctorNotes: 'المريض أجّل قرار العلاج — إثبات UAT', outcome: 'CONSULTATION_NO_PROCEDURE', needsFollowUp: false, serviceLines: [],
    })
    const examJourney = await api(request, reception, 'get', `/api/patients/${fixture.examPaid.patientId}/journey`)
    const withDoctor = examJourney.appointments.find((row: any) => row.id === fixture.examPaid.appointmentId)
    await api(request, doctor, 'post', `/api/visits/${fixture.examPaid.visitId}/complete`, { expectedVisitVersion: examVisit.version, expectedAppointmentVersion: withDoctor.version })
  }
  const readyJourney = await api(request, reception, 'get', `/api/patients/${fixture.examPaid.patientId}/journey`)
  const readyExam = readyJourney.appointments.find((row: any) => row.id === fixture.examPaid.appointmentId)
  if (readyExam.journeyState === 'READY_FOR_CHECKOUT') {
    await api(request, reception, 'post', `/api/appointments/${fixture.examPaid.appointmentId}/checkout`, { expectedAppointmentVersion: readyExam.version, idempotencyKey: 'confirmed-browser-exam-checkout' })
  }
  const examAfter = await api(request, reception, 'get', `/api/finance/patient-accounts/${fixture.examPaid.patientId}`)
  expect(examAfter.summary).toMatchObject({ charges: '150.00', payments: '150.00', remaining: '0.00' })
  await page.goto(`/doctor/appointments/${fixture.examPaid.appointmentId}`)
  await expect(page.getByRole('heading', { name: 'ملخص الزيارة' })).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, '01b-exam-only-checkout.png'), fullPage: true })

  let down = (await api(request, reception, 'get', `/api/orthodontic-agreements/patients/${fixture.downPayment.patientId}`)).agreements[0]
  expect(down.agreedTotal).toBe('11700.00')
  let resumed: any
  if (down.netSettled === '0.00') {
    expect(down).toMatchObject({ remaining: '11700.00', dueNow: '900.00', awaitingAttendance: '10800.00' })
    const downAccount = await api(request, reception, 'get', `/api/finance/patient-accounts/${fixture.downPayment.patientId}`)
    const downObligation = down.obligations.find((row: any) => row.type === 'DOWN_PAYMENT')
    const downCharge = downAccount.outstandingCharges.find((row: any) => row.id === downObligation.chargeId)
    expect(downCharge).toBeTruthy()
    await api(request, reception, 'post', '/api/finance/payments', { patientId: fixture.downPayment.patientId, branchId: fixture.branch.id, visitId: fixture.downPayment.visitId, amount: '900.00', method: 'CARD', externalReference: 'SYNTHETIC-UAT-DOWN-900', allocations: [{ chargeId: downCharge.id, amount: '900.00' }], idempotencyKey: 'confirmed-browser-down-payment' })
    const journey = await api(request, reception, 'get', `/api/patients/${fixture.downPayment.patientId}/journey`)
    const cashierAppointment = journey.appointments.find((row: any) => row.id === fixture.downPayment.appointmentId)
    const confirmed = await api(request, reception, 'post', `/api/appointments/${fixture.downPayment.appointmentId}/confirm-cashier-payment`, { expectedAppointmentVersion: cashierAppointment.version })
    expect(confirmed.journeyState).toBe('READY_TO_RETURN_TO_DOCTOR')
    resumed = await api(request, doctor, 'post', `/api/appointments/${fixture.downPayment.appointmentId}/visits/start`, { expectedVersion: confirmed.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })
  } else {
    resumed = await api(request, doctor, 'get', `/api/appointments/${fixture.downPayment.appointmentId}/visit`)
  }
  expect(resumed.id).toBe(fixture.downPayment.visitId)
  down = (await api(request, reception, 'get', `/api/orthodontic-agreements/patients/${fixture.downPayment.patientId}`)).agreements[0]
  expect(down).toMatchObject({ netSettled: '900.00', remaining: '10800.00', dueNow: '0.00', awaitingAttendance: '10800.00' })
  await page.goto(`/doctor/appointments/${fixture.downPayment.appointmentId}`)
  await expect(page.getByText('تجريبي مؤكد — إثبات آلي — مقدم تقويم بانتظار التحصيل').first()).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, '02-cashier-return-same-visit.png'), fullPage: true })

  if (isolatedLifecycle) {
    const upload = await request.post(`/api/documents/patients/${fixture.downPayment.patientId}/attachments`, {
      headers: { Authorization: `Bearer ${doctor}`, 'Content-Type': 'application/octet-stream', 'X-Document-Metadata': metadata({ branchId: fixture.branch.id, category: 'RADIOGRAPH', title: 'أشعة تقويم صناعية معتمدة للاختبار', originalFilename: 'synthetic-orthodontic-xray.png', documentDate: fixture.businessDate, orthodonticCaseId: fixture.downPayment.caseId, idempotencyKey: 'isolated-lifecycle-orthodontic-xray' }) },
      data: pngBytes,
    })
    expect(upload.ok(), await upload.text()).toBeTruthy()
    let visit = await api(request, doctor, 'get', `/api/appointments/${fixture.downPayment.appointmentId}/visit`)
    visit = await api(request, doctor, 'put', `/api/visits/${visit.id}/draft`, {
      expectedVersion: visit.version,
      diagnosis: 'تقييم تقويم صناعي بعد مراجعة الأشعة',
      outcome: 'PERFORMED_SERVICES',
      needsFollowUp: true,
      followUpReason: 'متابعة تقويم شهرية صناعية',
      recommendedDate: '2026-11-19',
      suggestedDurationMinutes: 20,
      preferredDoctorId: fixture.doctor.id,
      followUpSpecialization: 'ORTHODONTICS',
      followUpBookingPurpose: 'ORTHODONTIC_FOLLOW_UP',
      serviceLines: [{ serviceId: fixture.downPayment.serviceId, clinicalStatus: 'COMPLETED', quantity: 1, toothNumbers: [], surfaces: [], note: 'عمل تقويم فعلي صناعي' }],
      treatmentPlan: { expectedVersion: visit.treatmentPlan?.version ?? null, notes: 'خطة تقويم طولية صناعية', items: [{ serviceId: fixture.downPayment.serviceId, description: 'متابعة وضبط التقويم', notes: null, toothNumber: null, surfaces: [], priority: 'NORMAL', executionStatus: 'PLANNED' }] },
      orthodonticNote: { mainNote: 'تم ضبط الجهاز ومراجعة الاستجابة في الاختبار المعزول', upperArchNote: 'استجابة مستقرة', lowerArchNote: 'تحتاج متابعة', patientInstructions: 'الالتزام بالنظافة', nextStepNote: 'مراجعة شهرية' },
    })
    const reloaded = await api(request, doctor, 'get', `/api/appointments/${fixture.downPayment.appointmentId}/visit`)
    expect(reloaded).toMatchObject({ id: visit.id, diagnosis: 'تقييم تقويم صناعي بعد مراجعة الأشعة' })
    expect(reloaded.orthodonticNote.mainNote).toBe('تم ضبط الجهاز ومراجعة الاستجابة في الاختبار المعزول')
    const reviewed = await api(request, doctor, 'post', `/api/visits/${visit.id}/review-case-context`, {
      expectedVisitVersion: reloaded.version,
      expectedCaseVersion: 1,
      expectedPlanVersion: reloaded.treatmentPlan.version,
    })
    const journeyBeforeCompletion = await api(request, doctor, 'get', `/api/patients/${fixture.downPayment.patientId}/journey`)
    const activeAppointment = journeyBeforeCompletion.appointments.find((row: any) => row.id === fixture.downPayment.appointmentId)
    const completedVisit = await api(request, doctor, 'post', `/api/visits/${visit.id}/complete`, { expectedVisitVersion: reviewed.version, expectedAppointmentVersion: activeAppointment.version })
    expect(completedVisit.status).toBe('COMPLETED')
    const journeyBeforeCheckout = await api(request, reception, 'get', `/api/patients/${fixture.downPayment.patientId}/journey`)
    const readyForCheckout = journeyBeforeCheckout.appointments.find((row: any) => row.id === fixture.downPayment.appointmentId)
    const checkedOut = await api(request, reception, 'post', `/api/appointments/${fixture.downPayment.appointmentId}/checkout`, { expectedAppointmentVersion: readyForCheckout.version, idempotencyKey: 'isolated-orthodontic-checkout' })
    expect(checkedOut.journeyState).toBe('COMPLETED')
    await page.reload()
    await expect(page.getByRole('heading', { name: 'ملخص الزيارة' })).toBeVisible()
    await page.screenshot({ path: path.join(evidenceRoot, '02b-orthodontic-finalized.png'), fullPage: true })
  }

  const arrivalResponses = await Promise.all([
    api(request, reception, 'post', `/api/appointments/${fixture.qualifyingFollowUp.appointmentId}/check-in`, { expectedVersion: 1 }),
    api(request, reception, 'post', `/api/appointments/${fixture.qualifyingFollowUp.appointmentId}/check-in`, { expectedVersion: 1 }),
  ])
  expect(arrivalResponses[0].id).toBe(arrivalResponses[1].id)
  let followUp = (await api(request, reception, 'get', `/api/orthodontic-agreements/patients/${fixture.qualifyingFollowUp.patientId}`)).agreements[0]
  expect(followUp.agreedTotal).toBe('11700.00')
  expect(followUp.obligations.filter((row: any) => row.triggeredByAppointmentId === fixture.qualifyingFollowUp.appointmentId)).toHaveLength(1)
  if (followUp.netSettled === '900.00') {
    expect(followUp).toMatchObject({ dueNow: '900.00', overdue: '0.00', awaitingAttendance: '9900.00' })
    const triggeredInstallment = followUp.obligations.find((row: any) => row.triggeredByAppointmentId === fixture.qualifyingFollowUp.appointmentId)
    await api(request, reception, 'post', '/api/finance/payments', { patientId: fixture.qualifyingFollowUp.patientId, branchId: fixture.branch.id, amount: '900.00', method: 'CARD', externalReference: 'SYNTHETIC-UAT-INSTALLMENT-900', allocations: [{ chargeId: triggeredInstallment.chargeId, amount: '900.00' }], idempotencyKey: 'confirmed-browser-followup-installment' })
  }
  followUp = (await api(request, reception, 'get', `/api/orthodontic-agreements/patients/${fixture.qualifyingFollowUp.patientId}`)).agreements[0]
  expect(followUp).toMatchObject({ netSettled: '1800.00', remaining: '9900.00', dueNow: '0.00', awaitingAttendance: '9900.00' })
  await login(page, 'reception@classdent.local', credentials.DEV_RECEPTION_PASSWORD)
  await page.goto(`/patients/${fixture.qualifyingFollowUp.patientId}?tab=account`)
  await expect(page.getByText(fixture.qualifyingFollowUp.agreementNumber).first()).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, '03-one-attendance-installment.png'), fullPage: true })

  const fullArrival = await api(request, reception, 'post', `/api/appointments/${fixture.fullPayment.appointmentId}/check-in`, { expectedVersion: 1 })
  expect(fullArrival.journeyState).toBe('ARRIVED')
  const full = (await api(request, reception, 'get', `/api/orthodontic-agreements/patients/${fixture.fullPayment.patientId}`)).agreements[0]
  expect(full).toMatchObject({ paymentMode: 'FULL_PAYMENT', agreedTotal: '11700.00', netSettled: '11700.00', remaining: '0.00', dueNow: '0.00', awaitingAttendance: '0.00' })
  expect(full.obligations.filter((row: any) => row.triggeredByAppointmentId)).toHaveLength(0)
  await page.goto(`/patients/${fixture.fullPayment.patientId}?tab=account`)
  await expect(page.getByText(fixture.fullPayment.agreementNumber).first()).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, '04-full-paid-covered-followup.png'), fullPage: true })

  if (isolatedLifecycle) {
    const missedDate = new Date(`${fixture.businessDate}T00:00:00Z`)
    missedDate.setUTCDate(missedDate.getUTCDate() - 4)
    const missed = await api(request, reception, 'post', '/api/appointments', {
      branchId: fixture.branch.id, patientId: fixture.downPayment.patientId, doctorId: fixture.doctor.id,
      startsLocal: `${missedDate.toISOString().slice(0, 10)}T20:00`, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP',
      patientAgreed: true, idempotencyKey: 'isolated-orthodontic-missed-followup',
    })
    await api(request, reception, 'post', `/api/appointments/${missed.id}/no-show`, { expectedVersion: missed.version })
    const afterMissed = (await api(request, reception, 'get', `/api/orthodontic-agreements/patients/${fixture.downPayment.patientId}`)).agreements[0]
    expect(afterMissed.obligations).toHaveLength(13)
    expect(afterMissed.obligations.filter((row: any) => row.triggeredByAppointmentId === missed.id)).toHaveLength(0)
  }

  const refundAccount = await api(request, reception, 'get', `/api/finance/patient-accounts/${fixture.refund.patientId}`)
  const originalPayment = refundAccount.payments.find((row: any) => row.id === fixture.refund.paymentId)
  const allocation = originalPayment.allocations.find((row: any) => row.chargeId === fixture.refund.chargeId)
  const requested = await api(request, reception, 'post', '/api/finance/requests', { type: 'PAYMENT_REFUND', patientId: fixture.refund.patientId, branchId: fixture.branch.id, paymentId: fixture.refund.paymentId, amount: '150.00', method: 'INSTAPAY', allocations: [{ paymentAllocationId: allocation.id, amount: '150.00' }], correctObligation: true, reason: 'بناءً على طلب العميل — إثبات UAT تجريبي', idempotencyKey: 'confirmed-browser-exam-refund-request' })
  const approved = requested.status === 'PENDING'
    ? await api(request, owner, 'post', `/api/finance/requests/${requested.id}/approve`, { reviewerNote: 'موافقة UAT تجريبية على المصدر والتصحيح' })
    : requested
  const receptionExecution = await request.post(`/api/finance/requests/${requested.id}/execute`, {
    headers: { Authorization: `Bearer ${reception}` },
    data: { version: approved.request_version },
  })
  expect(receptionExecution.status()).toBe(403)
  const settlement = await api(request, owner, 'post', `/api/finance/requests/${requested.id}/external-settlements`, {
    version: approved.request_version,
    outcome: 'COMPLETED',
    transferReference: 'SYNTHETIC-CONFIRMED-INSTAPAY-REFUND',
    amount: '150.00',
    currency: 'EGP',
    transferredAt: fixture.createdAt,
    recipientIdentifier: 'SYNTHETIC-RECIPIENT-CONFIRMED',
    sendingAccountIdentifier: 'SYNTHETIC-OWNER-INSTAPAY',
    ownerAttestation: true,
    idempotencyKey: 'confirmed-browser-exam-refund-settlement',
  })
  await api(request, owner, 'post', `/api/finance/requests/${requested.id}/external-settlements/reconcile`, {
    version: approved.request_version,
    settlementId: settlement.id,
    outcome: 'MATCHED',
    statementReference: 'SYNTHETIC-CONFIRMED-STATEMENT',
    reconciledAt: fixture.createdAt,
    note: 'مطابقة صناعية مستقلة للاختبار المعزول',
    idempotencyKey: 'confirmed-browser-exam-refund-reconciliation',
  })
  const executed = approved.status === 'EXECUTED'
    ? approved
    : await api(request, owner, 'post', `/api/finance/requests/${requested.id}/execute`, { version: approved.request_version })
  const retry = await api(request, owner, 'post', `/api/finance/requests/${requested.id}/execute`, { version: executed.request_version })
  expect(retry.resulting_entity_id).toBe(executed.resulting_entity_id)
  const corrected = await api(request, reception, 'get', `/api/finance/patient-accounts/${fixture.refund.patientId}`)
  expect(corrected.summary).toMatchObject({ charges: '0.00', payments: '0.00', remaining: '0.00' })
  expect(corrected.payments.some((row: any) => row.id === fixture.refund.paymentId)).toBe(true)
  await page.goto(`/patients/${fixture.refund.patientId}?tab=account`)
  await page.screenshot({ path: path.join(evidenceRoot, '05-refund-and-correction-result.png'), fullPage: true })

  fs.writeFileSync(resultPath, `${JSON.stringify({
    verifiedAt: new Date().toISOString(), database: fixture.database,
    exam: { paid: '150.00', additionalDue: examAfter.summary.remaining, checkout: 'COMPLETED', appointmentId: fixture.examPaid.appointmentId, visitId: fixture.examPaid.visitId },
    downPayment: { settled: down.netSettled, remaining: down.remaining, appointmentId: fixture.downPayment.appointmentId, visitId: resumed.id },
    qualifyingFollowUp: { settled: followUp.netSettled, remaining: followUp.remaining, awaitingAttendance: followUp.awaitingAttendance, appointmentId: fixture.qualifyingFollowUp.appointmentId },
    fullPayment: { settled: full.netSettled, remaining: full.remaining, appointmentId: fixture.fullPayment.appointmentId },
    refund: { requestId: requested.id, paymentId: fixture.refund.paymentId, resultingEntityId: executed.resulting_entity_id, remaining: corrected.summary.remaining },
    reviewUrls: {
      examDoctor: `http://127.0.0.1:5188/doctor/appointments/${fixture.examPaid.appointmentId}`,
      downDoctor: `http://127.0.0.1:5188/doctor/appointments/${fixture.downPayment.appointmentId}`,
      followUpAccount: `http://127.0.0.1:5188/patients/${fixture.qualifyingFollowUp.patientId}?tab=account`,
      fullAccount: `http://127.0.0.1:5188/patients/${fixture.fullPayment.patientId}?tab=account`,
      refundAccount: `http://127.0.0.1:5188/patients/${fixture.refund.patientId}?tab=account`,
    },
  }, null, 2)}\n`, { mode: 0o600 })
})
