import type { EmailSender } from '../src/modules/auth/contracts/email-sender'
import { createAuthModule } from '../src/modules/auth/auth.factory'
import { CryptoOneTimeTokenService } from '../src/modules/auth/infrastructure/crypto-one-time-token.service'
import { PostgresSecurityAuditWriter } from '../src/modules/auth/infrastructure/postgres-security-audit-writer'
import { EmployeeService } from '../src/modules/employees/application/employee.service'
import { KnexEmployeeRepository } from '../src/modules/employees/infrastructure/knex-employee.repository'
import { KnexEmployeeUnitOfWork } from '../src/modules/employees/infrastructure/knex-employee-unit-of-work'
import { createDoctorModule } from '../src/modules/doctors/doctor.factory'
import { SettingsService } from '../src/modules/settings/settings.service'
import { db } from '../src/shared/database/knex'

const EXPECTED_DATABASE = 'class_dent_v1_human_uat'
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

class LocalUatMailbox implements EmailSender {
  private invitations = new Map<string, string>()
  private resets = new Map<string, string>()

  async sendInvitation(input: { email: string; token: string }) {
    this.invitations.set(input.email, input.token)
  }

  async sendPasswordReset(input: { email: string; token: string }) {
    this.resets.set(input.email, input.token)
  }

  async sendPasswordChanged() {}

  takeInvitation(email: string) {
    const token = this.invitations.get(email)
    this.invitations.delete(email)
    if (!token) throw new Error(`Local UAT invitation was not captured for ${email}`)
    return token
  }

  takeReset(email: string) {
    const token = this.resets.get(email)
    this.resets.delete(email)
    if (!token) throw new Error(`Local UAT password reset was not captured for ${email}`)
    return token
  }
}

function assertSafeTarget() {
  if (process.env.NODE_ENV !== 'uat') throw new Error('Login repair requires NODE_ENV=uat')
  if (process.env.DB_NAME !== EXPECTED_DATABASE) throw new Error(`Login repair requires DB_NAME=${EXPECTED_DATABASE}`)
  if (!LOCAL_HOSTS.has(String(process.env.DB_HOST ?? '').toLowerCase())) throw new Error('Login repair requires localhost PostgreSQL')
  for (const name of ['DEV_OWNER_PASSWORD', 'DEV_RECEPTION_PASSWORD', 'DEV_TEAM_PASSWORD']) {
    if (!process.env[name]) throw new Error(`Missing ${name} in the local UAT environment`)
  }
}

async function logout(authService: ReturnType<typeof createAuthModule>['authService'], accessToken: string) {
  const request = await authService.authenticateRequest(accessToken)
  await authService.logoutCurrentSession(request.sessionId)
}

async function main() {
  assertSafeTarget()
  const actualDatabase = String((await db.raw('select current_database() as name')).rows[0].name)
  if (actualDatabase !== EXPECTED_DATABASE) throw new Error(`Connected database mismatch: ${actualDatabase}`)

  const mailbox = new LocalUatMailbox()
  const authModule = createAuthModule()
  const ownerEmail = 'owner@classdent.local'
  let ownerSession
  try {
    ownerSession = await authModule.authService.login('owner', process.env.DEV_OWNER_PASSWORD!, { userAgent: 'local-uat-repair', ipAddress: '127.0.0.1' })
  } catch {
    await authModule.authService.requestForgotPassword(ownerEmail)
    await authModule.authService.completePasswordReset(mailbox.takeReset(ownerEmail), process.env.DEV_OWNER_PASSWORD!)
    ownerSession = await authModule.authService.login('owner', process.env.DEV_OWNER_PASSWORD!, { userAgent: 'local-uat-repair', ipAddress: '127.0.0.1' })
  }

  try {
    const clinicId = ownerSession.clinic.id
    const branch = await db('branches').select('id').where({ clinic_id: clinicId, code: 'MAIN', is_active: true }).first()
    const callCenterRole = await db('roles').select('id').where({ clinic_id: clinicId, code: 'CALL_CENTER', is_active: true }).first()
    if (!branch || !callCenterRole) throw new Error('Local UAT MAIN branch or CALL_CENTER role is missing')

    let otherAccount = await db('users').select('id', 'email', 'status').where({ clinic_id: clinicId, username: 'callcenter.other' }).first()
    if (!otherAccount) {
      const employees = new EmployeeService(
        new KnexEmployeeRepository(),
        new KnexEmployeeUnitOfWork(),
        new CryptoOneTimeTokenService(),
        mailbox,
        new PostgresSecurityAuditWriter(),
      )
      const result = await employees.createWithAccount(ownerSession, {
        fullName: 'كول سنتر — الخدمات الأخرى والتركيبات',
        jobTitle: 'Call Center',
        department: 'Call Center',
        workBranchIds: [branch.id],
        email: 'callcenter.other@classdent.local',
        username: 'callcenter.other',
        roleIds: [callCenterRole.id],
        accessBranchIds: [branch.id],
      })
      await authModule.authService.acceptInvitation(mailbox.takeInvitation(result.account.email), process.env.DEV_TEAM_PASSWORD!)
      otherAccount = { id: result.account.id, email: result.account.email, status: 'ACTIVE' }
    }

    const requiredAccounts = [
      ['owner', 'OWNER', process.env.DEV_OWNER_PASSWORD!],
      ['reception', 'RECEPTION', process.env.DEV_RECEPTION_PASSWORD!],
      ['doctor', 'DOCTOR', process.env.DEV_TEAM_PASSWORD!],
      ['dr.safi', 'DOCTOR', process.env.DEV_TEAM_PASSWORD!],
      ['callcenter', 'CALL_CENTER', process.env.DEV_TEAM_PASSWORD!],
      ['callcenter.other', 'CALL_CENTER', process.env.DEV_TEAM_PASSWORD!],
    ] as const

    for (const [username, expectedRole, password] of requiredAccounts) {
      const account = await db('users').select('id', 'email', 'status').where({ clinic_id: clinicId, username }).first()
      if (!account) throw new Error(`Required local UAT account is missing: ${username}`)
      const role = await db('roles').select('id').where({ clinic_id: clinicId, code: expectedRole, is_active: true }).first()
      const employee = await db('employees').select('id', 'employment_status').where({ clinic_id: clinicId, user_id: account.id }).first()
      if (!role || !employee || employee.employment_status !== 'ACTIVE') throw new Error(`Required active employee/role is missing: ${username}`)
      await authModule.accountAdminService.setRoles(ownerSession, account.id, [role.id])
      await authModule.accountAdminService.setBranches(ownerSession, account.id, [branch.id])
      if (account.status === 'DISABLED') await authModule.accountAdminService.setAccountEnabled(ownerSession, account.id, true)

      let session
      try {
        session = await authModule.authService.login(username, password, { userAgent: 'local-uat-verification', ipAddress: '127.0.0.1' })
      } catch {
        await authModule.accountAdminService.adminRequestPasswordReset(ownerSession, account.id)
        await authModule.authService.completePasswordReset(mailbox.takeReset(account.email), password)
        session = await authModule.authService.login(username, password, { userAgent: 'local-uat-verification', ipAddress: '127.0.0.1' })
      }
      await logout(authModule.authService, session.accessToken)
    }

    const doctors = createDoctorModule()
    for (const [username, specialty] of [['doctor', 'طب أسنان عام'], ['dr.safi', 'تقويم الأسنان']] as const) {
      const profile = await db('doctor_profiles as profile')
        .select('profile.id', 'profile.specialty')
        .join('employees as employee', 'employee.id', 'profile.employee_id')
        .join('users as account', 'account.id', 'employee.user_id')
        .where({ 'profile.clinic_id': clinicId, 'account.username': username })
        .first()
      if (!profile) throw new Error(`Doctor profile is missing: ${username}`)
      if (profile.specialty !== specialty) await doctors.update(ownerSession, profile.id, { specialty })
    }

    const settings = new SettingsService()
    const assignments = [
      ['callcenter', 'ORTHODONTICS'],
      ['callcenter.other', 'PROSTHODONTICS_OTHER'],
    ] as const
    for (const [username, specialization] of assignments) {
      const employee = await db('employees as employee')
        .select('employee.id')
        .join('users as account', 'account.id', 'employee.user_id')
        .where({ 'employee.clinic_id': clinicId, 'account.username': username })
        .first()
      if (!employee) throw new Error(`Call Center employee is missing: ${username}`)
      await settings.setCallCenterAssignment(ownerSession, { branchId: branch.id, employeeId: employee.id, specialization })
    }

    console.log('LOCAL_UAT_LOGIN_REPAIR_OK accounts=6 doctors=2 call_center_assignments=2 secrets=none')
  } finally {
    await logout(authModule.authService, ownerSession.accessToken).catch(() => undefined)
    await db.destroy()
  }
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : String(error))
  await db.destroy()
  process.exitCode = 1
})
