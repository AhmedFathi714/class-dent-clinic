import { expect, test, type Page, type Route } from '@playwright/test'

const session = { user: { id: 'call-center-1', username: 'agent', email: 'agent@example.invalid', name: 'موظفة خدمة العملاء', initials: 'خ', status: 'ACTIVE' }, clinic: { id: 'clinic-1', name: 'Class Dent' }, branches: [{ id: 'branch-1', name: 'فيصل' }], roles: ['CALL_CENTER'], permissions: ['followups.manage', 'contact_attempts.create', 'appointments.view', 'appointments.create', 'appointments.reschedule', 'appointments.cancel', 'appointments.mark_no_show', 'appointments.communication.manage', 'patients.search', 'patients.view', 'patients.create', 'doctor_schedules.view', 'doctors.view'], accessToken: 'token' }
const doctor = { id: 'doctor-1', clinicId: 'clinic-1', employeeId: 'employee-1', specialty: 'علاج جذور', status: 'ACTIVE', employee: { fullName: 'د. بلال سيد', employmentStatus: 'ACTIVE', workBranches: [{ id: 'branch-1', name: 'فيصل' }] } }
const fulfill = (route: Route, data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
const tomorrow = () => { const value = new Date(); value.setDate(value.getDate() + 1); return value.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }) }
const cairoGreeting = () => `${Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false }).format(new Date())) < 12 ? 'صباح الخير' : 'مساء الخير'} يا ${session.user.name}`
const weekdayIso = (date: string) => { const day = new Date(`${date}T12:00:00Z`).getUTCDay(); return day === 0 ? 7 : day }

async function mock(page: Page, authSession = session, appointments: Record<string, unknown>[] = []) {
  await page.route('**/api/treatment-slot-exceptions', route => fulfill(route, []))
  await page.route('**/api/auth/refresh', (route) => fulfill(route, authSession)); await page.route('**/api/auth/{me,status}', (route) => fulfill(route, authSession))
  await page.route('**/api/appointments?*', (route) => fulfill(route, { date: '2026-10-12', items: appointments, counts: {}, doctors: [] }))
  await page.route('**/api/follow-ups?*', (route) => fulfill(route, [])); await page.route('**/api/doctors?*', (route) => fulfill(route, [doctor]))
  await page.route('**/api/services?*', (route) => fulfill(route, [{ id: 'service-1', name: 'استشارة', defaultDurationMinutes: 10, status: 'ACTIVE' }]))
  await page.route('**/api/appointments/nearest-availability?*', (route) => { const date = tomorrow(); return fulfill(route, { fromDate: date, lookahead: 14, durationMinutes: 10, slots: [{ doctorId: 'doctor-1', doctorName: 'د. بلال سيد', date, start: `${date}T09:00:00.000Z`, end: `${date}T09:30:00.000Z` }] }) })
  await page.route('**/api/doctors/doctor-1/schedule?*', (route) => { const date = new URL(route.request().url()).searchParams.get('date') ?? tomorrow(); return fulfill(route, { doctor: { id: 'doctor-1', fullName: 'د. بلال سيد', specialty: 'علاج جذور' }, date, effectiveRevision: 1, latestRevision: 1, effectiveFrom: '2026-10-01', intervals: [{ id: 'interval-1', branchId: 'branch-1', weekdayIso: weekdayIso(date), startMinute: 720, endMinute: 1320 }], exceptions: [] }) })
  await page.route('**/api/appointments/availability?*', (route) => { const date = new URL(route.request().url()).searchParams.get('date') ?? tomorrow(); return fulfill(route, { date, timezone: 'Africa/Cairo', intervals: [{ start: `${date}T09:00:00.000Z`, end: `${date}T15:00:00.000Z` }] }) })
}

test('Confirmation Agent uses the canonical Call Center confirmation section and legacy bookmark redirects', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const confirmationSession = { ...session, user: { ...session.user, id: 'confirmation-1', name: 'مسؤول التأكيد' }, roles: ['CONFIRMATION_AGENT'], permissions: ['appointments.view', 'appointments.communication.manage', 'contact_attempts.create'] }
  const start = new Date(); start.setDate(start.getDate() + 1); start.setHours(12, 0, 0, 0)
  const appointment = { id:'appointment-confirm-1',branchId:'branch-1',branchName:'فيصل',patientId:'patient-1',patientName:'مريض تأكيد صناعي',fileNumber:'CD-100001',phone:'01000000000',doctorId:'doctor-1',doctorName:'د. بلال سيد',doctorSpecialty:'علاج جذور',plannedStartAt:start.toISOString(),plannedEndAt:new Date(start.getTime()+30*60_000).toISOString(),durationMinutes:30,source:'CALL_CENTER',purpose:'DENTAL_EXAM',journeyState:'NOT_STARTED',outcome:null,version:1,cancelledAt:null,cancellationReason:null,visitStartedAt:null,visitEndedAt:null,noShowAt:null,noShowByName:null,noShowFollowUpStatus:null,lastContactResult:'NO_ANSWER',lastContactAt:new Date().toISOString(),noShowReason:null,rebookResult:null,communicationStatus:'NOT_CONTACTED',communicationNote:null,quotedServiceId:null,quotedServiceName:null,quotedAmount:null,quotedAt:null,quoteSource:null,leftAt:null,leftReason:null,leftNote:null,waitingDurationMinutes:null,confirmationLeadHours:24,confirmationDueAt:new Date().toISOString(),confirmationQueueBucket:'ACTIONABLE',contactAttemptCount:1,failedContactAttemptCount:1,lastContactActor:'مسؤول التأكيد',lastContactNote:'لم يرد',nextRetryAt:null }
  await mock(page, confirmationSession, [appointment])
  await page.goto('/call-center/confirmations')
  await expect(page).toHaveURL(/\/call-center\?section=confirmations$/)
  await expect(page.getByRole('heading', { name: 'التأكيدات' })).toBeVisible()
  await expect(page.getByText('مريض تأكيد صناعي').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'آخر نشاط' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'تنقل مسؤول تأكيد المواعيد على الموبايل' })).toBeVisible()
})

for (const width of [360, 390, 430]) test(`Call Center is usable without horizontal overflow at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 }); await mock(page); await page.goto('/call-center')
  await expect(page.getByRole('heading', { name: cairoGreeting() })).toBeVisible(); await expect(page.getByRole('navigation', { name: 'تنقل الكول سنتر على الموبايل' })).toBeVisible()
  await expect(page.getByRole('main').getByRole('link', { name: 'جدول الأطباء', exact: true })).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Call Center schedule uses real schedule and availability responses', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await mock(page); await page.goto('/call-center/schedule'); await page.getByRole('button', { name: 'غدًا' }).click()
  await expect(page.getByRole('heading', { name: 'جدول الأطباء' })).toBeVisible(); await expect(page.getByText('د. بلال سيد')).toBeVisible(); await expect(page.getByText(/ساعات العمل: 12:00 — 22:00/)).toHaveCount(1); await expect(page.getByText('مواعيد كاملة متوافقة مع مدة الزيارة')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('Call Center keeps the Slot-first booking path locked to the selected slot', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await mock(page)
  const patient = { id: 'patient-1', fullName: 'مريض تجريبي', fileNumber: null, phone: '01000000000', status: 'ACTIVE' }
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [patient], page: 1, limit: 6, total: 1, totalPages: 1 }))
  await page.route('**/api/patients/patient-1/journey', (route) => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/appointments', async (route) => { posted = route.request().postDataJSON(); await fulfill(route, { id: 'appointment-1', ...posted }) })
  await page.goto('/call-center/schedule'); await page.getByRole('button', { name: 'غدًا' }).click()
  await page.getByText('مواعيد كاملة متوافقة مع مدة الزيارة').locator('..').getByRole('button').first().click()
  await expect(page.getByText('الخطوة 1 من 3')).toBeVisible()
  await page.getByPlaceholder('رقم الهاتف، الاسم أو رقم الملف').fill('01000000000'); await page.getByRole('button', { name: /مريض تجريبي/ }).click(); await page.getByRole('button', { name: 'التالي' }).click()
  await expect(page.getByRole('region', { name: 'تفاصيل الموعد المختار' })).toContainText('30 دقيقة')
  await expect(page.getByText('مريض جديد')).toBeVisible(); await page.getByRole('button', { name: 'التالي' }).click()
  await page.getByRole('checkbox', { name: /وافق/ }).check()
  await page.getByRole('button', { name: 'تأكيد الحجز' }).click()
  await expect.poll(() => posted).not.toBeNull(); expect(posted).toMatchObject({ patientId: 'patient-1', doctorId: 'doctor-1', source: 'CALL_CENTER', purpose: 'DENTAL_EXAM', durationMinutes: 30 })
})

test('Call Center supports Patient-first booking from patient to real availability', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await mock(page)
  const patient = { id: 'patient-1', fullName: 'مريض تجريبي', fileNumber: null, phone: '01000000000', status: 'ACTIVE' }
  await page.route('**/api/patients?*', (route) => fulfill(route, { items: [patient], page: 1, limit: 6, total: 1, totalPages: 1 }))
  await page.route('**/api/patients/patient-1/journey', (route) => fulfill(route, { appointments: [], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  let posted: Record<string, unknown> | null = null
  await page.route('**/api/appointments', async (route) => { posted = route.request().postDataJSON(); await fulfill(route, { id: 'appointment-1', ...posted }) })
  await page.goto('/call-center'); await page.getByRole('button', { name: /حجز موعد/ }).click()
  await expect(page).toHaveURL(/call-center\/booking/); await expect(page.getByRole('heading', { name: 'حجز موعد جديد' })).toBeVisible()
  await page.getByPlaceholder('رقم الهاتف، الاسم أو رقم الملف').fill('01000000000'); await page.getByRole('button', { name: /مريض تجريبي/ }).click()
  await expect(page.getByText('لم يُفتح ملف بالعيادة بعد', { exact: true })).toBeVisible()
  await expect(page.getByText('مريض جديد')).toBeVisible(); await page.getByLabel('غرض الموعد').selectOption('GENERAL_FOLLOW_UP'); await expect(page.getByText('المدة المحسوبة: 10 دقيقة')).toBeVisible(); await page.getByRole('button', { name: /د\. بلال سيد/ }).click()
  await expect(page.getByText('الـslot لم يعد متاحًا')).toHaveCount(0); await page.getByRole('button', { name: 'تأكيد الحجز' }).click()
  await expect.poll(() => posted).not.toBeNull(); expect(posted).toMatchObject({ patientId: 'patient-1', doctorId: 'doctor-1', source: 'CALL_CENTER', purpose: 'GENERAL_FOLLOW_UP', durationMinutes: 10 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

for (const width of [360, 390, 430]) test(`specialized follow-up card stays actionable and privacy-safe at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:844});await mock(page)
  const due=tomorrow();const task={id:'follow-up-1',patientId:'patient-1',patientName:'مريض متابعة',fileNumber:'CD-100001',phone:'01000000000',branchId:'branch-1',branchName:'فيصل',specialization:'ORTHODONTICS',assignedEmployeeId:'employee-1',assignedEmployeeName:'موظفة خدمة العملاء',unassigned:false,sourceVisitId:'visit-1',sourceAppointmentId:null,orthodonticCaseId:'case-1',reasonType:'CLINICAL_RECOMMENDATION',requestSource:'DOCTOR_RECOMMENDATION',bookingPurpose:'ORTHODONTIC_FOLLOW_UP',preferredTimeMinutes:1140,preferredDoctorId:'doctor-1',preferredDoctorName:'د. بلال سيد',linkedAppointmentId:null,linkedAppointmentOutcome:null,linkedAppointmentStartAt:null,dueDate:due,contactFromDate:due,queueBucket:'ACTIONABLE',dueBucket:'UPCOMING',reason:'ترتيب متابعة التقويم',suggestedDurationMinutes:10,administrativeNote:null,status:'OPEN',attemptCount:0,failedAttemptCount:0,lastAttempt:null}
  await page.route('**/api/follow-ups?*',route=>fulfill(route,new URL(route.request().url()).searchParams.get('status')==='OPEN'?[task]:[]))
  await page.goto('/call-center/followups?queue=actionable');await expect(page.getByText('مريض متابعة')).toBeVisible();await expect(page.getByText(/متابعة التقويم · موظفة خدمة العملاء/)).toBeVisible();await expect(page.getByRole('button',{name:'حجز المتابعة'})).toBeVisible();await page.getByRole('button',{name:'معاينة رسالة'}).click()
  const message=page.getByRole('textbox');await expect(message).toHaveValue(/اقتراح متابعة وليس حجزًا مؤكدًا/);await expect(message).not.toHaveValue(/سعر|تشخيص/);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
})
