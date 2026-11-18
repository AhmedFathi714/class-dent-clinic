import { expect, test, type Route } from '@playwright/test'
import { setHistoricalBusinessClock } from './support/historicalBusinessClock'
import fs from 'node:fs'
import path from 'node:path'

const fulfill = (route: Route, data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
test.beforeEach(async ({page}) => { await page.route('**/api/treatment-slot-exceptions', route => fulfill(route, [])) })
const baselineCapture=process.env.BASELINE_CAPTURE==='true'
const evidenceDirectory=path.resolve('../.uat-evidence/batch2',baselineCapture?'before':'current')
test.beforeAll(()=>fs.mkdirSync(evidenceDirectory,{recursive:true}))

test('Doctor reviews medical safety, starts the assigned session, and opens Chairside', async ({ page }) => {
  await setHistoricalBusinessClock(page,new Date('2026-10-12T10:00:00.000Z'))
  const patientId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const appointmentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const visitId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const session = { user: { id: 'doctor-user', username: 'doctor', email: 'doctor@example.invalid', name: 'د. بلال سيد', initials: 'ب', status: 'ACTIVE' }, clinic: { id: 'clinic-1', name: 'Class Dent' }, branches: [{ id: 'branch-1', name: 'فيصل' }], roles: ['DOCTOR'], permissions: ['appointments.view', 'patients.view', 'patients.view_clinical', 'clinical.visit.edit', 'visits.view', 'visits.start', 'visits.edit', 'visits.complete', 'treatment_plan.manage', 'doctor_schedules.view_own', 'doctors.view', 'services.view'], accessToken: 'doctor-token' }
  let appointment = { id: appointmentId, branchId: 'branch-1', branchName: 'فيصل', patientId, patientName: 'مريض تجريبي', fileNumber: 'CD-0001', phone: '01000000000', doctorId: 'doctor-1', doctorName: 'د. بلال سيد', doctorSpecialty: 'علاج جذور', plannedStartAt: '2026-10-12T10:00:00.000Z', plannedEndAt: '2026-10-12T10:30:00.000Z', durationMinutes: 30, source: 'RECEPTION', purpose: 'CONSULTATION', journeyState: 'WAITING', outcome: null, version: 1, cancellationReason: null, visitStartedAt: null, visitEndedAt: null, noShowAt: null, noShowByName: null, noShowFollowUpStatus: null, lastContactResult: null, lastContactAt: null, noShowReason: null, rebookResult: null, communicationStatus: 'CONFIRMED_BY_PATIENT', communicationNote: null }
  const visit = { id: visitId, appointmentId, patientId, doctorId: 'doctor-1', doctorName: 'د. بلال سيد', purpose: 'CONSULTATION', branchId: 'branch-1', healthHistoryChanged: false, status: 'DRAFT', version: 1, reason: '', diagnosis: '', doctorNotes: '', administrativeHandoffNote: '', administrativeDiagnosisSummary: '', paymentNotes: '', needsFollowUp: false, followUpReason: null, recommendedDate: null, suggestedDurationMinutes: null, preferredDoctorId: 'doctor-1', startedAt: '2026-10-12T10:01:00.000Z', endedAt: null, serviceLines: [], treatmentPlan: null }

  await page.route('**/api/auth/refresh', (route) => fulfill(route, session))
  await page.route('**/api/auth/{me,status}', (route) => fulfill(route, session))
  await page.route('**/api/appointments?*', (route) => {
    const params=new URL(route.request().url()).searchParams
    const openOnly=params.get('scope')==='doctor-open-visits'
    const items=openOnly?(appointment.visitStartedAt?[appointment]:[]):params.get('date')==='2026-10-12'?[appointment]:[]
    return fulfill(route,{date:'2026-10-12',items,counts:items.length?{[appointment.journeyState]:items.length}:{},doctors:[]})
  })
  await page.route('**/api/operations/orthodontic-files?*', (route) => fulfill(route, { date: '2026-10-12', items: [] }))
  await page.route('**/api/operations/doctor-schedule?*', (route) => fulfill(route, { doctor: { id: 'doctor-1', fullName: 'د. بلال سيد', specialty: 'علاج جذور' }, date: '2026-10-12', effectiveRevision: 1, latestRevision: 1, effectiveFrom: '2026-10-01', intervals: [{ id: 'interval-1', branchId: 'branch-1', weekdayIso: 1, startMinute: 720, endMinute: 1320 }], exceptions: [] }))
  await page.route(`**/api/patients/${patientId}/medical-safety`, (route) => fulfill(route, { allergies: 'حساسية اختبارية', chronicConditions: null, currentMedications: null, importantMedicalNotes: null, questionnaire: { HAS_ALLERGIES: { answer: 'YES', details: 'حساسية اختبارية' } }, version: 1, updatedAt: '2026-10-11T10:00:00.000Z', lastReviewedAt: '2026-10-11T10:00:00.000Z', reviewedBy: 'د. اختبار', history: [] }))
  await page.route(`**/api/appointments/${appointmentId}/visits/start`, async (route) => { appointment = { ...appointment, journeyState: 'WITH_DOCTOR', version: 2, visitStartedAt: visit.startedAt }; await fulfill(route, visit) })
  await page.route(`**/api/appointments/${appointmentId}/visit`, (route) => fulfill(route, visit))
  await page.route(`**/api/visits/${visitId}/draft`, async (route) => fulfill(route, { ...visit, ...route.request().postDataJSON(), version: 2 }))
  await page.route('**/api/services?*', (route) => fulfill(route, [
    { id: 'service-legacy', name: 'خلع جراحي', category: 'SURGERY', referencePrice: '200.00', pricingMode: 'APPROVED_DEFAULT', defaultDurationMinutes: null, status: 'ACTIVE', businessCode: null, sourcePriceNote: null, restoration: null },
    { id: 'service-v2', name: 'خلع جراحي', category: 'SURGERY', referencePrice: '550.00', pricingMode: 'MANUAL_REQUIRED', defaultDurationMinutes: null, status: 'ACTIVE', businessCode: 'EXTRACTION_SURGICAL', sourcePriceNote: '550 ↑ — يلزم تسعير الحالة صراحة', restoration: null },
  ]))
  await page.route('**/api/doctors?*', (route) => fulfill(route, [{ id: 'doctor-1', specialty: 'علاج جذور', employee: { fullName: 'د. بلال سيد', workBranches: [{ id: 'branch-1', name: 'فيصل' }] } }]))
  await page.route(`**/api/patients/${patientId}`, (route) => fulfill(route, { id: patientId, fullName: 'مريض تجريبي', fileNumber: 'CD-0001', phone: '01000000000', status: 'ACTIVE' }))
  await page.route(`**/api/patients/${patientId}/journey`, (route) => fulfill(route, { appointments: [appointment], visits: [], treatmentPlans: [], account: null, timeline: [], bookingContext: { classification: 'NEW', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route(`**/api/patients/${patientId}/dental-chart`, (route) => fulfill(route, []))

  await page.goto('/doctor?workspace=ORDINARY&filter=ALL')
  await expect(page.getByRole('heading', { name: 'أهلًا د. بلال سيد' })).toBeVisible()
  await page.screenshot({path:path.join(evidenceDirectory,'doctor-worklist-filters.png'),fullPage:true})
  if(!baselineCapture){await page.getByRole('link',{name:'فتح ملف المريض'}).click();await expect(page).toHaveURL(new RegExp(`/patients/${patientId}`));await page.getByRole('link',{name:'العودة'}).click();await expect(page).toHaveURL(/\/doctor\?workspace=ORDINARY&filter=ALL/)}
  await page.getByRole('button', { name: 'فتح الحالة', exact: true }).click()
  const safetyReview = page.getByRole('dialog')
  await safetyReview.getByRole('button', { name: 'لا، بدون تغيير' }).click()
  await safetyReview.getByRole('button', { name: 'بدء الجلسة', exact: true }).click()
  await expect(page).toHaveURL(`/doctor/appointments/${appointmentId}`)
  await expect(page.locator('dd').filter({ hasText: /^مريض تجريبي$/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'ملخص الحالة' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '6. ما تم تنفيذه اليوم' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'إنهاء الجلسة', exact: true })).toBeVisible()
  await page.screenshot({path:path.join(evidenceDirectory,'doctor-chairside-full-width.png'),fullPage:true})
  for (const label of ['1. مراجعة التاريخ الصحي', '2. سبب الزيارة', '3. الفحص والتشخيص', '4. خريطة الأسنان', '5. خطة العلاج', '6. ما تم تنفيذه', '7. مراجعة الخدمات', '8. المتابعة', '9. رسالة الاستقبال', '10. مراجعة وإنهاء الجلسة']) {
    await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  expect(await page.locator('[id^="visit-"]').evaluateAll((elements) => elements.map((element) => element.id))).toEqual(expect.arrayContaining(['visit-complaint', 'visit-diagnosis', 'visit-dental-chart', 'visit-treatment-plan', 'visit-performed-services', 'visit-charges', 'visit-follow-up', 'visit-reception-handoff']))
  const tooth16 = page.getByRole('button', { name: 'السن رقم 16' })
  const tooth17 = page.getByRole('button', { name: 'السن رقم 17' })
  await tooth16.click(); await expect(tooth16).toHaveAttribute('aria-pressed', 'true')
  await tooth17.click(); await expect(tooth16).toHaveAttribute('aria-pressed', 'false'); await expect(tooth17).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'اختيار عدة أسنان' }).click(); await tooth16.click()
  await expect(tooth16).toHaveAttribute('aria-pressed', 'true'); await expect(tooth17).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('2 أسنان محددة')).toBeVisible()
  await page.getByRole('button', { name: 'إنهاء التحديد المتعدد' }).click()
  await page.getByRole('button', { name: 'تم تنفيذ خدمة اليوم' }).click()
  await page.getByRole('button', { name: 'إضافة خدمة أخرى' }).click()
  await page.getByLabel('البحث عن خدمة').fill('خلع جراحي')
  await expect(page.getByText(/جراحة وخلع · خدمة قديمة غير مصنفة/)).toBeVisible()
  await expect(page.getByText(/جراحة وخلع · دليل الأسعار المعتمد/)).toBeVisible()
  await page.locator('[data-service-id="service-legacy"]').click()
  await expect(page.locator('[data-selected-service-id="service-legacy"]')).toContainText('جراحة وخلع · خدمة قديمة غير مصنفة')
  await expect(page.getByLabel('السعر الفعلي')).toHaveCount(0)
  await page.getByLabel('البحث عن خدمة').fill('')
  await page.locator('[data-service-id="service-v2"]').click()
  await expect(page.locator('[data-selected-service-id="service-v2"]')).toContainText('جراحة وخلع · دليل الأسعار المعتمد')
  await expect(page.getByLabel('السعر الفعلي')).toHaveCount(0)
})

test('Completed Visit renders a compact Arabic summary without disabled form fields', async ({ page }) => {
  const patientId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const appointmentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const session = { user: { id: 'doctor-user', username: 'doctor', email: 'doctor@example.invalid', name: 'د. بلال سيد', initials: 'ب', status: 'ACTIVE' }, clinic: { id: 'clinic-1', name: 'Class Dent' }, branches: [{ id: 'branch-1', name: 'فيصل' }], roles: ['DOCTOR'], permissions: ['appointments.view', 'patients.view', 'patients.view_clinical', 'clinical.visit.edit', 'visits.view', 'services.view', 'doctors.view'], accessToken: 'doctor-token' }
  const appointment = { id: appointmentId, branchId: 'branch-1', branchName: 'فيصل', patientId, patientName: 'مريض تجريبي', fileNumber: 'CD-0001', phone: '01000000000', doctorId: 'doctor-1', doctorName: 'د. بلال سيد', doctorSpecialty: 'علاج جذور', plannedStartAt: '2026-10-12T10:00:00.000Z', plannedEndAt: '2026-10-12T10:30:00.000Z', durationMinutes: 30, source: 'RECEPTION', purpose: 'CONSULTATION', journeyState: 'READY_FOR_CHECKOUT', outcome: null, version: 3, cancellationReason: null, visitStartedAt: '2026-10-12T10:01:00.000Z', visitEndedAt: '2026-10-12T10:31:00.000Z', noShowAt: null, noShowByName: null, noShowFollowUpStatus: null, lastContactResult: null, lastContactAt: null, noShowReason: null, rebookResult: null, communicationStatus: 'CONFIRMED_BY_PATIENT', communicationNote: null }
  const visit = { id: 'visit-1', appointmentId, patientId, doctorId: 'doctor-1', doctorName: 'د. بلال سيد', purpose: 'CONSULTATION', branchId: 'branch-1', healthHistoryChanged: false, status: 'COMPLETED', version: 2, reason: 'ألم في السن', diagnosis: 'تسوس', doctorNotes: 'ملاحظة خاصة', administrativeHandoffNote: 'تحصيل المتبقي', paymentNotes: 'دفعة جزئية', needsFollowUp: true, followUpReason: 'مراجعة الحشو', recommendedDate: '2026-10-20', suggestedDurationMinutes: 30, preferredDoctorId: 'doctor-1', startedAt: appointment.visitStartedAt, endedAt: appointment.visitEndedAt, serviceLines: [{ id: 'line-1', serviceId: 'service-1', serviceName: 'حشو', actualCharge: '500.00', toothNumbers: [16] }], treatmentPlan: { id: 'plan-1', notes: null, status: 'PROPOSED', version: 1, items: [{ id: 'item-1', serviceId: 'service-1', description: 'استكمال علاج السن', toothNumber: 16, surfaces: ['MESIAL', 'OCCLUSAL'], approvalStatus: 'APPROVED', executionStatus: 'PLANNED' }] } }
  await page.route('**/api/auth/refresh', (route) => fulfill(route, session)); await page.route('**/api/auth/{me,status}', (route) => fulfill(route, session))
  await page.route('**/api/appointments?*', (route) => fulfill(route, { date: '2026-10-12', items: [appointment], counts: { READY_FOR_CHECKOUT: 1 }, doctors: [] }))
  await page.route(`**/api/appointments/${appointmentId}/visit`, (route) => fulfill(route, visit))
  await page.route(`**/api/patients/${patientId}`, (route) => fulfill(route, { id: patientId, fullName: appointment.patientName, fileNumber: appointment.fileNumber, phone: appointment.phone, status: 'ACTIVE' }))
  await page.route(`**/api/patients/${patientId}/medical-safety`, (route) => fulfill(route, { allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null, questionnaire: {}, version: 1, updatedAt: null, lastReviewedAt: null, reviewedBy: null, history: [] }))
  await page.route(`**/api/patients/${patientId}/dental-chart`, (route) => fulfill(route, []))
  await page.route(`**/api/patients/${patientId}/journey`, (route) => fulfill(route, { appointments: [appointment], visits: [visit], treatmentPlans: [visit.treatmentPlan], account: { charges: '500.00', payments: '0.00', remaining: '500.00' }, timeline: [], bookingContext: { classification: 'RETURNING', lastCompletedVisit: null, activeFollowUp: null } }))
  await page.route('**/api/services?*', (route) => fulfill(route, [])); await page.route('**/api/doctors?*', (route) => fulfill(route, []))
  await page.goto(`/doctor/appointments/${appointmentId}`)
  await expect(page.getByText('مكتملة', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'ملخص الزيارة' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'الملخص الإكلينيكي' })).toBeVisible()
  await expect(page.getByText('أنسي، إطباقي')).toBeVisible()
  await expect(page.getByText('MESIAL', { exact: true })).toHaveCount(0)
  await expect(page.getByText('OCCLUSAL', { exact: true })).toHaveCount(0)
  await expect(page.locator('textarea')).toHaveCount(0)
  await expect(page.locator('input:disabled, textarea:disabled, select:disabled')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'مراحل الجلسة' })).toHaveCount(0)
})

test('Orthodontic notebook keeps last follow-up separate from today draft on desktop and narrow width', async ({ page }) => {
  const patientId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; const appointmentId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; const visitId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const session = { user: { id: 'doctor-user', username: 'doctor', email: 'doctor@example.invalid', name: 'د. بلال سيد', initials: 'ب', status: 'ACTIVE' }, clinic: { id: 'clinic-1', name: 'Class Dent' }, branches: [{ id: 'branch-1', name: 'فيصل' }], roles: ['DOCTOR'], permissions: ['appointments.view', 'patients.view', 'patients.view_clinical', 'clinical.visit.edit', 'visits.view', 'visits.start', 'visits.edit', 'visits.complete', 'treatment_plan.manage', 'doctor_schedules.view_own', 'doctors.view', 'services.view'], accessToken: 'doctor-token' }
  const appointment = { id: appointmentId, branchId: 'branch-1', branchName: 'فيصل', patientId, patientName: 'مريض تقويم تجريبي', fileNumber: 'CD-ORTHO-01', phone: '01000000000', doctorId: 'doctor-1', doctorName: 'د. بلال سيد', doctorSpecialty: 'تقويم', plannedStartAt: '2026-10-14T10:00:00.000Z', plannedEndAt: '2026-10-14T10:10:00.000Z', durationMinutes: 10, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journeyState: 'WITH_DOCTOR', outcome: null, version: 2, cancellationReason: null, visitStartedAt: '2026-10-14T10:01:00.000Z', visitEndedAt: null, noShowAt: null, noShowByName: null, noShowFollowUpStatus: null, lastContactResult: null, lastContactAt: null, noShowReason: null, rebookResult: null, communicationStatus: 'CONFIRMED_BY_PATIENT', communicationNote: null }
  let visit = { id: visitId, appointmentId, patientId, doctorId: 'doctor-1', doctorName: 'د. بلال سيد', purpose: 'ORTHODONTIC_FOLLOW_UP', branchId: 'branch-1', healthHistoryChanged: false, status: 'DRAFT', version: 1, reason: '', diagnosis: '', doctorNotes: '', administrativeHandoffNote: '', administrativeDiagnosisSummary: '', paymentNotes: '', needsFollowUp: false, followUpReason: null, recommendedDate: null, suggestedDurationMinutes: null, preferredDoctorId: 'doctor-1', startedAt: appointment.visitStartedAt, endedAt: null, serviceLines: [], treatmentPlan: null, orthodonticNote: null }
  const workspace = { appointment: { ...appointment }, orthodonticCase: { id: 'case-1', patientId, responsibleDoctorId: 'doctor-1', responsibleDoctorName: 'د. بلال سيد', treatmentPlanId: 'plan-1', diagnosisSummary: 'حالة تقويم اختبارية', actualStartDate: '2026-09-01', clinicalStage: 'مرحلة الاصطفاف', estimatedDurationMonths: 18, status: 'ACTIVE', version: 1, createdAt: '2026-09-01T10:00:00.000Z' }, currentVisit: visit, workflowStage: 'ASSESSMENT', diagnostics: [], diagnosticAttachments: [], currentProposal: null, notes: [{ id: 'note-old', visitId: 'visit-old', authorDoctorName: 'د. بلال سيد', mainNote: 'تم تغيير السلك السابق.\nتمت مراجعة الإطباق.', upperArchNote: 'الفك العلوي مستقر', lowerArchNote: null, patientInstructions: 'الاهتمام بالنظافة', nextStepNote: 'مراجعة الحركة', outcome: 'CONSULTATION_NO_PROCEDURE', finalizedAt: '2026-09-14T10:00:00.000Z', addenda: [] }], pagination: { page: 1, limit: 10, total: 1, hasMore: false } }
  await page.route('**/api/auth/refresh', route=>fulfill(route,session)); await page.route('**/api/auth/{me,status}', route=>fulfill(route,session))
  await page.route('**/api/appointments?*', route=>fulfill(route,{date:'2026-10-14',items:[appointment],counts:{WITH_DOCTOR:1},doctors:[]}))
  await page.route('**/api/operations/orthodontic-files?*', route=>fulfill(route,{date:'2026-10-14',items:[{appointmentId,patientId,patientName:appointment.patientName,fileNumber:appointment.fileNumber,plannedStartAt:appointment.plannedStartAt,purpose:'ORTHODONTIC_FOLLOW_UP',journeyState:'WITH_DOCTOR',outcome:null,version:2,caseId:'case-1',hasActiveCase:true,lastFollowUpAt:'2026-09-14T10:00:00.000Z'}]}))
  await page.route('**/api/operations/doctor-schedule?*', route=>fulfill(route,{doctor:{id:'doctor-1',fullName:'د. بلال سيد',specialty:'تقويم'},date:'2026-10-14',effectiveRevision:1,latestRevision:1,effectiveFrom:'2026-10-01',intervals:[],exceptions:[]}))
  await page.route(`**/api/appointments/${appointmentId}/visit`, route=>fulfill(route,visit))
  await page.route(`**/api/appointments/${appointmentId}/orthodontic-workspace*`, route=>fulfill(route,{...workspace,currentVisit:visit}))
  await page.route(`**/api/patients/${patientId}`, route=>fulfill(route,{id:patientId,fullName:appointment.patientName,fileNumber:appointment.fileNumber,phone:appointment.phone,status:'ACTIVE'}))
  await page.route(`**/api/patients/${patientId}/medical-safety`, route=>fulfill(route,{allergies:null,chronicConditions:null,currentMedications:null,importantMedicalNotes:null,questionnaire:{},version:1,updatedAt:null,lastReviewedAt:null,reviewedBy:null,history:[]}))
  await page.route(`**/api/patients/${patientId}/journey`, route=>fulfill(route,{appointments:[appointment],visits:[],treatmentPlans:[],account:null,timeline:[],bookingContext:{classification:'RETURNING',lastCompletedVisit:null,activeFollowUp:null}}))
  await page.route(`**/api/patients/${patientId}/dental-chart`, route=>fulfill(route,[])); await page.route('**/api/services?*', route=>fulfill(route,[])); await page.route('**/api/doctors?*', route=>fulfill(route,[]))
  await page.route(`**/api/visits/${visitId}/draft`, async route=>{ const body=route.request().postDataJSON(); visit={...visit,...body,version:2,orthodonticNote:{...body.orthodonticNote,status:'DRAFT',version:1}}; await fulfill(route,visit) })
  await page.goto('/doctor'); await page.getByRole('button',{name:/كل حالات التقويم/}).click(); await expect(page.getByRole('heading',{name:'مرضى اليوم المرتبطون بالتقويم'})).toBeVisible(); await expect(page.getByText('ملف تقويم نشط')).toBeVisible(); await expect(page.getByRole('link',{name:'فتح ملف التقويم'})).toHaveAttribute('href',`/doctor/orthodontics/${appointmentId}`)
  await page.goto(`/doctor/appointments/${appointmentId}`)
  await expect(page.getByTestId('orthodontic-follow-up-workspace')).toBeVisible(); await expect(page.getByText('متابعة تقويم جارية')).toBeVisible(); await expect(page.getByText('تم تغيير السلك السابق.')).toBeVisible()
  await expect(page.getByRole('navigation',{name:'مراحل الجلسة'})).toHaveCount(0); await expect(page.locator('#visit-diagnosis')).toHaveCount(0); await expect(page.getByTestId('orthodontic-tool-chart')).toHaveCount(0)
  await expect(page.getByTestId('last-orthodontic-follow-up')).toContainText('تم تغيير السلك السابق.'); await expect(page.getByTestId('current-orthodontic-note')).not.toContainText('تم تغيير السلك السابق.')
  await expect(page.getByText('المسودة محفوظة')).toBeVisible()
  await page.getByRole('button',{name:'موعد المتابعة القادمة'}).click()
  await expect(page.getByLabel('يحتاج متابعة')).not.toBeChecked()
  await expect(page.getByTestId('orthodontic-follow-up-suggestion')).toContainText('الاقتراح لا يُحفظ ولا ينشئ متابعة إلا بعد قبولك')
  await page.getByRole('button',{name:'استخدام الاقتراح'}).click()
  await expect(page.getByLabel('يحتاج متابعة')).toBeChecked();await expect(page.getByLabel('التاريخ المستهدف *')).toHaveValue('2026-11-11');await expect(page.getByText('وقت الحجز المقترح مأخوذ من الموعد الأصلي.')).toBeVisible()
  const todayNote=page.getByLabel('ملاحظة متابعة اليوم'); await expect(todayNote).toHaveValue(''); await todayNote.fill('تم ضبط الجهاز اليوم.\nالمريض متعاون.')
  await page.getByRole('button',{name:'المستندات'}).click()
  await expect(page.getByRole('heading',{name:'لديك تعديلات غير محفوظة'})).toBeVisible()
  await page.getByRole('button',{name:'رجوع'}).click()
  await expect(page).toHaveURL(`/doctor/appointments/${appointmentId}`)
  await expect(todayNote).toHaveValue('تم ضبط الجهاز اليوم.\nالمريض متعاون.')
  await page.getByRole('button',{name:'حفظ المتابعة'}).click(); await expect(page.getByText(/آخر حفظ/)).toBeVisible(); await expect(todayNote).toHaveValue('تم ضبط الجهاز اليوم.\nالمريض متعاون.')
  await page.getByRole('button',{name:'خريطة الأسنان'}).click(); await expect(page.getByTestId('orthodontic-tool-chart')).toBeVisible()
  for (const viewport of [{width:1440,height:900},{width:1100,height:800},{width:768,height:900},{width:390,height:844}]) { await page.setViewportSize(viewport); await expect(page.getByTestId('orthodontic-action-bar')).toBeVisible(); expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true) }
  await page.goto(`/doctor/orthodontics/${appointmentId}`); await expect(page.getByRole('heading',{name:'سجل متابعات التقويم'})).toBeVisible(); await expect(page.getByText('مرحلة الاصطفاف')).toBeVisible()
})
