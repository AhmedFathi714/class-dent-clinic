import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'

type Fixture = { branchId:string;patient04:string;patient05:string;patientRequests:string;patientRefund:string;patientBilling:string;billingItemId:string;billingItemTwoId:string;caseId:string;requestCaseId:string;agreementId:string;requestAgreementId:string;serviceIds:string[] }
const fixture=JSON.parse(process.env.FULLSTACK_FIXTURE??'{}') as Fixture
const ownerPassword=process.env.DEV_OWNER_PASSWORD!
const receptionPassword=process.env.DEV_RECEPTION_PASSWORD!
const teamPassword=process.env.DEV_TEAM_PASSWORD!
test.skip(!process.env.FULLSTACK_PHASE,'runs only through the guarded isolated full-stack runner')

async function login(request:APIRequestContext,identifier:string,password:string){const response=await request.post('/api/auth/login',{data:{identifier,password}});expect(response.ok(),await response.text()).toBeTruthy();return(await response.json()).data.accessToken as string}
async function api(request:APIRequestContext,token:string,method:'get'|'post'|'patch',path:string,data?:unknown){const response=await request[method](path,{headers:{Authorization:`Bearer ${token}`},...(data===undefined?{}:{data})});expect(response.ok(),`${method.toUpperCase()} ${path}: ${await response.text()}`).toBeTruthy();return response.status()===204?null:(await response.json()).data}
async function clickAndCapture(page:Page,matcher:(response:Response)=>boolean,click:()=>Promise<void>){const pending=page.waitForResponse(matcher);await click();const response=await pending;expect(response.ok(),`${response.request().method()} ${response.url()}: ${await response.text()}`).toBeTruthy();return(await response.json()).data}
async function visibleAccount(page:Page,patientId:string){await page.goto(`/patients/${patientId}?tab=account`);await expect(page.getByRole('tab',{name:'الحساب والدفع'})).toHaveAttribute('aria-selected','true')}

test('real Finance and orthodontic agreement journey',async({page,browser,request:apiRequest})=>{
  const phase=process.env.FULLSTACK_PHASE
  // INITIAL runs several real financial journeys plus response-loss recovery in sequence.
  // Bound this aggregate scenario separately; individual assertions keep their normal timeouts.
  if(phase==='INITIAL')test.setTimeout(60_000)
  const browserNow=process.env.FULLSTACK_NOW_ISO
  expect(browserNow).toBeTruthy()
  await page.addInitScript({content:`{const RealDate=Date;const fixed=RealDate.parse(${JSON.stringify(browserNow)});class ControlledDate extends RealDate{constructor(...args){super(...(args.length?args:[fixed]))}static now(){return RealDate.now()}}globalThis.Date=ControlledDate}`})
  await login(page.request,'reception',receptionPassword)
  const reception=await login(apiRequest,'reception',receptionPassword)
  if(phase==='INITIAL'){
    const receptionIdentity=await api(page.request,reception,'get','/api/auth/me')
    expect(receptionIdentity.permissions).toContain('treatment_billing.activate')
    const billingJourney=await api(page.request,reception,'get',`/api/patients/${fixture.patientBilling}/journey`)
    expect(billingJourney.treatmentPlans).toEqual(expect.arrayContaining([expect.objectContaining({financialActivationType:'ORDINARY_TREATMENT',items:expect.arrayContaining([expect.objectContaining({id:fixture.billingItemId,estimatedCost:'2500.00',billingUnit:null}),expect.objectContaining({id:fixture.billingItemTwoId,estimatedCost:'500.00',billingUnit:null})])})]))
    const billingContext=await browser.newContext(),billingPage=await billingContext.newPage()
    await login(billingPage.request,'reception',receptionPassword)
    await visibleAccount(billingPage,fixture.patientBilling)
    await expect(billingPage.getByText('اتفاقات العلاج العادي المعتمدة')).toHaveCount(0)
    await expect(billingPage.getByText('علاجات في انتظار قبول المريض وشروط السداد')).toBeVisible()
    await billingPage.getByText('Synthetic ordinary accepted treatment',{exact:true}).locator('..').locator('..').getByRole('button',{name:'تسجيل القبول وشروط السداد'}).click()
    const billingDialog=billingPage.getByRole('dialog')
    await expect(billingDialog.getByLabel('السعر المعتمد حاليًا من الكتالوج')).toHaveValue('2500.00')
    await expect(billingDialog.getByLabel('السعر المعتمد حاليًا من الكتالوج')).toHaveAttribute('readonly','')
    await billingDialog.getByText('مقدم والباقي في تاريخ متفق عليه').click()
    await billingDialog.getByLabel('المقدم').fill('1000')
    await billingDialog.getByLabel('تاريخ الاستحقاق').fill('2026-10-21')
    const billingUnit=await clickAndCapture(billingPage,(response)=>response.url().endsWith(`/api/treatment-billing/items/${fixture.billingItemId}/activate`)&&response.request().method()==='POST',()=>billingDialog.getByRole('button',{name:'تأكيد القبول والتفعيل'}).click())
    expect(billingUnit.agreedTotal).toBe('2500.00')
    let projectedAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientBilling}`),projectedUnit=projectedAccount.ordinaryTreatmentAgreements.find((unit:{id:string})=>unit.id===billingUnit.id)
    expect(projectedUnit).toMatchObject({agreedTotal:'2500.00',netSettled:'0.00',agreementRemaining:'2500.00',currentlyCollectible:'1000.00',futureTerms:'1500.00'})
    await expect(billingPage.getByText('اتفاقات العلاج العادي المعتمدة')).toBeVisible()
    let firstSummary=billingPage.getByRole('region',{name:'اتفاق علاج Synthetic ordinary accepted treatment'})
    await expect(firstSummary).toContainText('إجمالي السعر المتفق عليه');await expect(firstSummary).toContainText('المطلوب تحصيله الآن');await expect(firstSummary).toContainText('شروط مستقبلية لم تستحق')
    await billingPage.getByText('Synthetic second approved treatment',{exact:true}).locator('..').locator('..').getByRole('button',{name:'تسجيل القبول وشروط السداد'}).click()
    const secondDialog=billingPage.getByRole('dialog');await expect(secondDialog.getByLabel('السعر المعتمد حاليًا من الكتالوج')).toHaveValue('500.00')
    await clickAndCapture(billingPage,(response)=>response.url().endsWith(`/api/treatment-billing/items/${fixture.billingItemTwoId}/activate`)&&response.request().method()==='POST',()=>secondDialog.getByRole('button',{name:'تأكيد القبول والتفعيل'}).click())
    await billingPage.reload();await expect(billingPage.getByRole('button',{name:'تسجيل القبول وشروط السداد'})).toHaveCount(0);await expect(billingPage.getByRole('region',{name:/اتفاق علاج/})).toHaveCount(2)
    firstSummary=billingPage.getByRole('region',{name:'اتفاق علاج Synthetic ordinary accepted treatment'});await expect(firstSummary).toContainText('لم يستحق بعد')
    await billingPage.getByRole('button',{name:'تسجيل تحصيل'}).click();const agreementPayment=billingPage.getByRole('dialog')
    await agreementPayment.locator('label').filter({hasText:'Synthetic ordinary accepted treatment'}).getByRole('checkbox').check()
    await agreementPayment.getByLabel('المبلغ').fill('1000');await agreementPayment.getByLabel('طريقة الدفع').selectOption('CARD');await agreementPayment.getByLabel('المرجع الخارجي').fill('SYNTHETIC-AGREEMENT-UPFRONT')
    await agreementPayment.getByRole('button',{name:'مراجعة العملية'}).click();await agreementPayment.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await expect(agreementPayment.getByRole('heading',{name:'تم تسجيل الدفعة بنجاح.'})).toBeVisible();await agreementPayment.locator('[data-dialog-footer]').getByRole('button',{name:'إغلاق',exact:true}).click()
    projectedAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientBilling}`);projectedUnit=projectedAccount.ordinaryTreatmentAgreements.find((unit:{id:string})=>unit.id===billingUnit.id);expect(projectedUnit).toMatchObject({agreedTotal:'2500.00',netSettled:'1000.00',agreementRemaining:'1500.00',currentlyCollectible:'0.00',futureTerms:'1500.00'})
    await billingPage.reload();firstSummary=billingPage.getByRole('region',{name:'اتفاق علاج Synthetic ordinary accepted treatment'});await expect(firstSummary).toContainText('تمت التسوية');await expect(firstSummary).toContainText('لم يستحق بعد');await billingContext.close()
    const ownerContext=await browser.newContext();await ownerContext.addInitScript({content:`{const RealDate=Date;const fixed=RealDate.parse(${JSON.stringify(browserNow)});class ControlledDate extends RealDate{constructor(...args){super(...(args.length?args:[fixed]))}static now(){return RealDate.now()}}globalThis.Date=ControlledDate}`});const ownerAccountPage=await ownerContext.newPage();await login(ownerAccountPage.request,'owner',ownerPassword);await visibleAccount(ownerAccountPage,fixture.patientBilling);await expect(ownerAccountPage.getByRole('region',{name:/اتفاق علاج/})).toHaveCount(2);await expect(ownerAccountPage.getByRole('region',{name:'اتفاق علاج Synthetic ordinary accepted treatment'})).toContainText('شروط مستقبلية لم تستحق');if(process.env.FULLSTACK_AGREEMENT_SCREENSHOT)await ownerAccountPage.screenshot({path:process.env.FULLSTACK_AGREEMENT_SCREENSHOT,fullPage:true});await ownerAccountPage.close()

    const cashCredit=await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patient04,branchId:fixture.branchId,amount:'500.00',method:'CASH',idempotencyKey:'fs-task04-cash-credit'})
    const refundableInstaPayCredit=await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patient04,branchId:fixture.branchId,amount:'400.00',method:'INSTAPAY',externalReference:'SYNTHETIC-FS-INSTAPAY',idempotencyKey:'fs-task04-instapay-credit'})
    let account=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient04}`)
    expect(account.summary.credit).toBe('900.00')
    await api(page.request,reception,'post','/api/finance/prepayment-applications',{patientId:fixture.patient04,branchId:fixture.branchId,amount:'300.00',sources:[{creditId:cashCredit.id,amount:'300.00'}],allocations:[{chargeId:account.outstandingCharges[0].id,amount:'300.00'}],idempotencyKey:'fs-task04-credit-application'})
    const owner=await login(apiRequest,'owner',ownerPassword)
    const request=await api(page.request,reception,'post','/api/finance/requests',{type:'CREDIT_REFUND',patientId:fixture.patient04,branchId:fixture.branchId,creditId:refundableInstaPayCredit.id,amount:'100.00',method:'INSTAPAY',reason:'Synthetic full-stack refund',idempotencyKey:'fs-task04-refund-request'})
    account=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(account.summary.credit).toBe('600.00')
    const ownerReviewPage=await ownerContext.newPage()
    await ownerReviewPage.goto('/reception/accounts?tab=finance-requests')
    const requestRow=ownerReviewPage.getByText('Synthetic full-stack refund').locator('xpath=ancestor::div[contains(@class,"grid")][1]')
    await requestRow.getByRole('button',{name:'اعتماد الطلب فقط'}).click()
    let requestDialog=ownerReviewPage.getByRole('dialog')
    await expect(requestDialog.getByText('Synthetic Finance Gate Patient')).toBeVisible()
    await expect(requestDialog.getByText('100.00 ج.م')).toBeVisible()
    await expect(requestDialog.getByText('Synthetic full-stack refund')).toBeVisible()
    await expect(requestDialog.getByText('الاعتماد لا يعيد المال ولا يغيّر الرصيد')).toBeVisible()
    const stillPending=await api(apiRequest,owner,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patient04}`);expect(stillPending).toHaveLength(1)
    const approved=await clickAndCapture(ownerReviewPage,(response)=>response.url().endsWith(`/api/finance/requests/${request.id}/approve`)&&response.request().method()==='POST',()=>requestDialog.getByRole('button',{name:'اعتماد الطلب فقط'}).click())
    account=await api(apiRequest,owner,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(account.summary.credit).toBe('600.00')
    await ownerReviewPage.getByRole('button',{name:'تسجيل نتيجة تحويل InstaPay'}).click()
    let externalDialog=ownerReviewPage.getByRole('dialog')
    const externalSettlementLocal=await ownerReviewPage.evaluate((iso)=>{const instant=new Date(iso);return new Date(instant.getTime()-instant.getTimezoneOffset()*60_000).toISOString().slice(0,16)},'2026-10-15T09:00:00.000Z')
    await externalDialog.getByLabel('مرجع التحويل / Transaction ID').fill('SYNTHETIC-FS-INSTAPAY-REFUND')
    await externalDialog.getByLabel('التاريخ والوقت').fill(externalSettlementLocal)
    await externalDialog.getByLabel('معرّف المستلم').fill('01000000741')
    await externalDialog.getByLabel('معرّف حساب الإرسال').fill('SYNTHETIC-OWNER-INSTAPAY')
    await externalDialog.getByText('أقر بصفتي Owner').click()
    await clickAndCapture(ownerReviewPage,(response)=>response.url().endsWith(`/api/finance/requests/${request.id}/external-settlements`)&&response.request().method()==='POST',()=>externalDialog.getByRole('button',{name:'حفظ بدون ترحيل مالي'}).click())
    account=await api(apiRequest,owner,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(account.summary.credit).toBe('600.00')
    await ownerReviewPage.getByRole('button',{name:'مطابقة كشف InstaPay'}).click()
    externalDialog=ownerReviewPage.getByRole('dialog')
    await externalDialog.getByLabel('مرجع كشف الحساب').fill('SYNTHETIC-FS-STATEMENT-REFUND')
    await externalDialog.getByLabel('التاريخ والوقت').fill(externalSettlementLocal)
    await clickAndCapture(ownerReviewPage,(response)=>response.url().endsWith(`/api/finance/requests/${request.id}/external-settlements/reconcile`)&&response.request().method()==='POST',()=>externalDialog.getByRole('button',{name:'حفظ بدون ترحيل مالي'}).click())
    await ownerReviewPage.getByRole('button',{name:'ترحيل الاسترداد المؤكد'}).click()
    requestDialog=ownerReviewPage.getByRole('dialog')
    await expect(requestDialog.getByText('هذا ليس تحققًا آليًا من InstaPay')).toBeVisible()
    const executed=await clickAndCapture(ownerReviewPage,(response)=>response.url().endsWith(`/api/finance/requests/${request.id}/execute`)&&response.request().method()==='POST',()=>requestDialog.getByRole('button',{name:'تنفيذ الاسترداد'}).click())
    const replay=await api(apiRequest,owner,'post',`/api/finance/requests/${request.id}/execute`,{version:approved.request_version});expect(replay.resulting_entity_id).toBe(executed.resulting_entity_id)
    await ownerReviewPage.close()
    account=await api(page.request,owner,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(account.summary.credit).toBe('500.00')
    let daily=await api(page.request,owner,'get',`/api/finance/daily-summary?date=2026-10-15&branchId=${fixture.branchId}`)
    expect(daily).toMatchObject({prepayments:'900.00',creditApplied:'300.00',cashPrepayments:'500.00',creditRefunds:'100.00',expectedPhysicalCash:'500.00'})
    await visibleAccount(page,fixture.patient04);await expect(page.getByText(/متاح 500\.00 ج\.م/)).toBeVisible();await expect(page.getByRole('tab',{name:'ملخص المريض'})).toBeVisible();await expect(page.getByRole('tab',{name:'الحساب والدفع'})).toBeVisible();await expect(page.getByRole('tab',{name:'المستندات والطباعة'})).toBeVisible();await page.getByRole('button',{name:'تسجيل تحصيل'}).click();let paymentDialog=page.getByRole('dialog');await expect(page.getByRole('heading',{name:'مساحة الدفع والتحصيل'})).toBeVisible();await expect(page.getByRole('button',{name:'تحصيل مقابل خدمة'})).toBeVisible();await expect(paymentDialog.getByRole('button',{name:'استلام دفعة مقدمة'})).toBeVisible();await paymentDialog.getByRole('checkbox').first().check();await paymentDialog.getByLabel('المبلغ').fill('1.00');await paymentDialog.getByLabel('طريقة الدفع').selectOption('CARD');await paymentDialog.getByLabel('المرجع الخارجي').fill('SYNTHETIC-UI-CARD');await paymentDialog.getByRole('button',{name:'مراجعة العملية'}).click();await page.route('**/api/financial-recovery-envelopes/*/execute',async route=>{const committed=await route.fetch();expect(committed.ok()).toBe(true);await route.abort('failed')},{times:1});await paymentDialog.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await expect(paymentDialog.getByRole('heading',{name:'حالة العملية غير مؤكدة'})).toBeVisible();const recoveryStorage=await page.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage))),storageKeys=Object.keys(recoveryStorage),workspaceKeys=storageKeys.filter(key=>key.startsWith('classdent:active-workspace:'));expect(storageKeys.filter(key=>!key.startsWith('classdent:active-workspace:'))).toEqual(['classdent:financial-recovery-envelope-ids']);expect(workspaceKeys).toHaveLength(1);expect(recoveryStorage[workspaceKeys[0]]).toBe('RECEPTION');expect(JSON.stringify(recoveryStorage)).not.toContain('SYNTHETIC-UI-CARD');expect(JSON.stringify(recoveryStorage)).not.toContain('1.00');await page.reload();await page.getByRole('button',{name:'تسجيل تحصيل'}).click();paymentDialog=page.getByRole('dialog');await expect(paymentDialog.getByRole('heading',{name:'حالة العملية غير مؤكدة'})).toBeVisible();await paymentDialog.getByRole('button',{name:'التحقق من العملية'}).click();await expect(paymentDialog.getByRole('heading',{name:'تم تسجيل الدفعة بنجاح.'})).toBeVisible();await expect(paymentDialog.getByText(/باقي على المريض/)).toBeVisible();await paymentDialog.locator('[data-dialog-footer]').getByRole('button',{name:'إغلاق',exact:true}).click();await page.reload();const correctionPage=await ownerContext.newPage();await visibleAccount(correctionPage,fixture.patient04);await expect(correctionPage.getByText(/PAY-\d+ · المرجع الحالي: SYNTHETIC-UI-CARD$/)).toBeVisible();await correctionPage.getByRole('button',{name:'تصحيح المرجع'}).first().click();const correctionDialog=correctionPage.getByRole('dialog');await correctionDialog.getByLabel('المرجع الصحيح').fill('SYNTHETIC-UI-CARD-CORRECTED');await correctionDialog.getByLabel('سبب التصحيح').fill('Synthetic full-stack metadata correction');await correctionDialog.getByRole('button',{name:'تأكيد التصحيح'}).click();await expect(correctionPage.getByText(/PAY-\d+ · المرجع الحالي: SYNTHETIC-UI-CARD-CORRECTED$/)).toBeVisible();const deactivationPage=await ownerContext.newPage();await deactivationPage.goto(`/patients/${fixture.patient04}`);await deactivationPage.getByRole('button',{name:'إجراءات أخرى'}).click();await deactivationPage.getByRole('menuitem',{name:'تعطيل الملف'}).click();const deactivationDialog=deactivationPage.getByRole('dialog');await deactivationDialog.getByLabel('السبب').fill('Synthetic credit safety attempt');const deactivationResponse=deactivationPage.waitForResponse((response)=>response.url().endsWith(`/api/patients/${fixture.patient04}/deactivate`)&&response.request().method()==='POST');await deactivationDialog.getByRole('button',{name:'تعطيل الملف',exact:true}).click();const blockedDeactivation=await deactivationResponse;expect(blockedDeactivation.status()).toBe(409);await expect(deactivationPage.getByRole('alert')).toContainText('500.00 ج.م رصيد مقدم متاح');expect((await api(apiRequest,owner,'get',`/api/patients/${fixture.patient04}`)).status).toBe('ACTIVE');await deactivationPage.close()

    await page.goto('/reception/accounts')
    await page.getByRole('button',{name:'مصروف جديد'}).click()
    let expenseDialog=page.getByRole('dialog')
    await expenseDialog.getByLabel('المبلغ').fill('7.00')
    await expenseDialog.getByLabel('تصنيف المصروف').selectOption({index:1})
    await expenseDialog.getByLabel('المدفوع إليه (اختياري)').fill('Synthetic Batch 05 payee')
    await expenseDialog.getByLabel('وصف المصروف (مطلوب لتصنيف أخرى)').fill('Synthetic recovered expense')
    await expenseDialog.getByLabel('وسيلة الدفع').selectOption('CARD')
    await page.route('**/api/financial-recovery-envelopes/*/execute',async route=>{const committed=await route.fetch();expect(committed.ok(),await committed.text()).toBe(true);await route.abort('failed')},{times:1})
    await expenseDialog.getByRole('button',{name:'حفظ'}).click()
    await expect(expenseDialog.getByText('نتيجة العملية محتاجة تأكيد')).toBeVisible()
    await expenseDialog.getByRole('button',{name:'إغلاق مؤقتًا'}).click()
    await page.reload()
    await page.getByRole('button',{name:'مصروف جديد'}).click()
    expenseDialog=page.getByRole('dialog')
    await expect(expenseDialog.getByText('نتيجة العملية محتاجة تأكيد')).toBeVisible()
    await expenseDialog.getByRole('button',{name:'التحقق من النتيجة'}).click()
    await expect(expenseDialog).toHaveCount(0,{timeout:5000})
    const recoveredExpenses=await api(apiRequest,reception,'get',`/api/finance/expenses?date=2026-10-15&branchId=${fixture.branchId}`)
    expect(recoveredExpenses.filter((row:{paid_to:string|null;amount:string})=>row.paid_to==='Synthetic Batch 05 payee'&&row.amount==='7.00')).toHaveLength(1)

    const cashMovementPage=await ownerContext.newPage();await cashMovementPage.goto('/reception/accounts');await cashMovementPage.getByRole('button',{name:'حركة خزنة'}).click();const cashMovementDialog=cashMovementPage.getByRole('dialog');await cashMovementDialog.getByLabel('المبلغ').fill('5.00');await cashMovementDialog.getByLabel('السبب').fill('Synthetic Batch 05 stable cash intent');const cashMovementResponse=cashMovementPage.waitForResponse((response)=>response.url().includes('/api/financial-recovery-envelopes/')&&response.url().endsWith('/verify')&&response.request().method()==='POST');await cashMovementDialog.getByRole('button',{name:'حفظ'}).click();expect((await cashMovementResponse).ok()).toBe(true);await expect(cashMovementDialog).toHaveCount(0,{timeout:5000});const recoveredMovements=await api(apiRequest,owner,'get',`/api/finance/cash-movements?date=2026-10-15&branchId=${fixture.branchId}`);expect(recoveredMovements.filter((row:{reason:string;amount:string})=>row.reason==='Synthetic Batch 05 stable cash intent'&&row.amount==='5.00')).toHaveLength(1);await cashMovementPage.close();await ownerContext.close();await visibleAccount(page,fixture.patient04);await expect(page.getByText(/متاح 500\.00 ج\.م/)).toBeVisible()

    await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patient05,branchId:fixture.branchId,amount:'5000.00',method:'CASH',idempotencyKey:'fs-task05-down-credit'})
    const activationOwner=owner
    let agreements=await api(page.request,activationOwner,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`),agreement=agreements.agreements[0]
    expect(agreement).toMatchObject({id:fixture.agreementId,status:'ACTIVE',acceptancePolicyStatus:'LEGACY_WORKFLOW'})
    expect(agreement).toMatchObject({agreedTotal:'17000.00',netSettled:'0.00',remaining:'17000.00',dueNow:'5000.00',futureRemaining:'12000.00'})
    const patientAccount=await api(page.request,activationOwner,'get',`/api/finance/patient-accounts/${fixture.patient05}`)
    const down=agreement.obligations.find((row:{type:string})=>row.type==='DOWN_PAYMENT')
    const settlementReception=reception
    await api(page.request,settlementReception,'post','/api/finance/prepayment-applications',{patientId:fixture.patient05,branchId:fixture.branchId,amount:'5000.00',sources:[{creditId:patientAccount.credits[0].id,amount:'5000.00'}],allocations:[{chargeId:down.chargeId,amount:'5000.00'}],idempotencyKey:'fs-task05-down-application'})
    agreements=await api(page.request,settlementReception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`);agreement=agreements.agreements[0]
    expect(agreement).toMatchObject({netSettled:'5000.00',remaining:'12000.00',dueNow:'0.00',futureRemaining:'12000.00'})
    daily=await api(page.request,settlementReception,'get',`/api/finance/daily-summary?date=2026-10-15&branchId=${fixture.branchId}`)
    expect(daily).toMatchObject({prepayments:'5900.00',creditApplied:'5300.00',cashPrepayments:'5500.00',expectedPhysicalCash:'5505.00'})
    await visibleAccount(page,fixture.patient05);await expect(page.getByText('اتفاق التقويم والأقساط')).toBeVisible();await expect(page.getByText(agreement.agreementNumber)).toBeVisible();await expect(page.getByText('إجمالي الاتفاق')).toBeVisible();await expect(page.getByText('طلبات الاعتماد المالية')).toHaveCount(0);await page.getByRole('button',{name:'تسديد مبكر للقسط'}).click();const installmentDialog=page.getByRole('dialog');await expect(installmentDialog.getByLabel('المبلغ')).toHaveValue('1000.00');await expect(installmentDialog.getByRole('checkbox',{checked:true})).toHaveCount(1);await installmentDialog.getByLabel('إغلاق',{exact:true}).click();await page.reload();await expect(page.getByText(agreement.agreementNumber)).toBeVisible()

    const requestAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientRequests}`);expect(requestAccount.outstandingCharges).toHaveLength(20);expect(await api(page.request,reception,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRequests}`)).toHaveLength(0)
    const requestDownPayment=requestAccount.outstandingCharges.find((charge:{installmentType:string})=>charge.installmentType==='DOWN_PAYMENT');expect(requestDownPayment).toBeTruthy();const requestPaymentIds=new Set(requestAccount.payments.map((payment:{id:string})=>payment.id))
    await visibleAccount(page,fixture.patientRequests);await expect(page.getByText('طلبات الاعتماد المالية')).toHaveCount(0);await expect(page.getByText('20 طلب')).toHaveCount(0)
    const realRequest=await api(page.request,reception,'post','/api/finance/requests',{type:'DISCOUNT',patientId:fixture.patientRequests,branchId:fixture.branchId,chargeId:requestAccount.outstandingCharges[0].id,amount:'25.00',reason:'Synthetic real approval request',idempotencyKey:'fs-request-semantics-one'})
    await page.reload();await expect(page.getByText('خصم · ٢٥٫٠٠ ج.م')).toHaveCount(0);await expect(page.getByText(new RegExp(realRequest.id.slice(0,8)))).toHaveCount(0);const ownerPendingRequests=await api(page.request,owner,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRequests}`);expect(ownerPendingRequests).toEqual([expect.objectContaining({id:realRequest.id})])

    const exactCredit=await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patientRefund,branchId:fixture.branchId,amount:'9700.00',method:'CASH',idempotencyKey:'fs-exact-refund-credit'})
    const crossMethod=await page.request.post('/api/finance/requests',{headers:{Authorization:`Bearer ${reception}`},data:{type:'CREDIT_REFUND',patientId:fixture.patientRefund,branchId:fixture.branchId,creditId:exactCredit.id,amount:'9700.00',method:'CARD',reason:'Synthetic unsupported payout rejection',idempotencyKey:'fs-exact-refund-cross-method'}});expect(crossMethod.status()).toBe(409);expect((await crossMethod.json()).error.code).toBe('REFUND_METHOD_NOT_ALLOWED')
    await visibleAccount(page,fixture.patientRefund);await expect(page.getByText(/متاح 9700\.00 ج\.م/).first()).toBeVisible();await page.getByRole('button',{name:'طلب استرداد رصيد'}).click();const refundDialog=page.getByRole('dialog');await expect(refundDialog.getByRole('button',{name:'نقدي'})).toBeVisible();await expect(refundDialog.getByRole('button',{name:'إنستاباي'})).toHaveCount(0);await expect(refundDialog.getByRole('button',{name:/بطاقة|تحويل بنكي|محفظة/})).toHaveCount(0);await expect(refundDialog.getByRole('combobox')).toHaveCount(0);await refundDialog.getByLabel('المبلغ').fill('9700');await refundDialog.getByLabel('السبب').fill('Synthetic approved cash refund');await refundDialog.getByRole('button',{name:'إرسال للمراجعة'}).click();await expect(refundDialog).toHaveCount(0)
    const exactRequests=await api(page.request,reception,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRefund}`);expect(exactRequests).toHaveLength(0);const ownerExactRequests=await api(page.request,owner,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRefund}`);expect(ownerExactRequests).toHaveLength(1);const exactAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientRefund}`);expect(exactAccount.summary.credit).toBe('9700.00')

    const isolated=await browser.newContext(),callPage=await isolated.newPage(),callToken=await login(callPage.request,'callcenter',teamPassword)
    const financial=await callPage.request.get(`/api/finance/patient-accounts/${fixture.patient05}`,{headers:{Authorization:`Bearer ${callToken}`}});expect(financial.status()).toBe(403)
    const agreementPrivacy=await callPage.request.get(`/api/orthodontic-agreements/patients/${fixture.patient05}`,{headers:{Authorization:`Bearer ${callToken}`}});expect(agreementPrivacy.status()).toBe(403)
    await callPage.goto(`/patients/${fixture.patient05}`);await expect(callPage.getByRole('tab',{name:'الحساب والدفع'})).toHaveCount(0);await expect(callPage.getByRole('tab',{name:'العلاج والمتابعات'})).toHaveCount(0);await isolated.close()
    const closeOwner=owner
    daily=await api(page.request,closeOwner,'get',`/api/finance/daily-summary?date=2026-10-15&branchId=${fixture.branchId}`)
    await api(page.request,closeOwner,'post','/api/finance/cash-days/close',{branchId:fixture.branchId,date:'2026-10-15',actualCountedCash:daily.expectedPhysicalCash})
    const beforeTimeoutAccount=await api(page.request,closeOwner,'get',`/api/finance/patient-accounts/${fixture.patient04}`)
    await visibleAccount(page,fixture.patient04);await page.getByRole('button',{name:'تسجيل تحصيل'}).click();await expect(page.getByText(/اليومية النقدية مغلقة/)).toBeVisible();await expect(page.getByRole('dialog').getByRole('button',{name:'فتح اليومية'})).toHaveCount(0);await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await expect(page.getByRole('dialog').getByRole('button',{name:'مراجعة العملية'})).toBeVisible();await page.getByRole('dialog').getByRole('button',{name:'إغلاق',exact:true}).click()
    await page.getByRole('button',{name:'تسجيل تحصيل'}).click();const timeoutDialog=page.getByRole('dialog');await timeoutDialog.getByRole('checkbox').first().check();await timeoutDialog.getByLabel('المبلغ').fill('1.00');await timeoutDialog.getByLabel('طريقة الدفع').selectOption('CARD');await timeoutDialog.getByRole('button',{name:'مراجعة العملية'}).click();await page.route('**/api/financial-recovery-envelopes/*/execute',route=>route.abort('failed'),{times:1});await timeoutDialog.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await expect(timeoutDialog.getByRole('heading',{name:'حالة العملية غير مؤكدة'})).toBeVisible();await timeoutDialog.getByRole('button',{name:'التحقق من العملية'}).click();await expect(timeoutDialog.getByText('لسه مش قادرين نأكد النتيجة. ما تنشئش عملية جديدة، وجرّب التحقق بعد استقرار الاتصال.')).toBeVisible();const afterTimeoutOwner=owner;const afterTimeoutAccount=await api(page.request,afterTimeoutOwner,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(afterTimeoutAccount.payments).toHaveLength(beforeTimeoutAccount.payments.length)

    await api(page.request,afterTimeoutOwner,'post','/api/finance/cash-days/reopen',{branchId:fixture.branchId,date:'2026-10-15',reason:'Synthetic delayed-response scope test'})
    await visibleAccount(page,fixture.patientBilling);await page.getByRole('button',{name:'تسجيل تحصيل'}).click();const delayedConflictDialog=page.getByRole('dialog');await delayedConflictDialog.getByRole('checkbox').first().check();await delayedConflictDialog.getByLabel('المبلغ').fill('1.00');await delayedConflictDialog.getByLabel('طريقة الدفع').selectOption('CARD');await delayedConflictDialog.getByRole('button',{name:'مراجعة العملية'}).click()
    let releaseDelayedConflict!:()=>void;let confirmConflictRequest!:()=>void;let confirmConflictReleased!:()=>void
    const delayedConflict=new Promise<void>((resolve)=>{releaseDelayedConflict=resolve}),conflictRequested=new Promise<void>((resolve)=>{confirmConflictRequest=resolve}),conflictReleased=new Promise<void>((resolve)=>{confirmConflictReleased=resolve})
    await page.route('**/api/financial-recovery-envelopes/*/execute',async route=>{confirmConflictRequest();await delayedConflict;await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({success:false,error:{code:'IDEMPOTENCY_KEY_REUSE',message:'Synthetic delayed conflict'}})}).catch(()=>undefined);confirmConflictReleased()},{times:1})
    await delayedConflictDialog.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await conflictRequested;await visibleAccount(page,fixture.patient05);releaseDelayedConflict();await conflictReleased;await expect(page).toHaveURL(new RegExp(`/patients/${fixture.patient05}`));await expect(page.getByText('العملية دي اتسجلت قبل كده ببيانات مختلفة. راجع العملية الموجودة قبل ما تكمل.')).toHaveCount(0);await expect(page.getByRole('heading',{name:'حالة العملية غير مؤكدة'})).toHaveCount(0)
    await visibleAccount(page,fixture.patientRequests);await page.getByRole('button',{name:'تسجيل تحصيل'}).click();const switchedPatientDialog=page.getByRole('dialog');await switchedPatientDialog.locator('label').filter({hasText:'الدفعة المقدمة'}).getByRole('checkbox').check();await switchedPatientDialog.getByLabel('المبلغ').fill('1.00');await switchedPatientDialog.getByLabel('طريقة الدفع').selectOption('CARD');await switchedPatientDialog.getByRole('button',{name:'مراجعة العملية'}).click()
    let releaseDelayedResponse!:()=>void;let confirmCommitted!:()=>void
    const delayedResponse=new Promise<void>((resolve)=>{releaseDelayedResponse=resolve}),committed=new Promise<void>((resolve)=>{confirmCommitted=resolve})
    await page.route('**/api/financial-recovery-envelopes/*/execute',async route=>{const response=await route.fetch();expect(response.ok(),await response.text()).toBe(true);confirmCommitted();await delayedResponse;await route.fulfill({response}).catch(()=>undefined)},{times:1})
    await switchedPatientDialog.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await committed
    await visibleAccount(page,fixture.patient05);releaseDelayedResponse();await expect(page).toHaveURL(new RegExp(`/patients/${fixture.patient05}`));await expect(page.getByRole('heading',{name:'تم تسجيل الدفعة بنجاح.'})).toHaveCount(0);await expect(page.getByRole('heading',{name:'حالة العملية غير مؤكدة'})).toHaveCount(0)
    await visibleAccount(page,fixture.patientRequests);await page.getByRole('button',{name:'تسجيل تحصيل'}).click();const recoverSwitchedPatient=page.getByRole('dialog');await expect(recoverSwitchedPatient.getByRole('heading',{name:'حالة العملية غير مؤكدة'})).toBeVisible();await recoverSwitchedPatient.getByRole('button',{name:'التحقق من العملية'}).click();await expect(recoverSwitchedPatient.getByRole('heading',{name:'تم تسجيل الدفعة بنجاح.'})).toBeVisible();await recoverSwitchedPatient.locator('[data-dialog-footer]').getByRole('button',{name:'إغلاق',exact:true}).click()
    const recoveredRequestAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientRequests}`);const recoveredPayment=recoveredRequestAccount.payments.find((payment:{id:string})=>!requestPaymentIds.has(payment.id));expect(recoveredPayment).toBeTruthy();expect(recoveredPayment.allocations).toEqual([expect.objectContaining({chargeId:requestDownPayment.id,amount:'1.00'})])
    return
  }

  const collection=await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`),agreement=collection.agreements[0]
  expect(agreement.dueNow).toBe('1000.00')
  const monthly=agreement.obligations.filter((row:{type:string})=>row.type==='MONTHLY_INSTALLMENT')
  const owner=await login(apiRequest,'owner',ownerPassword)
  await api(page.request,owner,'post','/api/finance/cash-days/open',{branchId:fixture.branchId,date:'2026-11-30',openingCash:'9800.00'})
  const beforeCashPayment=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient05}`),beforeCashPaymentIds=new Set(beforeCashPayment.payments.map((row:{id:string})=>row.id))
  await visibleAccount(page,fixture.patient05);await page.getByRole('button',{name:'تسجيل تحصيل'}).click();const cashPaymentDialog=page.getByRole('dialog');await cashPaymentDialog.getByRole('checkbox',{name:new RegExp(`^${monthly[0].label} اتفاق`)}).check();await cashPaymentDialog.getByLabel('المبلغ').fill('400.00');await cashPaymentDialog.getByLabel('طريقة الدفع').selectOption('CASH');await cashPaymentDialog.getByRole('button',{name:'مراجعة العملية'}).click();await cashPaymentDialog.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await expect(cashPaymentDialog.getByRole('heading',{name:'تم تسجيل الدفعة بنجاح.'})).toBeVisible();await cashPaymentDialog.locator('[data-dialog-footer]').getByRole('button',{name:'إغلاق',exact:true}).click();const afterCashPayment=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient05}`),refundableCashPayment=afterCashPayment.payments.find((row:{id:string;method:string})=>!beforeCashPaymentIds.has(row.id)&&row.method==='CASH');expect(refundableCashPayment).toBeTruthy();if(!refundableCashPayment)throw new Error('Browser CASH payment was not posted');expect(refundableCashPayment.allocations).toEqual([expect.objectContaining({chargeId:monthly[0].chargeId,amount:'400.00'})])
  await api(page.request,reception,'post','/api/finance/payments',{patientId:fixture.patient05,branchId:fixture.branchId,amount:'700.00',method:'BANK_TRANSFER',externalReference:'SYNTHETIC-FS-EARLY',allocations:[{chargeId:monthly[0].chargeId,amount:'600.00'},{chargeId:monthly[1].chargeId,amount:'100.00'}],idempotencyKey:'fs-task05-early-payment'})
  let updated=(await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0]
  expect(updated).toMatchObject({netSettled:'6100.00',remaining:'10900.00',dueNow:'0.00'})
  const account=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient05}`),allocation=account.payments.find((row:{id:string})=>row.id===refundableCashPayment.id).allocations[0]
  const refundRequest=await api(page.request,reception,'post','/api/finance/requests',{type:'PAYMENT_REFUND',patientId:fixture.patient05,branchId:fixture.branchId,paymentId:refundableCashPayment.id,amount:'100.00',method:'CASH',allocations:[{paymentAllocationId:allocation.id,amount:'100.00'}],reason:'Synthetic installment refund',idempotencyKey:'fs-task05-payment-refund'})
  updated=(await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0];expect(updated.netSettled).toBe('6100.00')
  const approved=await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/approve`,{})
  updated=(await api(page.request,owner,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0];expect(updated.netSettled).toBe('6100.00')
  await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/execute`,{version:approved.request_version});await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/execute`,{version:approved.request_version})
  updated=(await api(page.request,owner,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0]
  expect(updated).toMatchObject({netSettled:'6000.00',remaining:'11000.00',dueNow:'100.00',futureRemaining:'10900.00'})
  const pendingCreditRefunds=await api(page.request,owner,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRefund}`);expect(pendingCreditRefunds).toHaveLength(1)
  const creditApproved=await api(page.request,owner,'post',`/api/finance/requests/${pendingCreditRefunds[0].id}/approve`,{});const creditExecuted=await api(page.request,owner,'post',`/api/finance/requests/${pendingCreditRefunds[0].id}/execute`,{version:creditApproved.request_version});expect((await api(page.request,owner,'post',`/api/finance/requests/${pendingCreditRefunds[0].id}/execute`,{version:creditApproved.request_version})).resulting_entity_id).toBe(creditExecuted.resulting_entity_id)
  const exactAccount=await api(page.request,owner,'get',`/api/finance/patient-accounts/${fixture.patientRefund}`);expect(exactAccount.summary.credit).toBe('0.00')
  const negativeOverview=await api(page.request,owner,'get','/api/reports/overview?from=2026-11-30&to=2026-11-30');const reconciledNet=Number(negativeOverview.financeEvents.moneyReceived)-Number(negativeOverview.financeEvents.paymentReversals)-Number(negativeOverview.financeEvents.refunds)-Number(negativeOverview.financeEvents.creditRefunds);expect(Number(negativeOverview.financeEvents.netRetained)).toBeCloseTo(reconciledNet,2);expect(Number(negativeOverview.financeEvents.netRetained)).toBeLessThan(0)
  const daily=await api(page.request,owner,'get',`/api/finance/daily-summary?date=2026-11-30&branchId=${fixture.branchId}`)
  expect(daily).toMatchObject({payments:'1100.00',cashRefunds:'9800.00',expectedPhysicalCash:'400.00'})
  await visibleAccount(page,fixture.patient05);await expect(page.getByText(updated.agreementNumber)).toBeVisible();await expect(page.getByText('المتبقي من الاتفاق')).toBeVisible();await expect(page.getByText('المطلوب الآن')).toBeVisible();await page.reload();await expect(page.getByText(updated.agreementNumber)).toBeVisible()
})
