import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test'
import path from 'node:path'

type Fixture = { branchId:string;patientId:string;draftPatientId:string;caseId:string;draftCaseId:string;serviceIds:string[] }
const fixture=JSON.parse(process.env.FULLSTACK_FIXTURE??'{}') as Fixture
const outputDir=process.env.DOCUMENT_PDF_OUTPUT!
const ownerPassword=process.env.DEV_OWNER_PASSWORD!
const receptionPassword=process.env.DEV_RECEPTION_PASSWORD!
const teamPassword=process.env.DEV_TEAM_PASSWORD!
const pngBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const pdfBytes=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
test.skip(!process.env.FULLSTACK_PHASE,'runs only through the guarded isolated full-stack runner')

async function login(request:APIRequestContext,identifier:string,password:string){const response=await request.post('/api/auth/login',{data:{identifier,password}});expect(response.ok(),await response.text()).toBeTruthy();return(await response.json()).data.accessToken as string}
async function api(request:APIRequestContext,token:string,method:'get'|'post'|'patch',route:string,data?:unknown){const response=await request[method](route,{headers:{Authorization:`Bearer ${token}`},...(data===undefined?{}:{data})});expect(response.ok(),`${method.toUpperCase()} ${route}: ${await response.text()}`).toBeTruthy();return response.status()===204?null:(await response.json()).data}
function metadata(value:Record<string,unknown>){return Buffer.from(JSON.stringify(value)).toString('base64url')}
async function upload(request:APIRequestContext,token:string,patientId:string,bytes:Buffer,input:Record<string,unknown>){const response=await request.post(`/api/documents/patients/${patientId}/attachments`,{headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata(input)},data:bytes});expect(response.ok(),await response.text()).toBeTruthy();return(await response.json()).data}
async function contextFor(browser:Browser,username:string,password:string){const context=await browser.newContext();const page=await context.newPage();await login(page.request,username,password);return{context,page}}
async function render(page:Page,patientId:string,query:string,filename:string,heading:string){await page.goto(`/patients/${patientId}/print?${query}`);await expect(page.getByRole('heading',{name:heading})).toBeVisible();await page.emulateMedia({media:'print'});await page.pdf({path:path.join(outputDir,filename),format:'A4',printBackground:true,displayHeaderFooter:true,headerTemplate:'<span></span>',footerTemplate:'<div style="font-size:8px;width:100%;padding:0 12mm;text-align:center;color:#666"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',margin:{top:'14mm',right:'12mm',bottom:'16mm',left:'12mm'}})}

test('private patient documents and A4 output survive a real restart',async({page,browser})=>{
  const phase=process.env.FULLSTACK_PHASE
  if(phase==='INITIAL'){
    const reception=await login(page.request,'reception',receptionPassword)
    const doctor=await login(page.request,'dr.belal',teamPassword)
    const radiograph=await upload(page.request,doctor,fixture.patientId,pngBytes,{branchId:fixture.branchId,category:'RADIOGRAPH',title:'صورة أشعة تجريبية آمنة',originalFilename:'synthetic-radiograph.png',documentDate:'2026-10-15',orthodonticCaseId:fixture.caseId,idempotencyKey:'documents-gate-radiograph'})
    const retried=await upload(page.request,doctor,fixture.patientId,pngBytes,{branchId:fixture.branchId,category:'RADIOGRAPH',title:'صورة أشعة تجريبية آمنة',originalFilename:'synthetic-radiograph.png',documentDate:'2026-10-15',orthodonticCaseId:fixture.caseId,idempotencyKey:'documents-gate-radiograph'})
    expect(retried.id).toBe(radiograph.id)
    const download=await page.request.get(`/api/documents/attachments/${radiograph.id}/content`,{headers:{Authorization:`Bearer ${doctor}`}});expect(Buffer.compare(Buffer.from(await download.body()),pngBytes)).toBe(0)

    const agreementInput={patientId:fixture.patientId,orthodonticCaseId:fixture.caseId,branchId:fixture.branchId,paymentMode:'DOWN_PAYMENT_INSTALLMENTS',dueBasis:'CALENDAR_DATE',pricingMethod:'FIXED_MONTHLY',downPaymentAmount:'3000',downPaymentDueDate:'2026-10-15',firstInstallmentDate:'2026-11-15',monthlyInstallmentCount:24,monthlyInstallmentAmount:'500',finalPaymentAmount:'0',administrativeNotes:'Synthetic document gate version one',scopeItems:[{serviceId:fixture.serviceIds[0],description:'تقويم شامل تجريبي',billingRelationship:'INCLUDED_IN_AGREEMENT'}]}
    const draft=await api(page.request,reception,'post','/api/orthodontic-agreements',agreementInput)
    const versionsV1=await api(page.request,reception,'get',`/api/documents/patients/${fixture.patientId}/agreement-versions`)
    const versionOne=versionsV1.find((row:{agreementId:string;version:number})=>row.agreementId===draft.id&&row.version===1)
    const signed=await upload(page.request,reception,fixture.patientId,pdfBytes,{branchId:fixture.branchId,category:'SIGNED_AGREEMENT',title:'نسخة اتفاق موقعة تجريبية',originalFilename:'synthetic-signed-agreement.pdf',documentDate:'2026-10-15',agreementId:draft.id,agreementVersionId:versionOne.versionId,idempotencyKey:'documents-gate-signed-v1'})
    expect(signed.agreementVersionId).toBe(versionOne.versionId)
    await api(page.request,reception,'patch',`/api/orthodontic-agreements/${draft.id}`,{...agreementInput,expectedVersion:1,administrativeNotes:'Synthetic document gate revised version two'})
    await api(page.request,reception,'post',`/api/orthodontic-agreements/${draft.id}/submit-review`,{expectedVersion:2})
    await api(page.request,reception,'post',`/api/orthodontic-agreements/${draft.id}/acceptance`,{expectedVersion:2,method:'IN_PERSON_ADMINISTRATIVE_RECORD',reference:'SYNTHETIC-DOC-GATE'})
    const owner=await login(page.request,'owner',ownerPassword)
    await api(page.request,owner,'post',`/api/orthodontic-agreements/${draft.id}/activate`,{expectedVersion:2,idempotencyKey:'documents-gate-activate-v2'})
    const credit=await api(page.request,reception,'post','/api/finance/prepayments',{patientId:fixture.patientId,branchId:fixture.branchId,amount:'3000.00',method:'CASH',idempotencyKey:'documents-gate-prepayment'})
    let agreements=await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patientId}`),active=agreements.agreements[0]
    const down=active.obligations.find((row:{type:string})=>row.type==='DOWN_PAYMENT')
    await api(page.request,reception,'post','/api/finance/prepayment-applications',{patientId:fixture.patientId,branchId:fixture.branchId,amount:'3000.00',sources:[{creditId:credit.id,amount:'3000.00'}],allocations:[{chargeId:down.chargeId,amount:'3000.00'}],idempotencyKey:'documents-gate-credit-application'})
    agreements=await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.patientId}`);active=agreements.agreements[0]
    const installments=active.obligations.filter((row:{type:string})=>row.type==='MONTHLY_INSTALLMENT')
    const amendmentTarget=installments.find((row:{originalDueDate:string;remaining:string})=>row.originalDueDate==='2027-01-15'&&row.remaining==='500.00')
    if(!amendmentTarget)throw new Error('The document fixture has no eligible due-date amendment target')
    expect(amendmentTarget,'The document fixture requires an unpaid dated installment instead of a positional obligation assumption').toMatchObject({amount:'500.00',paid:'0.00',remaining:'500.00',originalDueDate:'2027-01-15',dueDate:'2027-01-15',status:'UPCOMING'})
    const amendment=await api(page.request,reception,'post',`/api/orthodontic-agreements/obligations/${amendmentTarget.id}/due-date-amendments`,{proposedDueDate:'2027-03-20',reason:'Synthetic approved date amendment',idempotencyKey:'documents-gate-date-amendment'})
    await api(page.request,owner,'post',`/api/orthodontic-agreements/due-date-amendments/${amendment.id}/approve`,{note:'Synthetic approval for printable original and amended dates'})
    await api(page.request,reception,'post','/api/finance/payments',{patientId:fixture.patientId,branchId:fixture.branchId,amount:'500.00',method:'CARD',allocations:[{chargeId:installments[0].chargeId,amount:'500.00'}],idempotencyKey:'documents-gate-payment-kept'})
    const reversed=await api(page.request,reception,'post','/api/finance/payments',{patientId:fixture.patientId,branchId:fixture.branchId,amount:'200.00',method:'CARD',allocations:[{chargeId:installments[1].chargeId,amount:'200.00'}],idempotencyKey:'documents-gate-payment-reversed'})
    await api(page.request,owner,'post',`/api/finance/payments/${reversed.id}/reverse`,{reason:'Synthetic reversal for printable statement',idempotencyKey:'documents-gate-reversal'})
    const refundable=await api(page.request,reception,'post','/api/finance/payments',{patientId:fixture.patientId,branchId:fixture.branchId,amount:'300.00',method:'ELECTRONIC_WALLET',externalReference:'SYNTHETIC-DOC-WALLET',allocations:[{chargeId:installments[1].chargeId,amount:'300.00'}],idempotencyKey:'documents-gate-refundable'})
    const updatedAccount=await api(page.request,owner,'get',`/api/finance/patient-accounts/${fixture.patientId}`),payment=updatedAccount.payments.find((row:{id:string})=>row.id===refundable.id)
    const refundRequest=await api(page.request,reception,'post','/api/finance/requests',{type:'PAYMENT_REFUND',patientId:fixture.patientId,branchId:fixture.branchId,paymentId:refundable.id,amount:'100.00',method:'ELECTRONIC_WALLET',reason:'Synthetic refund for printable statement',allocations:[{paymentAllocationId:payment.allocations[0].id,amount:'100.00'}],idempotencyKey:'documents-gate-refund-request'})
    const approvedRefund=await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/approve`,{reviewerNote:'Synthetic document gate approval'})
    await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/execute`,{version:approvedRefund.request_version})

    const draftAgreement=await api(page.request,reception,'post','/api/orthodontic-agreements',{patientId:fixture.draftPatientId,orthodonticCaseId:fixture.draftCaseId,branchId:fixture.branchId,paymentMode:'DOWN_PAYMENT_INSTALLMENTS',dueBasis:'CALENDAR_DATE',pricingMethod:'AGREED_TOTAL',agreedTotal:'12000',downPaymentAmount:'2000',downPaymentDueDate:'2026-10-15',firstInstallmentDate:'2026-11-15',monthlyInstallmentCount:10,monthlyInstallmentAmount:'1000',finalPaymentAmount:'0',administrativeNotes:'Synthetic unapproved draft',scopeItems:[{serviceId:fixture.serviceIds[0],description:'خطة تقويم تجريبية غير معتمدة',billingRelationship:'INCLUDED_IN_AGREEMENT'}]})
    expect(draftAgreement.version).toBe(1)

    const call=await login(page.request,'callcenter',teamPassword)
    for(const route of [`/api/documents/patients/${fixture.patientId}/attachments`,`/api/documents/patients/${fixture.patientId}/print-snapshots`]){const response=route.endsWith('print-snapshots')?await page.request.post(route,{headers:{Authorization:`Bearer ${call}`},data:{type:'ACCOUNT_STATEMENT'}}):await page.request.get(route,{headers:{Authorization:`Bearer ${call}`}});expect(response.status()).toBe(403)}
    const bad=await page.request.post(`/api/documents/patients/${fixture.patientId}/attachments`,{headers:{Authorization:`Bearer ${doctor}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata({branchId:fixture.branchId,category:'RADIOGRAPH',title:'ملف غير صالح',originalFilename:'bad.jpg',idempotencyKey:'documents-gate-bad'})},data:Buffer.from('not-an-image')});expect(bad.status()).toBe(415)
    const mismatch=await page.request.post(`/api/documents/patients/${fixture.patientId}/attachments`,{headers:{Authorization:`Bearer ${doctor}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata({branchId:fixture.branchId,category:'RADIOGRAPH',title:'امتداد غير مطابق',originalFilename:'mismatch.pdf',idempotencyKey:'documents-gate-mismatch'})},data:pngBytes});expect(mismatch.status()).toBe(415)
    const oversize=await page.request.post(`/api/documents/patients/${fixture.patientId}/attachments`,{headers:{Authorization:`Bearer ${doctor}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata({branchId:fixture.branchId,category:'RADIOGRAPH',title:'ملف أكبر من الحد',originalFilename:'oversize.png',idempotencyKey:'documents-gate-oversize'})},data:Buffer.concat([pngBytes,Buffer.alloc(20*1024*1024)])});expect(oversize.status()).toBe(413)
    const uiSession=await contextFor(browser,'dr.belal',teamPassword)
    await uiSession.page.goto(`/patients/${fixture.patientId}`);await uiSession.page.getByRole('tab',{name:'المستندات'}).click();await uiSession.page.getByRole('button',{name:'إضافة مستند'}).click()
    await uiSession.page.getByLabel('التصنيف').selectOption('CLINICAL_PHOTO');await uiSession.page.getByLabel('العنوان').fill('صورة إكلينيكية مرفوعة من الواجهة');await uiSession.page.getByLabel('الملف',{exact:true}).setInputFiles({name:'synthetic-ui-photo.png',mimeType:'image/png',buffer:pngBytes});await uiSession.page.getByRole('button',{name:'رفع المستند'}).click()
    await expect(uiSession.page.getByText('صورة إكلينيكية مرفوعة من الواجهة')).toBeVisible();await uiSession.page.goto(`/patients/${fixture.patientId}?tab=documents`);await expect(uiSession.page.getByRole('tab',{name:'المستندات'})).toHaveAttribute('aria-selected','true');await expect(uiSession.page.getByText('صورة إكلينيكية مرفوعة من الواجهة')).toBeVisible();await uiSession.context.close()
    return
  }

  const doctorToken=await login(page.request,'dr.belal',teamPassword),receptionToken=await login(page.request,'reception',receptionPassword),ownerToken=await login(page.request,'owner',ownerPassword)
  const clinical=await api(page.request,doctorToken,'get',`/api/documents/patients/${fixture.patientId}/attachments`),radiograph=clinical.find((row:{category:string;status:string})=>row.category==='RADIOGRAPH'&&row.status==='AVAILABLE')
  const downloaded=await page.request.get(`/api/documents/attachments/${radiograph.id}/content`,{headers:{Authorization:`Bearer ${doctorToken}`}});expect(downloaded.ok(),downloaded.ok()?'download failed':await downloaded.text()).toBeTruthy();expect(Buffer.compare(Buffer.from(await downloaded.body()),pngBytes)).toBe(0)
  const ownerClinical=await api(page.request,ownerToken,'get',`/api/documents/patients/${fixture.patientId}/attachments`)
  expect(ownerClinical).toEqual(expect.arrayContaining([expect.objectContaining({id:radiograph.id,category:'RADIOGRAPH'})]))
  const ownerDownload=await page.request.get(`/api/documents/attachments/${radiograph.id}/content`,{headers:{Authorization:`Bearer ${ownerToken}`}});expect(ownerDownload.ok(),ownerDownload.ok()?'owner download failed':await ownerDownload.text()).toBeTruthy();expect(Buffer.compare(Buffer.from(await ownerDownload.body()),pngBytes)).toBe(0)
  const admin=await api(page.request,receptionToken,'get',`/api/documents/patients/${fixture.patientId}/attachments`),signed=admin.find((row:{category:string})=>row.category==='SIGNED_AGREEMENT')
  const versions=await api(page.request,receptionToken,'get',`/api/documents/patients/${fixture.patientId}/agreement-versions`),v1=versions.find((row:{version:number})=>row.version===1),v2=versions.find((row:{version:number})=>row.version===2)
  expect(signed.agreementVersionId).toBe(v1.versionId);expect(signed.agreementVersionId).not.toBe(v2.versionId)
  const canonicalAccount=await api(page.request,receptionToken,'get',`/api/finance/patient-accounts/${fixture.patientId}`)
  const snapshot=await api(page.request,receptionToken,'post',`/api/documents/patients/${fixture.patientId}/print-snapshots`,{type:'ACCOUNT_STATEMENT'})
  expect(snapshot.content.account).toEqual(canonicalAccount)

  const doctorSession=await contextFor(browser,'dr.belal',teamPassword)
  await render(doctorSession.page,fixture.draftPatientId,'type=CLINICAL_FILE','00-short-clinical-file.pdf','ملف المريض الطبي')
  await render(doctorSession.page,fixture.patientId,`type=CLINICAL_FILE&attachments=${radiograph.id}`,'01-clinical-file-with-attachment.pdf','ملف المريض الطبي')
  await render(doctorSession.page,fixture.patientId,`type=ORTHODONTIC_NOTEBOOK&caseId=${fixture.caseId}`,'02-orthodontic-notebook-20-plus.pdf','ملف متابعات التقويم')
  await doctorSession.context.close()
  const ownerSession=await contextFor(browser,'owner',ownerPassword)
  await render(ownerSession.page,fixture.patientId,`type=CLINICAL_FILE&attachments=${radiograph.id}`,'06-owner-authorized-clinical-file.pdf','ملف المريض الطبي')
  await ownerSession.context.close()
  const receptionSession=await contextFor(browser,'reception',receptionPassword)
  await render(receptionSession.page,fixture.patientId,'type=ACCOUNT_STATEMENT','03-account-statement-financial-events.pdf','كشف حساب المريض')
  const active=versions.find((row:{version:number})=>row.version===2)
  await render(receptionSession.page,fixture.patientId,`type=ORTHODONTIC_AGREEMENT&agreementId=${active.agreementId}&version=2`,'04-active-agreement-multipage.pdf','اتفاق التقويم والجدول المالي')
  const draftVersions=await api(receptionSession.page.request,receptionToken,'get',`/api/documents/patients/${fixture.draftPatientId}/agreement-versions`),draft=draftVersions[0]
  await render(receptionSession.page,fixture.draftPatientId,`type=ORTHODONTIC_AGREEMENT&agreementId=${draft.agreementId}&version=1`,'05-draft-agreement-watermark.pdf','اتفاق التقويم والجدول المالي')
  await receptionSession.context.close()
})
