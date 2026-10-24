import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'

type Fixture = { branchId:string;patient04:string;patient05:string;patientRequests:string;patientRefund:string;patientBilling:string;billingItemId:string;billingItemTwoId:string;caseId:string;requestCaseId:string;serviceIds:string[] }
const fixture=JSON.parse(process.env.FULLSTACK_FIXTURE??'{}') as Fixture
const ownerPassword=process.env.DEV_OWNER_PASSWORD!
const receptionPassword=process.env.DEV_RECEPTION_PASSWORD!
const teamPassword=process.env.DEV_TEAM_PASSWORD!
test.skip(!process.env.FULLSTACK_PHASE,'runs only through the guarded isolated full-stack runner')

async function login(request:APIRequestContext,identifier:string,password:string){const response=await request.post('/api/auth/login',{data:{identifier,password}});expect(response.ok(),await response.text()).toBeTruthy();return(await response.json()).data.accessToken as string}
async function api(request:APIRequestContext,token:string,method:'get'|'post'|'patch',path:string,data?:unknown){const response=await request[method](path,{headers:{Authorization:`Bearer ${token}`},...(data===undefined?{}:{data})});expect(response.ok(),`${method.toUpperCase()} ${path}: ${await response.text()}`).toBeTruthy();return response.status()===204?null:(await response.json()).data}
async function clickAndCapture(page:Page,matcher:(response:Response)=>boolean,click:()=>Promise<void>){const pending=page.waitForResponse(matcher);await click();const response=await pending;expect(response.ok(),`${response.request().method()} ${response.url()}: ${await response.text()}`).toBeTruthy();return(await response.json()).data}
async function visibleAccount(page:Page,patientId:string){await page.goto(`/patients/${patientId}?tab=account`);await expect(page.getByRole('tab',{name:'الحساب والدفع'})).toHaveAttribute('aria-selected','true')}

test('real Finance and orthodontic agreement journey',async({page,browser})=>{
  const phase=process.env.FULLSTACK_PHASE
  const browserNow=process.env.FULLSTACK_NOW_ISO
  expect(browserNow).toBeTruthy()
  await page.addInitScript({content:`{const RealDate=Date;const fixed=RealDate.parse(${JSON.stringify(browserNow)});class ControlledDate extends RealDate{constructor(...args){super(...(args.length?args:[fixed]))}static now(){return fixed}}globalThis.Date=ControlledDate}`})
  const reception=await login(page.request,'reception',receptionPassword)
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
    await expect(billingDialog.getByLabel('السعر الذي حدده الطبيب')).toHaveValue('2500.00')
    await expect(billingDialog.getByLabel('السعر الذي حدده الطبيب')).toHaveAttribute('readonly','')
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
    const secondDialog=billingPage.getByRole('dialog');await expect(secondDialog.getByLabel('السعر الذي حدده الطبيب')).toHaveValue('500.00')
    await clickAndCapture(billingPage,(response)=>response.url().endsWith(`/api/treatment-billing/items/${fixture.billingItemTwoId}/activate`)&&response.request().method()==='POST',()=>secondDialog.getByRole('button',{name:'تأكيد القبول والتفعيل'}).click())
    await billingPage.reload();await expect(billingPage.getByRole('button',{name:'تسجيل القبول وشروط السداد'})).toHaveCount(0);await expect(billingPage.getByRole('region',{name:/اتفاق علاج/})).toHaveCount(2)
    firstSummary=billingPage.getByRole('region',{name:'اتفاق علاج Synthetic ordinary accepted treatment'});await expect(firstSummary).toContainText('لم يستحق بعد')
    await billingPage.getByRole('button',{name:'تسجيل تحصيل'}).click();const agreementPayment=billingPage.getByRole('dialog')
    await agreementPayment.locator('label').filter({hasText:'Synthetic ordinary accepted treatment'}).getByRole('checkbox').check()
    await agreementPayment.getByLabel('المبلغ').fill('1000');await agreementPayment.getByLabel('طريقة الدفع').selectOption('CARD');await agreementPayment.getByLabel('المرجع الخارجي').fill('SYNTHETIC-AGREEMENT-UPFRONT')
    await agreementPayment.getByRole('button',{name:'مراجعة العملية'}).click();await agreementPayment.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await expect(agreementPayment.getByRole('heading',{name:'تمت العملية بنجاح'})).toBeVisible();await agreementPayment.getByRole('button',{name:'إغلاق'}).click()
    projectedAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientBilling}`);projectedUnit=projectedAccount.ordinaryTreatmentAgreements.find((unit:{id:string})=>unit.id===billingUnit.id);expect(projectedUnit).toMatchObject({agreedTotal:'2500.00',netSettled:'1000.00',agreementRemaining:'1500.00',currentlyCollectible:'0.00',futureTerms:'1500.00'})
    await billingPage.reload();firstSummary=billingPage.getByRole('region',{name:'اتفاق علاج Synthetic ordinary accepted treatment'});await expect(firstSummary).toContainText('تمت التسوية');await expect(firstSummary).toContainText('لم يستحق بعد');await billingContext.close()
    const ownerAccountContext=await browser.newContext(),ownerAccountPage=await ownerAccountContext.newPage();await login(ownerAccountPage.request,'owner',ownerPassword);await visibleAccount(ownerAccountPage,fixture.patientBilling);await expect(ownerAccountPage.getByRole('region',{name:/اتفاق علاج/})).toHaveCount(2);await expect(ownerAccountPage.getByRole('region',{name:'اتفاق علاج Synthetic ordinary accepted treatment'})).toContainText('شروط مستقبلية لم تستحق');if(process.env.FULLSTACK_AGREEMENT_SCREENSHOT)await ownerAccountPage.screenshot({path:process.env.FULLSTACK_AGREEMENT_SCREENSHOT,fullPage:true});await ownerAccountContext.close()

    const cashCredit=await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patient04,branchId:fixture.branchId,amount:'500.00',method:'CASH',idempotencyKey:'fs-task04-cash-credit'})
    const walletCredit=await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patient04,branchId:fixture.branchId,amount:'400.00',method:'ELECTRONIC_WALLET',externalReference:'SYNTHETIC-FS-WALLET',idempotencyKey:'fs-task04-wallet-credit'})
    let account=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient04}`)
    expect(account.summary.credit).toBe('900.00')
    await api(page.request,reception,'post','/api/finance/prepayment-applications',{patientId:fixture.patient04,branchId:fixture.branchId,amount:'300.00',sources:[{creditId:cashCredit.id,amount:'300.00'}],allocations:[{chargeId:account.outstandingCharges[0].id,amount:'300.00'}],idempotencyKey:'fs-task04-credit-application'})
    const request=await api(page.request,reception,'post','/api/finance/requests',{type:'CREDIT_REFUND',patientId:fixture.patient04,branchId:fixture.branchId,creditId:walletCredit.id,amount:'100.00',method:'ELECTRONIC_WALLET',reason:'Synthetic full-stack refund',idempotencyKey:'fs-task04-refund-request'})
    account=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(account.summary.credit).toBe('600.00')
    const owner=await login(page.request,'owner',ownerPassword)
    const approved=await api(page.request,owner,'post',`/api/finance/requests/${request.id}/approve`,{reviewerNote:'Synthetic approval'})
    account=await api(page.request,owner,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(account.summary.credit).toBe('600.00')
    await api(page.request,owner,'post',`/api/finance/requests/${request.id}/execute`,{version:approved.request_version})
    await api(page.request,owner,'post',`/api/finance/requests/${request.id}/execute`,{version:approved.request_version})
    account=await api(page.request,owner,'get',`/api/finance/patient-accounts/${fixture.patient04}`);expect(account.summary.credit).toBe('500.00')
    let daily=await api(page.request,owner,'get',`/api/finance/daily-summary?date=2026-10-15&branchId=${fixture.branchId}`)
    expect(daily).toMatchObject({prepayments:'900.00',creditApplied:'300.00',cashPrepayments:'500.00',creditRefunds:'100.00',expectedPhysicalCash:'500.00'})
    await visibleAccount(page,fixture.patient04);await expect(page.getByText(/متاح 500\.00 ج\.م/)).toBeVisible();await expect(page.getByRole('tab',{name:'ملخص المريض'})).toBeVisible();await expect(page.getByRole('tab',{name:'الحساب والدفع'})).toBeVisible();await expect(page.getByRole('tab',{name:'المستندات والطباعة'})).toBeVisible();await page.getByRole('button',{name:'تسجيل تحصيل'}).click();const paymentDialog=page.getByRole('dialog');await expect(page.getByRole('heading',{name:'مساحة الدفع والتحصيل'})).toBeVisible();await expect(page.getByRole('button',{name:'تحصيل مقابل خدمة'})).toBeVisible();await expect(paymentDialog.getByRole('button',{name:'استلام دفعة مقدمة'})).toBeVisible();await paymentDialog.getByRole('checkbox').first().check();await paymentDialog.getByLabel('المبلغ').fill('1.00');await paymentDialog.getByLabel('طريقة الدفع').selectOption('CARD');await paymentDialog.getByLabel('المرجع الخارجي').fill('SYNTHETIC-UI-CARD');await paymentDialog.getByRole('button',{name:'مراجعة العملية'}).click();await paymentDialog.getByRole('button',{name:'تأكيد وتسجيل العملية'}).click();await expect(paymentDialog.getByRole('heading',{name:'تمت العملية بنجاح'})).toBeVisible();await paymentDialog.getByRole('button',{name:'إغلاق'}).click();await page.reload();await expect(page.getByText(/PAY-\d+ · المرجع الحالي: SYNTHETIC-UI-CARD$/)).toBeVisible();await page.getByRole('button',{name:'تصحيح المرجع'}).first().click();const correctionDialog=page.getByRole('dialog');await correctionDialog.getByLabel('المرجع الصحيح').fill('SYNTHETIC-UI-CARD-CORRECTED');await correctionDialog.getByLabel('سبب التصحيح').fill('Synthetic full-stack metadata correction');await correctionDialog.getByRole('button',{name:'تأكيد التصحيح'}).click();await expect(page.getByText(/PAY-\d+ · المرجع الحالي: SYNTHETIC-UI-CARD-CORRECTED$/)).toBeVisible();await page.reload();await expect(page.getByText(/متاح 500\.00 ج\.م/)).toBeVisible()

    await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patient05,branchId:fixture.branchId,amount:'5000.00',method:'CASH',idempotencyKey:'fs-task05-down-credit'})
    const draft=await api(page.request,reception,'post','/api/orthodontic-agreements',{patientId:fixture.patient05,orthodonticCaseId:fixture.caseId,branchId:fixture.branchId,paymentMode:'DOWN_PAYMENT_INSTALLMENTS',dueBasis:'CALENDAR_DATE',pricingMethod:'FIXED_MONTHLY',downPaymentAmount:'5000',downPaymentDueDate:'2026-10-15',firstInstallmentDate:'2026-11-30',monthlyInstallmentCount:12,monthlyInstallmentAmount:'1000',finalPaymentAmount:'0',scopeItems:[{serviceId:fixture.serviceIds[0],description:'Synthetic included service',billingRelationship:'INCLUDED_IN_AGREEMENT'},{serviceId:fixture.serviceIds[1],description:'Synthetic separate service',billingRelationship:'SEPARATE_BILLABLE_SERVICE'}]})
    await api(page.request,reception,'post',`/api/orthodontic-agreements/${draft.id}/submit-review`,{expectedVersion:1})
    await api(page.request,reception,'post',`/api/orthodontic-agreements/${draft.id}/acceptance`,{expectedVersion:1,method:'IN_PERSON_ADMINISTRATIVE_RECORD',reference:'SYNTHETIC-FS-ACCEPTANCE'})
    const activationOwner=await login(page.request,'owner',ownerPassword)
    await api(page.request,activationOwner,'post',`/api/orthodontic-agreements/${draft.id}/activate`,{expectedVersion:1,idempotencyKey:'fs-task05-activation'})
    let agreements=await api(page.request,activationOwner,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`),agreement=agreements.agreements[0]
    expect(agreement).toMatchObject({agreedTotal:'17000.00',netSettled:'0.00',remaining:'17000.00',dueNow:'5000.00',futureRemaining:'12000.00'})
    const patientAccount=await api(page.request,activationOwner,'get',`/api/finance/patient-accounts/${fixture.patient05}`)
    const down=agreement.obligations.find((row:{type:string})=>row.type==='DOWN_PAYMENT')
    const settlementReception=await login(page.request,'reception',receptionPassword)
    await api(page.request,settlementReception,'post','/api/finance/prepayment-applications',{patientId:fixture.patient05,branchId:fixture.branchId,amount:'5000.00',sources:[{creditId:patientAccount.credits[0].id,amount:'5000.00'}],allocations:[{chargeId:down.chargeId,amount:'5000.00'}],idempotencyKey:'fs-task05-down-application'})
    agreements=await api(page.request,settlementReception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`);agreement=agreements.agreements[0]
    expect(agreement).toMatchObject({netSettled:'5000.00',remaining:'12000.00',dueNow:'0.00',futureRemaining:'12000.00'})
    daily=await api(page.request,settlementReception,'get',`/api/finance/daily-summary?date=2026-10-15&branchId=${fixture.branchId}`)
    expect(daily).toMatchObject({prepayments:'5900.00',creditApplied:'5300.00',cashPrepayments:'5500.00',expectedPhysicalCash:'5500.00'})
    await visibleAccount(page,fixture.patient05);await expect(page.getByText('اتفاق التقويم والأقساط')).toBeVisible();await expect(page.getByText(agreement.agreementNumber)).toBeVisible();await expect(page.getByText('إجمالي الاتفاق')).toBeVisible();await expect(page.getByText('لا توجد طلبات معلقة')).toBeVisible();await page.getByRole('button',{name:'تسديد مبكر للقسط'}).click();const installmentDialog=page.getByRole('dialog');await expect(installmentDialog.getByLabel('المبلغ')).toHaveValue('1000.00');await expect(installmentDialog.getByRole('checkbox',{checked:true})).toHaveCount(1);await installmentDialog.getByRole('button',{name:'إغلاق'}).click();await page.reload();await expect(page.getByText(agreement.agreementNumber)).toBeVisible()

    const requestDraft=await api(page.request,reception,'post','/api/orthodontic-agreements',{patientId:fixture.patientRequests,orthodonticCaseId:fixture.requestCaseId,branchId:fixture.branchId,paymentMode:'DOWN_PAYMENT_INSTALLMENTS',dueBasis:'CALENDAR_DATE',pricingMethod:'FIXED_MONTHLY',downPaymentAmount:'1000',downPaymentDueDate:'2026-10-15',firstInstallmentDate:'2026-11-30',monthlyInstallmentCount:19,monthlyInstallmentAmount:'1000',finalPaymentAmount:'0',scopeItems:[{serviceId:fixture.serviceIds[0],description:'Synthetic request semantics service',billingRelationship:'INCLUDED_IN_AGREEMENT'}]})
    await api(page.request,reception,'post',`/api/orthodontic-agreements/${requestDraft.id}/submit-review`,{expectedVersion:1});await api(page.request,reception,'post',`/api/orthodontic-agreements/${requestDraft.id}/acceptance`,{expectedVersion:1,method:'IN_PERSON_ADMINISTRATIVE_RECORD',reference:'SYNTHETIC-REQUEST-LIST'});await api(page.request,activationOwner,'post',`/api/orthodontic-agreements/${requestDraft.id}/activate`,{expectedVersion:1,idempotencyKey:'fs-request-semantics-activation'})
    const requestAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientRequests}`);expect(requestAccount.outstandingCharges).toHaveLength(20);expect(await api(page.request,reception,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRequests}`)).toHaveLength(0)
    await visibleAccount(page,fixture.patientRequests);await expect(page.getByText('لا توجد طلبات معلقة')).toBeVisible();await expect(page.getByText('20 طلب')).toHaveCount(0)
    const realRequest=await api(page.request,reception,'post','/api/finance/requests',{type:'DISCOUNT',patientId:fixture.patientRequests,branchId:fixture.branchId,chargeId:requestAccount.outstandingCharges[0].id,amount:'25.00',reason:'Synthetic real approval request',idempotencyKey:'fs-request-semantics-one'})
    await page.reload();await expect(page.getByText('خصم · ٢٥٫٠٠ ج.م')).toBeVisible();await expect(page.getByText(new RegExp(realRequest.id.slice(0,8)))).toBeVisible()

    const exactCredit=await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patientRefund,branchId:fixture.branchId,amount:'9700.00',method:'CASH',idempotencyKey:'fs-exact-refund-credit'})
    const crossMethod=await page.request.post('/api/finance/requests',{headers:{Authorization:`Bearer ${reception}`},data:{type:'CREDIT_REFUND',patientId:fixture.patientRefund,branchId:fixture.branchId,creditId:exactCredit.id,amount:'9700.00',method:'CARD',reason:'Synthetic cross-method rejection',idempotencyKey:'fs-exact-refund-cross-method'}});expect(crossMethod.status()).toBe(409);expect((await crossMethod.json()).error.code).toBe('REFUND_METHOD_NOT_ALLOWED')
    await visibleAccount(page,fixture.patientRefund);await expect(page.getByText(/متاح 9700\.00 ج\.م/).first()).toBeVisible();await page.getByRole('button',{name:'طلب استرداد رصيد'}).click();const refundDialog=page.getByRole('dialog');await expect(refundDialog.getByText('في V1 الاسترداد يرجع بنفس وسيلة استلام الرصيد؛ تغيير الوسيلة يحتاج سياسة مالية معتمدة.')).toBeVisible();await expect(refundDialog.getByRole('combobox')).toHaveCount(0);await refundDialog.getByLabel('المبلغ').fill('9700');await refundDialog.getByLabel('السبب').fill('Synthetic exact same-method refund');await refundDialog.getByRole('button',{name:'إرسال للمراجعة'}).click();await expect(page.getByText('تم إرسال طلب استرداد الرصيد للمالك بدون تغيير الحساب')).toBeVisible()
    const exactRequests=await api(page.request,reception,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRefund}`);expect(exactRequests).toHaveLength(1);const exactAccount=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patientRefund}`);expect(exactAccount.summary.credit).toBe('9700.00')

    const isolated=await browser.newContext(),callPage=await isolated.newPage(),callToken=await login(callPage.request,'callcenter',teamPassword)
    const financial=await callPage.request.get(`/api/finance/patient-accounts/${fixture.patient05}`,{headers:{Authorization:`Bearer ${callToken}`}});expect(financial.status()).toBe(403)
    const agreementPrivacy=await callPage.request.get(`/api/orthodontic-agreements/patients/${fixture.patient05}`,{headers:{Authorization:`Bearer ${callToken}`}});expect(agreementPrivacy.status()).toBe(403)
    await callPage.goto(`/patients/${fixture.patient05}`);await expect(callPage.getByRole('tab',{name:'الحساب والدفع'})).toHaveCount(0);await expect(callPage.getByRole('tab',{name:'العلاج والمتابعات'})).toHaveCount(0);await isolated.close()
    const closeOwner=await login(page.request,'owner',ownerPassword)
    daily=await api(page.request,closeOwner,'get',`/api/finance/daily-summary?date=2026-10-15&branchId=${fixture.branchId}`)
    await api(page.request,closeOwner,'post','/api/finance/cash-days/close',{branchId:fixture.branchId,date:'2026-10-15',actualCountedCash:daily.expectedPhysicalCash})
    await visibleAccount(page,fixture.patient04);await page.getByRole('button',{name:'تسجيل تحصيل'}).click();await expect(page.getByText(/اليومية النقدية مغلقة/)).toBeVisible();await expect(page.getByRole('dialog').getByRole('button',{name:'فتح اليومية'})).toHaveCount(0);await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await expect(page.getByRole('dialog').getByRole('button',{name:'مراجعة العملية'})).toBeVisible();await page.getByRole('dialog').getByRole('button',{name:'إغلاق',exact:true}).click()
    return
  }

  const collection=await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`),agreement=collection.agreements[0]
  expect(agreement.dueNow).toBe('1000.00')
  const monthly=agreement.obligations.filter((row:{type:string})=>row.type==='MONTHLY_INSTALLMENT')
  const wallet=await api(page.request,reception,'post','/api/finance/payments',{patientId:fixture.patient05,branchId:fixture.branchId,amount:'400.00',method:'ELECTRONIC_WALLET',externalReference:'SYNTHETIC-FS-INSTALLMENT-WALLET',allocations:[{chargeId:monthly[0].chargeId,amount:'400.00'}],idempotencyKey:'fs-task05-wallet-payment'})
  await api(page.request,reception,'post','/api/finance/payments',{patientId:fixture.patient05,branchId:fixture.branchId,amount:'700.00',method:'BANK_TRANSFER',externalReference:'SYNTHETIC-FS-EARLY',allocations:[{chargeId:monthly[0].chargeId,amount:'600.00'},{chargeId:monthly[1].chargeId,amount:'100.00'}],idempotencyKey:'fs-task05-early-payment'})
  let updated=(await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0]
  expect(updated).toMatchObject({netSettled:'6100.00',remaining:'10900.00',dueNow:'0.00'})
  const account=await api(page.request,reception,'get',`/api/finance/patient-accounts/${fixture.patient05}`),allocation=account.payments.find((row:{id:string})=>row.id===wallet.id).allocations[0]
  const refundRequest=await api(page.request,reception,'post','/api/finance/requests',{type:'PAYMENT_REFUND',patientId:fixture.patient05,branchId:fixture.branchId,paymentId:wallet.id,amount:'100.00',method:'ELECTRONIC_WALLET',allocations:[{paymentAllocationId:allocation.id,amount:'100.00'}],reason:'Synthetic installment refund',idempotencyKey:'fs-task05-payment-refund'})
  updated=(await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0];expect(updated.netSettled).toBe('6100.00')
  const owner=await login(page.request,'owner',ownerPassword),approved=await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/approve`,{})
  updated=(await api(page.request,owner,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0];expect(updated.netSettled).toBe('6100.00')
  await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/execute`,{version:approved.request_version});await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/execute`,{version:approved.request_version})
  updated=(await api(page.request,owner,'get',`/api/orthodontic-agreements/patients/${fixture.patient05}`)).agreements[0]
  expect(updated).toMatchObject({netSettled:'6000.00',remaining:'11000.00',dueNow:'100.00',futureRemaining:'10900.00'})
  const pendingCreditRefunds=await api(page.request,owner,'get',`/api/finance/requests?status=PENDING&patientId=${fixture.patientRefund}`);expect(pendingCreditRefunds).toHaveLength(1)
  await api(page.request,owner,'post','/api/finance/cash-days/open',{branchId:fixture.branchId,date:'2026-11-30',openingCash:'9700.00'})
  const creditApproved=await api(page.request,owner,'post',`/api/finance/requests/${pendingCreditRefunds[0].id}/approve`,{});const creditExecuted=await api(page.request,owner,'post',`/api/finance/requests/${pendingCreditRefunds[0].id}/execute`,{version:creditApproved.request_version});expect((await api(page.request,owner,'post',`/api/finance/requests/${pendingCreditRefunds[0].id}/execute`,{version:creditApproved.request_version})).resulting_entity_id).toBe(creditExecuted.resulting_entity_id)
  const exactAccount=await api(page.request,owner,'get',`/api/finance/patient-accounts/${fixture.patientRefund}`);expect(exactAccount.summary.credit).toBe('0.00')
  const negativeOverview=await api(page.request,owner,'get','/api/reports/overview?from=2026-11-30&to=2026-11-30');const reconciledNet=Number(negativeOverview.financeEvents.moneyReceived)-Number(negativeOverview.financeEvents.paymentReversals)-Number(negativeOverview.financeEvents.refunds)-Number(negativeOverview.financeEvents.creditRefunds);expect(Number(negativeOverview.financeEvents.netRetained)).toBeCloseTo(reconciledNet,2);expect(Number(negativeOverview.financeEvents.netRetained)).toBeLessThan(0)
  const daily=await api(page.request,owner,'get',`/api/finance/daily-summary?date=2026-11-30&branchId=${fixture.branchId}`)
  expect(daily).toMatchObject({payments:'1100.00',cashRefunds:'9700.00',expectedPhysicalCash:'0.00'})
  await visibleAccount(page,fixture.patient05);await expect(page.getByText(updated.agreementNumber)).toBeVisible();await expect(page.getByText('المتبقي من الاتفاق')).toBeVisible();await expect(page.getByText('المطلوب الآن')).toBeVisible();await page.reload();await expect(page.getByText(updated.agreementNumber)).toBeVisible()
})
