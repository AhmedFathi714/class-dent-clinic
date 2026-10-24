import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const persistentUat = process.env.PERSISTENT_UAT === 'true'

test.skip(!persistentUat, 'Runs only against the persistent local UAT')

const env: Record<string, string> = persistentUat
  ? Object.fromEntries(fs.readFileSync(path.resolve('../backend/.env.uat.local'), 'utf8').split(/\r?\n/).filter(Boolean).map((line) => { const index=line.indexOf('=');return [line.slice(0,index),line.slice(index+1)] }))
  : {}
const fixture = persistentUat
  ? JSON.parse(fs.readFileSync(path.resolve('../backend/.uat-evidence/catalog-v2-uat-records.json'), 'utf8'))
  : {}
const screenshots = path.resolve('../.uat-evidence/screenshots')

async function login(page:Page,identifier:string,password:string){await page.goto('/login');await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(identifier);await page.locator('input[type="password"]').fill(password);await page.getByRole('button',{name:'دخول إلى مساحة العمل'}).click();await expect(page).not.toHaveURL(/\/login$/)}

test.beforeAll(()=>fs.mkdirSync(screenshots,{recursive:true}))

test('Owner doctor link, searchable catalog, price history and settled proof are connected',async({page})=>{
  let ownerToken=''
  page.on('request',request=>{const authorization=request.headers().authorization;if(authorization?.startsWith('Bearer '))ownerToken=authorization})
  await login(page,'owner',env.DEV_OWNER_PASSWORD)
  await page.goto('/dashboard')
  const link=page.locator(`a[href="/doctors/${fixture.doctor.id}/today"]`)
  await expect(link).toBeVisible()
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/doctors/${fixture.doctor.id}$`))
  await expect(page.getByText('تعذر تحميل تفاصيل الطبيب')).toHaveCount(0)
  await page.screenshot({path:path.join(screenshots,'catalog-v2-doctor-details.png'),fullPage:true})
  await page.goto('/settings?tab=clinical')
  await expect(page.getByRole('heading',{name:'دليل الخدمات والأسعار'})).toBeVisible()
  await page.getByPlaceholder('ابحث باسم الخدمة أو التصنيف').fill('بورسلين')
  const catalogTable=page.locator('table').first()
  await expect(catalogTable.getByText('طربوش — بورسلين',{exact:true})).toBeVisible()
  await expect(catalogTable.getByText('تركيبة ثابتة — بورسلين',{exact:true})).toBeVisible()
  await expect(page.getByRole('heading',{name:'تاريخ أسعار خامات التركيبات'})).toBeVisible()
  await expect(page.getByText(/بورسلين · 950\.00 ج\.م\/وحدة · نسخة 1/)).toBeVisible()
  await page.screenshot({path:path.join(screenshots,'catalog-v2-owner-catalog.png'),fullPage:true})
  expect(ownerToken).toMatch(/^Bearer /)
  const account=await page.request.get(`/api/finance/patient-accounts/${fixture.settled.patientId}`,{headers:{Authorization:ownerToken}});expect(account.ok()).toBeTruthy();const data=(await account.json()).data
  const visitResponse=await page.request.get(`/api/appointments/${fixture.settled.treatmentAppointmentId}/visit`,{headers:{Authorization:ownerToken}});expect(visitResponse.ok()).toBeTruthy();const visit=(await visitResponse.json()).data
  expect(visit.serviceLines).toHaveLength(1);expect(visit.serviceLines[0].actualCharge).toBe('3800.00');expect(visit.serviceLines[0].restoration.prostheticUnitCount).toBe(4);expect(data.summary.remaining).toBe('0.00')
  const actualReceipts=[...data.payments.map((row:{amount:string})=>Number(row.amount)),...data.credits.map((row:{fundedAmount:string})=>Number(row.fundedAmount))].reduce((sum,value)=>sum+value,0)
  expect(actualReceipts).toBe(3950)
})

test('Doctor reloads the persisted grouped 4-unit porcelain bridge snapshot',async({page})=>{
  let doctorToken=''
  page.on('request',request=>{const authorization=request.headers().authorization;if(authorization?.startsWith('Bearer '))doctorToken=authorization})
  await login(page,'dr.safi',env.DEV_TEAM_PASSWORD)
  await page.goto(`/doctor/appointments/${fixture.draft.appointmentId}`)
  await expect(page.getByText('الطربوش والجسر')).toBeVisible()
  await expect(page.getByLabel('عدد وحدات التركيبة')).toHaveValue('4')
  await expect(page.getByLabel('سعر الوحدة')).toHaveValue('950.00')
  await expect(page.getByText('3800.00 ج.م').first()).toBeVisible()
  await page.setViewportSize({width:390,height:844})
  await expect(page.getByLabel('عدد وحدات التركيبة')).toBeVisible()
  await page.screenshot({path:path.join(screenshots,'catalog-v2-bridge-editor-390.png'),fullPage:true})
  expect(doctorToken).toMatch(/^Bearer /)
  const visitResponse=await page.request.get(`/api/appointments/${fixture.draft.appointmentId}/visit`,{headers:{Authorization:doctorToken}});expect(visitResponse.ok()).toBeTruthy();const visitData=(await visitResponse.json()).data
  const invalidQuantity=await page.request.put(`/api/visits/${fixture.draft.visitId}/draft`,{headers:{Authorization:doctorToken},data:{expectedVersion:visitData.version,serviceLines:[{...visitData.serviceLines[0],restoration:{...visitData.serviceLines[0].restoration,prostheticUnitCount:1}}]}});expect(invalidQuantity.status()).toBe(400);expect((await invalidQuantity.json()).error.details.field).toBe('restoration.prostheticUnitCount')
})

test('backend rejects Reception price override and Call Center receives no price fields',async({request})=>{
  const receptionLogin=await request.post('/api/auth/login',{data:{identifier:'reception',password:env.DEV_RECEPTION_PASSWORD}});expect(receptionLogin.ok()).toBeTruthy();const receptionToken=(await receptionLogin.json()).data.accessToken
  const visit=await request.get(`/api/appointments/${fixture.draft.appointmentId}/visit`,{headers:{Authorization:`Bearer ${receptionToken}`}});expect(visit.ok()).toBeTruthy();const visitData=(await visit.json()).data
  const override=await request.put(`/api/visits/${fixture.draft.visitId}/draft`,{headers:{Authorization:`Bearer ${receptionToken}`},data:{expectedVersion:visitData.version,serviceLines:[{...visitData.serviceLines[0],actualCharge:'1.00'}]}});expect(override.status()).toBe(403)
  const callCenterLogin=await request.post('/api/auth/login',{data:{identifier:'callcenter',password:env.DEV_TEAM_PASSWORD}});expect(callCenterLogin.ok()).toBeTruthy();const callCenterToken=(await callCenterLogin.json()).data.accessToken
  const services=await request.get('/api/services?status=ACTIVE',{headers:{Authorization:`Bearer ${callCenterToken}`}})
  if(services.ok()){for(const service of (await services.json()).data){expect(service).not.toHaveProperty('referencePrice');expect(service).not.toHaveProperty('restoration');expect(service).not.toHaveProperty('sourcePriceNote')}}else expect(services.status()).toBe(403)
})
