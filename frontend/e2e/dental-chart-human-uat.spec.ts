import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const persistentUat = process.env.PERSISTENT_UAT === 'true'

test.skip(!persistentUat, 'Runs only against the persistent local Human UAT')

const environment: Record<string, string> = persistentUat
  ? Object.fromEntries(
      fs.readFileSync(path.resolve('../backend/.env.uat.local'), 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
        const index = line.indexOf('=')
        return [line.slice(0, index), line.slice(index + 1)]
      }),
    )
  : {}
const generalAppointmentId = process.env.DENTAL_UAT_GENERAL_APPOINTMENT_ID ?? ''
const orthodonticAppointmentId = process.env.DENTAL_UAT_ORTHODONTIC_APPOINTMENT_ID ?? ''
const toothNumber = 31
const evidenceRoot = path.resolve('../.uat-evidence/screenshots')

async function apiLogin(request: APIRequestContext, identifier: string) {
  const response = await request.post('/api/auth/login', { data: { identifier, password: environment.DEV_TEAM_PASSWORD } })
  expect(response.ok()).toBeTruthy()
  return (await response.json()).data.accessToken as string
}

async function browserLogin(page: Page, identifier: string) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier)
  await page.locator('input[type="password"]').fill(environment.DEV_TEAM_PASSWORD)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

test.beforeAll(() => {
  if (!generalAppointmentId || !orthodonticAppointmentId) throw new Error('Explicit isolated UAT appointment IDs are required')
  fs.mkdirSync(evidenceRoot, { recursive: true })
})

test('separates condition, active plan and performed work without duplicate financial effects', async ({ page, request }) => {
  const token = await apiLogin(request, 'dr.safi@classdent.local')
  const headers = { Authorization: `Bearer ${token}` }
  const visitResponse = await request.get(`/api/appointments/${generalAppointmentId}/visit`, { headers })
  expect(visitResponse.ok()).toBeTruthy()
  let visit = (await visitResponse.json()).data
  const patientId = visit.patientId as string
  const findingNote = `حالة UAT منفصلة للسن ${toothNumber}`
  const planDescription = `علاج UAT مخطط للسن ${toothNumber}`
  if (visit.status === 'COMPLETED') {
    const chartResponse = await request.get(`/api/patients/${patientId}/dental-chart`, { headers })
    expect(chartResponse.ok()).toBeTruthy()
    expect((await chartResponse.json()).data).toEqual(expect.arrayContaining([expect.objectContaining({ toothNumber, eventType: 'FINDING', notes: findingNote })]))
    const journeyResponse = await request.get(`/api/patients/${patientId}/journey`, { headers })
    expect(journeyResponse.ok()).toBeTruthy()
    const journey = (await journeyResponse.json()).data
    expect(journey.treatmentPlans.flatMap((plan:{items:Array<{description:string}>}) => plan.items)).toEqual(expect.arrayContaining([expect.objectContaining({ description: planDescription, toothNumber })]))
    const performed = visit.serviceLines.find((line:{toothNumbers?:number[]}) => line.toothNumbers?.includes(toothNumber))
    expect(performed).toBeTruthy()
    if (!performed) throw new Error('The finalized performed service is missing')
    const appointment = journey.appointments.find((item:{id:string}) => item.id === generalAppointmentId)
    const retried = await request.post(`/api/visits/${visit.id}/complete`, { headers, data: { expectedVisitVersion: visit.version, expectedAppointmentVersion: appointment.version } })
    expect(retried.ok(), await retried.text()).toBeTruthy()
    const ownerLogin = await request.post('/api/auth/login', { data: { identifier: 'owner@classdent.local', password: environment.DEV_OWNER_PASSWORD } })
    const ownerHeaders = { Authorization: `Bearer ${(await ownerLogin.json()).data.accessToken}` }
    const account = await request.get(`/api/finance/patient-accounts/${patientId}`, { headers: ownerHeaders })
    const charges = ((await account.json()).data.outstandingCharges as Array<{visitId:string|null}>).filter((item) => item.visitId === visit.id)
    expect(charges).toHaveLength(visit.serviceLines.length)
    await browserLogin(page, 'dr.safi@classdent.local')
    await page.goto(`/patients/${patientId}`)
    await page.getByRole('tab', { name: 'العلاج والمتابعات', exact: true }).click()
    await page.getByRole('button', { name: 'خريطة الأسنان', exact: true }).click()
    const historyChart = page.getByTestId('dental-chart-workspace')
    await historyChart.getByRole('button', { name: new RegExp(`السن رقم ${toothNumber}`) }).click()
    await expect(historyChart.getByText(findingNote)).toBeVisible()
    await expect(historyChart.getByText(planDescription)).toBeVisible()
    await expect(historyChart.getByText(performed.serviceName, { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: path.join(evidenceRoot, 'dental-chart-human-usability.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(400)
    await historyChart.screenshot({ path: path.join(evidenceRoot, 'dental-chart-human-usability-390.png') })
    return
  }
  expect(visit.status).toBe('DRAFT')
  const servicesResponse = await request.get('/api/services?status=ACTIVE', { headers })
  expect(servicesResponse.ok()).toBeTruthy()
  const services = (await servicesResponse.json()).data as Array<{ id:string;name:string;category:string;restoration:unknown }>
  const service = services.find((item) => ['RESTORATIVE', 'ENDODONTIC', 'SURGERY', 'PROSTHODONTIC', 'IMPLANTOLOGY'].includes(item.category) && !item.restoration && !visit.serviceLines.some((line:{serviceId:string}) => line.serviceId === item.id))
  expect(service).toBeTruthy()
  if (!service) throw new Error('A non-restoration tooth-specific service is required')

  await browserLogin(page, 'dr.safi@classdent.local')
  await page.goto(`/doctor/appointments/${generalAppointmentId}`)
  const chart = page.getByTestId('dental-chart-workspace')
  await expect(chart).toBeVisible()
  await chart.getByRole('button', { name: new RegExp(`السن رقم ${toothNumber}`) }).click()
  await chart.getByText('تسجيل حالة السن', { exact: true }).click()
  await expect(chart.getByLabel('الحالة الإكلينيكية')).toHaveValue('')
  await chart.getByLabel('الحالة الإكلينيكية').selectOption('CARIES')
  await chart.getByLabel('إطباقي').check()
  await chart.getByLabel('ملاحظات حالة السن').fill(findingNote)
  await chart.getByRole('button', { name: 'حفظ حالة السن' }).click()
  await expect(chart.getByText(findingNote)).toBeVisible()

  await chart.getByText('إضافة علاج للخطة الحالية', { exact: true }).click()
  const description = chart.locator('input[placeholder="وصف الإجراء المقترح"]').last()
  await description.fill(planDescription)
  await description.locator('..').locator('select').first().selectOption(service.id)
  const diagnosis = page.getByLabel('التشخيص / التقييم الإكلينيكي *')
  if (!await diagnosis.inputValue()) await diagnosis.fill('تقييم UAT لخريطة الأسنان')
  await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click()
  await expect(page.getByText('تم حفظ مسودة الزيارة')).toBeVisible()

  await page.reload()
  const reloadedChart = page.getByTestId('dental-chart-workspace')
  await reloadedChart.getByRole('button', { name: new RegExp(`السن رقم ${toothNumber}`) }).click()
  await expect(reloadedChart.getByText(findingNote)).toBeVisible()
  await expect(reloadedChart.getByText(planDescription)).toBeVisible()
  await reloadedChart.getByText('تسجيل إجراء تم اليوم', { exact: true }).click()
  await reloadedChart.locator(`[data-service-id="${service.id}"]`).click()
  const actualCharge = reloadedChart.getByLabel('السعر الفعلي').last()
  if (!await actualCharge.inputValue()) await actualCharge.fill('350')
  await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click()
  await expect(page.getByText('تم حفظ مسودة الزيارة')).toBeVisible()

  await page.reload()
  const savedChart = page.getByTestId('dental-chart-workspace')
  await savedChart.getByRole('button', { name: new RegExp(`السن رقم ${toothNumber}`) }).click()
  await expect(savedChart.getByText(findingNote)).toBeVisible()
  await expect(savedChart.getByText(planDescription)).toBeVisible()
  await expect(savedChart.getByText(service.name, { exact: true }).first()).toBeVisible()

  const ownerLogin = await request.post('/api/auth/login', { data: { identifier: 'owner@classdent.local', password: environment.DEV_OWNER_PASSWORD } })
  expect(ownerLogin.ok()).toBeTruthy()
  const ownerHeaders = { Authorization: `Bearer ${(await ownerLogin.json()).data.accessToken}` }
  const beforeAccount = await request.get(`/api/finance/patient-accounts/${patientId}`, { headers: ownerHeaders })
  const beforeCharges = ((await beforeAccount.json()).data.outstandingCharges as Array<{visitId:string|null}>).filter((item) => item.visitId === visit.id).length
  expect(beforeCharges).toBe(0)

  visit = (await (await request.get(`/api/appointments/${generalAppointmentId}/visit`, { headers })).json()).data
  const journey = (await (await request.get(`/api/patients/${patientId}/journey`, { headers })).json()).data
  const appointment = journey.appointments.find((item:{id:string}) => item.id === generalAppointmentId)
  const completed = await request.post(`/api/visits/${visit.id}/complete`, { headers, data: { expectedVisitVersion: visit.version, expectedAppointmentVersion: appointment.version } })
  expect(completed.ok(), await completed.text()).toBeTruthy()
  const completedVisit = (await completed.json()).data
  const firstFinalizationAccount = await request.get(`/api/finance/patient-accounts/${patientId}`, { headers: ownerHeaders })
  const firstFinalizationCharges = ((await firstFinalizationAccount.json()).data.outstandingCharges as Array<{id:string;visitId:string|null}>).filter((item) => item.visitId === visit.id)
  expect(firstFinalizationCharges).toHaveLength(completedVisit.serviceLines.length)
  const retried = await request.post(`/api/visits/${visit.id}/complete`, { headers, data: { expectedVisitVersion: completedVisit.version, expectedAppointmentVersion: appointment.version } })
  expect(retried.ok(), await retried.text()).toBeTruthy()
  const afterAccount = await request.get(`/api/finance/patient-accounts/${patientId}`, { headers: ownerHeaders })
  const visitCharges = ((await afterAccount.json()).data.outstandingCharges as Array<{id:string;visitId:string|null}>).filter((item) => item.visitId === visit.id)
  expect(visitCharges.map((item) => item.id).sort()).toEqual(firstFinalizationCharges.map((item) => item.id).sort())

  await page.goto(`/patients/${patientId}`)
  await page.getByRole('tab', { name: 'العلاج والمتابعات', exact: true }).click()
  await page.getByRole('button', { name: 'خريطة الأسنان', exact: true }).click()
  const historyChart = page.getByTestId('dental-chart-workspace')
  await historyChart.getByRole('button', { name: new RegExp(`السن رقم ${toothNumber}`) }).click()
  await expect(historyChart.getByText(findingNote)).toBeVisible()
  await expect(historyChart.getByText(planDescription)).toBeVisible()
  await expect(historyChart.getByText(service.name, { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'dental-chart-human-usability.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(400)
  await expect(historyChart).toBeVisible()
  await historyChart.screenshot({ path: path.join(evidenceRoot, 'dental-chart-human-usability-390.png') })
})

test('keeps the same contextual actions usable in an orthodontic Visit at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await browserLogin(page, 'doctor@classdent.local')
  await page.goto(`/doctor/appointments/${orthodonticAppointmentId}`)
  await page.getByRole('button', { name: 'خريطة الأسنان', exact: true }).click()
  const chart = page.getByTestId('dental-chart-workspace')
  await expect(chart.getByText('تسجيل حالة السن', { exact: true })).toBeVisible()
  await expect(chart.getByText('إضافة علاج للخطة الحالية', { exact: true })).toBeVisible()
  await expect(chart.getByText('تسجيل إجراء تم اليوم', { exact: true })).toBeVisible()
  await page.screenshot({ path: path.join(evidenceRoot, 'dental-chart-orthodontic-390.png'), fullPage: true })
})
