import { expect, test, type Page, type Route } from '@playwright/test'
test.beforeEach(async ({page}) => { await page.route('**/api/treatment-slot-exceptions', route => route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:[]})})) })

const patient = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', clinicId: 'clinic-1', fileNumber: 'CD-000128',
  fullName: 'أحمد محمد علي', phone: '01012345678', normalizedPhone: '201012345678', secondaryPhone: null,
  email: null, dateOfBirth: null, gender: null, address: null, emergencyContactName: null,
  emergencyContactPhone: null, status: 'ACTIVE', createdBy: 'reception-1', updatedBy: null,
  createdAt: '2026-10-11T08:20:00.000Z', updatedAt: '2026-10-11T08:20:00.000Z',
}

const receptionSession = {
  user: { id: 'reception-1', username: 'reception', email: 'reception@classdent.local', name: 'سارة محمد', initials: 'س', status: 'ACTIVE' },
  clinic: { id: 'clinic-1', name: 'Class Dent' }, branches: [{ id: 'branch-1', name: 'فيصل' }], roles: ['RECEPTION'],
  permissions: ['appointments.view', 'appointments.create', 'appointments.check_in', 'appointments.mark_waiting', 'patients.search', 'patients.view', 'patients.create', 'patients.update', 'payments.view', 'payments.create', 'patient_accounts.view', 'checkout.complete', 'expenses.create', 'cash_day.view'],
  accessToken: 'reception-token',
}

async function authenticate(page: Page, permissions = receptionSession.permissions) {
  const response = { success: true, data: { ...receptionSession, permissions } }
  await page.route('**/api/auth/refresh', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(response) }))
  await page.route('**/api/auth/{me,status}', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(response) }))
  await page.route('**/api/appointments?*', (route) => fulfill(route, {
    date: '2026-10-12', items: [], counts: {}, doctors: [{ id: 'doctor-1', name: 'د. أحمد فتحي', specialty: 'أسنان', waiting: 0, withDoctor: 0, ready: 0, completed: 0, total: 1 }],
  }))
  await page.route('**/api/finance/daily-summary?*', (route) => fulfill(route, {
    businessDate: '2026-10-12', charges: '0.00', payments: '0.00', paymentMethods: { CASH: '0.00', CARD: '0.00', INSTAPAY: '0.00', BANK_TRANSFER: '0.00' }, expenses: '0.00', cashExpenses: '0.00', cashPrepayments:'0.00',cashRefunds:'0.00',cashPaymentReversals:'0.00', cashMovementIn: '0.00', cashMovementOut: '0.00', openingCash: '0.00', expectedPhysicalCash: '0.00', cashDay: null,
  }))
  await page.route('**/api/finance/payments?*', (route) => fulfill(route, []))
  await page.route('**/api/finance/collections', (route) => fulfill(route, { businessDate: '2026-10-12', dueToday: [], overdue: [], upcoming: [], pendingApproval: [], exceptions: [] }))
  await page.route('**/api/operations/reception-handoffs?*', (route) => fulfill(route, []))
  await page.route('**/api/patients/*/journey', (route) => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], charges: [], payments: [], contactAttempts: [] }))
  await page.route('**/api/patients/*/history?*', (route) => fulfill(route, { items: [], page: 1, limit: 20, total: 0, totalPages: 0 }))
  await page.route('**/api/finance/patient-accounts/*', (route) => fulfill(route, {
    patient: { id: patient.id, fullName: patient.fullName, fileNumber: patient.fileNumber },
    summary: { charges: '0.00', payments: '0.00', remaining: '0.00', credit: '0.00' },
    outstandingCharges: [], payments: [], ledger: [],
  }))
}

function fulfill(route: Route, data: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
}

test('Reception Today has one real patient search and reuses Patient Create Dialog', async ({ page }) => {
  await authenticate(page)
  let searchRequests = 0
  await page.route('**/api/patients?*', async (route) => {
    searchRequests += 1
    const query = new URL(route.request().url()).searchParams.get('q')
    const items = query === 'غير موجود' ? [] : [patient]
    await new Promise((resolve) => setTimeout(resolve, 150))
    return fulfill(route, { items, page: 1, limit: 5, total: items.length, totalPages: items.length ? 1 : 0 })
  })
  await page.route(`**/api/patients/${patient.id}`, (route) => fulfill(route, patient))
  await page.route('**/api/patients', (route) => fulfill(route, { patient, duplicateCandidates: [] }, 201))
  await page.goto('/reception/today')
  await expect(page.getByPlaceholder('ابحث عن مريض بالاسم، رقم الهاتف أو رقم الملف')).toHaveCount(1)
  await expect(page.locator('section').filter({ has: page.getByRole('heading', { name: 'ابحث عن مريض' }) }).locator('.border-dashed')).toHaveCount(0)
  await expect(page.getByText('اكتب حرفين على الأقل')).toHaveCount(0)
  await expect(page.getByText('لم يتم العثور على مريض مطابق')).toHaveCount(0)
  await expect(page.getByText('حركة اليوم')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'حجز جديد' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /مريض بدون حجز/ })).toHaveCount(0)

  const search = page.getByPlaceholder('ابحث عن مريض بالاسم، رقم الهاتف أو رقم الملف')
  await search.fill('أ')
  await expect(page.getByText('اكتب حرفين على الأقل')).toBeVisible()
  await page.waitForTimeout(400)
  expect(searchRequests).toBe(0)
  await search.fill('أحمد')
  await expect(page.getByText('جاري البحث...')).toBeVisible()
  await expect(page.getByText(patient.fullName)).toBeVisible()
  await expect(page.getByText(`${patient.fileNumber} · ${patient.phone}`)).toBeVisible()
  await page.getByRole('link', { name: new RegExp(patient.fullName) }).click()
  await expect(page).toHaveURL(new RegExp(`/patients/${patient.id}`))

  await page.goto('/reception/today')
  const returnedSearch = page.getByPlaceholder('ابحث عن مريض بالاسم، رقم الهاتف أو رقم الملف')
  await returnedSearch.fill('غير موجود')
  await expect(page.getByText('لم يتم العثور على مريض مطابق')).toBeVisible()
  await page.getByRole('button', { name: 'تسجيل شخص جديد' }).click()
  await expect(page.getByRole('heading', { name: 'تسجيل شخص جديد' })).toBeVisible()
  await expect(page.getByLabel('الاسم الكامل *')).toBeVisible()
  await page.getByLabel('الاسم الكامل *').fill(patient.fullName)
  await page.getByLabel('رقم الهاتف *').fill(patient.phone)
  await page.getByRole('button', { name: 'تسجيل الشخص', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/patients/${patient.id}`), { timeout: 5_000 })
})

test('quick search hides Add Patient without patients.create permission', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await authenticate(page, ['appointments.view', 'appointments.check_in', 'patients.search', 'patients.view'])
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [], page: 1, limit: 5, total: 0, totalPages: 0 }))
  await page.goto('/reception/today')
  await page.getByPlaceholder('ابحث عن مريض بالاسم، رقم الهاتف أو رقم الملف').fill('غير موجود')
  await expect(page.getByText('لم يتم العثور على مريض مطابق')).toBeVisible()
  await expect(page.getByRole('button', { name: 'تسجيل شخص جديد' })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('release-critical dialogs stay above app chrome, inside every target viewport, and preserve keyboard focus', async ({ page }, testInfo) => {
  await authenticate(page)
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [], page: 1, limit: 5, total: 0, totalPages: 0 }))
  await page.goto('/reception/today')

  const trigger = page.getByPlaceholder('ابحث عن مريض بالاسم، رقم الهاتف أو رقم الملف')
  await trigger.fill('غير موجود')
  await expect(page.getByText('لم يتم العثور على مريض مطابق')).toBeVisible()

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 768, height: 900 },
    { width: 1366, height: 768 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport)
    await page.getByRole('button', { name: 'تسجيل شخص جديد' }).click()
    const dialog = page.getByRole('dialog', { name: 'تسجيل شخص جديد' })
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('[data-dialog-body]')).toHaveCount(1)
    await expect(dialog.locator('[data-dialog-footer]')).toBeVisible()
    expect(await dialog.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight
    })).toBe(true)
    expect(await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
      const sidebar = document.querySelector<HTMLElement>('aside')
      return dialog && sidebar ? Number(getComputedStyle(dialog.parentElement!).zIndex) > Number(getComputedStyle(sidebar).zIndex) : false
    })).toBe(true)
    await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
    await page.keyboard.press('Shift+Tab')
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Tab')
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`patient-dialog-${viewport.width}x${viewport.height}.png`), fullPage: true })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'تسجيل شخص جديد' })).toBeFocused()
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/reception/appointments')
  const bookingTrigger = page.getByRole('button', { name: 'حجز موعد' })
  await bookingTrigger.click()
  const bookingDialog = page.getByRole('dialog', { name: 'حجز موعد جديد' })
  await expect(bookingDialog.locator('[data-dialog-body]')).toHaveCount(1)
  await expect(bookingDialog.locator('[data-dialog-footer]')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('appointment-dialog-390x844.png'), fullPage: true })
  await bookingDialog.getByPlaceholder('رقم الهاتف، الاسم أو رقم الملف').fill('غير موجود')
  await bookingDialog.getByRole('button', { name: 'تسجيل شخص جديد' }).click()
  const nestedPatientDialog = page.getByRole('dialog', { name: 'تسجيل شخص جديد' })
  await expect(nestedPatientDialog).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(2)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
  await page.keyboard.press('Escape')
  await expect(nestedPatientDialog).toHaveCount(0)
  await expect(bookingDialog).toBeVisible()
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
  await page.keyboard.press('Escape')
  await expect(bookingDialog).toHaveCount(0)
  await expect(bookingTrigger).toBeFocused()
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
})

test('Reception Today removes doctor status and keeps finance navigation', async ({ page }) => {
  await authenticate(page)
  await page.goto('/reception/today')
  await expect(page.getByText('حالة الأطباء')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /د. أحمد فتحي/ })).toHaveCount(0)
  await page.getByRole('link', { name: 'الحسابات' }).click()
  await expect(page).toHaveURL(/reception\/accounts/)
  await expect(page.getByRole('heading', { name: 'الحسابات اليومية', level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'التحصيلات' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'المصروفات', exact: true })).toBeVisible()
})

test('Reception can inspect a non-patient transaction found by its reference', async ({ page }) => {
  await authenticate(page)
  await page.route('**/api/finance/transactions/search?*', (route) => fulfill(route, {
    items: [{
      id: 'expense-1', type: 'EXPENSE', reference: 'EXP-000123', externalReference: 'BANK-7788',
      amount: '725.00', method: 'BANK_TRANSFER', status: 'POSTED', occurredAt: '2026-10-12T09:30:00.000Z',
      patientId: null, patientName: null, fileNumber: null, payee: 'شركة المستلزمات', reason: 'مستلزمات طبية',
    }],
    page: 1, limit: 20, total: 1, totalPages: 1,
  }))

  await page.goto('/reception/accounts')
  await expect(page.getByRole('heading', { name: 'الحسابات اليومية', level: 1 })).toBeVisible()
  const referenceSearch = page.getByPlaceholder('مثال PAY-… أو CRD-… أو EXP-… أو مرجع خارجي')
  await expect(referenceSearch).toBeEditable()
  await referenceSearch.fill('EXP-000123')
  await expect(page.getByText('EXP-000123', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'عرض التفاصيل' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'تفاصيل العملية' })).toBeVisible()
  await expect(dialog.getByText('شركة المستلزمات')).toBeVisible()
  await expect(dialog.getByText('مستلزمات طبية')).toBeVisible()
  await expect(dialog.getByText('BANK-7788')).toBeVisible()
})

test('payment row action menu escapes the clipped card and stays keyboard reachable at the viewport edge', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await authenticate(page, [...receptionSession.permissions, 'payments.reverse'])
  const payments = Array.from({ length: 8 }, (_, index) => ({
    id: `payment-${index + 1}`,
    patient_id: patient.id,
    patient_name: `مريض تجريبي ${index + 1}`,
    file_number: `CD-${String(index + 1).padStart(6, '0')}`,
    amount: '150.00',
    method: 'CASH',
    status: 'POSTED',
    reference_number: `PAY-${String(index + 1).padStart(6, '0')}`,
    external_reference: null,
    actor_name: 'موظف استقبال تجريبي',
    occurred_at: `2026-10-12T${String(8 + index).padStart(2, '0')}:00:00.000Z`,
    allocations: [],
    refunds: [],
    reversal: null,
  }))
  await page.route('**/api/finance/payments?*', (route) => fulfill(route, payments))

  await page.goto('/reception/accounts')
  const card = page.locator('#finance-operations')
  await card.scrollIntoViewIfNeeded()
  const triggers = card.getByRole('button', { name: 'إجراءات مالية حساسة' })
  await expect(triggers).toHaveCount(payments.length)
  const trigger = triggers.last()
  await trigger.scrollIntoViewIfNeeded()
  await trigger.focus()
  await page.keyboard.press('Enter')

  const action = page.getByRole('menuitem', { name: 'تصحيح تسجيل التحصيل (عكس)' })
  await expect(action).toBeVisible()
  await expect(action).toBeFocused()
  const reachability = await action.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return {
      bounds: { top: box.top, left: box.left, right: box.right, bottom: box.bottom },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      withinViewport: box.top >= 8 && box.left >= 8 && box.right <= window.innerWidth - 8 && box.bottom <= window.innerHeight - 8,
      receivesPointer: hit === element || element.contains(hit),
      hit: hit?.getAttribute('aria-label') ?? hit?.textContent?.trim().slice(0, 80) ?? hit?.tagName ?? null,
    }
  })
  expect(reachability.withinViewport, JSON.stringify(reachability)).toBe(true)
  expect(reachability.receivesPointer, JSON.stringify(reachability)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('payment-last-row-menu-1280x600.png') })

  await page.keyboard.press('Escape')
  await expect(action).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('shared row action menu stays reachable across the release viewport matrix and safely closes on layout changes', async ({ page }) => {
  await authenticate(page, [...receptionSession.permissions, 'payments.reverse'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const makePayments = (count: number) => Array.from({ length: count }, (_, index) => ({
    id: `stress-payment-${index + 1}`,
    patient_id: patient.id,
    patient_name: `مريض تجريبي باسم عربي طويل لاختبار حدود القائمة ${index + 1}`,
    file_number: `CD-${String(index + 1).padStart(6, '0')}`,
    amount: '150.00',
    method: 'CASH',
    status: 'POSTED',
    reference_number: `PAY-${String(index + 1).padStart(6, '0')}`,
    external_reference: null,
    actor_name: 'موظف استقبال تجريبي',
    occurred_at: `2026-10-12T${String(8 + (index % 12)).padStart(2, '0')}:00:00.000Z`,
    allocations: [],
    refunds: [],
    reversal: null,
  }))
  let payments = makePayments(1)
  await page.route('**/api/finance/payments?*', (route) => fulfill(route, payments))

  await page.goto('/reception/accounts')
  await expect(page.getByRole('button', { name: 'إجراءات مالية حساسة' })).toHaveCount(1)
  await page.getByRole('button', { name: 'إجراءات مالية حساسة' }).click()
  await expect(page.getByRole('menuitem', { name: 'تصحيح تسجيل التحصيل (عكس)' })).toBeVisible()
  await page.keyboard.press('Escape')

  payments = []
  await page.reload()
  await expect(page.getByText('لا توجد عمليات مطابقة في اليوم المختار.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'إجراءات مالية حساسة' })).toHaveCount(0)

  payments = makePayments(12)
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1366, height: 768 },
    { width: 1280, height: 600 },
    { width: 390, height: 844 },
    { width: 360, height: 640 },
  ]) {
    await page.setViewportSize(viewport)
    await page.reload()
    const triggers = page.getByRole('button', { name: 'إجراءات مالية حساسة' })
    await expect(triggers).toHaveCount(payments.length)
    for (const index of [0, Math.floor(payments.length / 2), payments.length - 1]) {
      const trigger = triggers.nth(index)
      await trigger.scrollIntoViewIfNeeded()
      if (index === 0) await trigger.click()
      else {
        await trigger.focus()
        await page.keyboard.press('Enter')
      }
      const action = page.getByRole('menuitem', { name: 'تصحيح تسجيل التحصيل (عكس)' })
      await expect(action).toBeVisible()
      await page.keyboard.press('ArrowDown')
      await expect.poll(() => action.evaluate((element) => document.activeElement === element), {
        message: `menu item focus for ${viewport.width}x${viewport.height}, row ${index}`,
      }).toBe(true)
      const reachability = await action.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return {
          bounds: { top: box.top, left: box.left, right: box.right, bottom: box.bottom },
          viewport: { width: window.innerWidth, height: window.innerHeight },
          withinViewport: box.top >= 8 && box.left >= 8 && box.right <= window.innerWidth - 8 && box.bottom <= window.innerHeight - 8,
          receivesPointer: hit === element || element.contains(hit),
          menuZIndex: getComputedStyle(element.parentElement!).zIndex,
          hitZIndex: hit instanceof HTMLElement ? getComputedStyle(hit).zIndex : null,
          hit: hit?.getAttribute('aria-label') ?? hit?.textContent?.trim().slice(0, 80) ?? hit?.tagName ?? null,
        }
      })
      expect(reachability.withinViewport, JSON.stringify({ viewport, index, ...reachability })).toBe(true)
      expect(reachability.receivesPointer, JSON.stringify({ viewport, index, ...reachability })).toBe(true)
      if (index === payments.length - 1) {
        await page.evaluate(() => window.scrollBy(0, -40))
        await expect(action).toHaveCount(0)
      } else {
        await page.keyboard.press('Escape')
        await expect(action).toHaveCount(0)
        await expect(trigger).toBeFocused()
      }
    }

    const resizeTrigger = triggers.nth(Math.floor(payments.length / 2))
    await resizeTrigger.scrollIntoViewIfNeeded()
    await resizeTrigger.click()
    await expect(page.locator('[data-row-action-menu]')).toBeVisible()
    await page.setViewportSize({ width: viewport.width - 1, height: viewport.height })
    await expect(page.locator('[data-row-action-menu]')).toHaveCount(0)
  }
})

test('Reception books an authorized future appointment without a finance-date restriction', async ({ page }) => {
  await authenticate(page)
  const futureDate = new Date(); futureDate.setDate(futureDate.getDate() + 2)
  const date = futureDate.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
  const doctor = { id: 'doctor-1', employee: { fullName: 'د. أحمد فتحي', workBranches: [{ id: 'branch-1', name: 'فيصل' }] } }
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [patient], page: 1, limit: 6, total: 1, totalPages: 1 }))
  await page.route('**/api/doctors?*', (route) => fulfill(route, [doctor]))
  await page.route('**/api/services?*', (route) => fulfill(route, []))
  await page.route(`**/api/patients/${patient.id}/journey`, (route) => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route('**/api/appointments/availability?*', (route) => fulfill(route, { date, timezone: 'Africa/Cairo', intervals: [{ start: `${date}T09:00:00.000Z`, end: `${date}T19:00:00.000Z` }] }))
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/appointments', async (route) => { posted = route.request().postDataJSON(); await fulfill(route, { id: 'future-appointment', ...posted }, 201) })

  await page.goto('/reception/appointments')
  await page.getByRole('button', { name: 'حجز موعد' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByPlaceholder('رقم الهاتف، الاسم أو رقم الملف').fill(patient.phone)
  await dialog.getByRole('button', { name: new RegExp(patient.fullName) }).click()
  await dialog.getByLabel('الطبيب').selectOption('doctor-1')
  await dialog.getByLabel('التاريخ').fill(date)
  await expect(dialog.getByRole('button', { name: '23:30 — 00:00' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'تأكيد الحجز' })).toBeDisabled()
  expect(posted).toBeNull()
  await dialog.getByRole('button', { name: '12:00 — 12:30', exact: true }).click()
  await dialog.getByRole('checkbox', { name: /وافق/ }).check()
  await dialog.getByRole('button', { name: 'تأكيد الحجز' }).click()
  await expect.poll(() => posted).toMatchObject({ patientId: patient.id, doctorId: 'doctor-1', startsLocal: `${date}T12:00`, source: 'RECEPTION' })
})

test('Reception Today separates inside-clinic work from the five upcoming appointments', async ({ page }) => {
  await authenticate(page)
  const items = Array.from({ length: 6 }, (_, index) => ({
    id: `appointment-${index}`, branchId: 'branch-1', branchName: 'فيصل', patientId: patient.id,
    patientName: `مريض ${index + 1}`, fileNumber: `CD-000${index + 1}`, phone: `0100000000${index}`,
    doctorId: 'doctor-1', doctorName: 'د. أحمد فتحي', doctorSpecialty: 'أسنان',
    plannedStartAt: `2026-10-12T${String(12 + index).padStart(2, '0')}:00:00.000Z`, plannedEndAt: `2026-10-12T${String(12 + index).padStart(2, '0')}:30:00.000Z`,
    durationMinutes: 30, source: 'RECEPTION', purpose: 'CONSULTATION', journeyState: 'NOT_STARTED', outcome: null, version: 1,
    cancellationReason: null, noShowAt: null, noShowFollowUpStatus: null, lastContactResult: null, noShowReason: null, rebookResult: null,
    communicationStatus: 'NOT_CONTACTED', communicationNote: null,
  }))
  await page.route('**/api/appointments?*', (route) => fulfill(route, { date: '2026-10-12', items, counts: { NOT_STARTED: 6 }, doctors: [] }))
  await page.goto('/reception/today')
  await expect(page.getByRole('heading', { name: 'داخل العيادة الآن' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'المواعيد القادمة' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'عرض كل الحجوزات (6)' })).toBeVisible()
  await expect(page.locator('article')).toHaveCount(5)
  await expect(page.getByText('مريض 6')).toHaveCount(0)
})

test('Reception appointment search keeps shared identities separate and supports file and appointment references', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await authenticate(page)
  const shared = [
    { id: '11111111-1111-4111-8111-111111111111', patientId: 'patient-shared-1', fileNumber: 'CD-000101' },
    { id: '22222222-2222-4222-8222-222222222222', patientId: 'patient-shared-2', fileNumber: 'CD-000202' },
  ].map((identity, index) => ({
    ...identity, branchId: 'branch-1', branchName: 'فيصل', patientName: 'سارة محمد', phone: '0101 234 5678',
    doctorId: 'doctor-1', doctorName: 'د. أحمد فتحي', doctorSpecialty: 'أسنان',
    plannedStartAt: `2026-10-12T1${index + 2}:00:00.000Z`, plannedEndAt: `2026-10-12T1${index + 2}:30:00.000Z`,
    durationMinutes: 30, source: 'RECEPTION', purpose: 'DENTAL_EXAM', journeyState: 'NOT_STARTED', outcome: null, version: 1,
    cancellationReason: null, noShowAt: null, noShowFollowUpStatus: null, lastContactResult: null, noShowReason: null, rebookResult: null,
    communicationStatus: 'NOT_CONTACTED', communicationNote: null,
  }))
  await page.route('**/api/appointments?*', (route) => fulfill(route, { date: '2026-10-12', items: shared, counts: { NOT_STARTED: 2 }, doctors: [] }))
  await page.goto('/reception/today')

  const search = page.getByPlaceholder('بحث في مواعيد اليوم: الاسم، الهاتف، رقم الملف أو مرجع الموعد')
  await search.fill('01012345678')
  await expect(page.getByText('APT-11111111', { exact: false })).toHaveCount(2)
  await expect(page.getByText('APT-22222222', { exact: false })).toHaveCount(2)

  await search.fill('CD-000202')
  await expect(page.getByText('APT-11111111', { exact: false })).toHaveCount(0)
  await expect(page.getByText('APT-22222222', { exact: false })).toHaveCount(2)

  await search.fill('APT-11111111')
  await expect(page.getByText('APT-11111111', { exact: false })).toHaveCount(2)
  await expect(page.getByText('APT-22222222', { exact: false })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Reception issues the official file only through first Check-in', async ({ page }) => {
  await authenticate(page)
  let appointment = {
    id: 'unissued-appointment', branchId: 'branch-1', branchName: 'فيصل', patientId: patient.id,
    patientName: patient.fullName, fileNumber: null, phone: patient.phone,
    doctorId: 'doctor-1', doctorName: 'د. أحمد فتحي', doctorSpecialty: 'أسنان',
    plannedStartAt: '2026-10-12T12:00:00.000Z', plannedEndAt: '2026-10-12T12:30:00.000Z',
    durationMinutes: 30, source: 'CALL_CENTER', purpose: 'FIRST_VISIT', journeyState: 'NOT_STARTED', outcome: null, version: 1,
    cancellationReason: null, noShowAt: null, noShowByName: null, noShowFollowUpStatus: null, lastContactResult: null, lastContactAt: null, noShowReason: null, rebookResult: null,
    communicationStatus: 'CONFIRMED_BY_PATIENT', communicationNote: null,
  }
  let checkInCount = 0
  await page.route('**/api/appointments?*', (route) => fulfill(route, { date: '2026-10-12', items: [appointment], counts: { NOT_STARTED: 1 }, doctors: [] }))
  await page.route(`**/api/appointments/${appointment.id}/check-in`, async (route) => {
    checkInCount += 1
    appointment = { ...appointment, fileNumber: 'CD-000999', journeyState: 'ARRIVED', version: 2 }
    await fulfill(route, appointment)
  })
  await page.goto('/reception/today')
  await expect(page.getByText('لم يُفتح ملف بالعيادة بعد', { exact: false })).toHaveCount(2)
  await page.getByRole('button', { name: 'فتح الملف وتسجيل الوصول' }).click()
  await expect.poll(() => checkInCount).toBe(1)
  await expect(page.getByText('CD-000999', { exact: false })).toHaveCount(2)
})

test('READY_FOR_CHECKOUT opens a privacy-safe Reception Handoff drawer', async ({ page }) => {
  await authenticate(page)
  let patientAccountRequests = 0
  const appointment = {
    id: 'ready-appointment', branchId: 'branch-1', branchName: 'فيصل', patientId: patient.id,
    patientName: patient.fullName, fileNumber: patient.fileNumber, phone: patient.phone,
    doctorId: 'doctor-1', doctorName: 'د. أحمد فتحي', doctorSpecialty: 'أسنان',
    plannedStartAt: '2026-10-12T12:00:00.000Z', plannedEndAt: '2026-10-12T12:30:00.000Z',
    durationMinutes: 30, source: 'RECEPTION', purpose: 'CONSULTATION', journeyState: 'READY_FOR_CHECKOUT', outcome: null, version: 3,
    cancellationReason: null, visitStartedAt: '2026-10-12T12:00:00.000Z', visitEndedAt: '2026-10-12T12:25:00.000Z',
    noShowAt: null, noShowByName: null, noShowFollowUpStatus: null, lastContactResult: null, lastContactAt: null, noShowReason: null, rebookResult: null,
    communicationStatus: 'CONFIRMED_BY_PATIENT', communicationNote: null,
  }
  const handoff = { id: 'handoff-1', branch_id: 'branch-1', visit_id: 'visit-1', appointment_id: appointment.id, patient_id: patient.id, doctor_id: 'doctor-1', patient_name: patient.fullName, file_number: patient.fileNumber, doctor_name: appointment.doctorName, diagnosis_summary: 'ملخص إداري', visit_summary: 'زيارة مكتملة', amount_due: '999.00', payment_notes: 'تحصيل عند الخروج', follow_up_needed: true, follow_up_date: '2026-10-20', preferred_doctor_id: 'doctor-1', call_center_follow_up_needed: true, status: 'PENDING', created_at: '2026-10-12T12:25:00.000Z' }
  await page.route('**/api/appointments?*', (route) => fulfill(route, { date: '2026-10-12', items: [appointment], counts: { READY_FOR_CHECKOUT: 1 }, doctors: [] }))
  await page.route('**/api/operations/reception-handoffs?*', (route) => fulfill(route, [handoff]))
  await page.route(`**/api/appointments/${appointment.id}/visit`, (route) => fulfill(route, { id: 'visit-1', appointmentId: appointment.id, patientId: patient.id, doctorId: 'doctor-1', doctorName: appointment.doctorName, purpose: 'CONSULTATION', branchId: 'branch-1', healthHistoryChanged: false, status: 'COMPLETED', version: 2, reason: 'Private complaint', diagnosis: 'Private diagnosis', doctorNotes: 'Private doctor note', administrativeHandoffNote: 'رسالة آمنة للاستقبال', paymentNotes: 'تحصيل عند الخروج', needsFollowUp: true, followUpReason: 'مراجعة', recommendedDate: '2026-10-20', suggestedDurationMinutes: 30, preferredDoctorId: 'doctor-1', startedAt: appointment.visitStartedAt, endedAt: appointment.visitEndedAt, serviceLines: [{ id: 'line-1', serviceId: 'service-1', serviceName: 'حشو', actualCharge: '500.00', toothNumbers: [16] }], treatmentPlan: null }))
  await page.route(`**/api/patients/${patient.id}/journey`, (route) => fulfill(route, { appointments: [appointment], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'RETURNING', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/finance/patient-accounts/${patient.id}`, (route) => {
    patientAccountRequests += 1
    if (patientAccountRequests === 1) return fulfill(route, { code: 'TEMPORARY_FAILURE' }, 503)
    return fulfill(route, {
      patient: { id: patient.id, fullName: patient.fullName, fileNumber: patient.fileNumber },
      summary: { charges: '321.00', payments: '0.00', remaining: '321.00', credit: '0.00' },
      ordinaryTreatmentAgreements: [], outstandingCharges: [], payments: [], credits: [], ledger: [],
    })
  })
  await page.goto('/reception/today')
  await page.getByRole('button', { name: 'فتح التسليم والحساب' }).click()
  const drawer = page.getByRole('dialog')
  await expect(drawer.getByRole('heading', { name: patient.fullName })).toBeVisible()
  await expect(drawer.getByText('حشو')).toBeVisible()
  await expect(drawer.getByText('رسالة آمنة للاستقبال')).toBeVisible()
  await expect(drawer.getByText('Private diagnosis')).toHaveCount(0)
  await expect(drawer.getByText('Private doctor note')).toHaveCount(0)
  await expect(drawer.getByText('Private complaint')).toHaveCount(0)
  await expect(drawer.getByText('تعذر تحميل حساب المريض.')).toBeVisible()
  await expect(drawer.getByText('999.00 ج.م', { exact: true })).toHaveCount(0)
  await drawer.getByRole('button', { name: 'إعادة المحاولة' }).click()
  await expect(drawer.getByText('321.00 ج.م', { exact: true })).toHaveCount(2)
  await expect(drawer.getByText('0.00 ج.م', { exact: true })).toBeVisible()
  expect(patientAccountRequests).toBe(2)
  await expect(drawer.getByText('500.00 ج.م', { exact: true })).toHaveCount(1)
  await expect(drawer.getByRole('button', { name: 'تحصيل / استكمال الحساب' })).toBeVisible()
})
