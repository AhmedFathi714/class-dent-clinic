import { expect, test, type Route } from '@playwright/test'

const fulfill = (route: Route, data: unknown, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  body: JSON.stringify(status < 400 ? { success: true, data } : { success: false, error: data }),
})

test('foreground authorization verification preserves the unsaved clinical draft and saves it once', async ({ page }) => {
  const patientId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const appointmentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const visitId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const session = {
    user: { id: 'doctor-user', username: 'doctor', email: 'doctor@example.invalid', name: 'د. بلال سيد', initials: 'ب', status: 'ACTIVE' },
    clinic: { id: 'clinic-1', name: 'Class Dent' },
    branches: [{ id: 'branch-1', name: 'فيصل' }],
    roles: ['DOCTOR'],
    permissions: ['appointments.view', 'patients.view', 'patients.view_clinical', 'visits.view', 'visits.edit', 'services.view', 'doctors.view'],
    accessToken: 'doctor-token',
  }
  const appointment = {
    id: appointmentId, branchId: 'branch-1', branchName: 'فيصل', patientId, patientName: 'مريض اختبار المسودة',
    fileNumber: 'CD-DRAFT-01', doctorId: 'doctor-1', doctorName: 'د. بلال سيد', doctorSpecialty: 'أسنان عامة',
    plannedStartAt: '2026-11-15T10:00:00.000Z', plannedEndAt: '2026-11-15T10:30:00.000Z', durationMinutes: 30,
    source: 'RECEPTION', purpose: 'GENERAL_FOLLOW_UP', journeyState: 'WITH_DOCTOR', outcome: null, version: 2,
    cancellationReason: null, visitStartedAt: '2026-11-15T10:01:00.000Z', visitEndedAt: null,
    noShowAt: null, noShowByName: null, noShowFollowUpStatus: null, lastContactResult: null, lastContactAt: null,
    noShowReason: null, rebookResult: null, communicationStatus: 'CONFIRMED_BY_PATIENT', communicationNote: null,
  }
  let visit = {
    id: visitId, appointmentId, patientId, doctorId: 'doctor-1', doctorName: 'د. بلال سيد', purpose: 'GENERAL_FOLLOW_UP',
    branchId: 'branch-1', healthHistoryChanged: false, status: 'DRAFT', version: 1, reason: '', diagnosis: '', doctorNotes: '',
    administrativeHandoffNote: '', administrativeDiagnosisSummary: '', paymentNotes: '', needsFollowUp: false,
    followUpReason: null, recommendedDate: null, suggestedDurationMinutes: null, preferredDoctorId: 'doctor-1',
    startedAt: appointment.visitStartedAt, endedAt: null, serviceLines: [], treatmentPlan: null,
  }
  let blockForeground = false
  let releaseForeground!: () => void
  let reportForegroundStarted!: () => void
  const foregroundStarted = new Promise<void>((resolve) => { reportForegroundStarted = resolve })
  const foregroundMayFinish = new Promise<void>((resolve) => { releaseForeground = resolve })
  let draftWrites = 0

  await page.route('**/api/auth/refresh', route => fulfill(route, session))
  await page.route('**/api/auth/{me,status}', async route => {
    if (blockForeground && route.request().url().endsWith('/status')) {
      blockForeground = false
      reportForegroundStarted()
      await foregroundMayFinish
    }
    await fulfill(route, session)
  })
  // The active Visit is from a previous day and absent from today's list.
  await page.route('**/api/appointments?*', route => fulfill(route, { date: '2026-11-16', items: [], counts: {}, doctors: [] }))
  await page.route(`**/api/appointments/${appointmentId}/visit`, route => fulfill(route, visit))
  await page.route(`**/api/visits/${visitId}/draft`, async route => {
    draftWrites += 1
    visit = { ...visit, ...route.request().postDataJSON(), version: visit.version + 1 }
    await fulfill(route, visit)
  })
  await page.route(`**/api/patients/${patientId}`, route => fulfill(route, { id: patientId, fullName: appointment.patientName, fileNumber: appointment.fileNumber, status: 'ACTIVE' }))
  await page.route(`**/api/patients/${patientId}/journey`, route => fulfill(route, { appointments: [appointment], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'RETURNING', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/patients/${patientId}/medical-safety`, route => fulfill(route, { allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null, questionnaire: {}, version: 1, updatedAt: null, lastReviewedAt: null, reviewedBy: null, history: [] }))
  await page.route(`**/api/patients/${patientId}/dental-chart`, route => fulfill(route, []))
  await page.route('**/api/services?*', route => fulfill(route, []))
  await page.route('**/api/doctors?*', route => fulfill(route, []))

  await page.goto(`/doctor/appointments/${appointmentId}`)
  const note = page.getByLabel('ملاحظات الطبيب الخاصة (اختياري)')
  await expect(note).toBeVisible()
  await note.fill('مسودة سريرية غير محفوظة أثناء التحقق')

  blockForeground = true
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await foregroundStarted
  await expect(page.getByText('جاري التحقق من صلاحية الوصول…')).toBeVisible()
  await expect(note).toBeHidden()
  expect(draftWrites).toBe(0)

  releaseForeground()
  await expect(note).toBeVisible()
  await expect(note).toHaveValue('مسودة سريرية غير محفوظة أثناء التحقق')
  await expect.poll(() => draftWrites).toBe(1)
  await expect.poll(() => visit.doctorNotes).toBe('مسودة سريرية غير محفوظة أثناء التحقق')
  await page.getByRole('button', { name: 'إيقاف الجلسة', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('إيقاف الجلسة قبل الإكمال؟')

  // Checkout can end the current Patient relationship while the Doctor retains authorized access to this own finalized Visit.
  visit = { ...visit, status: 'COMPLETED' }
  await page.route(`**/api/patients/${patientId}/journey`, route => fulfill(route, { code: 'PATIENT_CLINICAL_ACCESS_FORBIDDEN', message: 'Current patient relationship ended' }, 403))
  await page.reload()
  await expect(page.getByRole('heading', { name: 'ملخص الزيارة', exact: true })).toBeVisible()
  await expect(page.getByLabel('ملاحظات الطبيب الخاصة (اختياري)')).toHaveCount(0)
})
