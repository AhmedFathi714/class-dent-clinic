import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page, type Route } from '@playwright/test'

const baselineCapture=process.env.BASELINE_CAPTURE==='true'
const evidenceDirectory=path.resolve('../.uat-evidence/batch2',baselineCapture?'before':'current')
const fulfill=(route:Route,data:unknown)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data})})
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'})
const cairoInstant=(date:string,time:string)=>{const [year,month,day]=date.split('-').map(Number);const [hour,minute]=time.split(':').map(Number);const target=Date.UTC(year,month-1,day,hour,minute);let instant=target;for(let attempt=0;attempt<3;attempt+=1){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(instant)).filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));const rendered=Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute);instant+=target-rendered}return new Date(instant).toISOString()}
const session=(role:'OWNER'|'RECEPTION')=>({user:{id:`${role.toLowerCase()}-1`,username:role.toLowerCase(),email:`${role.toLowerCase()}@example.invalid`,name:role==='OWNER'?'مالك العيادة':'موظف الاستقبال',initials:'م',status:'ACTIVE'},clinic:{id:'clinic-1',name:'Class Dent'},branches:[{id:'branch-1',name:'فيصل'}],roles:[role],permissions:role==='OWNER'?['doctor_schedules.view','doctor_schedules.manage','doctor_schedule_exceptions.manage','appointments.view']:['appointments.view','appointments.create','patients.search','patients.view','patients.create','doctors.view','services.view'],accessToken:'test-token'})

async function authenticate(page:Page,role:'OWNER'|'RECEPTION'){
  await page.route('**/api/auth/refresh',route=>fulfill(route,session(role)))
  await page.route('**/api/auth/{me,status}',route=>fulfill(route,session(role)))
}

test.beforeAll(()=>fs.mkdirSync(evidenceDirectory,{recursive:true}))
test.beforeEach(async ({page}) => { await page.route('**/api/treatment-slot-exceptions', route => fulfill(route, [])) })

test('Owner edits weekly days, configurable hours, effective date, and sees a live preview',async({page})=>{
  await authenticate(page,'OWNER')
  await page.route('**/api/appointments?*',route=>fulfill(route,{date:today(),items:[],counts:{},doctors:[]}))
  await page.route('**/api/doctors/doctor-1/schedule?*',route=>fulfill(route,{doctor:{id:'doctor-1',fullName:'د. أحمد سالم',specialty:'أسنان'},date:today(),bookingWindow:{startMinute:720,endMinute:1320},effectiveRevision:1,latestRevision:1,effectiveFrom:'2026-10-01',intervals:[],exceptions:[]}))
  await page.goto('/doctors/doctor-1?tab=schedule')
  if(baselineCapture){await page.screenshot({path:path.join(evidenceDirectory,'owner-weekly-schedule-preview.png'),fullPage:true});return}
  await page.getByText('الاثنين',{exact:true}).click()
  await page.getByLabel('من').first().fill('13:00')
  await page.getByLabel('إلى').first().fill('18:30')
  await expect(page.getByRole('heading',{name:'معاينة أقرب أيام العمل قبل الحفظ'})).toBeVisible()
  await expect(page.getByText('13:00 — 18:30',{exact:true}).first()).toBeVisible()
  await page.screenshot({path:path.join(evidenceDirectory,'owner-weekly-schedule-preview.png'),fullPage:true})
})

test('Reception chooses purpose before a complete orthodontic start-end interval',async({page})=>{
  await authenticate(page,'RECEPTION')
  const date=today();const patient={id:'patient-1',fullName:'مريض اختبار Batch 2',fileNumber:'CD-B2-001',phone:'01000000000'}
  await page.route('**/api/appointments?*',route=>fulfill(route,{date,items:[],counts:{},doctors:[{id:'doctor-1',name:'د. أحمد سالم',specialty:'أسنان',waiting:0,withDoctor:0,ready:0,completed:0,total:0}]}))
  await page.route('**/api/patients?*',route=>fulfill(route,{items:[patient],page:1,limit:6,total:1,totalPages:1}))
  await page.route('**/api/doctors?*',route=>fulfill(route,[{id:'doctor-1',employee:{fullName:'د. أحمد سالم',workBranches:[{id:'branch-1',name:'فيصل'}]}}]))
  await page.route('**/api/services?*',route=>fulfill(route,[]))
  await page.route(`**/api/patients/${patient.id}/journey`,route=>fulfill(route,{appointments:[],visits:[],treatmentPlans:[],account:null,timeline:[],bookingContext:{classification:'NEW',lastCompletedVisit:null,activeFollowUp:null}}))
  await page.route('**/api/appointments/availability?*',route=>fulfill(route,{date,doctorId:'doctor-1',branchId:'branch-1',durationMinutes:15,intervals:[{start:cairoInstant(date,'16:00'),end:cairoInstant(date,'16:30')}]}))
  await page.goto('/reception/appointments')
  await page.getByRole('button',{name:'حجز موعد'}).click()
  await page.getByPlaceholder('رقم الهاتف، الاسم أو رقم الملف').fill('Batch 2')
  await page.getByRole('button',{name:/مريض اختبار Batch 2/}).click()
  await page.getByLabel(baselineCapture?'غرض الموعد':'1. غرض الموعد').selectOption('ORTHODONTIC_FOLLOW_UP')
  await page.getByRole('dialog').locator('select').filter({has:page.locator('option[value="doctor-1"]')}).selectOption('doctor-1')
  if(baselineCapture){await page.screenshot({path:path.join(evidenceDirectory,'reception-purpose-valid-intervals.png'),fullPage:true});return}
  await expect(page.getByRole('button',{name:'16:00 — 16:15'})).toBeVisible()
  await expect(page.getByRole('button',{name:'16:15 — 16:30'})).toBeVisible()
  await page.getByRole('button',{name:'16:15 — 16:30'}).click()
  await page.screenshot({path:path.join(evidenceDirectory,'reception-purpose-valid-intervals.png'),fullPage:true})
})

test('Cancelled appointment is historical and shows recorded actor, time, and reason',async({page})=>{
  await authenticate(page,'RECEPTION')
  const patientId='patient-cancelled';const date=today();const cancelledAt=`${date}T09:30:00.000Z`
  const patient={id:patientId,clinicId:'clinic-1',fileNumber:'CD-B2-002',fullName:'مريض سجل الإلغاء',phone:'01000000001',normalizedPhone:'201000000001',secondaryPhone:null,email:null,dateOfBirth:null,gender:null,address:null,occupation:null,referralSource:null,referralSourceNote:null,emergencyContactName:null,emergencyContactRelationship:null,emergencyContactPhone:null,status:'ACTIVE',createdBy:'reception-1',updatedBy:null,createdAt:cancelledAt,updatedAt:cancelledAt}
  const appointment={id:'cancelled-1',branchId:'branch-1',branchName:'فيصل',patientId,patientName:patient.fullName,fileNumber:patient.fileNumber,phone:patient.phone,doctorId:'doctor-1',doctorName:'د. أحمد سالم',doctorSpecialty:'أسنان',plannedStartAt:`${date}T13:00:00.000Z`,plannedEndAt:`${date}T13:30:00.000Z`,durationMinutes:30,source:'RECEPTION',purpose:'DENTAL_EXAM',journeyState:'NOT_STARTED',outcome:'CANCELLED',version:2,cancelledAt,cancellationReason:'طلب المريض تغيير اليوم',visitStartedAt:null,visitEndedAt:null,noShowAt:null,noShowByName:null,noShowFollowUpStatus:null,lastContactResult:null,lastContactAt:null,noShowReason:null,rebookResult:null,communicationStatus:'NOT_CONTACTED',communicationNote:null}
  const timeline=[{id:'event-1',type:'APPOINTMENT_EVENT',occurredAt:cancelledAt,appointmentId:appointment.id,eventType:'CANCELLED',fromState:'NOT_STARTED',toState:'NOT_STARTED',reason:appointment.cancellationReason,actorName:'موظف الاستقبال',doctorName:appointment.doctorName}]
  await page.route(`**/api/patients/${patientId}`,route=>fulfill(route,patient))
  await page.route(`**/api/patients/${patientId}/journey`,route=>fulfill(route,{appointments:[appointment],visits:[],treatmentPlans:[],account:null,timeline,bookingContext:{classification:'NEW',lastCompletedVisit:null,activeFollowUp:null}}))
  await page.route(`**/api/patients/${patientId}/history?*`,route=>fulfill(route,{items:[],page:1,limit:20,total:0,totalPages:0}))
  await page.goto(`/patients/${patientId}`)
  await page.getByRole('button',{name:'المواعيد'}).click()
  if(baselineCapture){await page.screenshot({path:path.join(evidenceDirectory,'patient-cancellation-history.png'),fullPage:true});return}
  await expect(page.getByRole('heading',{name:'سجل المواعيد المنتهية والملغاة'})).toBeVisible()
  await expect(page.getByText('طلب المريض تغيير اليوم')).toBeVisible()
  await expect(page.getByText(/سجله موظف الاستقبال/)).toBeVisible()
  await expect(page.getByText('لا يوجد',{exact:true}).first()).toBeVisible()
  await page.screenshot({path:path.join(evidenceDirectory,'patient-cancellation-history.png'),fullPage:true})
})

test('Reception cancellation audit remains visible after refresh on mobile',async({page})=>{
  await authenticate(page,'RECEPTION')
  const date=today();const cancelledAt=`${date}T09:30:00.000Z`
  const appointment={id:'cancelled-reception-1',branchId:'branch-1',branchName:'فيصل',patientId:'patient-cancelled-reception',patientName:'مريض إلغاء الاستقبال',fileNumber:'CD-B2-003',phone:'01000000002',doctorId:'doctor-1',doctorName:'د. أحمد سالم',doctorSpecialty:'أسنان',plannedStartAt:`${date}T13:00:00.000Z`,plannedEndAt:`${date}T13:30:00.000Z`,durationMinutes:30,source:'RECEPTION',purpose:'DENTAL_EXAM',journeyState:'NOT_STARTED',outcome:'CANCELLED',version:2,cancelledAt,cancelledByName:'موظف الاستقبال',cancellationReason:'طلب المريض إلغاء الموعد',visitStartedAt:null,visitEndedAt:null,noShowAt:null,noShowByName:null,noShowFollowUpStatus:null,lastContactResult:null,lastContactAt:null,noShowReason:null,rebookResult:null,communicationStatus:'NOT_CONTACTED',communicationNote:null}
  const historical={...appointment,id:'cancelled-reception-historical',patientId:'patient-cancelled-historical',patientName:'مريض سجل قديم',fileNumber:'CD-B2-004',phone:'01000000003',cancelledAt:null,cancelledByName:null,cancellationReason:null}
  let mutationRequests=0
  page.on('request',request=>{if(request.method()!=='GET'&&request.url().includes('/api/appointments'))mutationRequests+=1})
  await page.route('**/api/appointments?*',route=>fulfill(route,{date,items:[appointment,historical],counts:{CANCELLED:2},doctors:[{id:'doctor-1',name:'د. أحمد سالم',specialty:'أسنان',waiting:0,withDoctor:0,ready:0,completed:0,total:2}]}))
  await page.setViewportSize({width:390,height:844})
  await page.goto(`/reception/appointments?date=${date}`)
  const row=page.locator('article').filter({hasText:appointment.patientName})
  await expect(row.getByText('بيانات الإلغاء')).toBeVisible()
  await expect(row.getByText(/موظف الاستقبال/)).toBeVisible()
  await expect(row.getByText(/طلب المريض إلغاء الموعد/)).toBeVisible()
  await page.reload()
  await expect(row.getByText('بيانات الإلغاء')).toBeVisible()
  await expect(row.getByText(/موظف الاستقبال/)).toBeVisible()
  const historicalRow=page.locator('article').filter({hasText:historical.patientName})
  await expect(historicalRow.getByText('غير متاح في السجل القديم')).toHaveCount(3)
  expect(mutationRequests).toBe(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true)
})
