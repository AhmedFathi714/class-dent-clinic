import { expect, test } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import { setHistoricalBusinessClock } from './support/historicalBusinessClock'

test.skip(process.env.RECOVERY_FULLSTACK !== 'true', 'Requires isolated operational recovery runner')

type RecoveryFixture = { patientId: string; name: string; appointmentId: string; contextAppointmentId?: string }

async function verifyCreationVisit(page: Page, testInfo: TestInfo, target: RecoveryFixture, completeCase: boolean) {
  const patient = page.getByText(target.name, { exact: true }).first()
  await expect(patient).toBeVisible()
  await patient.locator('xpath=ancestor::div[contains(@class,"p-5")][1]').getByRole('button', { name: 'فتح الحالة', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'لا، بدون تغيير' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'بدء الجلسة', exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/doctor/appointments/' + target.appointmentId + '$'))
  await page.getByLabel('التشخيص / التقييم الإكلينيكي *', { exact: true }).fill('تقييم كشف صناعي بلا إجراء')
  await page.getByRole('button', { name: 'انتهاء التقييم — لا يوجد علاج إضافي بدأ الآن' }).click()
  await expect(page.getByText(/تم الحفظ الساعة/)).toBeVisible()
  await page.getByRole('link', { name: 'فتح / إنشاء حالة تقويم' }).click()

  await page.getByLabel('التشخيص / ملخص الحالة *').fill('ملخص تقويم صناعي من كشف الأسنان')
  await page.getByRole('button', { name: 'إنشاء ملف التقويم', exact: true }).click()
  await page.getByRole('button', { name: 'طلب أشعة أو فحص' }).click()
  await page.getByLabel('نوع الأشعة / الفحص المطلوب *').fill('فحص صناعي')
  await page.getByLabel('السبب الإكلينيكي *').fill('سبب إكلينيكي صناعي')
  await page.getByRole('button', { name: 'تسجيل طلب الأشعة' }).click()
  await page.getByRole('button', { name: 'تسجيل نتيجة ورقية مستلمة' }).click()
  await page.getByLabel('وصف النتيجة الورقية *').fill('نتيجة ورقية صناعية')
  await page.getByRole('button', { name: 'حفظ الاستلام الورقي' }).click()
  await page.getByLabel('قراءة الطبيب والنتائج الإكلينيكية *').fill('مراجعة إكلينيكية صناعية')
  await page.getByRole('button', { name: 'اعتماد مراجعة النتيجة' }).click()
  await page.getByRole('button', { name: 'إضافة مقترح العلاج' }).click()
  await page.getByLabel('العلاج المقترح *').fill('مقترح إكلينيكي صناعي')
  await page.getByLabel('المدة المتوقعة بالشهور *').fill('12')
  await page.getByLabel('الفاصل بين المتابعات بالأيام *').fill('28')
  await page.getByRole('button', { name: 'حفظ مقترح العلاج' }).click()
  const changeProgress = async (action: string) => {
    await page.getByRole('button', { name: action, exact: true }).click()
    await page.getByLabel('سبب التغيير *').fill('قرار إكلينيكي صناعي')
    const response = page.waitForResponse(res => res.url().endsWith('/orthodontic-case/progress') && res.request().method() === 'POST')
    await page.getByRole('button', { name: 'حفظ الحالة', exact: true }).click()
    return await response
  }
  expect((await changeProgress('بدء العلاج')).status()).toBe(200)

  if (target.contextAppointmentId) {
    await page.getByRole('link', { name: 'العودة لمرضاي اليوم' }).click()
    await page.getByRole('button', { name: /^كل حالات التقويم/ }).click()
    const allCases = page.getByRole('heading', { name: 'كل حالات التقويم المصرح بها' }).locator('xpath=ancestor::section[1]')
    await expect(allCases.getByText(target.name, { exact: true })).toBeVisible({ timeout: 12_000 })
    await allCases.getByPlaceholder('اسم المريض أو رقم الملف').fill(target.name)
    const caseLink = allCases.getByRole('link', { name: 'سجل التقويم' })
    await expect(caseLink).toHaveAttribute('href', '/doctor/orthodontics/' + target.contextAppointmentId)
    await caseLink.click()
    await expect(page).toHaveURL(new RegExp('/doctor/orthodontics/' + target.contextAppointmentId + '$'))
    await expect(page.getByRole('link', { name: 'استكمال متابعة اليوم' })).toHaveCount(0)
  }
  for (const [action, evidenceName] of [['إتمام الحالة إكلينيكيًا', 'completion'], ['إيقاف الحالة', 'discontinuation']]) {
    const response = await changeProgress(action)
    expect(response.status()).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'ORTHODONTIC_CASE_OPEN_VISIT', category: 'BUSINESS_REJECTION' } })
    const conflict = page.getByRole('alert').filter({ hasText: 'أنهِ الزيارة المفتوحة المرتبطة بحالة التقويم أولًا' })
    await expect(conflict).toBeVisible()
    const resume = conflict.getByRole('link', { name: 'استكمال وإنهاء الزيارة أولًا' })
    await expect(resume).toHaveAttribute('href', '/doctor/appointments/' + target.appointmentId)
    if (target.contextAppointmentId) {
      expect((await response.json()).error.details).toEqual({ blockingAppointmentId: target.appointmentId })
    }
    await page.screenshot({ path: testInfo.outputPath('creation-' + evidenceName + '-409.png'), fullPage: true })
    if (evidenceName === 'completion') await page.getByRole('button', { name: 'رجوع', exact: true }).click()
    else await resume.click()
  }
  await expect(page).toHaveURL(new RegExp('/doctor/appointments/' + target.appointmentId + '$'))
  await expect(page.getByRole('textbox', { name: 'التشخيص / التقييم الإكلينيكي *', exact: true })).toHaveValue('تقييم كشف صناعي بلا إجراء', { timeout: 10_000 })
  await page.getByRole('button', { name: 'إنهاء الجلسة', exact: true }).click()
  const finish = page.waitForResponse(response => response.url().endsWith('/complete') && response.request().method() === 'POST')
  await page.getByRole('dialog').getByRole('button', { name: 'إنهاء الزيارة', exact: true }).click()
  expect((await finish).status()).toBe(200)
  await expect(page).toHaveURL(/\/doctor(?:\?.*)?$/)
  await page.goto('/doctor/orthodontics/' + (target.contextAppointmentId ?? target.appointmentId))
  const terminal = await changeProgress(completeCase ? 'إتمام الحالة إكلينيكيًا' : 'إيقاف الحالة')
  expect(terminal.status()).toBe(200)
  expect(await terminal.json()).toMatchObject({ data: { clinicalProgressStatus: completeCase ? 'COMPLETED' : 'DISCONTINUED' } })
  await expect(page.getByRole('button', { name: 'إتمام الحالة إكلينيكيًا', exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('creation-finished-terminal-200.png'), fullPage: true })
}

test('Doctor recovery and case lifecycle remain safe across real business-day phases', async ({ page }, testInfo) => {
  const [previous, current, orthodontic, creationComplete, creationDiscontinue] = JSON.parse(process.env.RECOVERY_FIXTURE ?? '[]') as RecoveryFixture[]
  await setHistoricalBusinessClock(page, new Date(process.env.TEST_NOW_ISO!))
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill('recovery.doctor')
  await page.locator('input[type="password"]').fill(process.env.DEV_TEAM_PASSWORD!)
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  await expect(page).toHaveURL(/\/doctor/)
  if (process.env.RECOVERY_PHASE === 'CREATE_COMPLETE' || process.env.RECOVERY_PHASE === 'CREATE_DISCONTINUE') {
    test.setTimeout(60_000)
    const completeCase = process.env.RECOVERY_PHASE === 'CREATE_COMPLETE'
    await verifyCreationVisit(page, testInfo, completeCase ? creationComplete : creationDiscontinue, completeCase)
    return
  }
  if (process.env.RECOVERY_PHASE === 'STRANDED') {
    await page.goto(`/doctor/appointments/${orthodontic.appointmentId}`)
    await expect(page.getByRole('alert')).toContainText('حالة التقويم المرتبطة انتهت والزيارة ما زالت مفتوحة')
    await expect(page.getByRole('button', { name: 'مراجعة وإنهاء الجلسة' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'مراجعة سجل الحالة' })).toHaveAttribute('href', `/doctor/orthodontics/${orthodontic.appointmentId}`)
    return
  }
  if (process.env.RECOVERY_PHASE === 'RECOVER') {
    const unresolved = page.getByRole('region', { name: 'زيارات سابقة لم تنته' })
    await expect(unresolved).toContainText(previous.name)
    await page.screenshot({ path: testInfo.outputPath('previous-visit-1366.png'), fullPage: true })
    await unresolved.getByRole('link', { name: 'استكمال الجلسة' }).click()
    await expect(page.getByLabel('ملاحظات الطبيب الخاصة (اختياري)')).toHaveValue('مسودة محفوظة قبل منتصف الليل')
    await page.getByRole('button', { name: 'إنهاء الجلسة', exact: true }).click()
    const complete = page.waitForResponse(response => response.url().endsWith('/complete') && response.request().method() === 'POST')
    await page.getByRole('dialog').getByRole('button', { name: 'إنهاء الزيارة', exact: true }).click()
    expect((await complete).status()).toBe(200)
    await expect(page).toHaveURL(/\/doctor(?:\?.*)?$/)
  }
  if (process.env.RECOVERY_PHASE === 'ORTHO') await page.getByRole('button', { name: /^كل حالات التقويم/ }).click()
  const target = process.env.RECOVERY_PHASE === 'OPEN' ? previous : process.env.RECOVERY_PHASE === 'ORTHO' ? orthodontic : current
  await expect(page.getByText(target.name, { exact: true }).first()).toBeVisible()
  await page.getByText(target.name, { exact: true }).first().locator('xpath=ancestor::div[contains(@class,"p-5")][1]').getByRole('button', { name: 'فتح الحالة', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'لا، بدون تغيير' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'بدء الجلسة', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/doctor/appointments/${target.appointmentId}$`))
  if (process.env.RECOVERY_PHASE !== 'ORTHO') {
    await page.getByLabel('التشخيص / التقييم الإكلينيكي *', { exact: true }).fill('تقييم صناعي بدون إجراء')
    await page.getByRole('button', { name: 'انتهاء التقييم — لا يوجد علاج إضافي بدأ الآن' }).click()
    await page.getByLabel('ملاحظات الطبيب الخاصة (اختياري)').fill('مسودة محفوظة قبل منتصف الليل')
    await expect(page.getByText(/تم الحفظ الساعة/)).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('ملاحظات الطبيب الخاصة (اختياري)')).toHaveValue('مسودة محفوظة قبل منتصف الليل')
  }
  if (process.env.RECOVERY_PHASE === 'RECOVER') {
    await page.getByRole('button', { name: 'إنهاء الجلسة', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'إنهاء الزيارة', exact: true }).click()
    await expect(page).toHaveURL(/\/doctor(?:\?.*)?$/)
  }
  if (process.env.RECOVERY_PHASE === 'ORTHO') {
    await page.getByRole('link', { name: 'عرض سجل التقويم الكامل' }).click()
    const history = page.getByRole('heading', { name: 'سجل متابعات التقويم' }).locator('..')
    await expect(history.getByText(/^Synthetic historical note \d+$/)).toHaveCount(10)
    await page.getByRole('button', { name: 'متابعات أقدم', exact: true }).click()
    await expect(history.getByText(/^Synthetic historical note \d+$/)).toHaveCount(12)
    await expect(history.getByText(/^Synthetic historical note \d+$/)).toHaveText(Array.from({length:12},(_,index)=>`Synthetic historical note ${12-index}`))
    for (let index = 1; index <= 12; index++) await expect(history.getByText(`Synthetic historical note ${index}`, { exact: true })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'متابعات أقدم', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('orthodontic-history-1366.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: 'فتح القائمة', exact: true }).click()
    await page.locator('aside').getByRole('button', { name: 'إغلاق القائمة', exact: true }).click()
    await expect.poll(() => page.locator('aside').evaluate(element => element.getBoundingClientRect().left)).toBeGreaterThanOrEqual(390)
    await page.evaluate(() => window.scrollTo(0, 0))
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('orthodontic-history-390.png'), fullPage: true })
    for (const action of ['إتمام الحالة إكلينيكيًا', 'إيقاف الحالة']) {
      await page.getByRole('button', { name: action, exact: true }).click()
      await page.getByLabel('سبب التغيير *').fill('Synthetic final course decision')
      const rejected = page.waitForResponse(response => response.url().endsWith('/orthodontic-case/progress') && response.request().method() === 'POST')
      await page.getByRole('button', { name: 'حفظ الحالة', exact: true }).click()
      expect((await rejected).status()).toBe(409)
      await expect(page.getByText('أنهِ الزيارة المفتوحة المرتبطة بحالة التقويم أولًا، ثم أعد محاولة إنهاء الحالة أو إيقافها.')).toBeVisible()
      await page.getByRole('button', { name: 'رجوع', exact: true }).click()
    }
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto(`/doctor/appointments/${orthodontic.appointmentId}`)
    await page.getByRole('button', { name: 'راجعته — بدون تغيير', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'راجعته — بدون تغيير', exact: true }).click()
    await expect(page.getByText('تمت مراجعة النسخة الحالية')).toBeVisible()
    await page.getByLabel('ملاحظة متابعة اليوم', { exact: true }).fill('متابعة صناعية نهائية محفوظة')
    await expect(page.getByRole('button', { name: 'مراجعة وإنهاء الجلسة' })).toBeEnabled()
    await page.getByRole('button', { name: 'مراجعة وإنهاء الجلسة' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'إنهاء الزيارة', exact: true }).click()
    await expect(page).toHaveURL(/\/doctor(?:\?.*)?$/)
    await page.goto(`/doctor/orthodontics/${orthodontic.appointmentId}`)
    await page.getByRole('button', { name: 'إتمام الحالة إكلينيكيًا', exact: true }).click()
    await page.getByLabel('سبب التغيير *').fill('Synthetic completed course after clinical visit')
    const completed = page.waitForResponse(response => response.url().endsWith('/orthodontic-case/progress') && response.request().method() === 'POST')
    await page.getByRole('button', { name: 'حفظ الحالة', exact: true }).click()
    expect((await completed).status()).toBe(200)
    await page.reload()
    await expect(page.getByRole('button', { name: 'إتمام الحالة إكلينيكيًا', exact: true })).toHaveCount(0)
  }

})
