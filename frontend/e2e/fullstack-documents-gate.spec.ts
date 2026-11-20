import { expect, test, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test'
import path from 'node:path'

type Fixture = { branchId:string;safeBranchId:string;ownerUserId:string;recoveryOwnerUsername:string;receptionUserId:string;patientId:string;draftPatientId:string;caseId:string;draftCaseId:string;agreementId:string;agreementVersionOneId:string;draftAgreementId:string;planNote:string;serviceIds:string[] }
const fixture=JSON.parse(process.env.FULLSTACK_FIXTURE??'{}') as Fixture
const outputDir=process.env.DOCUMENT_PDF_OUTPUT!
const ownerPassword=process.env.DEV_OWNER_PASSWORD!
const receptionPassword=process.env.DEV_RECEPTION_PASSWORD!
const teamPassword=process.env.DEV_TEAM_PASSWORD!
const pngBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const pdfBytes=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
// Valid PDF whose uncompressed content stream contains the harmless EICAR antivirus fixture.
// It must pass the PDF signature check and reach the configured malware scanner.
const eicarPdfBytes=Buffer.from('JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAxMDAgMTAwXSAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA2OCA+PgpzdHJlYW0KWDVPIVAlQEFQWzRcUFpYNTQoUF4pN0NDKTd9JEVJQ0FSLVNUQU5EQVJELUFOVElWSVJVUy1URVNULUZJTEUhJEgrSCoKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgNQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyMDIgMDAwMDAgbiAKdHJhaWxlcgo8PCAvUm9vdCAxIDAgUiAvU2l6ZSA1ID4+CnN0YXJ0eHJlZgozMjAKJSVFT0YK','base64')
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

    const versionsV1=await api(page.request,reception,'get',`/api/documents/patients/${fixture.patientId}/agreement-versions`)
    const versionOne=versionsV1.find((row:{agreementId:string;version:number})=>row.agreementId===fixture.agreementId&&row.version===1)
    expect(versionOne.versionId).toBe(fixture.agreementVersionOneId)
    const signed=await upload(page.request,reception,fixture.patientId,pdfBytes,{branchId:fixture.branchId,category:'SIGNED_AGREEMENT',title:'نسخة اتفاق موقعة تجريبية',originalFilename:'synthetic-signed-agreement.pdf',documentDate:'2026-10-15',agreementId:fixture.agreementId,agreementVersionId:versionOne.versionId,idempotencyKey:'documents-gate-signed-v1'})
    expect(signed.agreementVersionId).toBe(versionOne.versionId)
    const owner=await login(page.request,'owner',ownerPassword)
    await api(page.request,owner,'post',`/api/orthodontic-agreements/${fixture.agreementId}/activate`,{expectedVersion:2,idempotencyKey:'documents-gate-activate-v2'})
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
    const refundable=await api(page.request,reception,'post','/api/finance/payments',{patientId:fixture.patientId,branchId:fixture.branchId,amount:'300.00',method:'CASH',allocations:[{chargeId:installments[1].chargeId,amount:'300.00'}],idempotencyKey:'documents-gate-refundable'})
    const updatedAccount=await api(page.request,owner,'get',`/api/finance/patient-accounts/${fixture.patientId}`),payment=updatedAccount.payments.find((row:{id:string})=>row.id===refundable.id)
    const refundRequest=await api(page.request,reception,'post','/api/finance/requests',{type:'PAYMENT_REFUND',patientId:fixture.patientId,branchId:fixture.branchId,paymentId:refundable.id,amount:'100.00',method:'CASH',reason:'Synthetic refund for printable statement',allocations:[{paymentAllocationId:payment.allocations[0].id,amount:'100.00'}],idempotencyKey:'documents-gate-refund-request'})
    const approvedRefund=await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/approve`,{reviewerNote:'Synthetic document gate approval'})
    await api(page.request,owner,'post',`/api/finance/requests/${refundRequest.id}/execute`,{version:approvedRefund.request_version})

    const draftAgreement=await api(page.request,reception,'get',`/api/orthodontic-agreements/patients/${fixture.draftPatientId}`)
    expect(draftAgreement.agreements[0]).toMatchObject({id:fixture.draftAgreementId,version:1,status:'DRAFT',acceptancePolicyStatus:'LEGACY_WORKFLOW'})

    const call=await login(page.request,'callcenter',teamPassword)
    for(const route of [`/api/documents/patients/${fixture.patientId}/attachments`,`/api/documents/patients/${fixture.patientId}/print-snapshots`]){const response=route.endsWith('print-snapshots')?await page.request.post(route,{headers:{Authorization:`Bearer ${call}`},data:{type:'ACCOUNT_STATEMENT'}}):await page.request.get(route,{headers:{Authorization:`Bearer ${call}`}});expect(response.status()).toBe(403)}
    const bad=await page.request.post(`/api/documents/patients/${fixture.patientId}/attachments`,{headers:{Authorization:`Bearer ${doctor}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata({branchId:fixture.branchId,category:'RADIOGRAPH',title:'ملف غير صالح',originalFilename:'bad.jpg',idempotencyKey:'documents-gate-bad'})},data:Buffer.from('not-an-image')});expect(bad.status()).toBe(415)
    const mismatch=await page.request.post(`/api/documents/patients/${fixture.patientId}/attachments`,{headers:{Authorization:`Bearer ${doctor}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata({branchId:fixture.branchId,category:'RADIOGRAPH',title:'امتداد غير مطابق',originalFilename:'mismatch.pdf',idempotencyKey:'documents-gate-mismatch'})},data:pngBytes});expect(mismatch.status()).toBe(415)
    const oversize=await page.request.post(`/api/documents/patients/${fixture.patientId}/attachments`,{headers:{Authorization:`Bearer ${doctor}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata({branchId:fixture.branchId,category:'RADIOGRAPH',title:'ملف أكبر من الحد',originalFilename:'oversize.png',idempotencyKey:'documents-gate-oversize'})},data:Buffer.concat([pngBytes,Buffer.alloc(20*1024*1024)])});expect(oversize.status()).toBe(413)
    const infected=await page.request.post(`/api/documents/patients/${fixture.patientId}/attachments`,{headers:{Authorization:`Bearer ${doctor}`,'Content-Type':'application/octet-stream','X-Document-Metadata':metadata({branchId:fixture.branchId,category:'RADIOGRAPH',title:'ملف EICAR تجريبي',originalFilename:'eicar-fixture.pdf',idempotencyKey:'documents-gate-eicar'})},data:eicarPdfBytes})
    const infectedBody=await infected.json()
    expect(infected.status(),JSON.stringify(infectedBody)).toBe(422)
    expect(infectedBody.error.code).toBe('DOCUMENT_MALWARE_DETECTED')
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

test('normal-token live authorization revocation clears every Patient 360 sensitive surface',async({page,browser,request})=>{
  test.skip(process.env.FULLSTACK_PHASE!=='VERIFY','runs after the isolated document fixture is fully populated')
  await login(page.request,'owner',ownerPassword)
  const token=await login(request,'owner',ownerPassword)
  const recoveryToken=await login(request,fixture.recoveryOwnerUsername,ownerPassword)
  const payload=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8')) as {iat:number;exp:number}
  expect(payload.exp-payload.iat).toBe(15*60)

  const setBranches=async(branchIds:string[])=>{
    const response=await request.put(`/api/auth/users/${fixture.ownerUserId}/branches`,{headers:{Authorization:`Bearer ${recoveryToken}`},data:{branchIds}})
    expect(response.ok(),await response.text()).toBeTruthy()
  }
  const restore=async()=>{
    await setBranches([fixture.branchId,fixture.safeBranchId])
    const restoredAuthorization=page.waitForResponse(response=>response.url().endsWith('/api/auth/status'))
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await restoredAuthorization
    await page.goto(`/patients/${fixture.patientId}?tab=documents`)
    await expect(page.getByRole('heading',{name:'مريض تجريبي للمستندات'})).toBeVisible({timeout:3_000})
  }
  const revoke=async(label:string,marker:()=>Locator,attachmentId?:string)=>{
    const startedAt=Date.now()
    await setBranches([fixture.safeBranchId])
    const revokedAt=Date.now()
    const patientResponse=await request.get(`/api/patients/${fixture.patientId}`,{headers:{Authorization:`Bearer ${token}`}})
    expect(patientResponse.status()).toBe(404)
    if(label==='Finance'){
      const financeResponse=await request.get(`/api/finance/patient-accounts/${fixture.patientId}`,{headers:{Authorization:`Bearer ${token}`}})
      expect(financeResponse.status()).toBe(404)
      const financeBody=await financeResponse.text()
      expect(financeBody).not.toContain(fixture.patientId)
      expect(financeBody).not.toContain('summary')
    }
    if(attachmentId){const download=await request.get(`/api/documents/attachments/${attachmentId}/content`,{headers:{Authorization:`Bearer ${token}`}});expect(download.status()).toBe(404)}
    await expect(marker()).toHaveCount(0,{timeout:3_000})
    await expect(page.getByRole('heading',{name:'مريض تجريبي للمستندات'})).toHaveCount(0)
    const removedAt=Date.now(),detectionMs=removedAt-revokedAt
    expect(detectionMs,`${label} revocation detection exceeded three seconds`).toBeLessThan(3_000)
    console.log(JSON.stringify({surface:label,requestStartedAt:new Date(startedAt).toISOString(),serverRevokedAt:new Date(revokedAt).toISOString(),uiRemovedAt:new Date(removedAt).toISOString(),detectionMs}))
  }
  const open=async(tab:string,marker:()=>Locator)=>{
    await page.goto(`/patients/${fixture.patientId}?tab=${tab}`)
    await expect(page.getByRole('heading',{name:'مريض تجريبي للمستندات'})).toBeVisible()
    await expect(marker()).toBeVisible()
  }

  await page.goto(`/patients/${fixture.patientId}?tab=documents`)
  const attachments=await api(request,token,'get',`/api/documents/patients/${fixture.patientId}/attachments`) as Array<{id:string;title:string;status:string}>
  const attachment=attachments.find(row=>row.status==='AVAILABLE')
  expect(attachment).toBeTruthy()
  await expect(page.getByText(attachment!.title)).toBeVisible()
  await revoke('Documents',()=>page.getByText(attachment!.title),attachment!.id)

  await restore();await open('account',()=>page.getByText('حركة حساب المريض'));await revoke('Finance',()=>page.getByText('حركة حساب المريض'))
  await restore();await open('health-history',()=>page.getByText('حساسية تجريبية من البنسلين'));await revoke('Medical History',()=>page.getByText('حساسية تجريبية من البنسلين'))
  await restore();await page.goto(`/patients/${fixture.patientId}?tab=dental-chart`);await page.getByRole('button',{name:/السن رقم 32/}).click();await expect(page.getByText('ملاحظة تجريبية على السن 32')).toBeVisible();await revoke('Dental Chart',()=>page.getByText('ملاحظة تجريبية على السن 32'))
  await restore();await open('treatment-plan',()=>page.getByText(fixture.planNote));await revoke('Treatment Plans',()=>page.getByText(fixture.planNote))
  await restore();await open('visits',()=>page.getByText('تشخيص تجريبي موثق'));await revoke('Patient Journey',()=>page.getByText('تشخيص تجريبي موثق'))

  await restore();await open('documents',()=>page.getByText(attachment!.title))
  const statusRoute='**/api/auth/status'
  await page.route(statusRoute,async route=>{const response=await route.fetch();await new Promise(resolve=>setTimeout(resolve,500));try{await route.fulfill({response})}catch{/* a newer foreground check may abort the obsolete request */}})
  const cover=await page.context().newPage();await cover.goto('about:blank');await cover.bringToFront()
  await setBranches([fixture.safeBranchId]);const backgroundRevokedAt=Date.now();await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(page.getByLabel('جاري التحقق من صلاحية الوصول')).toBeVisible({timeout:500})
  await expect(page.getByText(attachment!.title)).toHaveCount(0)
  await expect(page.getByRole('heading',{name:'مريض تجريبي للمستندات'})).toHaveCount(0,{timeout:3_000})
  const focusRemovedAt=Date.now();expect(focusRemovedAt-backgroundRevokedAt).toBeLessThan(3_000);console.log(JSON.stringify({surface:'Browser Focus',serverRevokedAt:new Date(backgroundRevokedAt).toISOString(),uiRemovedAt:new Date(focusRemovedAt).toISOString(),detectionMs:focusRemovedAt-backgroundRevokedAt}));await cover.close();await page.unroute(statusRoute)

  await restore()
  let releaseDelayed:()=>void=()=>undefined,markStarted:()=>void=()=>undefined
  const delayedRelease=new Promise<void>(resolve=>{releaseDelayed=resolve}),requestStarted=new Promise<void>(resolve=>{markStarted=resolve})
  const attachmentsRoute=`**/api/documents/patients/${fixture.patientId}/attachments`
  await page.route(attachmentsRoute,async route=>{const response=await route.fetch();markStarted();await delayedRelease;try{await route.fulfill({response})}catch{/* the authorization boundary may abort the obsolete request */}})
  await page.goto(`/patients/${fixture.patientId}?tab=documents`);await requestStarted
  await setBranches([fixture.safeBranchId]);const inFlightRevokedAt=Date.now()
  await expect(page.getByRole('heading',{name:'مريض تجريبي للمستندات'})).toHaveCount(0,{timeout:3_000})
  releaseDelayed();await page.waitForTimeout(500)
  await expect(page.getByText(attachment!.title)).toHaveCount(0)
  console.log(JSON.stringify({surface:'In-flight response',serverRevokedAt:new Date(inFlightRevokedAt).toISOString(),verifiedAt:new Date().toISOString(),staleDataReappeared:false}))
  await page.unroute(attachmentsRoute)

  await restore()
  const statusRequests:string[]=[];page.on('request',request=>{if(request.url().endsWith('/api/auth/status'))statusRequests.push(request.url())})
  await page.waitForTimeout(4_500)
  expect(statusRequests.length).toBeGreaterThanOrEqual(2)
  expect(statusRequests.length).toBeLessThanOrEqual(3)

  const receptionContext=await browser.newContext(),receptionPage=await receptionContext.newPage()
  await login(receptionPage.request,'reception',receptionPassword)
  await receptionPage.goto('/reception/today');await expect(receptionPage).not.toHaveURL(/\/login$/)
  const disable=await request.patch(`/api/auth/users/${fixture.receptionUserId}/status`,{headers:{Authorization:`Bearer ${recoveryToken}`},data:{enabled:false}});expect(disable.ok(),await disable.text()).toBeTruthy()
  await expect(receptionPage).toHaveURL(/\/login$/,{timeout:3_000})
  const reactivate=await request.patch(`/api/auth/users/${fixture.receptionUserId}/status`,{headers:{Authorization:`Bearer ${recoveryToken}`},data:{enabled:true}});expect(reactivate.ok(),await reactivate.text()).toBeTruthy()
  await login(receptionPage.request,'reception',receptionPassword);await receptionPage.goto('/reception/today');await expect(receptionPage).not.toHaveURL(/\/login$/)
  const receptionToken=await login(request,'reception',receptionPassword)
  const changedPassword='SyntheticReceptionChanged1!';const change=await request.post('/api/auth/change-password',{headers:{Authorization:`Bearer ${receptionToken}`},data:{currentPassword:receptionPassword,newPassword:changedPassword}});expect(change.ok(),await change.text()).toBeTruthy()
  await expect(receptionPage).toHaveURL(/\/login$/,{timeout:3_000})
  const relogin=await request.post('/api/auth/login',{data:{identifier:'reception',password:changedPassword}});expect(relogin.ok(),await relogin.text()).toBeTruthy()
  await receptionContext.close()
  await setBranches([fixture.branchId,fixture.safeBranchId])
})
