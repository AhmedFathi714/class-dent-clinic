import { expect, test, type Page, type Route } from '@playwright/test'

const ownerSession = {
  user: { id: 'owner-1', username: 'owner', email: 'owner@example.test', name: 'مدير Class Dent', initials: 'م', status: 'ACTIVE' },
  clinic: { id: 'clinic-1', name: 'Class Dent' },
  branches: [{ id: 'branch-1', name: 'فيصل' }],
  roles: ['OWNER'],
  permissions: ['users.manage', 'employees.view', 'employees.create', 'employees.update', 'employees.deactivate', 'employees.reactivate', 'doctors.view', 'doctors.manage', 'compensation.view', 'compensation.manage'],
  accessToken: 'access-owner',
}

const employee = {
  id: 'employee-1', clinicId: 'clinic-1', userId: 'user-1', fullName: 'سارة محمد', phone: '01000000000', dateOfBirth: '1995-03-10', hireDate: '2026-01-01', jobTitle: 'Receptionist', department: 'Reception', employmentStatus: 'ACTIVE', version: 3,
  workBranches: [{ id: 'branch-1', name: 'فيصل' }],
  account: { id: 'user-1', username: 'sara', email: 'sara@example.test', name: 'سارة محمد', status: 'DISABLED', roles: [{ id: 'role-reception', code: 'RECEPTION' }], branches: [{ id: 'branch-1', name: 'فيصل' }] },
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
}

async function setup(page: Page) {
  await page.route('**/api/compensation/monthly?*', route => json(route, []))
  await page.route('**/api/auth/refresh', (route) => json(route, ownerSession))
  await page.route('**/api/auth/{me,status}', (route) => json(route, ownerSession))
  await page.route('**/api/auth/account-reference-data', (route) => json(route, { roles: [{ id: 'role-reception', code: 'RECEPTION', name: 'الاستقبال' }], branches: [{ id: 'branch-1', name: 'فيصل' }] }))
  await page.route('**/api/doctors?*', (route) => json(route, []))
  await page.route('**/api/employees?*', (route) => json(route, { items: [employee], page: 1, limit: 100, total: 1, totalPages: 1 }))
  await page.route('**/api/employees/employee-1', (route) => json(route, employee))
}

test('/users redirects to the real Team list and an Employee opens their profile', async ({ page }) => {
  await setup(page)
  await page.goto('/users')
  await expect(page).toHaveURL(/\/team$/)
  await expect(page.getByRole('heading', { name: 'الفريق' })).toBeVisible()
  await page.getByRole('button', { name: /سارة محمد/ }).click()
  await expect(page).toHaveURL(/\/team\/employee-1/)
  await expect(page.getByRole('heading', { name: 'سارة محمد' })).toBeVisible()
  await expect(page.getByText('موظف نشط')).toBeVisible()
  await expect(page.getByText('DISABLED')).toBeVisible()
  await expect(page.getByText('معلومات الطبيب')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'تفعيل كطبيب' })).toBeVisible()
})

test('Add Employee submits to /api/employees and not the removed Auth endpoint', async ({ page }) => {
  await setup(page)
  const called: string[] = []
  await page.route('**/api/employees', async (route) => {
    called.push(route.request().url())
    await json(route, { employee })
  })
  await page.route('**/api/auth/users', async (route) => {
    called.push(route.request().url())
    await route.abort()
  })
  await page.goto('/team')
  await page.getByRole('button', { name: 'إضافة موظف' }).click()
  await page.getByLabel('الاسم الكامل').fill('موظف تجريبي')
  await page.getByLabel('البريد الإلكتروني').fill('employee@example.test')
  await page.getByLabel('اسم المستخدم').fill('employee')
  await page.getByText('فروع العمل').locator('..').getByText('فيصل').click()
  await page.getByText('فروع الدخول للنظام').locator('..').getByText('فيصل').click()
  await page.getByText('الأدوار').locator('..').getByText('الاستقبال').click()
  await page.getByRole('button', { name: 'إضافة وإرسال الدعوة' }).click()
  await expect.poll(() => called.some((url) => url.endsWith('/api/employees'))).toBe(true)
  expect(called.some((url) => url.endsWith('/api/auth/users'))).toBe(false)
})

test('unauthorized Team actions stay hidden on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const viewer = { ...ownerSession, permissions: ['employees.view'] }
  await page.route('**/api/auth/refresh', (route) => json(route, viewer))
  await page.route('**/api/auth/{me,status}', (route) => json(route, viewer))
  await page.route('**/api/employees?*', (route) => json(route, { items: [employee], page: 1, limit: 100, total: 1, totalPages: 1 }))
  await page.goto('/team')
  await expect(page.getByRole('heading', { name: 'الفريق' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'إضافة موظف' })).toHaveCount(0)
})

test('Owner corrects an invited account identity and receives an explicit replacement-invitation warning', async ({ page }) => {
  const invitedEmployee = {
    ...employee,
    account: {
      ...employee.account,
      status: 'INVITED' as const,
      username: 'sara.old',
      email: 'old-sara@example.test',
    },
  }
  await setup(page)
  await page.route('**/api/employees/employee-1', route => json(route, invitedEmployee))
  let submitted: Record<string, unknown> | null = null
  await page.route('**/api/auth/users/user-1/invited-identity', async (route) => {
    submitted = route.request().postDataJSON()
    await json(route, {
      ...invitedEmployee.account,
      username: 'sara.corrected',
      email: 'corrected-sara@example.test',
    })
  })

  await page.goto('/team/employee-1')
  await expect(page.getByText('سيتم إلغاء كل روابط الدعوة وإعادة تعيين كلمة المرور السابقة')).toBeVisible()
  await page.getByLabel('البريد الإلكتروني المصحح').fill('corrected-sara@example.test')
  await page.getByLabel('اسم المستخدم المصحح').fill('sara.corrected')
  await page.getByRole('button', { name: 'حفظ التصحيح وإرسال دعوة جديدة' }).click()

  await expect.poll(() => submitted).toEqual({
    email: 'corrected-sara@example.test',
    username: 'sara.corrected',
  })
})

test('active accounts do not expose direct identity reassignment controls', async ({ page }) => {
  const activeEmployee = {
    ...employee,
    account: { ...employee.account, status: 'ACTIVE' as const },
  }
  await setup(page)
  await page.route('**/api/employees/employee-1', route => json(route, activeEmployee))

  await page.goto('/team/employee-1')

  await expect(page.getByLabel('البريد الإلكتروني المصحح')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'حفظ التصحيح وإرسال دعوة جديدة' })).toHaveCount(0)
})

test('a live role and branch transition clears the old Team view and routes to the new authorized workspace', async ({ page }) => {
  let authorizationState: 'owner' | 'confirmation' = 'owner'
  const confirmationSession = {
    ...ownerSession,
    user: { ...ownerSession.user, name: 'موظف تأكيد تجريبي' },
    branches: [{ id: 'branch-2', name: 'فرع تجريبي ثانٍ' }],
    roles: ['CONFIRMATION_AGENT'],
    permissions: ['appointments.communication.manage'],
  }
  await page.route('**/api/auth/refresh', route => json(route, ownerSession))
  await page.route('**/api/auth/me', route => json(route, ownerSession))
  await page.route('**/api/auth/status', route => json(route, authorizationState === 'owner' ? ownerSession : confirmationSession))
  await page.route('**/api/employees?*', route => json(route, { items: [employee], page: 1, limit: 100, total: 1, totalPages: 1 }))
  await page.route('**/api/journey/appointments*', route => json(route, { items: [], page: 1, limit: 100, total: 0, totalPages: 0 }))
  await page.route('**/api/communications/**', route => json(route, []))

  await page.goto('/team')
  await expect(page.getByText('سارة محمد')).toBeVisible()
  authorizationState = 'confirmation'

  await expect(page).toHaveURL(/\/call-center\?section=confirmations$/, { timeout: 3_000 })
  await expect(page.getByText('سارة محمد')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'الفريق' })).toHaveCount(0)
})

test('V1 keeps deferred Payroll unavailable while authorized Team remains operational', async ({ page }) => {
  await setup(page)
  let compensationRequests = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/compensation')) compensationRequests += 1
  })

  await page.goto('/team')
  await expect(page.getByRole('heading', { name: 'الفريق' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'الرواتب' })).toHaveCount(0)

  await page.goto('/compensation')
  await expect(page).toHaveURL(/\/unauthorized$/)
  await expect(page.getByRole('heading', { name: 'غير مصرح لك بالدخول' })).toBeVisible()
  await expect(page.getByRole('heading', { name: /الرواتب|تعويضات/ })).toHaveCount(0)
  expect(compensationRequests).toBe(0)
})

test('Owner sends a complete role-targeted management announcement with success feedback', async ({ page }) => {
  await page.route('**/api/employees?*', route => json(route, { items: [employee], page: 1, limit: 100, total: 1, totalPages: 1 }))
  const administrator = { ...ownerSession, permissions: [...ownerSession.permissions, 'settings.manage', 'announcements.send', 'notifications.view'] }
  await page.route('**/api/auth/refresh', (route) => json(route, administrator))
  await page.route('**/api/auth/{me,status}', (route) => json(route, administrator))
  await page.route('**/api/settings', (route) => json(route, {
    clinic: { id: 'clinic-1', name: 'Class Dent', code: 'CLASS_DENT', timezone: 'Africa/Cairo' },
    branches: [{ id: 'branch-1', name: 'فيصل', code: 'MAIN', isActive: true }],
    services: [], expenseCategories: [], roles: [], permissionGroups: {}, paymentMethods: [], system: { version: 'test', lastUpdate: 'test' },
  }))
  await page.route('**/api/notifications*', (route) => json(route, []))
  let announcement: Record<string, unknown> | null = null
  await page.route('**/api/notifications/announcements', async (route) => { announcement = route.request().postDataJSON(); await json(route, { id: 'announcement-1' }, 201) })

  await page.goto('/settings?tab=notifications')
  await page.getByRole('button', { name: 'إعلان الإدارة' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'إرسال الإعلان' })).toBeDisabled()
  await dialog.getByLabel('العنوان').fill('إعلان اختبار تشغيلي')
  await dialog.getByRole('button', { name: 'اختيار مجموعات محددة' }).click()
  await dialog.getByRole('checkbox', { name: 'الكول سنتر', exact: true }).check()
  await dialog.getByLabel('الرسالة').fill('رسالة synthetic كاملة للتحقق من مسار الإرسال.')
  await dialog.getByRole('button', { name: 'إرسال الإعلان' }).click()
  await expect.poll(() => announcement).toMatchObject({ title: 'إعلان اختبار تشغيلي', body: 'رسالة synthetic كاملة للتحقق من مسار الإرسال.', targets: { all: false, roles: ['CALL_CENTER'], branchIds: [], userIds: [] } })
  await expect(page.getByText('تم إرسال الإعلان')).toBeVisible()
})

test('announcement dialog remains viewport-bound with reachable header and footer after page scrolling', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  const manyEmployees = Array.from({ length: 24 }, (_, index) => ({
    ...employee,
    id: `employee-${index + 1}`,
    userId: `user-${index + 1}`,
    fullName: `موظف تجريبي باسم عربي طويل ${index + 1}`,
    account: { ...employee.account, id: `user-${index + 1}` },
  }))
  await page.route('**/api/employees?*', route => json(route, { items: manyEmployees, page: 1, limit: 100, total: manyEmployees.length, totalPages: 1 }))
  const administrator = { ...ownerSession, permissions: [...ownerSession.permissions, 'settings.manage', 'announcements.send', 'notifications.view'] }
  await page.route('**/api/auth/refresh', (route) => json(route, administrator))
  await page.route('**/api/auth/{me,status}', (route) => json(route, administrator))
  await page.route('**/api/settings', (route) => json(route, {
    clinic: { id: 'clinic-1', name: 'Class Dent', code: 'CLASS_DENT', timezone: 'Africa/Cairo' },
    branches: [{ id: 'branch-1', name: 'فيصل', code: 'MAIN', isActive: true }],
    services: [], expenseCategories: [], roles: [], permissionGroups: {}, paymentMethods: [], system: { version: 'test', lastUpdate: 'test' },
  }))
  await page.route('**/api/notifications*', (route) => json(route, []))

  await page.goto('/settings?tab=notifications')
  await expect.poll(() => page.locator('.page-container').evaluate((element) => getComputedStyle(element).transform)).toBe('none')
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const trigger = page.getByRole('button', { name: 'إعلان الإدارة' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'إعلان الإدارة' })
  const overlay = page.locator('[data-dialog-overlay]')
  await expect(overlay).toHaveCount(1)
  await expect(dialog.locator('[data-dialog-header]')).toBeVisible()
  await expect(dialog.locator('[data-dialog-footer]')).toBeVisible()
  expect(await overlay.evaluate((element) => {
    const box = element.getBoundingClientRect()
    return box.top === 0 && box.left === 0 && box.right === window.innerWidth && box.bottom === window.innerHeight
  })).toBe(true)
  expect(await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect()
    return box.top >= 0 && box.bottom <= window.innerHeight
  })).toBe(true)

  await dialog.getByRole('button', { name: 'اختيار مجموعات محددة' }).click()
  const body = dialog.locator('[data-dialog-body]')
  await body.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(dialog.getByLabel('الرسالة')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'إرسال الإعلان' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('announcement-dialog-scrolled-1280x600.png') })

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
})

test('announcement dialog survives the release viewport matrix, validation growth, reduced motion and repeated reopening', async ({ page }) => {
  const manyEmployees = Array.from({ length: 24 }, (_, index) => ({
    ...employee,
    id: `matrix-employee-${index + 1}`,
    userId: `matrix-user-${index + 1}`,
    fullName: `موظف تجريبي باسم عربي طويل لاختبار التمرير ${index + 1}`,
    account: { ...employee.account, id: `matrix-user-${index + 1}` },
  }))
  await page.route('**/api/employees?*', route => json(route, { items: manyEmployees, page: 1, limit: 100, total: manyEmployees.length, totalPages: 1 }))
  const administrator = { ...ownerSession, permissions: [...ownerSession.permissions, 'settings.manage', 'announcements.send', 'notifications.view'] }
  await page.route('**/api/auth/refresh', (route) => json(route, administrator))
  await page.route('**/api/auth/{me,status}', (route) => json(route, administrator))
  await page.route('**/api/settings', (route) => json(route, {
    clinic: { id: 'clinic-1', name: 'Class Dent', code: 'CLASS_DENT', timezone: 'Africa/Cairo' },
    branches: [{ id: 'branch-1', name: 'فيصل', code: 'MAIN', isActive: true }],
    services: [], expenseCategories: [], roles: [], permissionGroups: {}, paymentMethods: [], system: { version: 'test', lastUpdate: 'test' },
  }))
  await page.route('**/api/notifications*', (route) => json(route, []))
  await page.route('**/api/notifications/announcements', (route) => json(route, { message: 'تعذر إرسال الإعلان التجريبي.' }, 422))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/settings?tab=notifications')

  const trigger = page.getByRole('button', { name: 'إعلان الإدارة' })
  const viewports = [
    { width: 1440, height: 900 },
    { width: 1366, height: 768 },
    { width: 1280, height: 600 },
    { width: 390, height: 844 },
    { width: 360, height: 640 },
  ]
  for (const [index, viewport] of viewports.entries()) {
    await page.setViewportSize(viewport)
    await page.evaluate((position) => {
      const maximum = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      window.scrollTo(0, position === 0 ? 0 : position === 1 ? maximum / 2 : maximum)
    }, index % 3)
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'إعلان الإدارة' })
    const overlay = page.locator('[data-dialog-overlay]')
    await expect(dialog.locator('[data-dialog-header]')).toBeVisible()
    await expect(dialog.locator('[data-dialog-footer]')).toBeVisible()
    expect(await overlay.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return box.top === 0 && box.left === 0 && box.right === window.innerWidth && box.bottom === window.innerHeight
    })).toBe(true)
    expect(await dialog.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return box.top >= 0 && box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight
    })).toBe(true)
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')

    await dialog.getByRole('button', { name: 'اختيار مجموعات محددة' }).click()
    await dialog.getByRole('checkbox', { name: manyEmployees[0].fullName, exact: true }).check()
    await dialog.getByLabel('العنوان').fill(`عنوان إعلان تجريبي طويل ${index + 1}`)
    await dialog.getByLabel('الرسالة').fill('رسالة عربية تجريبية طويلة. '.repeat(30))
    const body = dialog.locator('[data-dialog-body]')
    await body.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await expect(dialog.getByRole('button', { name: 'إرسال الإعلان' })).toBeVisible()
    await dialog.getByRole('button', { name: 'إرسال الإعلان' }).click()
    await expect(dialog.locator('.text-danger')).toBeVisible()
    await expect(dialog.locator('[data-dialog-footer]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')

    await trigger.click()
    await expect(page.getByRole('dialog', { name: 'إعلان الإدارة' })).toBeVisible()
    await page.getByRole('dialog', { name: 'إعلان الإدارة' }).getByRole('button', { name: 'إلغاء' }).click()
    await expect(page.getByRole('dialog', { name: 'إعلان الإدارة' })).toHaveCount(0)
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
  }
})
