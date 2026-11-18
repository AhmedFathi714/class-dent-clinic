import { expect, test, type Page, type Route } from '@playwright/test'
import { setHistoricalBusinessClock } from './support/historicalBusinessClock'
test.setTimeout(15_000)
const patient={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',fileNumber:'SYN-128',fullName:'مريض اختبار صناعي',phone:'01000000128',status:'ACTIVE',createdAt:'2026-10-19T08:00:00Z',updatedAt:'2026-10-19T08:00:00Z'}
const appointment={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',patientId:patient.id,patientName:patient.fullName,fileNumber:patient.fileNumber,phone:patient.phone,doctorId:'doctor-1',doctorName:'طبيب صناعي',branchId:'branch-1',plannedStartAt:'2026-10-19T06:00:00Z',plannedEndAt:'2026-10-19T06:30:00Z',purpose:'DENTAL_EXAM',journeyState:'NOT_STARTED',outcome:null,version:1,communicationStatus:'NOT_CONTACTED',initialExamination:null}
const charge={id:'charge-1',source:'PERFORMED_SERVICE',visitId:'visit-1',serviceName:'خدمة صناعية',originalAmount:'200',effectiveAmount:'200',paid:'0',remaining:'200',finalizedAt:'2026-10-18T08:00:00Z',payableNow:true,toothNumbers:[]}
const account={patient:{id:patient.id,fullName:patient.fullName,fileNumber:patient.fileNumber},summary:{charges:'200.00',payments:'0.00',remaining:'200.00',credit:'0.00'},outstandingCharges:[charge],payments:[],credits:[],ledger:[],ordinaryTreatmentAgreements:[]}
function fulfill(route:Route,data:unknown,status=200){return route.fulfill({status,contentType:'application/json',body:JSON.stringify(status<400?{success:true,data}:{success:false,error:data})})}
async function setup(page:Page,roles=['OWNER'],extraPermissions:string[]=[]){
 page.on('pageerror',error=>console.log('PAGE ERROR:',error.message))
 await setHistoricalBusinessClock(page,new Date('2026-10-19T09:00:00Z'))
 const session={user:{id:'synthetic-user',username:'synthetic',email:'synthetic@example.invalid',name:'مستخدم صناعي',status:'ACTIVE'},clinic:{id:'clinic-1',name:'Class Dent'},branches:[{id:'branch-1',name:'فرع صناعي'}],roles,permissions:['patients.view','appointments.create','appointments.view','appointments.check_in','appointments.mark_no_show','visits.view','patient_accounts.view','payments.view','payments.create','cash_day.view','cash_day.close','finance_requests.create','refunds.create','checkout.complete','doctor_schedules.view','doctor_schedules.manage','doctor_schedule_exceptions.manage'],accessToken:'synthetic-token'}
 session.permissions.push(...extraPermissions)
 if(roles.includes('RECEPTION'))session.permissions=session.permissions.filter(permission=>!['refunds.create','doctor_schedules.view','doctor_schedules.manage','doctor_schedule_exceptions.manage','visits.view'].includes(permission))
 await page.route(url=>url.pathname.startsWith('/api/'),route=>fulfill(route,[]));await page.route('**/api/auth/{refresh,me,status}',route=>fulfill(route,session));await page.route(`**/api/patients/${patient.id}`,route=>fulfill(route,patient));await page.route(`**/api/patients/${patient.id}/journey`,route=>fulfill(route,{appointments:[appointment],visits:[],treatmentPlans:[],timeline:[],account:account.summary,bookingContext:{classification:'RETURNING',lastCompletedVisit:null,activeFollowUp:null}}));await page.route(`**/api/finance/patient-accounts/${patient.id}`,route=>fulfill(route,account));await page.route('**/api/orthodontic-agreements/patients/*',route=>fulfill(route,{activeCase:null,agreements:[]}));await page.route('**/api/appointments?*',route=>fulfill(route,{items:[appointment],counts:{},doctors:[]}));await page.route('**/api/finance/collections*',route=>fulfill(route,{dueToday:[],overdue:[],upcoming:[],pendingApproval:[],exceptions:[]}));await page.route('**/api/finance/daily-summary?*',route=>fulfill(route,{businessDate:'2026-10-19',cashDay:{status:'OPEN'},expectedPhysicalCash:'0.00',paymentMethods:{CASH:'0.00'},openingCash:'0.00'}))
}

test('overdue fractional installments remain collectible when an attendance installment is not payable', async ({ page }) => {
  await setup(page)
  const installments = [
    { ...charge, id: 'overdue-1', source: 'AGREEMENT_OBLIGATION', agreementNumber: 'SYN-1', installmentLabel: 'قسط متأخر صناعي 1', installmentDueDate: '2026-10-01', remaining: '10.10' },
    { ...charge, id: 'overdue-2', source: 'AGREEMENT_OBLIGATION', agreementNumber: 'SYN-1', installmentLabel: 'قسط متأخر صناعي 2', installmentDueDate: '2026-10-15', remaining: '20.20' },
    { ...charge, id: 'future', source: 'AGREEMENT_OBLIGATION', agreementNumber: 'SYN-1', installmentLabel: 'قسط حضور صناعي', installmentDueDate: null, payableNow: false, remaining: '1.00' },
  ]
  await page.route(`**/api/finance/patient-accounts/${patient.id}`, (route) => fulfill(route, { ...account, outstandingCharges: installments }))
  await page.goto(`/patients/${patient.id}?tab=account`)
  await page.getByRole('button', { name: 'تسجيل تحصيل', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'مساحة الدفع والتحصيل' })
  await dialog.getByRole('button', { name: 'تحصيل قسط تقويم' }).click()
  await expect(dialog.getByRole('checkbox', { name: /قسط متأخر صناعي/ })).toHaveCount(2)
  await expect(dialog.getByRole('checkbox', { name: /قسط حضور صناعي/ })).toHaveCount(0)
  await expect(dialog.getByRole('textbox', { name: 'المبلغ' })).toHaveValue('30.30')
  await expect(dialog.getByRole('button', { name: 'مراجعة العملية' })).toBeEnabled()
})

test('fractional credit use sends exact source and charge allocations', async ({ page }) => {
  await setup(page, ['OWNER'], ['patient_credits.apply'])
  const outstandingCharges = ['0.10', '0.20'].map((remaining, index) => ({ ...charge, id: `credit-charge-${index}`, remaining }))
  const credits = ['0.10', '0.20'].map((availableAmount, index) => ({ id: `credit-source-${index}`, reference: `SYN-CR-${index}`, availableAmount, method: 'CASH', branchId: 'branch-1' }))
  await page.route(`**/api/finance/patient-accounts/${patient.id}`, (route) => fulfill(route, { ...account, summary: { ...account.summary, charges: '0.30', remaining: '0.30', credit: '0.30' }, credits, outstandingCharges }))
  await page.route('**/api/financial-recovery-envelopes', (route) => route.request().method() === 'POST' ? fulfill(route, { code: 'SYNTHETIC_COMMAND_CAPTURE' }, 422) : fulfill(route, []))
  await page.goto(`/patients/${patient.id}?tab=account`)
  await page.getByRole('button', { name: 'استخدام الرصيد في الاستحقاقات' }).click()
  const dialog = page.getByRole('dialog', { name: 'مساحة الدفع والتحصيل' })
  await dialog.getByRole('button', { name: 'استخدام كامل المبلغ المتاح' }).click()
  await dialog.getByRole('button', { name: 'مراجعة العملية' }).click()
  const pending = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/financial-recovery-envelopes'))
  await dialog.getByRole('button', { name: 'تأكيد وتسجيل العملية' }).click()
  expect((await pending).postDataJSON()).toMatchObject({
    operationType: 'CREDIT_APPLICATION',
    command: {
      amount: '0.30',
      sources: [{ creditId: 'credit-source-0', amount: '0.10' }, { creditId: 'credit-source-1', amount: '0.20' }],
      allocations: [{ chargeId: 'credit-charge-0', amount: '0.10' }, { chargeId: 'credit-charge-1', amount: '0.20' }],
    },
  })
})

async function setupCreditApplication(page: Page, available: [string, string], credit: string, remaining: string) {
  await setup(page, ['OWNER'], ['patient_credits.apply'])
  const outstandingCharges = ['10.10', '20.20'].map((due, index) => ({ ...charge, id: `bounded-charge-${index}`, serviceName: `استحقاق رصيد صناعي ${index + 1}`, remaining: due }))
  const credits = available.map((availableAmount, index) => ({ id: `bounded-credit-${index}`, reference: `SYN-BOUND-${index}`, availableAmount, method: 'CASH', branchId: 'branch-1' }))
  await page.route(`**/api/finance/patient-accounts/${patient.id}`, (route) => fulfill(route, { ...account, summary: { ...account.summary, charges: '30.30', remaining, credit }, credits, outstandingCharges }))
  await page.route('**/api/financial-recovery-envelopes', (route) => route.request().method() === 'POST' ? fulfill(route, { code: 'SYNTHETIC_COMMAND_CAPTURE' }, 422) : fulfill(route, []))
  await page.goto(`/patients/${patient.id}?tab=account`)
  await page.getByRole('button', { name: 'استخدام الرصيد في الاستحقاقات' }).click()
  return page.getByRole('dialog', { name: 'مساحة الدفع والتحصيل' })
}

test('credit entry defaults to the available credit when debt is larger', async ({ page }) => {
  const dialog = await setupCreditApplication(page, ['0.10', '0.20'], '0.30', '30.30')
  const amount = dialog.getByRole('textbox', { name: 'المبلغ' })
  await expect(amount).toHaveValue('0.30')
  await dialog.getByRole('button', { name: 'مراجعة العملية' }).click()
  const pending = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/financial-recovery-envelopes'))
  await dialog.getByRole('button', { name: 'تأكيد وتسجيل العملية' }).click()
  expect((await pending).postDataJSON()).toMatchObject({
    operationType: 'CREDIT_APPLICATION',
    command: {
      amount: '0.30',
      sources: [{ creditId: 'bounded-credit-0', amount: '0.10' }, { creditId: 'bounded-credit-1', amount: '0.20' }],
      allocations: [{ chargeId: 'bounded-charge-0', amount: '0.30' }],
    },
  })
})

test('credit full amount respects the selected charge and action changes clear its selection', async ({ page }) => {
  const dialog = await setupCreditApplication(page, ['4.01', '26.29'], '30.30', '25.05')
  const amount = dialog.getByRole('textbox', { name: 'المبلغ' })
  const firstCharge = dialog.getByRole('checkbox', { name: /استحقاق رصيد صناعي 1/ })
  await firstCharge.check()
  await dialog.getByRole('button', { name: 'استخدام كامل المبلغ المتاح' }).click()
  await expect(amount).toHaveValue('10.10')
  await dialog.getByRole('button', { name: 'تحصيل مقابل خدمة' }).click()
  await firstCharge.check()
  await dialog.getByRole('button', { name: 'استخدام رصيد مقدم', exact: true }).click()
  await expect(firstCharge).not.toBeChecked()
  await expect(amount).toHaveValue('25.05')
  await firstCharge.check()
  await amount.fill('10.11')
  await expect(dialog.getByRole('button', { name: 'مراجعة العملية' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'استخدام كامل المبلغ المتاح' }).click()
  await expect(amount).toHaveValue('10.10')
  await dialog.getByRole('button', { name: 'مراجعة العملية' }).click()
  const pending = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/financial-recovery-envelopes'))
  await dialog.getByRole('button', { name: 'تأكيد وتسجيل العملية' }).click()
  expect((await pending).postDataJSON()).toMatchObject({
    operationType: 'CREDIT_APPLICATION',
    command: {
      amount: '10.10',
      sources: [{ creditId: 'bounded-credit-0', amount: '4.01' }, { creditId: 'bounded-credit-1', amount: '6.09' }],
      allocations: [{ chargeId: 'bounded-charge-0', amount: '10.10' }],
    },
  })
})

test('pending terminal case change keeps the editor locked until its 409 recovery arrives', async ({ page }) => {
  await setup(page)
  const blocker = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  await page.route(`**/api/appointments/${appointment.id}/orthodontic-workspace?*`, (route) => fulfill(route, {
    appointment, currentVisit: null, diagnostics: [], diagnosticAttachments: [], notes: [], pagination: { page: 1, limit: 10, total: 0, hasMore: false },
    orthodonticCase: { id: 'synthetic-progress-case', status: 'ACTIVE', clinicalProgressStatus: 'ACTIVE_TREATMENT', version: 4 },
    currentProposal: { id: 'synthetic-proposal', expectedDurationMonths: 12, followUpIntervalDays: 28, followUpDurationMinutes: 30, proposedTreatment: 'خطة صناعية' },
  }))
  let requests = 0
  let release = () => {}
  const responseGate = new Promise<void>((resolve) => { release = resolve })
  await page.route(`**/api/appointments/${appointment.id}/orthodontic-case/progress`, async (route) => {
    requests += 1
    await responseGate
    return fulfill(route, { code: 'ORTHODONTIC_CASE_OPEN_VISIT', category: 'BUSINESS_REJECTION', details: { blockingAppointmentId: blocker } }, 409)
  })
  await page.goto(`/doctor/orthodontics/${appointment.id}`)
  const complete = page.getByRole('button', { name: 'إتمام الحالة إكلينيكيًا', exact: true })
  const stop = page.getByRole('button', { name: 'إيقاف الحالة', exact: true })
  const save = page.getByRole('button', { name: 'حفظ الحالة', exact: true })
  const back = page.getByRole('button', { name: 'رجوع', exact: true })
  await complete.click()
  await page.getByLabel('سبب التغيير *').fill('قرار إكلينيكي صناعي')
  await save.click()
  try {
    await expect.poll(() => requests).toBe(1)
    for (const button of [complete, stop, back, save]) {
      await expect.soft(button).toBeDisabled({ timeout: 1000 })
    }
    for (const button of [stop, save, back]) {
      await button.evaluate((element) => (element as HTMLButtonElement).click())
    }
    await expect(page.getByLabel('سبب التغيير *')).toHaveValue('قرار إكلينيكي صناعي')
  } finally { release() }
  const error = page.getByRole('alert').filter({ hasText: 'أنهِ الزيارة المفتوحة المرتبطة بحالة التقويم أولًا' })
  await expect(error.getByRole('link', { name: 'استكمال وإنهاء الزيارة أولًا' })).toHaveAttribute('href', `/doctor/appointments/${blocker}`)
  expect(requests).toBe(1)
})

test('a large aggregate balance permits a valid single payment and preserves the displayed balance', async ({ page }) => {
  await setup(page)
  const outstandingCharges = ['9999999999.99', '9999999999.99'].map((remaining, index) => ({ ...charge, id: `large-charge-${index}`, remaining }))
  const total = '19999999999.98'
  await page.route(`**/api/finance/patient-accounts/${patient.id}`, (route) => fulfill(route, { ...account, summary: { ...account.summary, charges: total, remaining: total }, outstandingCharges }))
  await page.goto(`/patients/${patient.id}?tab=account`)
  await page.getByRole('button', { name: 'تسجيل تحصيل', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'مساحة الدفع والتحصيل' })
  const amount = dialog.getByRole('textbox', { name: 'المبلغ' })
  const review = dialog.getByRole('button', { name: 'مراجعة العملية' })
  await expect(dialog.getByText(`${total} ج.م`, { exact: true })).toHaveCount(2)
  await expect(amount).toBeEmpty()
  await expect(dialog.getByRole('button', { name: 'استخدام كامل المبلغ المتاح' })).toBeDisabled()
  await amount.fill('10000000000.00')
  await expect(review).toBeDisabled()
  await amount.fill('9999999999.99')
  await expect(review).toBeEnabled()
})
test('profile check-in asks for first examination decision before sending',async({page})=>{await setup(page);let attempts=0;await page.route('**/api/appointments/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/check-in',route=>{attempts++;return fulfill(route,{code:'INITIAL_EXAMINATION_HISTORY_REQUIRED'},409)});await page.goto(`/patients/${patient.id}`);await page.getByRole('button',{name:'تسجيل الوصول',exact:true}).click();await expect(page.getByRole('dialog',{name:'تأكيد تاريخ الكشف الأول'})).toBeVisible();expect(attempts).toBe(0);await page.getByRole('button',{name:/تم الكشف الأول سابقًا/}).click();await expect(page.getByRole('alert').last()).toBeVisible();expect(attempts).toBe(1)})
test('physical count starts empty and deliberate zero submits exactly while variance stays blocked',async({page})=>{
 await setup(page);let command:unknown;await page.route('**/api/finance/cash-days/close',route=>{command=route.request().postDataJSON();return fulfill(route,{status:'CLOSED',actualCountedCash:'0.00',variance:'0.00'})});await page.goto('/reception/accounts');await page.getByRole('button',{name:/إغلاق اليومية/}).first().click();const input=page.getByLabel('النقدية الفعلية');await expect(input).toHaveValue('');const close=page.getByRole('button',{name:'إغلاق اليومية',exact:true}).last();await expect(close).toBeDisabled();await input.fill('1');await expect(close).toBeDisabled();expect(command).toBeUndefined();await input.fill('0');await expect(close).toBeEnabled();await close.click();await expect.poll(()=>command).toEqual({branchId:'branch-1',date:'2026-10-19',actualCountedCash:'0'});await expect(page.getByRole('dialog')).toHaveCount(0)
})
test('eligible no-show command is reachable and rejection is shown',async({page})=>{await setup(page,['RECEPTION']);await page.route('**/api/appointments/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/no-show',route=>fulfill(route,{code:'APPOINTMENT_NO_SHOW_TOO_EARLY'},409));await page.goto('/reception/appointments');await page.getByRole('button',{name:'المزيد'}).click();await page.getByRole('menuitem',{name:'تسجيل عدم الحضور'}).click();await page.getByRole('dialog').getByRole('button',{name:'تأكيد عدم الحضور'}).click();await expect(page.getByRole('alert').last()).toBeVisible()})
test('older orthodontic notes after ten remain reachable without duplicates',async({page})=>{await setup(page);await page.route('**/api/appointments/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/orthodontic-workspace?*',route=>{const p=Number(new URL(route.request().url()).searchParams.get('page'));return fulfill(route,{appointment,orthodonticCase:{id:'case-1',status:'ACTIVE',clinicalProgressStatus:'PREPARATION',diagnosisSummary:'حالة صناعية',version:1},currentVisit:null,diagnostics:[],diagnosticAttachments:[],currentProposal:null,notes:Array.from({length:p===1?10:2},(_,i)=>({id:`note-${(p-1)*10+i+1}`,mainNote:`متابعة صناعية ${(p-1)*10+i+1}`,finalizedAt:'2026-10-18T08:00:00Z',authorDoctorName:'طبيب صناعي',addenda:[]})),pagination:{page:p,limit:10,total:12,hasMore:p===1}})});await page.goto('/doctor/orthodontics/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');await expect(page.getByText('متابعة صناعية 10',{exact:true})).toBeVisible();await page.getByRole('button',{name:'متابعات أقدم'}).click();await expect(page.getByText('متابعة صناعية 12',{exact:true})).toBeVisible();await expect(page.getByText('متابعة صناعية 1',{exact:true})).toHaveCount(1)})
const payment=(method='CASH')=>({id:'payment-1',branchId:'branch-1',reference:'PAY-SYN-1',method,amount:'200.00',occurredAt:'2026-10-19T08:00:00Z',allocations:[{id:'allocation-1',chargeId:'charge-1',amount:'200.00',refundable:'200.00',refunded:'0.00'}]})
test('duplicate reversal request shows the Arabic conflict in the reception dialog', async ({ page }) => {
  await setup(page, ['RECEPTION'])
  await page.route(`**/api/finance/patient-accounts/${patient.id}`, route => fulfill(route, { ...account, payments: [payment()] }))
  await page.route('**/api/finance/requests', route => fulfill(route, { code: 'PAYMENT_REVERSAL_REQUEST_ALREADY_OPEN' }, 409))
  await page.goto(`/patients/${patient.id}?tab=account`)
  await page.getByRole('button', { name: 'طلب عكس التحصيل' }).click()
  const dialog = page.getByRole('dialog', { name: 'طلب عكس تحصيل مسجل بالخطأ' })
  await dialog.getByLabel('سبب الطلب').fill('تصحيح تحصيل مسجل بالخطأ')
  await dialog.getByRole('button', { name: 'إرسال للمراجعة' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('يوجد بالفعل طلب عكس مفتوح لهذا التحصيل.')
})
test('reversal request has mandatory reason and no editable amount',async({page})=>{await setup(page,['RECEPTION']);await page.route(`**/api/finance/patient-accounts/${patient.id}`,route=>fulfill(route,{...account,payments:[payment()]}));let body:Record<string,unknown>|undefined;await page.route('**/api/finance/requests',route=>{body=route.request().postDataJSON();return fulfill(route,{id:'request-1',status:'PENDING'},201)});await page.goto(`/patients/${patient.id}?tab=account`);await page.getByRole('button',{name:'طلب عكس التحصيل'}).click();const d=page.getByRole('dialog');await expect(d.getByRole('spinbutton')).toHaveCount(0);await d.getByLabel('سبب الطلب').fill('تصحيح تحصيل مسجل بالخطأ');await d.getByRole('button',{name:'إرسال للمراجعة'}).click();await expect.poll(()=>body?.type).toBe('PAYMENT_REVERSAL');expect(body).not.toHaveProperty('amount');expect(body).toMatchObject({patientId:patient.id,branchId:'branch-1',paymentId:'payment-1',reason:'تصحيح تحصيل مسجل بالخطأ'});expect(String(body?.idempotencyKey)).toMatch(/^[0-9a-f-]{36}$/);await expect(page.getByRole('button',{name:/اعتماد|تنفيذ الحركة/})).toHaveCount(0)})
test('InstaPay refunds never offer cash payout',async({page})=>{await setup(page);await page.route(`**/api/finance/patient-accounts/${patient.id}`,route=>fulfill(route,{...account,payments:[payment('INSTAPAY')]}));await page.goto(`/patients/${patient.id}?tab=account`);await page.getByRole('button',{name:'استرداد (Refund)',exact:true}).click();const d=page.getByRole('dialog');await expect(d.getByRole('button',{name:'نقدي',exact:true})).toHaveCount(0);await expect(d.getByRole('button',{name:'إنستاباي',exact:true})).toBeVisible()})
test('payment review waits for recovery restore',async({page})=>{await setup(page);let release=()=>{};const wait=new Promise<void>(r=>{release=r});await page.route('**/api/financial-recovery-envelopes',async route=>{await wait;return fulfill(route,[])});await page.goto(`/patients/${patient.id}?tab=account`);await page.getByRole('button',{name:'تسجيل تحصيل',exact:true}).click();await expect(page.getByRole('button',{name:'مراجعة العملية',exact:true})).toBeDisabled();release();await expect(page.getByRole('button',{name:'مراجعة العملية',exact:true})).toBeEnabled()})

for (const { dues, total, below, above } of [
  { dues: ['10.10', '20.20'], total: '30.30', below: '30.29', above: '30.31' },
  { dues: ['0.10', '0.20'], total: '0.30', below: '0.29', above: '0.31' },
]) {
  test(`fractional payment review enables exact ${total} across two selected charges`, async ({ page }) => {
    await setup(page)
    const outstandingCharges = dues.map((remaining, index) => ({
      ...charge, id: `fractional-charge-${index}`, serviceName: `خدمة دفع صناعية ${index + 1}`,
      originalAmount: remaining, effectiveAmount: remaining, remaining,
    }))
    await page.route(`**/api/finance/patient-accounts/${patient.id}`, route => fulfill(route, {
      ...account, outstandingCharges, summary: { ...account.summary, charges: total, remaining: total },
    }))
    await page.goto(`/patients/${patient.id}?tab=account`)
    await page.getByRole('button', { name: 'تسجيل تحصيل', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'مساحة الدفع والتحصيل' })
    const review = dialog.getByRole('button', { name: 'مراجعة العملية', exact: true })
    const amount = dialog.getByRole('textbox', { name: 'المبلغ' })
    await expect(amount).toHaveValue(total)
    await dialog.getByRole('checkbox', { name: /خدمة دفع صناعية 2/ }).check()
    await dialog.getByRole('checkbox', { name: /خدمة دفع صناعية 1/ }).check()
    await expect(review).toBeEnabled()
    await amount.fill(below)
    await expect(review).toBeEnabled()
    for (const invalid of [above, `${dues[0]}1`, '1e-1', '0.00', '10000000000.00']) {
      await amount.fill(invalid)
      await expect(review).toBeDisabled()
      await expect(amount).toHaveValue(invalid)
    }
    await dialog.getByRole('button', { name: 'استخدام كامل المبلغ المتاح' }).click()
    await expect(amount).toHaveValue(total)
    await review.click()
    await expect(dialog.getByRole('heading', { name: 'راجع العملية قبل الحفظ' })).toBeVisible()
    await expect(dialog.getByText(`${total} ج.م`, { exact: true })).toBeVisible()
    await expect(dialog.getByText('خدمة دفع صناعية 1، خدمة دفع صناعية 2')).toBeVisible()
  })
}
test('Checkout reuses Payment Workspace review and external reference',async({page})=>{await setup(page);const ready={...appointment,purpose:'GENERAL_FOLLOW_UP',journeyState:'READY_FOR_CHECKOUT'};await page.route(`**/api/patients/${patient.id}/journey`,route=>fulfill(route,{appointments:[ready],visits:[{id:'visit-1',appointmentId:ready.id,serviceLines:[]}],treatmentPlans:[],timeline:[],account:account.summary}));await page.goto(`/patients/${patient.id}`);await page.getByRole('button',{name:'الحساب / إتمام الخروج'}).click();await page.getByRole('button',{name:'تسجيل دفعة على حساب المريض'}).click();await expect(page.getByRole('dialog',{name:'مساحة الدفع والتحصيل'})).toBeVisible();await page.getByLabel('طريقة الدفع').selectOption('INSTAPAY');await expect(page.getByLabel('المرجع الخارجي')).toBeVisible();await page.getByRole('button',{name:'مراجعة العملية'}).click();await expect(page.getByText('راجع العملية قبل الحفظ')).toBeVisible()})
test('Checkout blocks completion while a previous command remains unresolved',async({page})=>{await setup(page);const ready={...appointment,purpose:'GENERAL_FOLLOW_UP',journeyState:'READY_FOR_CHECKOUT'};await page.route(`**/api/patients/${patient.id}/journey`,route=>fulfill(route,{appointments:[ready],visits:[{id:'visit-1',appointmentId:ready.id,serviceLines:[]}],treatmentPlans:[],timeline:[],account:account.summary}));await page.route('**/api/financial-recovery-envelopes',route=>fulfill(route,[{id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',resourceType:'PATIENT',resourceId:patient.id,branchId:'branch-1',operationType:'PAYMENT',status:'OPEN',context:{},summary:{},expired:false}]));await page.goto(`/patients/${patient.id}`);await page.getByRole('button',{name:'الحساب / إتمام الخروج'}).click();await expect(page.getByRole('button',{name:'استرجاع محاولة التحصيل السابقة'})).toBeVisible();await expect(page.getByRole('button',{name:'إتمام الزيارة',exact:true})).toBeDisabled()})
test('payment restore error blocks review and offers retry',async({page})=>{await setup(page);await page.route('**/api/financial-recovery-envelopes',route=>fulfill(route,{code:'SYNTHETIC_RESTORE_FAILURE'},503));await page.goto(`/patients/${patient.id}?tab=account`);await page.getByRole('button',{name:'تسجيل تحصيل',exact:true}).click();await expect(page.getByRole('button',{name:'مراجعة العملية'})).toBeDisabled();await expect(page.getByRole('alert')).toContainText('لا يمكن تسجيل دفعة جديدة')})
test('no-show hides too-early, arrived and terminal appointments',async({page})=>{await setup(page,['RECEPTION']);const items=[{...appointment,id:'early',doctorName:'طبيب موعد مبكر',plannedStartAt:'2026-10-19T08:50:00Z'},{...appointment,id:'arrived',doctorName:'طبيب مريض وصل',journeyState:'ARRIVED'},{...appointment,id:'terminal',doctorName:'طبيب موعد مكتمل',journeyState:'COMPLETED'},{...appointment,id:'eligible',doctorName:'طبيب موعد مؤهل'}];await page.route('**/api/appointments?*',route=>fulfill(route,{items,counts:{},doctors:[]}));await page.goto('/reception/appointments');await expect(page.getByRole('button',{name:'المزيد'})).toHaveCount(1);await page.getByRole('button',{name:'المزيد'}).click();await expect(page.getByRole('menuitem',{name:'تسجيل عدم الحضور'})).toBeVisible()})
test('unsupported wallet refunds explain policy and cannot submit',async({page})=>{await setup(page);await page.route(`**/api/finance/patient-accounts/${patient.id}`,route=>fulfill(route,{...account,payments:[payment('ELECTRONIC_WALLET')]}));await page.goto(`/patients/${patient.id}?tab=account`);await page.getByRole('button',{name:'استرداد (Refund)',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog.getByText(/مصدر التحصيل غير مدعوم/)).toBeVisible();await dialog.getByLabel('مبلغ الاسترداد').fill('100');await dialog.getByLabel('السبب',{exact:true}).fill('طلب صناعي');await expect(dialog.getByRole('button',{name:'تأكيد الاسترداد النقدي'})).toBeDisabled()})
test('same mounted no-show list becomes eligible at the existing30minute boundary',async({page})=>{
 await setup(page,['RECEPTION']);await page.clock.install({time:new Date('2026-10-19T09:00:00Z')})
 // A pending background auth check prevents an unrelated provider rerender from
 // masking the missing eligibility timer. The last verified scope remains valid.
 let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve});let statusRequests=0
 await page.route('**/api/auth/status',async route=>{statusRequests++;await held;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({success:false,error:{code:'SYNTHETIC_AUTH_DELAY'}})}).catch(()=>{})})
 await page.route('**/api/appointments?*',route=>fulfill(route,{items:[{...appointment,plannedStartAt:'2026-10-19T08:30:05Z'}],counts:{},doctors:[]}));await page.goto('/reception/appointments');await expect(page.getByText(patient.fullName,{exact:true})).toBeVisible();await page.clock.pauseAt(new Date('2026-10-19T09:00:04.500Z'));await expect.poll(()=>statusRequests).toBeGreaterThan(0);await page.clock.runFor(1);await expect(page.getByRole('button',{name:'المزيد'})).toHaveCount(0)
 try{await page.clock.fastForward(1000);await expect(page.getByRole('button',{name:'المزيد'})).toBeVisible();await page.getByRole('button',{name:'المزيد'}).click();await expect(page.getByRole('menuitem',{name:'تسجيل عدم الحضور'})).toBeVisible()}finally{release()}
})

for(const entry of ['profile','today'] as const)for(const decision of ['NO_PRIOR_COMPLETED_EXAM','PRIOR_COMPLETED_EXAM'] as const){
 test(`successful ${entry} check-in preserves explicit ${decision} and sends once`,async({page})=>{
  await setup(page,['RECEPTION']);let current={...appointment};let commands=0;let sent:Record<string,unknown>|undefined
  await page.route('**/api/appointments?*',route=>fulfill(route,{items:[current],counts:{ARRIVED:current.journeyState==='ARRIVED'?1:0},doctors:[]}))
  await page.route(`**/api/patients/${patient.id}/journey`,route=>fulfill(route,{appointments:[current],visits:[],treatmentPlans:[],timeline:[],account:account.summary,bookingContext:{classification:'RETURNING',lastCompletedVisit:null,activeFollowUp:null}}))
  await page.route(`**/api/appointments/${appointment.id}/check-in`,route=>{commands++;sent=route.request().postDataJSON();current={...current,journeyState:'ARRIVED'};return fulfill(route,current)})
  await page.goto(entry==='profile'?`/patients/${patient.id}`:'/reception/today');await page.getByRole('button',{name:'تسجيل الوصول',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'تأكيد تاريخ الكشف الأول'});await expect(dialog).toBeVisible();expect(commands).toBe(0)
  await dialog.getByRole('button',{name:decision==='NO_PRIOR_COMPLETED_EXAM'?/لم يسبق له كشف أول مكتمل/:/تم الكشف الأول سابقًا/}).click();await expect(dialog).toHaveCount(0);await expect(page.getByText('وصل',{exact:true}).first()).toBeVisible();expect(commands).toBe(1);expect(sent).toEqual({expectedVersion:1,initialExamHistoryDecision:decision});await expect(page.getByRole('button',{name:'تسجيل الوصول',exact:true})).toHaveCount(0)
 })
}
