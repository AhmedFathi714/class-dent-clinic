import { generateKeyPairSync, createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test, expect, type Browser, type Page } from '@playwright/test'
import type { Knex } from '../../backend/node_modules/knex'

test.skip(process.env.FIRST_OWNER_RECIPIENT_BROWSER_TEST !== 'true', 'Requires a fresh isolated first Owner browser runtime')
test.describe.configure({ mode: 'serial' })
const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url))
const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../backend')
const { bootstrapFirstOwner, encryptCredential } = backendRequire('./scripts/bootstrap-first-owner')
const { initializeCleanRelease } = backendRequire('./scripts/initialize-clean-release')
const { createRecoveryChallenge, recoverFirstOwner } = backendRequire('./scripts/recover-first-owner')
let db: Knex, directory: string, privatePem: string, publicPem: string, fingerprint: string, userId: string
let originalEnvelope: object
const email = 'first.owner.browser@example.invalid'
const output = (name: string) => path.join(directory, `${name}.json`)

test.beforeAll(async () => {
  if (process.env.NODE_ENV !== 'test' || process.env.DB_HOST !== '127.0.0.1'
    || process.env.DB_PORT !== '55449' || process.env.DB_NAME !== 'onboarding_first_owner_browser_test'
    || process.env.TEST_DATABASE_NAME !== process.env.DB_NAME || process.env.PORT !== '3133') throw new Error('ISOLATED_FIRST_OWNER_RUNTIME_REQUIRED')
  db = backendRequire('knex')({ client: 'pg', connection: {
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
  }, pool: { min: 0, max: 3 } })
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'class-dent-first-owner-browser-'))
  fs.chmodSync(directory, 0o700)
  const pair = generateKeyPairSync('rsa', { modulusLength: 3072 })
  privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  fingerprint = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
  await initializeCleanRelease(db, { verified: true, approvalReference: 'SYNTHETIC-BROWSER',
    clinic: { name: 'Synthetic Browser Clinic', code: 'FIRST_OWNER_BROWSER', timezone: 'Africa/Cairo' },
    branches: [{ name: 'Synthetic Browser Branch', code: 'FIRST_OWNER_BROWSER' }],
  })
  const clinic = await db('clinics').first(), branch = await db('branches').first()
  await bootstrapFirstOwner(db, { verified: true, emailVerified: true, publicKeyOwnershipVerified: true,
    approvalReference: 'SYNTHETIC-BROWSER', clinicId: clinic.id, branchIds: [branch.id],
    name: 'Synthetic Browser Owner', username: 'first.owner.browser', email, publicKeyFingerprint: fingerprint,
  }, publicPem, output('original'))
  originalEnvelope = JSON.parse(fs.readFileSync(output('original'), 'utf8'))
  userId = (await db('users').first()).id
})

test.afterAll(async () => {
  if (db) await db.destroy()
  if (directory) fs.rmSync(directory, { recursive: true, force: true })
  privatePem = ''
})

async function utility(browser: Browser) {
  const context = await browser.newContext({ offline: true, acceptDownloads: true })
  const page = await context.newPage()
  const requests: string[] = [], messages: string[] = []
  page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  page.on('console', message => messages.push(message.text()))
  await page.goto(pathToFileURL(path.join(backend, 'scripts/first-owner-recipient.html')).href)
  await expect(page.getByRole('heading', { name: 'First Owner · Offline handoff' })).toBeVisible()
  return { context, page, requests, messages }
}

async function selectKey(page: Page, key = privatePem, pin = fingerprint) {
  await page.getByLabel('Verified SHA-256 fingerprint').fill(pin)
  await page.getByLabel('Private key (PKCS8 PEM)').setInputFiles({ name: 'recipient.pem', mimeType: 'application/x-pem-file', buffer: Buffer.from(key) })
}

async function selectEnvelope(page: Page, envelope: object) {
  await page.getByLabel('Encrypted envelope').setInputFiles({ name: 'handoff.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(envelope)) })
}

for (const kind of ['wrong recipient key', 'wrong trusted fingerprint', 'tampered ciphertext', 'expired envelope'] as const) {
  test(`offline recipient refuses ${kind} without network, storage or credential disclosure`, async ({ browser }) => {
    const local = await utility(browser)
    try {
      const wrongKey = kind === 'wrong recipient key'
        ? generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() : privatePem
      await selectKey(local.page, wrongKey, kind === 'wrong trusted fingerprint' ? '0'.repeat(64) : fingerprint)
      const envelope = kind === 'tampered ciphertext' ? { ...originalEnvelope, ciphertext: randomBytes(64).toString('base64') }
        : kind === 'expired envelope' ? encryptCredential({ email, temporaryPassword: randomBytes(18).toString('base64url'), expiresAt: new Date(0).toISOString() }, publicPem, fingerprint)
          : originalEnvelope
      await selectEnvelope(local.page, envelope)
      await local.page.getByRole('button', { name: 'Open locally' }).click()
      await expect(local.page.getByRole('status')).toContainText('Could not complete safely')
      await expect(local.page.locator('#credential')).toBeHidden()
      expect((await local.page.locator('#password').inputValue()).length === 0).toBe(true)
      expect(local.requests.length).toBe(0)
      expect(local.messages.some(message => message.includes(privatePem))).toBe(false)
      expect(await local.page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0)
    } finally { await local.context.close() }
  })
}

async function openCredential(browser: Browser, envelope: object) {
  const local = await utility(browser)
  try {
    await selectKey(local.page)
    await selectEnvelope(local.page, envelope)
    await local.page.getByRole('button', { name: 'Open locally' }).click()
    await expect(local.page.getByRole('status')).toContainText('Credential authenticated locally. Password is masked.')
    await expect(local.page.getByLabel('Temporary password', { exact: true })).toHaveAttribute('type', 'password')
    await local.page.getByRole('button', { name: 'Reveal password', exact: true }).click()
    await expect(local.page.getByLabel('Temporary password', { exact: true })).toHaveAttribute('type', 'text')
    const password = await local.page.getByLabel('Temporary password', { exact: true }).inputValue()
    expect(password.length === 24).toBe(true)
    await local.page.getByRole('button', { name: 'Hide password', exact: true }).click()
    await expect(local.page.getByLabel('Temporary password', { exact: true })).toHaveAttribute('type', 'password')
    expect(local.requests.length).toBe(0)
    expect(local.messages.some(message => message.includes(privatePem) || message.includes(password))).toBe(false)
    expect(await local.page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0)
    await local.page.getByRole('button', { name: 'Clear all sensitive data' }).click()
    expect((await local.page.locator('#password').inputValue()).length === 0).toBe(true)
    expect(await local.page.locator('#private-key').evaluate((input: HTMLInputElement) => input.files?.length)).toBe(0)
    return password
  } finally { await local.context.close() }
}

async function signChallenge(browser: Browser, name: string) {
  await createRecoveryChallenge(db, userId, publicPem, output(`${name}-challenge`))
  const local = await utility(browser)
  try {
    await selectKey(local.page)
    await local.page.getByLabel('Recovery challenge', { exact: true }).setInputFiles(output(`${name}-challenge`))
    await expect(local.page.getByRole('button', { name: 'Sign and download recovery request' })).toBeDisabled()
    await local.page.getByRole('button', { name: 'Review challenge' }).click()
    await expect(local.page.locator('#challenge-details')).toContainText(userId)
    await expect(local.page.getByRole('button', { name: 'Sign and download recovery request' })).toBeDisabled()
    await local.page.getByRole('checkbox', { name: 'I verified this is my original account and authorize recovery.' }).check()
    const downloaded = local.page.waitForEvent('download')
    await local.page.getByRole('button', { name: 'Sign and download recovery request' }).click()
    const download = await downloaded
    const downloadedPath = await download.path()
    if (!downloadedPath) throw new Error('SIGNED_REQUEST_DOWNLOAD_MISSING')
    const contents = fs.readFileSync(downloadedPath, 'utf8')
    const signed = JSON.parse(contents)
    expect(contents.includes(privatePem)).toBe(false)
    expect(Object.keys(signed).sort()).toEqual(['challenge', 'signature'])
    expect(local.requests.length).toBe(0)
    expect(local.messages.some(message => message.includes(privatePem))).toBe(false)
    await expect(local.page.locator('#credential')).toBeHidden()
    expect((await local.page.locator('#password').inputValue()).length === 0).toBe(true)
    await download.delete()
    return signed
  } finally { await local.context.close() }
}

async function login(page: Page, password: string) {
  await page.goto('/login')
  await page.getByLabel('اسم المستخدم أو البريد الإلكتروني').fill(email)
  await page.getByLabel('كلمة المرور', { exact: true }).fill(password)
  const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'دخول إلى مساحة العمل' }).click()
  const result = await response
  expect(result.status()).toBe(200)
  return (await result.json()).data.accessToken as string
}

test('first Owner receives locally, authorizes lost and expired recovery, then completes real forced-change login', async ({ browser, page, request }) => {
  const original = await openCredential(browser, originalEnvelope)
  const originalSession = await login(page, original)
  await expect(page.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
  const restricted = await request.get('/api/patients', { headers: { Authorization: `Bearer ${originalSession}` } })
  expect(restricted.status()).toBe(403)
  expect((await restricted.json()).error.code).toBe('AUTH_PASSWORD_CHANGE_REQUIRED')

  const signedLost = await signChallenge(browser, 'lost')
  await recoverFirstOwner(db, signedLost, publicPem, output('lost-replacement'), 'SYNTHETIC-LOST-BROWSER')
  expect((await request.post('/api/auth/login', { data: { identifier: email, password: original } })).status()).toBe(401)
  expect((await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${originalSession}` } })).status()).toBe(401)
  const replacement = await openCredential(browser, JSON.parse(fs.readFileSync(output('lost-replacement'), 'utf8')))
  const lostSession = await login(page, replacement)
  await expect(page.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
  let replayRejected = false
  try { await recoverFirstOwner(db, signedLost, publicPem, output('replayed'), 'SYNTHETIC-REPLAY') } catch { replayRejected = true }
  expect(replayRejected).toBe(true)
  expect(fs.existsSync(output('replayed'))).toBe(false)

  // Explicit isolated fixture time transition: prove the approved recovery works
  // when the pending credential has expired; no production clocks are changed.
  await db('users').where({ id: userId }).update({ temporary_password_expires_at: new Date(0) })
  expect((await request.post('/api/auth/login', { data: { identifier: email, password: replacement } })).status()).toBe(401)
  const signedExpired = await signChallenge(browser, 'expired')
  await recoverFirstOwner(db, signedExpired, publicPem, output('expired-replacement'), 'SYNTHETIC-EXPIRED-BROWSER')
  expect((await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${lostSession}` } })).status()).toBe(401)
  const current = await openCredential(browser, JSON.parse(fs.readFileSync(output('expired-replacement'), 'utf8')))
  const currentSession = await login(page, current)
  await expect(page.getByRole('heading', { name: 'اختَر كلمة مرورك قبل بدء العمل' })).toBeVisible()
  const chosen = `private synthetic browser passphrase ${randomUUID()}`
  await page.getByLabel('كلمة المرور الحالية', { exact: true }).fill(current)
  await page.getByLabel('كلمة المرور الجديدة', { exact: true }).fill(chosen)
  await page.getByLabel('تأكيد كلمة المرور الجديدة', { exact: true }).fill(chosen)
  await page.getByRole('button', { name: 'تغيير كلمة المرور', exact: true }).click()
  const changed = page.waitForResponse(r => r.url().endsWith('/change-password'))
  await page.getByRole('button', { name: 'حفظ كلمة المرور', exact: true }).click()
  expect((await changed).status()).toBe(204)
  await expect(page).toHaveURL(/\/login$/)
  expect((await request.post('/api/auth/login', { data: { identifier: email, password: current } })).status()).toBe(401)
  expect((await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${currentSession}` } })).status()).toBe(401)
  await login(page, chosen)
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  let completedRejected = false
  try { await createRecoveryChallenge(db, userId, publicPem, output('completed')) } catch { completedRejected = true }
  expect(completedRejected).toBe(true)
  expect(fs.existsSync(output('completed'))).toBe(false)
  const user = await db('users').where({ id: userId }).first()
  expect(user.must_change_password).toBe(false)
  expect(user.password_changed_at !== null).toBe(true)
  expect(Number((await db('users').count('* as count').first()).count)).toBe(1)
  const events = await db('security_audit_events').where({ action: 'FIRST_OWNER_CREDENTIAL_RECOVERED', target_user_id: userId })
  expect(events.length).toBe(2)
  expect([original, replacement, current, chosen, privatePem].some(secret => JSON.stringify(events).includes(secret))).toBe(false)
})
