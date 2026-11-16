import { expect, test, type Page, type Route } from '@playwright/test'

const ownerSession = {
  user: { id: 'owner-1', username: 'owner', email: 'owner@example.test', name: 'مدير Class Dent', initials: 'م', status: 'ACTIVE' },
  clinic: { id: 'clinic-1', name: 'Class Dent' },
  branches: [{ id: 'branch-1', name: 'فيصل' }],
  roles: ['OWNER'],
  permissions: ['compensation.view', 'compensation.manage'],
  accessToken: 'access-owner',
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
}

async function setup(page: Page) {
  await page.route('**/api/compensation/monthly?*', route => json(route, []))
  await page.route('**/api/auth/refresh', (route) => json(route, ownerSession))
  await page.route('**/api/auth/{me,status}', (route) => json(route, ownerSession))
}

test('Payroll projects real roles and keeps inactive accounts behind the status filter', async ({ page }) => {
  await setup(page)
  const row = (employeeId: string, employeeName: string, role: string, accountStatus = 'ACTIVE') => ({
    employeeId, employeeName, employmentStatus: 'ACTIVE', accountStatus, roles: [role], history: [], adjustments: [],
  })
  await page.route('**/api/compensation', (route) => json(route, [
    row('doctor-employee', 'د. أحمد', 'DOCTOR'),
    row('call-center-employee', 'منى خدمة العملاء', 'CALL_CENTER'),
    row('invited-employee', 'موظف مدعو', 'RECEPTION', 'INVITED'),
  ]))
  await page.goto('/compensation')
  await expect(page.getByRole('table').getByText('طبيب أسنان', { exact: true })).toBeVisible()
  await expect(page.getByRole('table').getByText('كول سنتر', { exact: true })).toBeVisible()
  await expect(page.getByText('موظف مدعو', { exact: true })).toHaveCount(0)
  await page.getByLabel('حالة الموظف').selectOption('INVITED')
  await expect(page.getByText('موظف مدعو', { exact: true })).toBeVisible()
  await expect(page.getByText('موظف', { exact: true })).toHaveCount(0)
})

test('Payroll reviews monthly calculation before one idempotent salary payment', async ({ page }) => {
  await setup(page)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
  const month = today.slice(0, 7)
  const row = {
    employeeId: 'doctor-employee', employeeName: 'د. بلال سيد', employmentStatus: 'ACTIVE', accountStatus: 'ACTIVE', roles: ['DOCTOR'],
    history: [{ id: 'salary-1', amount: '10000.00', currency: 'EGP', effectiveFrom: `${month}-01`, effectiveTo: null }],
    adjustments: [
      { id: 'bonus-1', type: 'BONUS', amount: '500.00', businessDate: today, reason: 'مكافأة', actorName: 'المالك' },
      { id: 'overtime-1', type: 'OVERTIME_ADJUSTMENT', amount: '400.00', businessDate: today, reason: 'إضافي يدوي', actorName: 'المالك' },
      { id: 'deduction-1', type: 'DEDUCTION', amount: '300.00', businessDate: today, reason: 'خصم', actorName: 'المالك' },
      { id: 'advance-1', type: 'ADVANCE', amount: '2000.00', businessDate: today, reason: 'سلفة منفصلة', actorName: 'المالك' },
      { id: 'paid-1', type: 'SALARY_PAYMENT', amount: '3000.00', businessDate: today, reason: 'دفعة سابقة', actorName: 'المالك', paymentMethod: 'BANK_TRANSFER' },
    ],
  }
  let paymentBody: Record<string, unknown> | null = null
  let postCount = 0
  await page.route('**/api/compensation/monthly?*', (route) => json(route, [{ employeeId: row.employeeId, base: '10000.00', bonus: '500.00', overtime: '400.00', corrections: '0.00', deductions: '300.00', advanceRecovery: '0.00', advancesIssued: '2000.00', payable: '10600.00', paid: '3000.00', remaining: '7600.00', sourceLedgerIds: row.adjustments.map((item) => item.id), label: 'بيان راتب الشهر — محسوب حتى الآن' }]))
  await page.route('**/api/compensation', (route) => json(route, [row]))
  await page.route('**/api/compensation/adjustments', async (route) => { postCount += 1; paymentBody = route.request().postDataJSON(); return json(route, { id: 'payment-2' }, 201) })
  await page.goto('/compensation')
  await page.getByRole('button', { name: 'المزيد' }).click()
  await page.getByRole('button', { name: 'دفع الراتب' }).click()
  await expect(page.getByRole('heading', { name: new RegExp(`ملخص راتب ${month}`) })).toBeVisible()
  await expect(page.getByText('السلف المصروفة 2,000 EGP مستقلة، ولا تخصم إلا بحركة استرداد سلفة صريحة.')).toBeVisible()
  await expect(page.locator('form').getByText('10,600 EGP', { exact: true })).toBeVisible()
  await expect(page.locator('form').getByText('7,600 EGP', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'دفع 7,600 EGP' }).click()
  await expect(page.getByText('أنت على وشك تسجيل دفعة راتب')).toBeVisible()
  await expect(page.getByText('وسيلة الدفع: نقدي')).toBeVisible()
  await page.getByRole('button', { name: 'تأكيد دفع الراتب' }).click()
  await expect.poll(() => postCount).toBe(1)
  expect(paymentBody).toMatchObject({ employeeId: 'doctor-employee', type: 'SALARY_PAYMENT', amount: '7600.00', businessDate: today, method: 'CASH', branchId: 'branch-1' })
  expect(typeof paymentBody?.idempotencyKey).toBe('string')
})

test('Owner saves a valid effective-dated salary and sees the refreshed history', async ({ page }) => {
  await setup(page)
  const effectiveFrom = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
  const priorEnd = new Date(`${effectiveFrom}T00:00:00Z`); priorEnd.setUTCDate(priorEnd.getUTCDate() - 1)
  let savedBody: Record<string, unknown> | null = null
  let saved = false
  const row = () => ({
    employeeId: 'doctor-employee', employeeName: 'د. بلال سيد', employmentStatus: 'ACTIVE', accountStatus: 'ACTIVE', roles: ['DOCTOR'], adjustments: [],
    history: saved
      ? [{ id: 'salary-new', amount: '10000.00', currency: 'EGP', effectiveFrom, effectiveTo: null }, { id: 'salary-old', amount: '9000.00', currency: 'EGP', effectiveFrom: '2026-01-01', effectiveTo: priorEnd.toISOString().slice(0, 10) }]
      : [{ id: 'salary-old', amount: '9000.00', currency: 'EGP', effectiveFrom: '2026-01-01', effectiveTo: null }],
  })
  await page.route('**/api/compensation', async (route) => {
    if (route.request().method() === 'POST') { savedBody = route.request().postDataJSON(); saved = true; return json(route, { id: 'salary-new' }, 201) }
    return json(route, [row()])
  })

  await page.goto('/compensation')
  await page.getByRole('button', { name: 'المزيد' }).click()
  await page.getByRole('button', { name: 'تعديل الراتب' }).click()
  const dialog = page.getByRole('heading', { name: /راتب شهري جديد/ }).locator('..').locator('..')
  await dialog.getByLabel('المبلغ EGP').fill('10000')
  await dialog.getByLabel('ساري من').fill(effectiveFrom)
  await dialog.getByRole('button', { name: 'حفظ', exact: true }).click()
  await expect.poll(() => savedBody).toMatchObject({ employeeId: 'doctor-employee', amount: '10000', effectiveFrom })
  await expect(page.getByText('تم حفظ الراتب الجديد')).toBeVisible()
  await page.getByRole('button', { name: 'د. بلال سيد' }).click()
  await expect(page.getByText(`${effectiveFrom} — حتى الآن`)).toBeVisible()
})
