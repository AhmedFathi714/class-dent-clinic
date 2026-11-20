import { expect, test, type Page, type Route } from '@playwright/test'

const basePatient = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', clinicId: 'clinic-1', fileNumber: 'CD-000128',
  fullName: 'أحمد محمد علي', phone: '01012345678', normalizedPhone: '201012345678', secondaryPhone: null,
  email: null, dateOfBirth: '1990-03-15', gender: 'male', address: 'الشيخ زايد', emergencyContactName: null,
  emergencyContactPhone: null, status: 'ACTIVE', createdBy: 'owner-1', updatedBy: 'owner-1',
  createdAt: '2026-10-11T08:20:00.000Z', updatedAt: '2026-10-11T08:20:00.000Z',
}

function session(permissions: string[], roles = ['OWNER']) {
  const effectivePermissions = roles.includes('OWNER') ? [...new Set(['reports.view', ...permissions])] : permissions
  return {
    user: { id: 'owner-1', username: 'owner', email: 'owner@classdent.local', name: 'سارة محمد', initials: 'س', status: 'ACTIVE' },
    clinic: { id: 'clinic-1', name: 'Class Dent' }, branches: [{ id: 'branch-1', name: 'فيصل' }], roles, permissions: effectivePermissions, accessToken: 'patient-token',
  }
}

function expiringToken(subject: string, expiresInMs: number) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: subject, exp: Math.floor((Date.now() + expiresInMs) / 1000) })}.synthetic`
}

function scopedSession(input: {
  userId?: string
  branches: Array<{ id: string; name: string }>
  roles: string[]
  permissions: string[]
  expiresInMs: number
}) {
  const userId = input.userId ?? 'owner-1'
  const permissions = input.roles.includes('OWNER') ? [...new Set(['reports.view', ...input.permissions])] : input.permissions
  return {
    user: { id: userId, username: userId, email: `${userId}@example.invalid`, name: `Synthetic ${userId}`, initials: 'S', status: 'ACTIVE' },
    clinic: { id: 'clinic-1', name: 'Class Dent' },
    branches: input.branches,
    roles: input.roles,
    permissions,
    accessToken: expiringToken(userId, input.expiresInMs),
  }
}

async function authenticate(page: Page, permissions: string[], roles?: string[]) {
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))
  await page.route('**/api/documents/capabilities', route => fulfill(route, { uploadEnabled: true, malwareScanningConfigured: false }))
  await page.route('**/api/documents/patients/*/upload-policy', route => fulfill(route, {
    categories: [
      ...(permissions.includes('patient_documents.upload_clinical') ? ['RADIOGRAPH', 'DIAGNOSTIC_IMAGE', 'PRESCRIPTION', 'CLINICAL_PHOTO'] : []),
      ...(permissions.includes('patient_documents.upload_administrative') ? ['PATIENT_DOCUMENT', 'SIGNED_AGREEMENT', 'ADMINISTRATIVE_OTHER'] : []),
    ],
  }))
  await page.route('**/api/documents/patients/*/link-options', route => fulfill(route, { visits: [], orthodonticCases: [] }))
  await page.route('**/api/documents/patients/*/agreement-versions', route => fulfill(route, []))
  const data = session(permissions, roles)
  await page.route('**/api/auth/refresh', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) }))
  await page.route('**/api/auth/{me,status}', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) }))
  await page.route('**/api/patients/*/journey', (route) => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], charges: [], payments: [], contactAttempts: [] }))
  await page.route('**/api/finance/daily-summary?*', (route) => fulfill(route, { businessDate: '2026-10-14', cashDay: { status: 'OPEN' }, expectedPhysicalCash: '0.00' }))
}

function fulfill(route: Route, data: unknown, status = 200) {
  if (route.request().url().includes('/api/finance/patient-accounts/') && data && typeof data === 'object') data = { credits: [], ordinaryTreatmentAgreements: [], ...data }
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status >= 400 ? data : { success: true, data }) })
}

interface MockFinancialRecoveryInput { recoveryId: string; resourceType: string; resourceId: string; operationType: string; context?: Record<string, unknown>; command: Record<string, unknown> }
interface MockFinancialRecoveryEnvelope extends Omit<MockFinancialRecoveryInput, 'recoveryId'> { id: string; branchId: unknown; context: Record<string, unknown>; summary: Record<string, unknown>; status: string; createdAt: string; expiresAt: string; expired: boolean }

async function mockFinancialRecovery(page: Page, execute: (operationType: string, command: Record<string, unknown>) => Record<string, unknown>) {
  const envelopes = new Map<string, MockFinancialRecoveryEnvelope>()
  await page.route('**/api/financial-recovery-envelopes**', async route => {
    const url = new URL(route.request().url())
    const parts = url.pathname.split('/').filter(Boolean)
    const id = parts[2]
    if (route.request().method() === 'GET' && !id) return fulfill(route, [])
    if (route.request().method() === 'POST' && !id) {
      const input = route.request().postDataJSON() as MockFinancialRecoveryInput
      const envelope: MockFinancialRecoveryEnvelope = { id: input.recoveryId, resourceType: input.resourceType, resourceId: input.resourceId, branchId: input.command.branchId, operationType: input.operationType, context: input.context ?? {}, summary: {}, status: 'OPEN', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), expired: false, command: input.command }
      envelopes.set(envelope.id, envelope)
      return fulfill(route, envelope, 201)
    }
    const envelope = envelopes.get(id)
    if (!envelope) return fulfill(route, { error: { code: 'FINANCIAL_RECOVERY_NOT_FOUND' } }, 404)
    if (parts[3] === 'execute') return fulfill(route, { envelope: { ...envelope, status: 'COMPLETED' }, outcome: execute(envelope.operationType, envelope.command) })
    if (parts[3] === 'verify') return fulfill(route, { envelope, outcome: { status: 'UNKNOWN' } })
    return fulfill(route, envelope)
  })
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

test('patient registration restores its secure server draft after a mid-form refresh', async ({ page }) => {
  await authenticate(page, ['patients.search', 'patients.view', 'patients.create'])
  await page.route('**/api/patients?*', route => fulfill(route, { items: [], page: 1, limit: 15, total: 0, totalPages: 0 }))
  let savedDraft: Record<string, unknown> | null = null
  await page.route('**/api/form-drafts/PATIENT_CREATE/patient%3Anew', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { branchId: string | null; payload: Record<string, unknown> }
      savedDraft = { kind: 'PATIENT_CREATE', scopeKey: 'patient:new', branchId: body.branchId, payload: body.payload, updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
      return fulfill(route, savedDraft)
    }
    if (route.request().method() === 'DELETE') return fulfill(route, { removed: true })
    return fulfill(route, savedDraft)
  })

  await page.goto('/patients')
  await page.getByRole('button', { name: 'تسجيل شخص جديد' }).first().click()
  await page.getByLabel('الاسم الكامل *').fill('مريض مسودة آمنة')
  await page.getByLabel('رقم الهاتف *').fill('01005550123')
  await expect.poll(() => savedDraft, { timeout: 3_000 }).not.toBeNull()

  await page.reload()
  await page.getByRole('button', { name: 'تسجيل شخص جديد' }).first().click()
  await expect(page.getByText('تم استرجاع مسودة آمنة خاصة بحسابك. صلاحيتها 24 ساعة.')).toBeVisible()
  await expect(page.getByLabel('الاسم الكامل *')).toHaveValue('مريض مسودة آمنة')
  await expect(page.getByLabel('رقم الهاتف *')).toHaveValue('01005550123')
  expect(await page.evaluate(() => Object.values(sessionStorage).join(' '))).not.toContain('مريض مسودة آمنة')
})

test('Patient Account shows immutable ledger and allocates a selected charge', async ({ page }) => {
  await authenticate(page, ['patients.view','patient_accounts.view','payments.view','payments.create'])
  await page.route(`**/api/patients/${basePatient.id}`, route=>fulfill(route,basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route=>fulfill(route,{appointments:[],visits:[],treatmentPlans:[],account:{charges:'2000.00',payments:'0.00',remaining:'2000.00'},timeline:[],bookingContext:{classification:'RETURNING',lastCompletedVisit:null,activeFollowUp:null}}))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`, route=>fulfill(route,{patient:{id:basePatient.id,fullName:basePatient.fullName,fileNumber:basePatient.fileNumber},summary:{charges:'2000.00',payments:'0.00',remaining:'2000.00',credit:'0.00'},outstandingCharges:[{id:'11111111-1111-4111-8111-111111111111',visitId:'visit-1',serviceName:'حشو',doctorName:'د. بلال سيد',toothNumbers:[16],originalAmount:'2000.00',effectiveAmount:'2000.00',paid:'0.00',remaining:'2000.00',finalizedAt:'2026-10-13T10:00:00.000Z'}],payments:[],ledger:[{id:'11111111-1111-4111-8111-111111111111',type:'CHARGE',reference:'CHG-111111111111',details:'حشو · د. بلال سيد',debit:'2000.00',credit:'0.00',balance:'2000.00',occurredAt:'2026-10-13T10:00:00.000Z',actorName:'د. بلال سيد'}]}))
  await page.route('**/api/finance/daily-summary?*', route=>fulfill(route,{businessDate:'2026-10-14',cashDay:{status:'OPEN'},expectedPhysicalCash:'0.00'}))
  let body:Record<string,unknown>|null=null
  await mockFinancialRecovery(page, (_operationType, command) => { body = command; return { id:'payment-1',amount:'900.00',status:'POSTED',occurred_at:'2026-10-13T10:05:00.000Z',actor_name:'سارة محمد' } })
  await page.goto(`/patients/${basePatient.id}?tab=account`)
  await expect(page.getByText('حركة حساب المريض')).toBeVisible()
  await expect(page.getByText('CHG-111111111111')).toBeVisible()
  await page.getByRole('button',{name:'تسجيل تحصيل'}).click()
  await page.getByRole('checkbox').check()
  await page.getByLabel('المبلغ').fill('900')
  await page.getByRole('button',{name:'مراجعة العملية'}).click()
  await expect(page.getByRole('heading',{name:'راجع العملية قبل الحفظ'})).toBeVisible()
  await page.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click()
  await expect.poll(()=>body).toMatchObject({patientId:basePatient.id,branchId:'branch-1',amount:'900.00',allocations:[{chargeId:'11111111-1111-4111-8111-111111111111',amount:'900.00'}]})
})

test('Patient Account keeps prepaid credit separate and supports wallet receipt and explicit application', async ({ page }) => {
  await authenticate(page, ['patients.view','patient_accounts.view','patient_credits.create','patient_credits.apply','finance_requests.create','refunds.create'])
  const chargeId='11111111-1111-4111-8111-111111111112',creditId='22222222-2222-4222-8222-222222222222'
  const account={patient:{id:basePatient.id,fullName:basePatient.fullName,fileNumber:basePatient.fileNumber},summary:{charges:'1200.00',payments:'0.00',remaining:'1200.00',credit:'1500.00'},outstandingCharges:[{id:chargeId,visitId:'visit-2',serviceName:'تنظيف',doctorName:'د. بلال سيد',toothNumbers:[],originalAmount:'1200.00',effectiveAmount:'1200.00',paid:'0.00',remaining:'1200.00',finalizedAt:'2026-10-13T10:00:00.000Z'}],credits:[{id:creditId,branchId:'branch-1',method:'ELECTRONIC_WALLET',reference:'CRD-0001',externalReference:'WALLET-1',note:null,fundedAmount:'1500.00',appliedAmount:'0.00',refundedAmount:'0.00',availableAmount:'1500.00',occurredAt:'2026-10-13T09:00:00.000Z',actorName:'سارة محمد'}],payments:[],ledger:[{id:creditId,type:'PREPAYMENT_RECEIPT',reference:'CRD-0001',details:'دفعة مقدمة · محفظة إلكترونية',debit:'0.00',credit:'1500.00',balance:'0.00',externalReference:'WALLET-1',occurredAt:'2026-10-13T09:00:00.000Z',actorName:'سارة محمد'}]}
  await page.route(`**/api/patients/${basePatient.id}`,route=>fulfill(route,basePatient))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`,route=>fulfill(route,account))
  let receipt:Record<string,unknown>|null=null,application:Record<string,unknown>|null=null,creditRefund:Record<string,unknown>|null=null
  await mockFinancialRecovery(page, (operationType, command) => { if (operationType === 'PREPAYMENT') receipt = command; else if (operationType === 'CREDIT_APPLICATION') application = command; return { id: operationType === 'PREPAYMENT' ? 'credit-new' : 'application-1', reference_number: operationType === 'PREPAYMENT' ? 'CRD-0002' : 'CAP-0001' } })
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
  await expect.poll(()=>receipt).toMatchObject({patientId:basePatient.id,branchId:'branch-1',amount:'500.00',method:'ELECTRONIC_WALLET',externalReference:'SYNTHETIC-WALLET-500'})
  await page.getByRole('dialog').locator('[data-dialog-footer]').getByRole('button',{name:'إغلاق',exact:true}).click()
  await page.getByRole('button',{name:'استخدام الرصيد في الاستحقاقات'}).click()
  await expect(page.getByRole('dialog').getByRole('button',{name:'استخدام رصيد مقدم'})).toBeVisible()
  await page.getByLabel('المبلغ').fill('1000')
  await page.getByRole('button',{name:'مراجعة العملية'}).click()
  await page.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click()
  await expect.poll(()=>application).toMatchObject({patientId:basePatient.id,branchId:'branch-1',amount:'1000.00',sources:[{creditId,amount:'1000.00'}],allocations:[{chargeId,amount:'1000.00'}]})
  await page.getByRole('dialog').locator('[data-dialog-footer]').getByRole('button',{name:'إغلاق',exact:true}).click()
  await page.getByRole('button',{name:'استرداد رصيد مقدم'}).click()
  const refundDialog=page.getByRole('dialog')
  await expect(refundDialog.getByRole('button',{name:'نقدي',exact:true})).toHaveCount(0)
  await expect(refundDialog.getByRole('button',{name:'إنستاباي',exact:true})).toHaveCount(0)
  await expect(refundDialog.getByText(/مصدر التحصيل غير مدعوم للاسترداد/)).toBeVisible()
  await page.getByLabel('المبلغ').fill('200')
  await page.getByLabel('السبب').fill('استرداد رصيد اصطناعي غير مستخدم')
  await expect(page.getByRole('button',{name:'تأكيد الاسترداد النقدي'})).toBeDisabled()
  expect(creditRefund).toBeNull()
})

test('patient document upload protects the selected patient draft and keeps failed uploads retryable', async ({ page }) => {
  await authenticate(page, ['patients.view','patients.view_clinical','patient_documents.list','patient_documents.upload_clinical'])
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
  await expect(page.getByLabel('التصنيف').getByRole('option', { name: 'أشعة' })).toHaveCount(1)
  await expect(page.getByLabel('التصنيف').getByRole('option', { name: 'اتفاق موقع' })).toHaveCount(0)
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
  await expect(page.getByText('تم فحص المستند وحفظه بنجاح')).toBeVisible()
})

test('live authorization reduction removes cached documents and finance UI, then reloads restored access', async ({ page }) => {
  const broadPermissions = ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative', 'patient_accounts.view', 'payments.view']
  const narrowPermissions = ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative']
  const branchB = { id: 'branch-b', name: 'Branch B' }
  const branchA = { id: 'branch-a', name: 'Branch A' }
  const broad = () => scopedSession({ branches: [branchB], roles: ['OWNER'], permissions: broadPermissions, expiresInMs: 15 * 60_000 })
  const narrow = () => scopedSession({ branches: [branchA], roles: ['RECEPTION'], permissions: narrowPermissions, expiresInMs: 15 * 60_000 })
  let authorizationState: 'broad' | 'narrow' = 'broad'
  let documentRequests = 0
  let delayDownload = false
  let markDownloadStarted: () => void = () => undefined
  let releaseDownload: () => void = () => undefined
  const downloadStarted = new Promise<void>((resolve) => { markDownloadStarted = resolve })
  const downloadReleased = new Promise<void>((resolve) => { releaseDownload = resolve })
  const privateDocument = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', patientId: basePatient.id, branchId: branchB.id, category: 'PATIENT_DOCUMENT', title: 'مستند خاص بفرع B', originalFilename: 'branch-b.png', detectedMimeType: 'image/png', uploadedAt: '2026-10-25T10:00:00.000Z', uploadedByName: 'Synthetic Owner', status: 'AVAILABLE', scanStatus: 'CLEAN' }
  await page.route('**/api/auth/refresh', route => fulfill(route, broad()))
  await page.route('**/api/auth/{me,status}', route => fulfill(route, authorizationState === 'broad' ? broad() : narrow()))
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`, route => fulfill(route, { patient: { id: basePatient.id, fullName: basePatient.fullName, fileNumber: basePatient.fileNumber }, summary: { charges: '0.00', payments: '0.00', remaining: '0.00', credit: '0.00' }, outstandingCharges: [], payments: [], ledger: [] }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))
  await page.route(`**/api/documents/patients/${basePatient.id}/attachments`, route => {
    documentRequests += 1
    return fulfill(route, authorizationState === 'broad' ? [privateDocument] : [])
  })
  await page.route(`**/api/documents/attachments/${privateDocument.id}/content`, async route => {
    if (delayDownload) {
      markDownloadStarted()
      await downloadReleased
    }
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'Content-Disposition': "inline; filename*=UTF-8''branch-b.png" },
      body: Buffer.from('synthetic-private-image'),
    })
  })
  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByText(privateDocument.title)).toBeVisible()
  await expect(page.getByRole('button', { name: 'تنزيل' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toBeVisible()
  const previewPromise = page.context().waitForEvent('page')
  await page.getByRole('button', { name: 'عرض' }).click()
  const preview = await previewPromise
  expect(preview.isClosed()).toBe(false)

  authorizationState = 'narrow'
  await expect(page.getByText(privateDocument.title)).toHaveCount(0, { timeout: 3_000 })
  await expect(page.getByRole('button', { name: 'تنزيل' })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toHaveCount(0)
  await expect(page).toHaveURL(/\/unauthorized$/)
  await expect.poll(() => preview.isClosed()).toBe(true)

  authorizationState = 'broad'
  const restoredAuthorization = page.waitForResponse(response => response.url().endsWith('/api/auth/status'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await restoredAuthorization
  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByText(privateDocument.title)).toBeVisible({ timeout: 2_000 })
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toBeVisible()
  expect(documentRequests).toBeGreaterThanOrEqual(2)

  delayDownload = true
  const pagesBeforeDelayedDownload = page.context().pages().length
  await page.getByRole('button', { name: 'عرض' }).click()
  await downloadStarted
  authorizationState = 'narrow'
  await expect(page.getByText(privateDocument.title)).toHaveCount(0, { timeout: 3_000 })
  releaseDownload()
  await page.waitForTimeout(250)
  expect(page.context().pages()).toHaveLength(pagesBeforeDelayedDownload)
})

test('normal 15-minute session detects live authorization reduction within three seconds', async ({ page }) => {
  const branchB = { id: 'branch-b', name: 'Branch B' }
  const branchA = { id: 'branch-a', name: 'Branch A' }
  const broad = () => scopedSession({
    branches: [branchB],
    roles: ['OWNER'],
    permissions: ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative', 'patient_accounts.view', 'payments.view'],
    expiresInMs: 15 * 60_000,
  })
  const narrow = () => scopedSession({
    branches: [branchA],
    roles: ['RECEPTION'],
    permissions: ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative'],
    expiresInMs: 15 * 60_000,
  })
  let meRequests = 0
  let authorizationRevoked = false
  const privateDocument = {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    patientId: basePatient.id,
    branchId: branchB.id,
    category: 'PATIENT_DOCUMENT',
    title: 'مستند خاص أزيلت صلاحيته',
    originalFilename: 'revoked-branch.pdf',
    detectedMimeType: 'application/pdf',
    uploadedAt: '2026-10-27T10:00:00.000Z',
    uploadedByName: 'Synthetic Owner',
    status: 'AVAILABLE',
    scanStatus: 'CLEAN',
  }

  await page.route('**/api/auth/refresh', route => fulfill(route, broad()))
  await page.route('**/api/auth/{me,status}', async route => {
    meRequests += 1
    if (authorizationRevoked && route.request().url().endsWith('/status')) {
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    return fulfill(route, authorizationRevoked ? narrow() : broad())
  })
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`, route => fulfill(route, { patient: { id: basePatient.id, fullName: basePatient.fullName, fileNumber: basePatient.fileNumber }, summary: { charges: '0.00', payments: '0.00', remaining: '0.00', credit: '0.00' }, outstandingCharges: [], payments: [], ledger: [] }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))
  await page.route(`**/api/documents/patients/${basePatient.id}/attachments`, route => fulfill(route, authorizationRevoked ? [] : [privateDocument]))

  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByText(privateDocument.title)).toBeVisible()
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toBeVisible()

  const meRequestsBeforeRevocation = meRequests
  authorizationRevoked = true
  await expect(page.getByText(privateDocument.title)).toHaveCount(0, { timeout: 3_000 })
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toHaveCount(0)
  expect(meRequests).toBeGreaterThan(meRequestsBeforeRevocation)
})

test('authorization reduction closes an already-open sensitive finance action', async ({ page }) => {
  const broad = () => scopedSession({
    branches: [{ id: 'branch-b', name: 'Branch B' }],
    roles: ['OWNER'],
    permissions: ['patients.view', 'patient_accounts.view', 'financial_adjustments.create'],
    expiresInMs: 15 * 60_000,
  })
  const narrow = () => scopedSession({
    branches: [{ id: 'branch-a', name: 'Branch A' }],
    roles: ['RECEPTION'],
    permissions: ['patients.view'],
    expiresInMs: 15 * 60_000,
  })
  let authorizationRevoked = false
  const charge = { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', visitId: 'visit-1', serviceName: 'علاج مالي خاص', doctorName: 'د. اصطناعي', toothNumbers: [16], originalAmount: '1200.00', effectiveAmount: '1200.00', paid: '0.00', remaining: '1200.00', finalizedAt: '2026-10-27T10:00:00.000Z' }
  await page.route('**/api/auth/refresh', route => fulfill(route, broad()))
  await page.route('**/api/auth/{me,status}', route => fulfill(route, authorizationRevoked ? narrow() : broad()))
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`, route => fulfill(route, {
    patient: { id: basePatient.id, fullName: basePatient.fullName, fileNumber: basePatient.fileNumber },
    summary: { charges: '1200.00', payments: '0.00', remaining: '1200.00', credit: '0.00' },
    outstandingCharges: [charge], credits: [], payments: [], ledger: [], ordinaryTreatmentAgreements: [],
  }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))

  await page.goto(`/patients/${basePatient.id}?tab=account`)
  await page.getByRole('button', { name: 'تعديل مالي' }).click()
  await expect(page.getByRole('heading', { name: `تعديل مالي — ${charge.serviceName}` })).toBeVisible()

  authorizationRevoked = true
  await expect(page.getByRole('heading', { name: `تعديل مالي — ${charge.serviceName}` })).toHaveCount(0, { timeout: 3_000 })
})

test('browser focus revalidates a normal session without waiting for the next interval', async ({ page }) => {
  const branchB = { id: 'branch-b', name: 'Branch B' }
  const branchA = { id: 'branch-a', name: 'Branch A' }
  const broad = () => scopedSession({
    branches: [branchB], roles: ['OWNER'],
    permissions: ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative', 'patient_accounts.view'],
    expiresInMs: 15 * 60_000,
  })
  const narrow = () => scopedSession({
    branches: [branchA], roles: ['RECEPTION'],
    permissions: ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative'],
    expiresInMs: 15 * 60_000,
  })
  let authorizationRevoked = false
  let meRequests = 0
  await page.route('**/api/auth/refresh', route => fulfill(route, broad()))
  await page.route('**/api/auth/{me,status}', async route => {
    meRequests += 1
    if (authorizationRevoked && route.request().url().endsWith('/status')) {
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    return fulfill(route, authorizationRevoked ? narrow() : broad())
  })
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/finance/patient-accounts/${basePatient.id}`, route => fulfill(route, { patient: { id: basePatient.id, fullName: basePatient.fullName, fileNumber: basePatient.fileNumber }, summary: { charges: '0.00', payments: '0.00', remaining: '0.00', credit: '0.00' }, outstandingCharges: [], payments: [], ledger: [] }))
  await page.route(`**/api/documents/patients/${basePatient.id}/attachments`, route => fulfill(route, []))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))

  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toBeVisible()
  const startupMeRequests = meRequests
  await expect.poll(() => meRequests, { timeout: 3_000 }).toBeGreaterThan(startupMeRequests)
  await page.waitForTimeout(150)

  authorizationRevoked = true
  const requestsBeforeFocus = meRequests
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))

  await expect(page.getByLabel('جاري التحقق من صلاحية الوصول')).toBeVisible({ timeout: 250 })
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'الحساب والدفع' })).toHaveCount(0, { timeout: 1_000 })
  expect(meRequests).toBeGreaterThan(requestsBeforeFocus)
})

test('disabled session fails closed during live authorization validation', async ({ page }) => {
  const active = () => scopedSession({
    branches: [{ id: 'branch-b', name: 'Branch B' }],
    roles: ['OWNER'],
    permissions: ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative'],
    expiresInMs: 15 * 60_000,
  })
  let disabled = false
  await page.route('**/api/auth/refresh', route => fulfill(route, active()))
  await page.route('**/api/auth/{me,status}', route => disabled
    ? fulfill(route, { error: { code: 'AUTH_UNAUTHENTICATED', message: 'Authentication is required' } }, 401)
    : fulfill(route, active()))
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/documents/patients/${basePatient.id}/attachments`, route => fulfill(route, []))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))

  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible()
  disabled = true

  await expect(page).toHaveURL(/\/login$/, { timeout: 3_000 })
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toHaveCount(0)
})

test('a brief authorization outage hides private content without destroying the session and recovers after verification', async ({ page }) => {
  const active = scopedSession({ branches: [{ id: 'branch-1', name: 'فيصل' }], roles: ['OWNER'], permissions: ['patients.view'], expiresInMs: 15 * 60_000 })
  let remainingFailures = 2
  await page.route('**/api/auth/refresh', route => fulfill(route, active))
  await page.route('**/api/auth/{me,status}', route => {
    if (route.request().url().endsWith('/status') && remainingFailures > 0) {
      remainingFailures -= 1
      return fulfill(route, { error: { code: 'TEMPORARY_AUTH_OUTAGE' } }, 503)
    }
    return fulfill(route, active)
  })
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))

  await page.goto(`/patients/${basePatient.id}`)
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'تعذر التحقق من صلاحية الجلسة' })).toBeVisible({ timeout: 3_000 })
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeHidden()
  await expect.poll(() => remainingFailures).toBe(0)
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible({ timeout: 3_000 })
  await expect(page).not.toHaveURL(/\/login$/)
})

test('a prolonged authorization outage blocks private content after eight seconds and recovers only after verification', async ({ page }) => {
  const active = scopedSession({ branches: [{ id: 'branch-1', name: 'فيصل' }], roles: ['OWNER'], permissions: ['patients.view'], expiresInMs: 15 * 60_000 })
  let unavailable = true
  await page.route('**/api/auth/refresh', route => fulfill(route, active))
  await page.route('**/api/auth/{me,status}', route => {
    if (route.request().url().endsWith('/status') && unavailable) return fulfill(route, { error: { code: 'TEMPORARY_AUTH_OUTAGE' } }, 503)
    return fulfill(route, active)
  })
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))

  await page.goto(`/patients/${basePatient.id}`)
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'تعذر التحقق من صلاحية الجلسة' })).toBeVisible({ timeout: 8_500 })
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toHaveCount(0)
  await expect(page).not.toHaveURL(/\/login$/)

  unavailable = false
  await page.getByRole('button', { name: 'إعادة المحاولة' }).click()
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible({ timeout: 3_000 })
})

test('an old authorization rejection cannot clear a newly refreshed session', async ({ page }) => {
  const oldSession = scopedSession({
    branches: [{ id: 'branch-b', name: 'Branch B' }],
    roles: ['OWNER'],
    permissions: ['patients.view'],
    expiresInMs: 64_000,
  })
  const newSession = scopedSession({
    branches: [{ id: 'branch-b', name: 'Branch B' }],
    roles: ['OWNER'],
    permissions: ['patients.view'],
    expiresInMs: 15 * 60_000,
  })
  let refreshRequests = 0
  let rejectOldValidation = false
  await page.route('**/api/auth/refresh', route => {
    refreshRequests += 1
    return fulfill(route, refreshRequests === 1 ? oldSession : newSession)
  })
  await page.route('**/api/auth/{me,status}', async route => {
    const token = route.request().headers().authorization
    if (rejectOldValidation && token === `Bearer ${oldSession.accessToken}`) {
      await new Promise(resolve => setTimeout(resolve, 4_500))
      return fulfill(route, { error: { code: 'AUTH_UNAUTHENTICATED', message: 'Authentication is required' } }, 401)
    }
    return fulfill(route, newSession)
  })
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))

  await page.goto(`/patients/${basePatient.id}`)
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible()
  rejectOldValidation = true
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))

  await expect.poll(() => refreshRequests, { timeout: 5_000 }).toBeGreaterThanOrEqual(2)
  await page.waitForTimeout(2_000)
  await expect(page).not.toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toBeVisible()
})

test('an in-flight response from a revoked branch cannot repopulate Patient 360', async ({ page }) => {
  const branchB = { id: 'branch-b', name: 'Branch B' }
  const branchA = { id: 'branch-a', name: 'Branch A' }
  const permissions = ['patients.view', 'patient_documents.list', 'patient_documents.download_administrative']
  const broad = () => scopedSession({ branches: [branchB], roles: ['OWNER'], permissions, expiresInMs: 15 * 60_000 })
  const narrow = () => scopedSession({ branches: [branchA], roles: ['OWNER'], permissions, expiresInMs: 15 * 60_000 })
  let authorizationRevoked = false
  let documentRequests = 0
  let staleResponseDelivered = false
  const staleTitle = 'استجابة قديمة من فرع B'
  await page.route('**/api/auth/refresh', route => fulfill(route, broad()))
  await page.route('**/api/auth/{me,status}', route => fulfill(route, authorizationRevoked ? narrow() : broad()))
  await page.route('**/api/operations/today-summary', route => fulfill(route, {
    date: '2026-11-20',
    appointments: { total: 0 },
    doctors: [],
    latestTransactions: [],
    finance: { charges: '0.00', payments: '0.00', prepayments: '0.00', moneyReceived: '0.00', paymentMethods: { CASH: '0.00', CARD: '0.00', INSTAPAY: '0.00', BANK_TRANSFER: '0.00', ELECTRONIC_WALLET: '0.00' }, expenses: '0.00', cashExpenses: '0.00', nonCashExpenses: '0.00', openingCash: null, cashMovementIn: '0.00', cashMovementOut: '0.00', expectedPhysicalCash: null, actualCountedCash: null, variance: null },
    alerts: { waitingTooLong: 0, readyForCheckout: 0, noShowRecovery: 0, overdueFollowUps: 0, lowStock: 0, pendingFinance: 0, doctorAvailabilityConflicts: 0, cashCloseIssues: 0 },
  }))
  await page.route('**/api/documents/capabilities', route => fulfill(route, { uploadEnabled: true, malwareScanningConfigured: true }))
  await page.route(`**/api/patients/${basePatient.id}`, route => authorizationRevoked
    ? fulfill(route, { error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found' } }, 404)
    : fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => authorizationRevoked
    ? fulfill(route, { error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found' } }, 404)
    : fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))
  await page.route(`**/api/documents/patients/${basePatient.id}/attachments`, async route => {
    documentRequests += 1
    const requestNumber = documentRequests
    if (requestNumber === 1) {
      authorizationRevoked = true
      await new Promise(resolve => setTimeout(resolve, 2_500))
      staleResponseDelivered = true
      return fulfill(route, [{ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', patientId: basePatient.id, branchId: branchB.id, category: 'PATIENT_DOCUMENT', title: staleTitle, originalFilename: 'stale.pdf', detectedMimeType: 'application/pdf', uploadedAt: '2026-10-25T10:00:00.000Z', uploadedByName: 'Synthetic Owner', status: 'AVAILABLE', scanStatus: 'CLEAN' }])
    }
    return fulfill(route, [])
  })
  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 4_500 })
  await expect(page.getByRole('heading', { name: 'المال أولًا' })).toBeVisible()
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toHaveCount(0)
  await expect.poll(() => staleResponseDelivered, { timeout: 4_000 }).toBe(true)
  await expect(page.getByText(staleTitle)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'تنزيل' })).toHaveCount(0)

  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByRole('heading', { name: 'لم نجد ملف المريض المطلوب' })).toBeVisible()
  await expect(page.getByRole('heading', { name: basePatient.fullName })).toHaveCount(0)
  await expect(page.getByText(staleTitle)).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByRole('heading', { name: 'المال أولًا' })).toBeVisible()
  await page.reload()
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByText(staleTitle)).toHaveCount(0)
  expect(documentRequests).toBeGreaterThanOrEqual(1)
})

test('logout and login as another user never reuses the previous user document cache', async ({ page }) => {
  const owner = session(['patients.view', 'patient_documents.list', 'patient_documents.download_administrative'])
  const callCenter = scopedSession({ userId: 'call-center-2', branches: [{ id: 'branch-a', name: 'Branch A' }], roles: ['CALL_CENTER'], permissions: ['patients.view', 'patients.search'], expiresInMs: 3_600_000 })
  let documentRequests = 0
  await page.route('**/api/auth/refresh', route => fulfill(route, owner))
  await page.route('**/api/auth/{me,status}', route => fulfill(route, owner))
  await page.route('**/api/auth/logout', route => route.fulfill({ status: 204 }))
  await page.route('**/api/auth/login', route => fulfill(route, callCenter))
  await page.route(`**/api/patients/${basePatient.id}`, route => fulfill(route, basePatient))
  await page.route(`**/api/patients/${basePatient.id}/journey`, route => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route('**/api/orthodontic-agreements/patients/*', route => fulfill(route, { activeCase: null, agreements: [] }))
  await page.route('**/api/patients?*', route => fulfill(route, { items: [basePatient], page: 1, limit: 15, total: 1, totalPages: 1 }))
  await page.route(`**/api/documents/patients/${basePatient.id}/attachments`, route => {
    documentRequests += 1
    return fulfill(route, [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', patientId: basePatient.id, branchId: 'branch-1', category: 'PATIENT_DOCUMENT', title: 'مستند المستخدم السابق', originalFilename: 'previous.pdf', detectedMimeType: 'application/pdf', uploadedAt: '2026-10-25T10:00:00.000Z', uploadedByName: 'Synthetic Owner', status: 'AVAILABLE', scanStatus: 'CLEAN' }])
  })
  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByText('مستند المستخدم السابق')).toBeVisible()
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click()
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).last().click()
  await expect(page).toHaveURL(/\/login/)
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('call-center-2')
  await page.getByLabel('كلمة المرور', { exact: true }).fill('SyntheticPassword1!')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login/)
  await page.goto(`/patients/${basePatient.id}?tab=documents`)
  await expect(page.getByText('مستند المستخدم السابق')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'تنزيل' })).toHaveCount(0)
  expect(documentRequests).toBeGreaterThanOrEqual(1)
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
  const doctorPatient = {
    id: basePatient.id,
    clinicId: basePatient.clinicId,
    fileNumber: basePatient.fileNumber,
    fileNumberIssuedAt: basePatient.fileNumberIssuedAt,
    fullName: basePatient.fullName,
    dateOfBirth: basePatient.dateOfBirth,
    gender: basePatient.gender,
    status: basePatient.status,
    createdAt: basePatient.createdAt,
    updatedAt: basePatient.updatedAt,
  }
  await page.route(`**/api/patients/${basePatient.id}`, (route) => fulfill(route, doctorPatient))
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
  await expect(page.getByText(basePatient.phone, { exact: true })).toHaveCount(0)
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
  const requestLogout = () => page.getByRole('button', { name: 'تسجيل الخروج' })
    .evaluate((button: HTMLButtonElement) => button.click())
  await requestLogout()
  await expect(page.getByRole('heading', { name: 'لديك تغييرات غير محفوظة' })).toBeVisible()
  await page.getByRole('button', { name: 'متابعة العمل' }).click()
  expect(logoutCalls).toBe(0)
  await expect(page.getByLabel('الاسم الكامل *')).toHaveValue('اسم محفوظ محليًا فقط')
  await expect(page.getByRole('heading', { name: 'لديك تغييرات غير محفوظة' })).toHaveCount(0)
  await requestLogout()
  await page.getByRole('button', { name: 'تسجيل الخروج بدون حفظ' }).click()
  await expect(page).toHaveURL(/login/)
  expect(logoutCalls).toBe(1)
})
