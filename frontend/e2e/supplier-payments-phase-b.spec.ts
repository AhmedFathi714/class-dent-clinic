import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const fixture = JSON.parse(process.env.SUPPLIER_PHASE_B_FIXTURE ?? '{}') as { branchId: string; supplierName: string }
const ownerPassword = process.env.DEV_OWNER_PASSWORD!
test.skip(!process.env.SUPPLIER_PHASE_B, 'Runs only through the guarded isolated supplier gate')

async function loginUi(page: Page) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('owner')
  await page.locator('input[type="password"]').fill(ownerPassword)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

async function apiLogin(request: APIRequestContext) {
  const response = await request.post('/api/auth/login', { data: { identifier: 'owner', password: ownerPassword } })
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()).data.accessToken as string
}

test('Owner posts, recovers, reconciles, refunds, and closes supplier cash safely', async ({ page, request }) => {
  test.setTimeout(60_000)
  await loginUi(page)
  await page.goto('/suppliers')
  await expect(page.getByRole('heading', { name: 'الموردون والمدفوعات' })).toBeVisible()

  await page.getByRole('button', { name: 'مورد جديد' }).click()
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('اسم المورد').fill(fixture.supplierName)
  await dialog.getByRole('button', { name: 'حفظ' }).click()
  await page.getByRole('button', { name: new RegExp(fixture.supplierName) }).click()

  await page.getByRole('button', { name: 'فاتورة' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('رقم الفاتورة').fill('UAT-SUP-001')
  await dialog.getByLabel('تاريخ الفاتورة').fill('2026-10-29')
  await dialog.getByLabel('إجمالي الفاتورة').fill('300.00')
  await dialog.getByRole('button', { name: 'حفظ' }).click()
  await expect(page.getByText('UAT-SUP-001')).toBeVisible()

  await page.getByRole('button', { name: 'دفعة', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('دفعت كام؟').fill('400.00')
  await dialog.getByLabel('تاريخ الدفع').fill('2026-10-29')
  await dialog.getByLabel('طريقة الدفع').selectOption('CASH')
  await dialog.getByLabel('رقم إيصال المورد أو سند الصرف').fill('CASH-VOUCHER-UAT-001')
  await dialog.getByLabel('مبلغ الربط للفاتورة UAT-SUP-001').fill('300.00')
  await page.route('**/api/financial-recovery-envelopes/*/execute', async (route) => {
    const committed = await route.fetch()
    expect(committed.ok(), await committed.text()).toBeTruthy()
    await route.abort('failed')
  }, { times: 1 })
  await dialog.getByRole('button', { name: 'تسجيل الدفعة' }).click()
  await expect(dialog.getByText('نتيجة العملية غير مؤكدة')).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: new RegExp(fixture.supplierName) }).click()
  await page.getByRole('button', { name: 'دفعة', exact: true }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog.getByText('عملية غير مؤكدة')).toBeVisible()
  await dialog.getByRole('button', { name: 'التحقق من العملية' }).click()
  await expect(dialog).toHaveCount(0)

  await page.getByRole('button', { name: 'دفعة', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('دفعت كام؟').fill('100.00')
  await dialog.getByLabel('تاريخ الدفع').fill('2026-10-29')
  await dialog.getByLabel('طريقة الدفع').selectOption('BANK_TRANSFER')
  await dialog.getByLabel('مرجع العملية البنكية أو الإلكترونية').fill('BANK-TRANSFER-UAT-001')
  await page.route('**/api/financial-recovery-envelopes/*/execute', (route) => route.abort('timedout'), { times: 1 })
  await dialog.getByRole('button', { name: 'تسجيل الدفعة' }).click()
  await expect(dialog.getByText('نتيجة العملية غير مؤكدة')).toBeVisible()
  await dialog.getByRole('button', { name: 'التحقق من العملية' }).click()
  await expect(dialog.getByText('العملية لم تظهر كعملية مسجلة')).toBeVisible()
  await dialog.getByRole('button', { name: 'إعادة إرسال نفس العملية' }).click()
  await expect(dialog).toHaveCount(0)

  const cashPayment = page.getByText('400.00 ج.م · نقدي', { exact: true }).locator('xpath=../..')
  await cashPayment.getByRole('button', { name: 'تسجيل مبلغ مرتجع' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('المبلغ المرتجع').fill('20.00')
  await dialog.getByLabel('تاريخ الاستلام').fill('2026-10-29')
  await dialog.getByLabel('طريقة الدفع').selectOption('CASH')
  await page.route('**/api/financial-recovery-envelopes/*/execute', async (route) => {
    const committed = await route.fetch()
    expect(committed.ok(), await committed.text()).toBeTruthy()
    await route.abort('failed')
  }, { times: 1 })
  await dialog.getByRole('button', { name: 'حفظ' }).click()
  await expect(dialog.getByText('عملية غير مؤكدة')).toBeVisible()
  await dialog.getByRole('button', { name: 'التحقق من العملية' }).click()
  await expect(dialog).toHaveCount(0)

  const token = await apiLogin(request)
  const headers = { Authorization: `Bearer ${token}` }
  const dailyResponse = await request.get(`/api/finance/daily-summary?date=2026-10-29&branchId=${fixture.branchId}`, { headers })
  expect(dailyResponse.ok(), await dailyResponse.text()).toBeTruthy()
  const daily = (await dailyResponse.json()).data
  expect(daily).toMatchObject({ supplierPayments: '500.00', cashSupplierPayments: '400.00', supplierRefunds: '20.00', cashSupplierRefunds: '20.00', expectedPhysicalCash: '620.00' })
  const mismatch = await request.post('/api/finance/cash-days/close', { headers, data: { branchId: fixture.branchId, date: '2026-10-29', actualCountedCash: '621.00', note: 'Synthetic mismatch' } })
  expect(mismatch.status()).toBe(409)
  expect((await mismatch.json()).error.code).toBe('CASH_DAY_VARIANCE')
  const closed = await request.post('/api/finance/cash-days/close', { headers, data: { branchId: fixture.branchId, date: '2026-10-29', actualCountedCash: '620.00' } })
  expect(closed.status(), await closed.text()).toBe(201)

  await page.goto('/reception/accounts')
  await expect(page.getByText('مدفوعات الموردين النقدية')).toBeVisible()
  await expect(page.getByText('مرتجعات الموردين النقدية')).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/suppliers')
  await page.getByRole('button', { name: new RegExp(fixture.supplierName) }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  if (process.env.SUPPLIER_PHASE_B_SCREENSHOT) await page.screenshot({ path: process.env.SUPPLIER_PHASE_B_SCREENSHOT, fullPage: true })
})

test('Owner corrects a wrong supplier and explicitly reviews a similar payment', async ({ page }) => {
  test.setTimeout(45_000)
  const wrongSupplier = `${fixture.supplierName} مورد خاطئ`
  const targetSupplier = `${fixture.supplierName} مورد صحيح`
  await loginUi(page)
  await page.goto('/suppliers')

  for (const name of [wrongSupplier, targetSupplier]) {
    await page.getByRole('button', { name: 'مورد جديد' }).click()
    const createDialog = page.getByRole('dialog')
    await createDialog.getByLabel('اسم المورد').fill(name)
    await createDialog.getByRole('button', { name: 'حفظ' }).click()
  }

  await page.getByRole('button', { name: new RegExp(wrongSupplier) }).click()
  await page.getByRole('button', { name: 'دفعة', exact: true }).click()
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('دفعت كام؟').fill('225.00')
  await dialog.getByLabel('تاريخ الدفع').fill('2026-10-28')
  await dialog.getByLabel('طريقة الدفع').selectOption('INSTAPAY')
  await dialog.getByLabel('مرجع العملية البنكية أو الإلكترونية').fill('INSTAPAY-WRONG-SUPPLIER-001')
  await dialog.getByRole('button', { name: 'تسجيل الدفعة' }).click()

  const originalPayment = page.getByText('225.00 ج.م · InstaPay', { exact: true }).locator('xpath=../..')
  await originalPayment.getByRole('button', { name: 'تصحيح الدفعة' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('تاريخ الدفع الصحيح')).toHaveValue('2026-10-28')
  await expect(dialog.getByText('قبل التصحيح')).toBeVisible()
  await expect(dialog.getByText('بعد التصحيح')).toBeVisible()
  await dialog.getByLabel('سبب التصحيح').fill('تم اختيار المورد الخطأ')
  await dialog.getByLabel('المورد الصحيح').selectOption({ label: targetSupplier })
  await dialog.getByRole('button', { name: 'حفظ' }).click()

  await page.getByRole('button', { name: new RegExp(targetSupplier) }).click()
  await expect(page.getByText('225.00 ج.م · InstaPay', { exact: true })).toBeVisible()
  let correctedPayment = page.getByText('225.00 ج.م · InstaPay', { exact: true }).locator('xpath=../..')
  await correctedPayment.getByRole('button', { name: 'تصحيح الدفعة' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('تاريخ الدفع الصحيح')).toHaveValue('2026-10-28')
  await expect(dialog.getByText('لم يتغير أي بيان مالي مؤثر')).toBeVisible()
  await dialog.getByLabel('سبب التصحيح').fill('تصحيح تاريخ الدفع وفق المستند')
  await expect(dialog.getByRole('button', { name: 'حفظ' })).toBeDisabled()
  await dialog.getByLabel('تاريخ الدفع الصحيح').fill('2026-10-29')
  await dialog.getByRole('button', { name: 'حفظ' }).click()
  correctedPayment = page.getByText('225.00 ج.م · InstaPay', { exact: true }).locator('xpath=../..')
  await expect(correctedPayment.getByText('2026-10-29')).toBeVisible()

  await page.getByRole('button', { name: 'دفعة', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('دفعت كام؟').fill('225.00')
  await dialog.getByLabel('تاريخ الدفع').fill('2026-10-29')
  await dialog.getByLabel('طريقة الدفع').selectOption('INSTAPAY')
  await dialog.getByLabel('مرجع العملية البنكية أو الإلكترونية').fill('INSTAPAY-INDEPENDENT-002')
  await expect(dialog.getByText('تنبيه: توجد دفعة مشابهة')).toBeVisible()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'تسجيل الدفعة' }).click()
  await expect(page.getByText('225.00 ج.م · InstaPay', { exact: true })).toHaveCount(2)
})
