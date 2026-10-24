import { expect, test, type Page, type Route } from '@playwright/test'

const basePatient = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', clinicId: 'clinic-1', fileNumber: 'CD-000128',
  fullName: 'أحمد محمد علي', phone: '01012345678', normalizedPhone: '201012345678', secondaryPhone: null,
  email: null, dateOfBirth: '1990-03-15', gender: 'male', address: 'الشيخ زايد', emergencyContactName: null,
  emergencyContactPhone: null, status: 'ACTIVE', createdBy: 'owner-1', updatedBy: 'owner-1',
  createdAt: '2026-10-11T08:20:00.000Z', updatedAt: '2026-10-11T08:20:00.000Z',
}

function session(permissions: string[], roles = ['OWNER']) {
  return {
    user: { id: 'owner-1', username: 'owner', email: 'owner@classdent.local', name: 'سارة محمد', initials: 'س', status: 'ACTIVE' },
    clinic: { id: 'clinic-1', name: 'Class Dent' }, branches: [{ id: 'branch-1', name: 'فيصل' }], roles, permissions, accessToken: 'patient-token',
  }
}

async function authenticate(page: Page, permissions: string[], roles?: string[]) {
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))
  const data = session(permissions, roles)
  await page.route('**/api/auth/refresh', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) }))
  await page.route('**/api/auth/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) }))
  await page.route('**/api/patients/*/journey', (route) => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], charges: [], payments: [], contactAttempts: [] }))
  await page.route('**/api/finance/daily-summary?*', (route) => fulfill(route, { businessDate: '2026-10-14', cashDay: { status: 'OPEN' }, expectedPhysicalCash: '0.00' }))
}

function fulfill(route: Route, data: unknown, status = 200) {
  if (route.request().url().includes('/api/finance/patient-accounts/') && data && typeof data === 'object') data = { credits: [], ordinaryTreatmentAgreements: [], ...data }
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status >= 400 ? data : { success: true, data }) })
}

test('patient list uses API search, status, loading, empty and safe error states', async ({ page }) => {
  await authenticate(page, ['patients.search', 'patients.view', 'patients.create'])
  const queries: string[] = []
  await page.route('**/api/patients?*', async (route) => {
    const url = new URL(route.request().url())
    queries.push(url.search)
    await new Promise((resolve) => setTimeout(resolve, 120))
    if (url.searchParams.get('q') === 'خطأ') return fulfill(route, { error: { code: 'INTERNAL_SERVER_ERROR' } }, 500)
    const items = url.searchParams.get('q') === 'لايوجد' ? [] : [basePatient]
    return fulfill(route, { items, page: 1, limit: 15, total: items.length, totalPages: items.length ? 1 : 0 })
  })
  await page.goto('/patients')
  await expect(page.getByLabel('جاري تحميل المرضى')).toBeVisible()
  await expect(page.getByText('أحمد محمد علي')).toBeVisible()
  await expect(page.getByText(basePatient.id)).toHaveCount(0)
  await page.getByLabel('البحث عن مريض').fill('لايوجد')
  await expect(page.getByText('لم نجد مريضًا مطابقًا لبحثك.')).toBeVisible()
  await page.getByLabel('البحث عن مريض').fill('')
  await page.getByLabel('الحالة').selectOption('INACTIVE')
  await expect.poll(() => queries.some((query) => query.includes('status=INACTIVE'))).toBe(true)
  await page.getByLabel('البحث عن مريض').fill('خطأ')
  await expect(page.getByText('تعذر تحميل بيانات المرضى. حاول مرة أخرى.')).toBeVisible()
})

test('Patient Account shows immutable ledger and allocates a selected charge', async ({ page }) => {
  await authenticate(page, ['patients.view','patient_accounts.view','payments.view','payments.create'])
  await page.route(`**/api/patients/${basePatient.id}`, route=>fulfill(route,basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route=>fulfill(route,{appointments:[],visits:[],treatmentPlans:[],account:{charges:'2000.00',payments:'0.00',remaining:'2000.00'},timeline:[],bookingContext:{classification:'RETURNING',lastCompletedVisit:null,activeFollowUp:null}}))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`, route=>fulfill(route,{patient:{id:basePatient.id,fullName:basePatient.fullName,fileNumber:basePatient.fileNumber},summary:{charges:'2000.00',payments:'0.00',remaining:'2000.00',credit:'0.00'},outstandingCharges:[{id:'11111111-1111-4111-8111-111111111111',visitId:'visit-1',serviceName:'حشو',doctorName:'د. بلال سيد',toothNumbers:[16],originalAmount:'2000.00',effectiveAmount:'2000.00',paid:'0.00',remaining:'2000.00',finalizedAt:'2026-10-13T10:00:00.000Z'}],payments:[],ledger:[{id:'11111111-1111-4111-8111-111111111111',type:'CHARGE',reference:'CHG-111111111111',details:'حشو · د. بلال سيد',debit:'2000.00',credit:'0.00',balance:'2000.00',occurredAt:'2026-10-13T10:00:00.000Z',actorName:'د. بلال سيد'}]}))
  await page.route('**/api/finance/daily-summary?*', route=>fulfill(route,{businessDate:'2026-10-14',cashDay:{status:'OPEN'},expectedPhysicalCash:'0.00'}))
  let body:Record<string,unknown>|null=null
  await page.route('**/api/finance/payments',async route=>{body=route.request().postDataJSON();return fulfill(route,{id:'payment-1',amount:'900.00',status:'POSTED',occurred_at:'2026-10-13T10:05:00.000Z',actor_name:'سارة محمد'},201)})
  await page.goto(`/patients/${basePatient.id}?tab=account`)
  await expect(page.getByText('حركة حساب المريض')).toBeVisible()
  await expect(page.getByText('CHG-111111111111')).toBeVisible()
  await page.getByRole('button',{name:'تسجيل تحصيل'}).click()
  await page.getByRole('checkbox').check()
  await page.getByLabel('المبلغ').fill('900')
  await page.getByRole('button',{name:'مراجعة العملية'}).click()
  await expect(page.getByRole('heading',{name:'راجع العملية قبل الحفظ'})).toBeVisible()
  await page.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click()
  await expect.poll(()=>body).toMatchObject({patientId:basePatient.id,branchId:'branch-1',amount:'900',allocations:[{chargeId:'11111111-1111-4111-8111-111111111111',amount:'900.00'}]})
})

test('Patient Account keeps prepaid credit separate and supports wallet receipt and explicit application', async ({ page }) => {
  await authenticate(page, ['patients.view','patient_accounts.view','patient_credits.create','patient_credits.apply','finance_requests.create','refunds.create'])
  const chargeId='11111111-1111-4111-8111-111111111112',creditId='22222222-2222-4222-8222-222222222222'
  const account={patient:{id:basePatient.id,fullName:basePatient.fullName,fileNumber:basePatient.fileNumber},summary:{charges:'1200.00',payments:'0.00',remaining:'1200.00',credit:'1500.00'},outstandingCharges:[{id:chargeId,visitId:'visit-2',serviceName:'تنظيف',doctorName:'د. بلال سيد',toothNumbers:[],originalAmount:'1200.00',effectiveAmount:'1200.00',paid:'0.00',remaining:'1200.00',finalizedAt:'2026-10-13T10:00:00.000Z'}],credits:[{id:creditId,branchId:'branch-1',method:'ELECTRONIC_WALLET',reference:'CRD-0001',externalReference:'WALLET-1',note:null,fundedAmount:'1500.00',appliedAmount:'0.00',refundedAmount:'0.00',availableAmount:'1500.00',occurredAt:'2026-10-13T09:00:00.000Z',actorName:'سارة محمد'}],payments:[],ledger:[{id:creditId,type:'PREPAYMENT_RECEIPT',reference:'CRD-0001',details:'دفعة مقدمة · محفظة إلكترونية',debit:'0.00',credit:'1500.00',balance:'0.00',externalReference:'WALLET-1',occurredAt:'2026-10-13T09:00:00.000Z',actorName:'سارة محمد'}]}
  await page.route(`**/api/patients/${basePatient.id}`,route=>fulfill(route,basePatient))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`,route=>fulfill(route,account))
  let receipt:Record<string,unknown>|null=null,application:Record<string,unknown>|null=null,creditRefund:Record<string,unknown>|null=null
  await page.route('**/api/finance/prepayments',async route=>{receipt=route.request().postDataJSON();return fulfill(route,{id:'credit-new',reference_number:'CRD-0002'},201)})
  await page.route('**/api/finance/prepayment-applications',async route=>{application=route.request().postDataJSON();return fulfill(route,{id:'application-1',reference_number:'CAP-0001'},201)})
  await page.route('**/api/finance/prepayment-refunds',async route=>{creditRefund=route.request().postDataJSON();return fulfill(route,{id:'credit-refund-1',reference_number:'CRF-0001'},201)})
  await page.goto(`/patients/${basePatient.id}?tab=account`)
  await expect(page.getByText('متاح 1500.00 ج.م · استلام الرصيد لا ينشئ مديونية، واستخدامه لا يسجل نقدية جديدة.')).toBeVisible()
  await expect(page.getByText('دفعة مقدمة',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'استلام دفعة مقدمة'}).click()
  await page.getByLabel('المبلغ').fill('500')
  await page.getByLabel('طريقة الدفع').selectOption('ELECTRONIC_WALLET')
  await page.getByLabel('المرجع الخارجي').fill('SYNTHETIC-WALLET-500')
  await page.getByRole('button',{name:'مراجعة العملية'}).click()
  await page.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click()
  await expect.poll(()=>receipt).toMatchObject({patientId:basePatient.id,branchId:'branch-1',amount:'500',method:'ELECTRONIC_WALLET',externalReference:'SYNTHETIC-WALLET-500'})
  await page.getByRole('button',{name:'إغلاق'}).click()
  await page.getByRole('button',{name:'استخدام الرصيد في الاستحقاقات'}).click()
  await expect(page.getByRole('dialog').getByRole('button',{name:'استخدام رصيد مقدم'})).toBeVisible()
  await page.getByLabel('المبلغ').fill('1000')
  await page.getByRole('button',{name:'مراجعة العملية'}).click()
  await page.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click()
  await expect.poll(()=>application).toMatchObject({patientId:basePatient.id,branchId:'branch-1',amount:'1000',sources:[{creditId,amount:'1000.00'}],allocations:[{chargeId,amount:'1000.00'}]})
  await page.getByRole('button',{name:'إغلاق'}).click()
  await page.getByRole('button',{name:'استرداد رصيد مقدم'}).click()
  await page.getByLabel('المبلغ').fill('200')
  await page.getByLabel('السبب').fill('استرداد رصيد اصطناعي غير مستخدم')
  await page.getByRole('button',{name:'تأكيد الاسترداد'}).click()
  await expect.poll(()=>creditRefund).toMatchObject({patientId:basePatient.id,branchId:'branch-1',creditId,amount:'200',method:'ELECTRONIC_WALLET'})
})

test('patient document upload protects the selected patient draft and keeps failed uploads retryable', async ({ page }) => {
  await authenticate(page, ['patients.view','patient_documents.list','patient_documents.upload_clinical'])
  await page.route(`**/api/patients/${basePatient.id}`, route=>fulfill(route,basePatient))
  await page.route(`**/api/documents/patients/${basePatient.id}/attachments`, async route=>{
    if(route.request().method()==='GET')return fulfill(route,[])
    uploadAttempts+=1
    if(uploadAttempts===1)return route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:{code:'DOCUMENT_STORAGE_FAILED',message:'تعذر رفع الملف التجريبي'}})})
    return fulfill(route,{id:'attachment-1',patientId:basePatient.id,category:'RADIOGRAPH',title:'أشعة تجريبية',status:'AVAILABLE'},201)
  })
  let uploadAttempts=0
  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await page.getByRole('button',{name:'إضافة مستند'}).click()
  await expect(page.getByText(`سيُضاف إلى: ${basePatient.fullName} · ${basePatient.fileNumber}`)).toBeVisible()
  const title=page.getByLabel('العنوان')
  const file=page.getByLabel('الملف')
  await title.fill('مسودة أشعة')
  await file.setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from('synthetic-image')})
  await page.getByRole('button',{name:'إلغاء'}).click()
  await expect(page.getByRole('heading',{name:'إلغاء رفع المستند؟'})).toBeVisible()
  await page.getByRole('button',{name:'الاستمرار في الرفع'}).click()
  await expect(title).toHaveValue('مسودة أشعة')
  await page.getByRole('button',{name:'إلغاء'}).click()
  await page.getByRole('button',{name:'إلغاء وفقد التعديلات'}).click()
  await expect(page.getByRole('heading',{name:'إضافة مستند خاص'})).toHaveCount(0)

  await page.getByRole('button',{name:'إضافة مستند'}).click()
  await page.getByLabel('العنوان').fill('أشعة تجريبية')
  await page.getByLabel('الملف').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from('synthetic-image')})
  await page.getByRole('button',{name:'رفع المستند'}).click()
  await expect(page.getByText('تعذر رفع الملف التجريبي')).toBeVisible()
  await expect(page.getByLabel('العنوان')).toHaveValue('أشعة تجريبية')
  await page.getByRole('button',{name:'رفع المستند'}).click()
  await expect.poll(()=>uploadAttempts).toBe(2)
  await expect(page.getByText('تم حفظ المستند الخاص بنجاح')).toBeVisible()
})

test('duplicate warning opens the existing patient without exposing backend codes', async ({ page }) => {
  await authenticate(page, ['patients.search', 'patients.view', 'patients.create'])
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [], page: 1, limit: 15, total: 0, totalPages: 0 }))
  await page.route('**/api/patients', (route) => fulfill(route, {
    error: { code: 'POSSIBLE_PATIENT_DUPLICATE', details: { duplicateCandidates: [{ patient: basePatient, reasons: ['SAME_PHONE'] }] } },
  }, 409))
  await page.route(`**/api/patients/${basePatient.id}`, (route) => fulfill(route, basePatient))
  await page.goto('/patients')
  await page.getByRole('button', { name: /تسجيل شخص/ }).first().click()
  await page.getByLabel('الاسم الكامل *').fill('أحمد آخر')
  await page.getByLabel('رقم الهاتف *').fill('01012345678')
  await page.getByRole('button', { name: 'تسجيل الشخص', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'قد يكون هذا المريض مسجلًا بالفعل' })).toBeVisible()
  await expect(page.getByText('نفس رقم الهاتف')).toBeVisible()
  await expect(page.getByText('POSSIBLE_PATIENT_DUPLICATE')).toHaveCount(0)
  await page.getByRole('button', { name: 'الرجوع للبيانات' }).click()
  await expect(page.getByLabel('الاسم الكامل *')).toHaveValue('أحمد آخر')
  await expect(page.getByLabel('رقم الهاتف *')).toHaveValue('01012345678')
  await page.getByRole('button', { name: 'تسجيل الشخص', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'قد يكون هذا المريض مسجلًا بالفعل' })).toBeVisible()
  await page.getByRole('button', { name: 'فتح الملف الموجود' }).click()
  await expect(page).toHaveURL(new RegExp(`/patients/${basePatient.id}`))
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible()
})

test('create permission controls the add action and Arabic validation', async ({ page }) => {
  await authenticate(page, ['patients.search', 'patients.view', 'patients.create'])
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [], page: 1, limit: 15, total: 0, totalPages: 0 }))
  await page.goto('/patients')
  await page.getByRole('button', { name: /تسجيل شخص/ }).first().click()
  await page.getByRole('button', { name: 'تسجيل الشخص', exact: true }).click()
  await expect(page.getByText('الاسم الكامل مطلوب.')).toBeVisible()
  await expect(page.getByText('رقم الهاتف مطلوب.')).toBeVisible()

  await page.unrouteAll()
  await authenticate(page, ['patients.search', 'patients.view'])
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [], page: 1, limit: 15, total: 0, totalPages: 0 }))
  await page.reload()
  await expect(page.getByRole('button', { name: /تسجيل شخص/ })).toHaveCount(0)
})

test('explicit duplicate override creates, opens and edits a patient, then loads Arabic history', async ({ page }) => {
  await authenticate(page, ['patients.search', 'patients.view', 'patients.create', 'patients.update', 'patients.deactivate', 'patients.reactivate'])
  let overrideSeen = false
  let patient = { ...basePatient }
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [], page: 1, limit: 15, total: 0, totalPages: 0 }))
  await page.route('**/api/patients', async (route) => {
    const body = route.request().postDataJSON()
    if (!body.allowPossibleDuplicate) return fulfill(route, { error: { code: 'POSSIBLE_PATIENT_DUPLICATE', details: { duplicateCandidates: [{ patient: basePatient, reasons: ['SAME_PHONE'] }] } } }, 409)
    overrideSeen = true
    return fulfill(route, { patient, duplicateCandidates: [{ patient: basePatient, reasons: ['SAME_PHONE'] }] }, 201)
  })
  await page.route(`**/api/patients/${basePatient.id}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      patient = { ...patient, fullName: route.request().postDataJSON().fullName }
      return fulfill(route, patient)
    }
    return fulfill(route, patient)
  })
  await page.route(`**/api/patients/${basePatient.id}/history?*`, (route) => fulfill(route, {
    items: [{ id: 'event-1', type: 'PATIENT_UPDATED', occurredAt: '2026-10-11T08:20:00.000Z', actor: { id: 'owner-1', displayName: 'سارة محمد' }, changes: [{ field: 'fullName', from: 'أحمد محمد', to: 'أحمد محمد علي' }], reason: null }],
    page: 1, limit: 10, total: 1, totalPages: 1,
  }))
  await page.goto('/patients')
  await page.getByRole('button', { name: /تسجيل شخص/ }).first().click()
  await page.getByLabel('الاسم الكامل *').fill('أحمد محمد علي')
  await page.getByLabel('رقم الهاتف *').fill('01012345678')
  await page.getByRole('button', { name: 'تسجيل الشخص', exact: true }).click()
  await page.getByRole('button', { name: 'تسجيل شخص جديد رغم التشابه' }).click()
  await expect.poll(() => overrideSeen).toBe(true)
  await expect(page).toHaveURL(new RegExp(`/patients/${basePatient.id}`))
  await page.getByRole('button', { name: 'تعديل البيانات' }).click()
  await page.getByLabel('الاسم الكامل *').fill('أحمد بعد التعديل')
  await page.getByRole('button', { name: 'حفظ التغييرات' }).click()
  await expect(page.getByRole('heading', { name: 'أحمد بعد التعديل' })).toBeVisible()
  await page.getByRole('button', { name: 'السجل الإداري' }).click()
  await expect(page.getByText('تم تعديل بيانات المريض')).toBeVisible()
  await expect(page.getByText('PATIENT_UPDATED')).toHaveCount(0)
})

test('Call Center sees contact workflow but cannot edit or change patient status', async ({ page }) => {
  await authenticate(page, ['patients.view', 'patients.search', 'patients.create', 'appointments.view', 'followups.manage', 'contact_attempts.create'], ['CALL_CENTER'])
  await page.route(`**/api/patients/${basePatient.id}`, (route) => fulfill(route, basePatient))
  await page.goto(`/patients/${basePatient.id}`)
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible()
  await expect(page.getByRole('button', { name: 'تعديل البيانات' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'تعطيل الملف' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'إعادة تفعيل الملف' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'اتصال' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'WhatsApp' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'التاريخ الصحي' })).toHaveCount(0)
})

test('Doctor sees the permission-scoped 1–32 dental chart and structured health history', async ({ page }) => {
  await authenticate(page, ['patients.view', 'patients.search', 'patients.view_clinical', 'clinical.visit.edit', 'visits.view'], ['DOCTOR'])
  await page.route(`**/api/patients/${basePatient.id}`, (route) => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/dental-chart`, (route) => fulfill(route, [{ id: 'event-1', toothNumber: 32, eventType: 'FINDING', condition: 'CARIES', surfaces: ['OCCLUSAL'], notes: 'Fixture', visitId: null, treatmentPlanItemId: null, recordedBy: 'owner-1', recordedByName: 'د. اختبار', recordedAt: '2026-10-12T10:00:00.000Z' }]))
  await page.route(`**/api/patients/${basePatient.id}/medical-safety`, (route) => fulfill(route, { allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null, questionnaire: { HAS_ALLERGIES: { answer: 'NO', details: null } }, version: 1, updatedAt: '2026-10-12T10:00:00.000Z', lastReviewedAt: '2026-10-12T10:00:00.000Z', reviewedBy: 'د. اختبار', history: [] }))
  await page.route(`**/api/patients/${basePatient.id}/health-intakes`, (route) => fulfill(route, [{ id: 'intake-1', patientId: basePatient.id, appointmentId: 'appointment-1', visitId: null, complaint: 'ألم عند المضغ', changeStatus: 'CHANGE_REPORTED', questionnaire: { HAS_ALLERGIES: { answer: 'UNKNOWN', details: null } }, source: 'PATIENT_REPORTED', reviewState: 'PENDING_DOCTOR_REVIEW', capturedBy: 'reception-1', capturedByName: 'موظف الاستقبال', capturedAt: '2026-10-12T09:30:00.000Z', reviewedBy: null, reviewedByName: null, reviewedAt: null, officialMedicalHistoryVersion: null }]))
  await page.goto(`/patients/${basePatient.id}`)
  await page.getByRole('tab', { name: 'خريطة الأسنان' }).click()
  await expect(page.getByRole('heading', { name: 'خريطة الأسنان' })).toBeVisible()
  await page.getByRole('button', { name: /السن رقم 32/ }).click()
  await expect(page.getByText('تسوس', { exact: true }).first()).toBeVisible()
  for (const width of [1440, 1100, 768, 430, 390, 360]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect((await page.getByRole('button', { name: /السن رقم 32/ }).boundingBox())?.width ?? 0).toBeGreaterThan(32)
    if (width < 1050) {
      const chart = await page.getByRole('heading', { name: 'خريطة الأسنان' }).locator('xpath=ancestor::div[contains(@class,"rounded-card")][1]').boundingBox()
      const context = await page.getByRole('heading', { name: 'تسوس', exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-card")][1]').boundingBox()
      expect((context?.y ?? 0)).toBeGreaterThan(chart?.y ?? 0)
    }
  }
  await page.getByRole('tab', { name: 'التاريخ الصحي' }).click()
  await expect(page.getByText('هل توجد حساسية معروفة؟')).toBeVisible()
  await expect(page.getByText('معلومات صحية أفاد بها المريض — تحتاج مراجعة الطبيب')).toBeVisible()
  await expect(page.getByText('السجل الرسمي لا يتغير إلا بعد مراجعة الطبيب.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'اتصال' })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'المواعيد' })).toHaveCount(0)
})

test('Owner uses the secondary menu to deactivate and reactivate', async ({ page }) => {
  await authenticate(page, ['patients.view', 'patients.search', 'patients.update', 'patients.deactivate', 'patients.reactivate'])
  let patient = { ...basePatient }
  await page.route(`**/api/patients/${basePatient.id}`, (route) => fulfill(route, patient))
  await page.route(`**/api/patients/${basePatient.id}/deactivate`, async (route) => {
    patient = { ...patient, status: 'INACTIVE' }
    return fulfill(route, patient)
  })
  await page.route(`**/api/patients/${basePatient.id}/reactivate`, async (route) => {
    patient = { ...patient, status: 'ACTIVE' }
    return fulfill(route, patient)
  })
  await page.goto(`/patients/${basePatient.id}`)
  await page.getByRole('button', { name: 'إجراءات أخرى' }).click()
  await page.getByRole('menuitem', { name: 'تعطيل الملف' }).click()
  await expect(page.getByRole('heading', { name: `تعطيل ملف ${basePatient.fullName}؟` })).toBeVisible()
  await page.getByRole('button', { name: 'تعطيل الملف', exact: true }).click()
  await expect(page.getByText('غير نشط')).toBeVisible()
  await page.getByRole('button', { name: 'إجراءات أخرى' }).click()
  await page.getByRole('menuitem', { name: 'إعادة تفعيل الملف' }).click()
  await page.getByRole('button', { name: 'إعادة التفعيل', exact: true }).click()
  await expect(page.getByText('نشط', { exact: true })).toBeVisible()
})

test('warns before leaving a dirty patient edit form', async ({ page }) => {
  await authenticate(page, ['patients.view', 'patients.search', 'patients.update'])
  await page.route(`**/api/patients/${basePatient.id}`, (route) => fulfill(route, basePatient))
  await page.goto(`/patients/${basePatient.id}`)
  await page.getByRole('button', { name: 'تعديل البيانات' }).click()
  await page.getByLabel('الاسم الكامل *').fill('اسم غير محفوظ')
  await page.getByRole('button', { name: 'إغلاق' }).click()
  await expect(page.getByRole('heading', { name: 'لديك تغييرات غير محفوظة' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'متابعة التعديل' })).toBeVisible()
})

test('dirty patient form warns before logout and logout only ends authentication', async ({ page }) => {
  await authenticate(page, ['patients.view', 'patients.search', 'patients.update'])
  await page.route(`**/api/patients/${basePatient.id}`, (route) => fulfill(route, basePatient))
  let logoutCalls = 0
  await page.route('**/api/auth/logout', async (route) => { logoutCalls += 1; await route.fulfill({ status: 204 }) })
  await page.goto(`/patients/${basePatient.id}`)
  await page.getByRole('button', { name: 'تعديل البيانات' }).click()
  await page.getByLabel('الاسم الكامل *').fill('اسم محفوظ محليًا فقط')
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click()
  await expect(page.getByRole('heading', { name: 'لديك تغييرات غير محفوظة' })).toBeVisible()
  await page.getByRole('button', { name: 'متابعة العمل' }).click()
  expect(logoutCalls).toBe(0)
  await expect(page.getByLabel('الاسم الكامل *')).toHaveValue('اسم محفوظ محليًا فقط')
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click()
  await page.getByRole('button', { name: 'تسجيل الخروج بدون حفظ' }).click()
  await expect(page).toHaveURL(/login/)
  expect(logoutCalls).toBe(1)
})
