/* eslint-disable @typescript-eslint/no-explicit-any -- Real API gate inspects persisted clinical contracts. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { setHistoricalBusinessClock } from './support/historicalBusinessClock'

test.skip(process.env.ORTHO_E2E !== 'true', 'Requires guarded disposable PostgreSQL runner --fiber')
const fixture = JSON.parse(process.env.ORTHO_E2E_FIXTURE ?? '{}')
const evidence = process.env.ORTHO_E2E_EVIDENCE_ROOT!

async function browserLogin(page: Page, identifier: string, password: string) {
  await page.goto('about:blank'); await page.context().clearCookies()
  const restoreResponse = page.waitForResponse(response => response.url().endsWith('/api/auth/refresh') && response.request().method() === 'POST')
  await page.goto('/login')
  await restoreResponse
  await page.evaluate(() => localStorage.clear())
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier)
  await page.locator('input[type=password]').fill(password)
  const loginResponse = page.waitForResponse(response => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  const response = await loginResponse
  expect(response.ok(), await response.text()).toBeTruthy()
  await expect(page).not.toHaveURL(/\/login$/)
}
async function capture(page: Page, suffix: string, action: () => Promise<unknown>) {
  const response = page.waitForResponse(r => r.url().endsWith(suffix) && ['POST','PUT'].includes(r.request().method()))
  await action(); const result = await response
  expect(result.ok(), await result.text()).toBeTruthy()
  return (await result.json()).data
}

test('Fiber Post multi-tooth selection preserves individual treatment identity and staged billing', async ({ page }) => {
  await setHistoricalBusinessClock(page, new Date(process.env.TEST_NOW_ISO!))
  fs.mkdirSync(evidence, { recursive: true })
  const tokens: Record<string, string> = {}
  for (const [role,password] of [['reception',process.env.DEV_RECEPTION_PASSWORD!],['dr.belal',process.env.DEV_TEAM_PASSWORD!]]) {
    const response = await page.request.post('/api/auth/login', { data: { identifier: role, password } })
    expect(response.ok()).toBeTruthy(); tokens[role] = (await response.json()).data.accessToken
  }
  async function api(role: string, method: 'get'|'post', url: string, data?: unknown) {
    const response = await page.request[method](url, { headers: { Authorization: `Bearer ${tokens[role]}` }, ...(data ? { data } : {}) })
    expect(response.ok(), `${url}: ${await response.text()}`).toBeTruthy()
    return (await response.json()).data
  }
  const patient = (await api('reception','post','/api/patients',{fullName:'مريض صناعي اختبار Fiber مستقل',phone:'01008887766'})).patient
  // API setup only establishes a valid, paid examination and waiting patient. All
  // chart, plan, acceptance, activation and execution actions below use React.
  async function prepareVisit(purpose: string) {
    const available = await api('reception','get',`/api/appointments/nearest-availability?fromDate=2026-10-20&doctorId=${fixture.doctor.id}&branchId=${fixture.branch.id}&purpose=${purpose}&lookahead=14`)
    const slot = available.slots[0]; expect(slot).toBeTruthy()
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(slot.start)).map(p=>[p.type,p.value]))
    const appointment = await api('reception','post','/api/appointments',{patientId:patient.id,doctorId:fixture.doctor.id,branchId:fixture.branch.id,purpose,source:'RECEPTION',startsLocal:`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`,patientAgreed:true,idempotencyKey:crypto.randomUUID()})
    const intake = await api('reception','post',`/api/patients/${patient.id}/health-intakes`,{appointmentId:appointment.id,complaint:'اختبار صناعي',changeStatus:'FIRST_VISIT',questionnaire:{}})
    const safety = await api('dr.belal','get',`/api/patients/${patient.id}/medical-safety`)
    await api('dr.belal','post',`/api/patients/${patient.id}/health-intakes/${intake.id}/confirm`,{expectedMedicalVersion:safety.version,allergies:null,chronicConditions:null,currentMedications:null,importantMedicalNotes:null})
    const arrived = await api('reception','post',`/api/appointments/${appointment.id}/check-in`,{expectedVersion:appointment.version,initialExamHistoryDecision:'NO_PRIOR_COMPLETED_EXAM'})
    const account = await api('reception','get',`/api/finance/patient-accounts/${patient.id}`)
    for (const charge of account.outstandingCharges.filter((c:any)=>c.source==='INITIAL_EXAMINATION' && Number(c.remaining)>0)) {
      await api('reception','post','/api/finance/payments',{patientId:patient.id,branchId:fixture.branch.id,amount:charge.remaining,method:'CARD',externalReference:'SYNTHETIC-FIBER-SETUP',allocations:[{chargeId:charge.id,amount:charge.remaining}],idempotencyKey:crypto.randomUUID()})
    }
    await api('reception','post',`/api/appointments/${appointment.id}/waiting`,{expectedVersion:arrived.version})
    await browserLogin(page,'dr.belal',process.env.DEV_TEAM_PASSWORD!)
    await page.goto('/doctor?workspace=ORDINARY&filter=ALL')
    await page.getByRole('button',{name:'فتح الحالة',exact:true}).click()
    await page.getByRole('dialog').getByRole('button',{name:'لا، بدون تغيير'}).click()
    const visit = await capture(page,`/api/appointments/${appointment.id}/visits/start`,()=>page.getByRole('dialog').getByRole('button',{name:'بدء الجلسة'}).click())
    return { appointment, visit }
  }
  let { appointment, visit } = await prepareVisit('DENTAL_EXAM')
  await page.getByLabel('التشخيص / التقييم الإكلينيكي *').fill('علاج محدد لسنين مستقلين')
  await page.getByRole('button',{name:'اختيار عدة أسنان'}).click()
  for (const tooth of [2,3,4,5,6,7,8,9,10]) await page.getByRole('button',{name:`السن رقم ${tooth}`,exact:true}).click()
  await expect(page.getByText('10 أسنان محددة').first()).toBeVisible()
  await page.screenshot({path:path.join(evidence,'fiber-ten-teeth-no-assignment.png'),fullPage:true,animations:'disabled'})
  const before = await api('dr.belal','get',`/api/patients/${patient.id}/journey`)
  expect(before.treatmentPlans).toHaveLength(0)
  const accountBefore = await api('reception','get',`/api/finance/patient-accounts/${patient.id}`)
  expect(accountBefore.ordinaryTreatmentAgreements).toHaveLength(0)
  expect(accountBefore.ledger.filter((row:any)=>row.type==='CHARGE')).toHaveLength(1)
  await expect(page.getByRole('button',{name:/إضافة علاج للخطة الحالية/})).toBeDisabled()
  for (const [tooth,service,description] of [[1,fixture.fiberService,'Fiber مستقل للسن الأول'],[2,fixture.additionalService,'علاج مستقل للسن الثاني']] as const) {
    await page.getByLabel('حدد السن اللي هتضيف له العلاج').selectOption(String(tooth))
    await page.getByRole('button',{name:/إضافة علاج للخطة الحالية/}).click()
    const editor = page.getByLabel('خدمة بند خطة العلاج').last()
    const card = editor.locator('..').locator('..').locator('..')
    await editor.selectOption(service.id)
    await card.getByPlaceholder('وصف الإجراء المقترح').fill(description)
    await expect(card.getByLabel('السعر المعتمد لهذا السن')).toHaveCount(0)
    await expect(card.getByLabel('قرار المريض المبدئي')).toHaveCount(0)
  }
  await page.getByRole('button',{name:'انتهاء التقييم — لا يوجد علاج إضافي بدأ الآن'}).click()
  visit = await capture(page,`/api/visits/${visit.id}/draft`,()=>page.getByRole('button',{name:'حفظ الآن'}).click())
  expect(visit.treatmentPlan.items).toHaveLength(2)
  const fiber = visit.treatmentPlan.items.find((i:any)=>i.serviceId===fixture.fiberService.id)
  expect(fiber.toothNumber).toBe(1)
  expect(fiber).not.toHaveProperty('estimatedCost')
  expect(visit.treatmentPlan.items.find((i:any)=>i.serviceId===fixture.additionalService.id).toothNumber).toBe(2)
  await page.reload()
  await expect(page.locator('input[value="Fiber مستقل للسن الأول"]')).toBeVisible()
  await expect(page.getByText(/^الخدمة المختارة: Fiber Post.*لكل سن/)).toBeVisible()
  await page.screenshot({path:path.join(evidence,'fiber-plan-desktop.png'),fullPage:true,animations:'disabled'})
  const forbidden = await page.request.post(`/api/treatment-billing/items/${fiber.id}/activate`,{headers:{Authorization:`Bearer ${tokens['dr.belal']}`},data:{}})
  expect(forbidden.status()).toBe(403)
  await browserLogin(page,'owner',process.env.DEV_OWNER_PASSWORD!)
  await page.goto(`/patients/${patient.id}?tab=account`)
  for (const [description, amount] of [['Fiber مستقل للسن الأول', '1000'], ['علاج مستقل للسن الثاني', '1221']] as const) {
    const card = page.locator('div').filter({hasText:description}).filter({has:page.getByRole('button',{name:'اعتماد السعر وتسجيل القبول'})}).last()
    await card.getByRole('button',{name:'اعتماد السعر وتسجيل القبول'}).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('المبلغ الذي سيعتمده المالك للحالة').fill(amount)
    await dialog.getByLabel('سبب استثناء السعر *').fill('اعتماد مالك لسعر الحالة في اختبار معزول')
    await capture(page,`/api/treatment-billing/items/${description.startsWith('Fiber')?fiber.id:visit.treatmentPlan.items.find((i:any)=>i.serviceId===fixture.additionalService.id).id}/activate`,()=>page.getByRole('dialog').getByRole('button',{name:'تأكيد القبول والتفعيل'}).click())
  }
  await browserLogin(page,'reception',process.env.DEV_RECEPTION_PASSWORD!)
  await page.goto(`/patients/${patient.id}?tab=account`)
  const activated = await api('reception','get',`/api/finance/patient-accounts/${patient.id}`)
  expect(activated.ordinaryTreatmentAgreements).toHaveLength(2)
  const initialChargeCount = activated.ledger.filter((r:any)=>r.type==='CHARGE').length
  expect(initialChargeCount).toBe(3)
  await page.getByRole('button',{name:'تسجيل تحصيل'}).click()
  const payment = page.getByRole('dialog')
  await payment.getByLabel('طريقة الدفع').selectOption('CARD')
  await payment.getByLabel('المرجع الخارجي').fill('SYNTHETIC-FIBER-AUTHORIZED-PAYMENT')
  await payment.getByRole('button',{name:'مراجعة العملية'}).click()
  await capture(page,'/execute',()=>payment.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click())
  await payment.getByRole('button',{name:'إغلاق',exact:true}).click()
  for (const outcome of ['PARTIAL','COMPLETE']) {
    await browserLogin(page,'dr.belal',process.env.DEV_TEAM_PASSWORD!)
    await page.goto(`/doctor/appointments/${appointment.id}`)
    await page.getByLabel('التشخيص / التقييم الإكلينيكي *').fill('متابعة نفس العلاج المعتمد')
    const item = page.locator('input[value="Fiber مستقل للسن الأول"]').locator('..').locator('..')
    await item.getByRole('button',{name:'تسجيل تنفيذ اليوم'}).click()
    await page.getByRole('dialog').getByRole('button',{name:outcome==='PARTIAL'?'تنفيذ جزئي':'إتمام البند'}).click()
    visit = await capture(page,`/api/visits/${visit.id}/draft`,()=>page.getByRole('button',{name:'حفظ الآن'}).click())
    await page.getByRole('button',{name:'إنهاء الجلسة',exact:true}).click()
    await capture(page,`/api/visits/${visit.id}/complete`,()=>page.getByRole('dialog').getByRole('button',{name:'إنهاء الزيارة',exact:true}).click())
    const journey = await api('dr.belal','get',`/api/patients/${patient.id}/journey`)
    const persisted = journey.treatmentPlans.flatMap((p:any)=>p.items).find((i:any)=>i.id===fiber.id)
    expect(persisted.executionStatus).toBe(outcome==='PARTIAL'?'IN_PROGRESS':'COMPLETED')
    expect((await api('reception','get',`/api/finance/patient-accounts/${patient.id}`)).ledger.filter((r:any)=>r.type==='CHARGE')).toHaveLength(initialChargeCount)
    if (outcome==='PARTIAL') ({appointment,visit}=await prepareVisit('GENERAL_FOLLOW_UP'))
  }
  await page.setViewportSize({width:390,height:844})
  await page.goto(`/doctor/appointments/${appointment.id}`)
  await expect(page.getByRole('heading',{name:'الملخص الإكلينيكي',exact:true})).toBeVisible()
  await page.screenshot({path:path.join(evidence,'fiber-completed-mobile.png'),fullPage:true,animations:'disabled'})
  fs.writeFileSync(process.env.ORTHO_E2E_RESULT_PATH!,JSON.stringify({patientId:patient.id,itemId:fiber.id}))
})
