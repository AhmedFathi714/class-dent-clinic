import { expect, test, type Route } from '@playwright/test'

const callCenterSession = {
  user: {
    id: 'call-center-user',
    username: 'callcenter',
    email: 'callcenter@example.test',
    name: 'موظف كول سنتر تجريبي',
    initials: 'ك',
    status: 'ACTIVE',
  },
  clinic: { id: 'clinic-1', name: 'Class Dent' },
  branches: [{ id: 'branch-1', name: 'فيصل' }],
  roles: ['CALL_CENTER'],
  permissions: [
    'appointments.create',
    'appointments.view',
    'followups.manage',
  ],
  accessToken: 'synthetic-call-center-token',
}

async function json(route: Route, data: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, data }),
  })
}

test('active V1 keeps standalone Leads out while Call Center booking remains available', async ({ page }) => {
  let crmRequests = 0
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/crm')) crmRequests += 1
  })
  await page.route('**/api/auth/refresh', route => json(route, callCenterSession))
  await page.route('**/api/auth/{me,status}', route => json(route, callCenterSession))
  await page.route('**/api/appointments?*', route => json(route, {
    date: '2026-11-15',
    items: [],
    counts: {},
    doctors: [],
  }))
  await page.route('**/api/follow-ups?*', route => json(route, []))

  await page.goto('/call-center/leads')

  await expect(page).toHaveURL(/\/call-center$/)
  await expect(page.getByText('العملاء المحتملون')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /العملاء المحتملون/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'الحجوزات', exact: true })).toBeVisible()
  expect(crmRequests).toBe(0)
})
