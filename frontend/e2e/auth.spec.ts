import { expect, test, type Page } from '@playwright/test'

const ownerSession = {
  user: { id: 'owner-1', username: 'owner', email: 'owner@classdent.local', name: 'مدير Class Dent', initials: 'م', status: 'ACTIVE' },
  clinic: { id: 'clinic-1', name: 'Class Dent' },
  branches: [{ id: 'branch-1', name: 'فيصل' }],
  roles: ['OWNER'],
  permissions: ['users.manage', 'employees.view', 'employees.create', 'employees.update', 'employees.deactivate', 'employees.reactivate', 'doctors.view', 'doctors.manage', 'appointments.view', 'reports.view', 'settings.manage'],
  accessToken: 'access-owner',
}

const basmalaSession = {
  ...ownerSession,
  user: { ...ownerSession.user, id: 'basmala-1', username: 'basmala', name: 'بسملة محمد', initials: 'ب' },
  roles: ['RECEPTION', 'CALL_CENTER'],
  permissions: ['appointments.view', 'appointments.check_in', 'appointments.create', 'followups.manage'],
  accessToken: 'access-basmala',
}

async function json(page: Page, pattern: string, body: unknown, status = 200) {
  await page.route(pattern, (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }))
}

async function authenticated(page: Page, session = ownerSession) {
  await json(page, '**/api/auth/refresh', { success: true, data: session })
  await json(page, '**/api/auth/{me,status}', { success: true, data: session })
  await json(page, '**/api/operations/today-summary', { success: true, data: { date: '2026-10-12', appointments: { total: 0 }, doctors: [], callCenter: [], latestTransactions: [], finance: { charges: '0.00', payments: '0.00', prepayments: '150.00', moneyReceived: '150.00', outstanding: '-150.00', paymentMethods: { CASH: '0.00', CARD: '0.00', INSTAPAY: '0.00', BANK_TRANSFER: '0.00' }, expenses: '0.00', cashExpenses: '0.00', nonCashExpenses: '0.00', openingCash: null, cashMovementIn: '0.00', cashMovementOut: '0.00', expectedPhysicalCash: null, actualCountedCash: null, variance: null }, alerts: { waitingTooLong: 0, noShowEligible: 0, readyForCheckout: 0 } } })
}

test('Owner dashboard shows canonical receipts and hides the misleading charges-minus-collections metric', async ({ page }) => {
  await authenticated(page)
  await page.goto('/dashboard')
  await expect(page.getByText('إجمالي المقبوضات اليوم')).toBeVisible()
  await expect(page.getByText('150.00')).toBeVisible()
  await expect(page.getByText('صافي مبالغ العلاج ناقص التحصيل اليوم')).toHaveCount(0)
  await expect(page.getByText('-150.00')).toHaveCount(0)
})

test('missing booking-window setup preserves dashboard data and exposes the Owner setup workflow', async ({ page }) => {
  await authenticated(page)
  await json(page, '**/api/operations/today-summary', { success: true, data: {
    date: '2026-11-20',
    appointments: { total: 3, NOT_STARTED: 2, ARRIVED: 1 },
    doctors: [{ id: 'doctor-1', name: 'د. منى أحمد', specialty: 'تقويم', appointmentsCount: 3, waitingCount: 1, withDoctorCount: 0, completedCount: 1, withPatient: false, scheduledToday: false, availabilityStatus: 'SETUP_REQUIRED', scheduleIntervals: [] }],
    callCenter: [],
    latestTransactions: [],
    finance: { charges: '0.00', payments: '0.00', prepayments: '0.00', moneyReceived: '0.00', outstanding: '0.00', paymentMethods: { CASH: '0.00', CARD: '0.00', INSTAPAY: '0.00', BANK_TRANSFER: '0.00' }, expenses: '0.00', cashExpenses: '0.00', nonCashExpenses: '0.00', openingCash: null, cashMovementIn: '0.00', cashMovementOut: '0.00', expectedPhysicalCash: null, actualCountedCash: null, variance: null },
    alerts: { waitingTooLong: 0, noShowEligible: 0, readyForCheckout: 0, noShowRecovery: 0, overdueFollowUps: 0, lowStock: 0, pendingFinance: 0, doctorAvailabilityConflicts: 0, cashCloseIssues: 0 },
  } })

  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'ساعات الحجز العامة غير مهيأة' })).toBeVisible()
  await expect(page.getByText('د. منى أحمد')).toBeVisible()
  await expect(page.getByText('ساعات الحجز غير مهيأة')).toBeVisible()
  await expect(page.getByRole('link', { name: 'ضبط ساعات الحجز' })).toHaveAttribute('href', '/settings?tab=booking')
})

test('Basmala must explicitly select Reception or Call Center before any role workspace opens', async ({ page }) => {
  await json(page, '**/api/auth/refresh', { error: { code: 'AUTH_UNAUTHENTICATED' } }, 401)
  await json(page, '**/api/auth/login', { success: true, data: basmalaSession })
  await json(page, '**/api/auth/{me,status}', { success: true, data: basmalaSession })
  await json(page, '**/api/appointments?*', { success: true, data: { date: '2026-11-20', items: [], counts: {}, doctors: [] } })
  await json(page, '**/api/follow-ups?*', { success: true, data: [] })

  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('basmala')
  await page.getByLabel('كلمة المرور', { exact: true }).fill('SyntheticSecure1')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).toHaveURL(/\/select-workspace$/)
  await expect(page.getByRole('heading', { name: 'اختر مساحة العمل' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'الدخول إلى الاستقبال' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'الدخول إلى خدمة العملاء' })).toBeVisible()
  await expect(page).not.toHaveURL(/\/reception\/today$/)

  await page.getByRole('button', { name: 'الدخول إلى الاستقبال' }).click()
  await expect(page).toHaveURL(/\/reception\/today$/)
  const selector = page.getByLabel('اختيار مساحة العمل')
  await expect(selector).toHaveValue('RECEPTION')
  await expect(page.getByText(/بسملة محمد/).first()).toBeVisible()

  await selector.selectOption('CALL_CENTER')
  await expect(page).toHaveURL(/\/call-center$/)
  await page.unroute('**/api/auth/refresh')
  await json(page, '**/api/auth/refresh', { success: true, data: basmalaSession })
  await page.reload()
  await expect(page.getByLabel('اختيار مساحة العمل')).toHaveValue('CALL_CENTER')
  await expect(page.getByText(/مساحة عمل خدمة العملاء/).first()).toBeVisible()
  await page.getByLabel('اختيار مساحة العمل').selectOption('RECEPTION')
  await expect(page).toHaveURL(/\/reception\/today$/)
})

test('a fresh multi-role session cannot bypass the chooser with a direct workspace link', async ({ page }) => {
  await authenticated(page, basmalaSession)
  await json(page, '**/api/appointments?*', { success: true, data: { date: '2026-11-20', items: [], counts: {}, doctors: [] } })

  await page.goto('/reception/today')
  await expect(page).toHaveURL(/\/select-workspace$/)
  await page.getByRole('button', { name: 'الدخول إلى الاستقبال' }).click()
  await expect(page).toHaveURL(/\/reception\/today$/)
  await page.reload()
  await expect(page).toHaveURL(/\/reception\/today$/)
  await expect(page.getByLabel('اختيار مساحة العمل')).toHaveValue('RECEPTION')
})

test('logout clears Basmala workspace choice and the next login requires a new explicit selection', async ({ page }) => {
  await json(page, '**/api/auth/refresh', { error: { code: 'AUTH_UNAUTHENTICATED' } }, 401)
  await json(page, '**/api/auth/login', { success: true, data: basmalaSession })
  await json(page, '**/api/follow-ups?*', { success: true, data: [] })
  await page.route('**/api/auth/logout', (route) => route.fulfill({ status: 204 }))

  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('basmala')
  await page.getByLabel('كلمة المرور', { exact: true }).fill('SyntheticSecure1')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await page.getByRole('button', { name: 'الدخول إلى خدمة العملاء' }).click()
  await expect(page).toHaveURL(/\/call-center$/)

  await page.getByLabel('تسجيل الخروج').click()
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).last().click()
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('basmala')
  await page.getByLabel('كلمة المرور', { exact: true }).fill('SyntheticSecure1')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).toHaveURL(/\/select-workspace$/)
})

test('login and public password recovery routes are operational', async ({ page }) => {
  await json(page, '**/api/auth/refresh', { error: { code: 'AUTH_UNAUTHENTICATED' } }, 401)
  await json(page, '**/api/auth/login', { success: true, data: ownerSession })
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('owner@classdent.local')
  await page.getByLabel('كلمة المرور', { exact: true }).fill('OwnerSecure1')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).toHaveURL(/dashboard/)
  await page.goto('/forgot-password')
  await expect(page.getByRole('heading', { name: 'نسيت كلمة المرور؟' })).toBeVisible()
  await page.goto('/reset-password?token=test-token')
  await expect(page.getByRole('heading', { name: 'إعادة تعيين كلمة المرور' })).toBeVisible()
})

test('logout confirmation supports cancel and server-confirmed logout', async ({ page }) => {
  await authenticated(page)
  let logoutCalls = 0
  await page.route('**/api/auth/logout', async (route) => { logoutCalls += 1; await route.fulfill({ status: 204 }) })
  await page.goto('/dashboard')
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click()
  await expect(page.getByRole('heading', { name: 'تسجيل الخروج؟' })).toBeVisible()
  await page.getByRole('button', { name: 'إلغاء' }).click()
  expect(logoutCalls).toBe(0)
  await expect(page).toHaveURL(/dashboard/)
  await page.getByRole('button', { name: 'تسجيل الخروج' }).click()
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).last().click()
  await expect(page).toHaveURL(/login/)
  expect(logoutCalls).toBe(1)
})

test('protected and forbidden routes enforce authentication and permission UX', async ({ page }) => {
  await json(page, '**/api/auth/refresh', { error: { code: 'AUTH_UNAUTHENTICATED' } }, 401)
  await page.goto('/users')
  await expect(page).toHaveURL(/login/)

  const reception = { ...ownerSession, user: { ...ownerSession.user, id: 'reception-1', username: 'reception' }, roles: ['RECEPTION'], permissions: ['appointments.view'] }
  await page.unrouteAll()
  await authenticated(page, reception)
  await page.goto('/users')
  await expect(page).toHaveURL(/unauthorized/)
  await expect(page.getByRole('heading', { name: 'غير مصرح لك بالدخول' })).toBeVisible()
})

test('change password is available only from the account menu', async ({ page }) => {
  await authenticated(page)
  await page.goto('/dashboard')
  await expect(page.getByText('تسجيل الخروج من كل الأجهزة')).toHaveCount(0)
  await page.getByRole('button', { name: /مدير Class Dent/ }).click()
  await page.getByRole('menuitem', { name: 'الأمان وتغيير كلمة المرور' }).click()
  await expect(page).toHaveURL(/account\/change-password/)
  await expect(page.getByLabel('كلمة المرور الحالية')).toBeVisible()
  await expect(page.getByText('تسجيل الخروج من كل الأجهزة')).toHaveCount(0)
})

test('Owner confirms and terminates one employee session', async ({ page }) => {
  await authenticated(page)
  await json(page, '**/api/employees/employee-1', { success: true, data: {
    id: 'employee-1', clinicId: 'clinic-1', userId: 'user-1', fullName: 'سارة محمد', phone: '01000000000', dateOfBirth: null, hireDate: '2026-01-01', jobTitle: 'Receptionist', department: 'Reception', employmentStatus: 'ACTIVE', version: 1, workBranches: [{ id: 'branch-1', name: 'فيصل' }], account: { id: 'user-1', username: 'sara', email: 'sara@example.test', name: 'سارة محمد', status: 'ACTIVE', roles: [{ id: 'role-reception', code: 'RECEPTION' }], branches: [{ id: 'branch-1', name: 'فيصل' }] }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } })
  await json(page, '**/api/doctors?*', { success: true, data: [] })
  await json(page, '**/api/auth/account-reference-data', { success: true, data: { roles: [{ id: 'role-reception', code: 'RECEPTION', name: 'الاستقبال' }], branches: [{ id: 'branch-1', name: 'فيصل' }] } })
  let terminated = false
  await page.route('**/api/auth/users/user-1/sessions', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: terminated ? [] : [{ id: 'session-1', device: 'Mac', browser: 'Chrome', createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }] }) }))
  await page.route('**/api/auth/users/user-1/sessions/session-1', async (route) => { terminated = true; await route.fulfill({ status: 204 }) })
  await page.goto('/team/employee-1')
  await page.getByRole('button', { name: 'عرض الجلسات النشطة' }).click()
  await expect(page.getByText('Mac — Chrome')).toBeVisible()
  await page.getByRole('button', { name: 'إنهاء الجلسة' }).click()
  await expect(page.getByRole('heading', { name: 'إنهاء هذه الجلسة؟' })).toBeVisible()
  await page.getByRole('button', { name: 'إنهاء الجلسة', exact: true }).last().click()
  await expect(page.getByText('لا توجد جلسات نشطة.')).toBeVisible()
})
