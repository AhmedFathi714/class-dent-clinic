import { randomUUID } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../../shared/database/knex'
import type { AuthContext } from '../../auth/auth.types'
import { FinanceService } from '../application/finance.service'
import { KnexFinanceRepository } from '../infrastructure/knex-finance.repository'
import { AgreementRepository } from './agreement.repository'
import { AgreementService } from './agreement.service'
import { KnexJourneyRepository } from '../../journey/infrastructure/knex-journey.repository'
import { JourneyService } from '../../journey/application/journey.service'
import { ScheduleService } from '../../schedules/application/schedule.service'
import { KnexScheduleRepository } from '../../schedules/infrastructure/knex-schedule.repository'
import { centsToMoney, moneyToCents } from '../../../shared/money'
import { TreatmentBillingRepository } from '../treatment-billing/treatment-billing.repository'
import { TreatmentBillingService } from '../treatment-billing/treatment-billing.service'
import { errorMiddleware } from '../../../shared/middleware/error.middleware'
import { createAgreementRouter } from './agreement.routes'

const enabled = process.env.RUN_DB_INTEGRATION === 'true'
const { assertSafeTestDatabase } = require('../../../../scripts/test-database-guard') as { assertSafeTestDatabase: () => string }
if (enabled) assertSafeTestDatabase()

describe.skipIf(!enabled)('Orthodontic agreements PostgreSQL integration', () => {
  const now = new Date('2026-10-15T09:00:00.000Z')
  let clinicId = '', branchId = '', ownerId = '', receptionId = '', doctorUserId = '', doctorId = '', patientId = '', caseId = ''; let serviceIds:string[]=[]
  const permissions = ['patient_accounts.view', 'payments.view', 'payments.create', 'patient_credits.create', 'patient_credits.apply', 'finance_requests.create', 'finance_requests.review', 'finance_requests.execute', 'treatment_billing.activate']
  const context = (actor = ownerId, roles = ['OWNER'], customPermissions = permissions): AuthContext => ({ user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: actor, username: 'agreement.fixture', email: 'agreement.fixture@example.invalid', name: 'Agreement Fixture', initials: 'A', status: 'ACTIVE' }, clinic: { id: clinicId, name: 'Class Dent' }, branches: [{ id: branchId, name: 'Synthetic Agreement Branch' }], roles, permissions: customPermissions })
  const agreementService = new AgreementService(new AgreementRepository(db), () => now)
  const financeService = new FinanceService(new KnexFinanceRepository(db), () => now)
  const treatmentBillingService = new TreatmentBillingService(new TreatmentBillingRepository(db), () => now)

  async function seedLegacyDraft(input: {
    patientId: string
    caseId: string
    paymentMode: 'DOWN_PAYMENT_INSTALLMENTS' | 'FULL_PAYMENT'
    dueBasis: 'CALENDAR_DATE' | 'QUALIFYING_ATTENDANCE'
    pricingMethod: 'FIXED_MONTHLY' | 'AGREED_TOTAL'
    agreedTotal: string
    downPaymentAmount: string
    downPaymentDueDate: string
    firstInstallmentDate?: string
    monthlyInstallmentCount: number
    monthlyInstallmentAmount: string
    scopes: Array<{ serviceId: string; description: string; billingRelationship: 'INCLUDED_IN_AGREEMENT' | 'SEPARATE_BILLABLE_SERVICE' }>
  }) {
    const agreementId = randomUUID(), versionId = randomUUID()
    await db('orthodontic_financial_agreements').insert({
      id: agreementId, clinic_id: clinicId, branch_id: branchId, patient_id: input.patientId,
      orthodontic_case_id: input.caseId, responsible_doctor_id: doctorId,
      agreement_number: `LEGACY-${randomUUID().slice(0, 8)}`, status: 'DRAFT', current_version: 1, created_by: receptionId,
    })
    await db('orthodontic_agreement_versions').insert({
      id: versionId, clinic_id: clinicId, agreement_id: agreementId, version: 1, status: 'DRAFT', currency: 'EGP',
      pricing_method: input.pricingMethod, payment_mode: input.paymentMode, due_basis: input.dueBasis,
      agreed_total: input.agreedTotal, down_payment_amount: input.downPaymentAmount,
      down_payment_due_date: input.downPaymentDueDate, first_installment_date: input.firstInstallmentDate ?? null,
      monthly_installment_count: input.monthlyInstallmentCount, monthly_installment_amount: input.monthlyInstallmentAmount,
      final_payment_amount: '0.00', final_due_type: 'NONE', acceptance_policy_status: 'LEGACY_WORKFLOW', created_by: receptionId,
    })
    await db('orthodontic_agreement_scope_items').insert(input.scopes.map((scope) => ({
      clinic_id: clinicId, agreement_version_id: versionId, service_id: scope.serviceId,
      description: scope.description, billing_relationship: scope.billingRelationship,
    })))
    return (await agreementService.patientAgreements(context(receptionId, ['RECEPTION']), input.patientId)).agreements.find((agreement: any) => agreement.id === agreementId)
  }

  beforeAll(async () => {
    const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first(); clinicId = clinic.id
    branchId = randomUUID(); await db('branches').insert({ id: branchId, clinic_id: clinicId, name: 'Synthetic Agreement Branch', code: `AGR_${randomUUID().slice(0, 8)}`, is_active: true })
    ownerId = (await db('users').where({ clinic_id: clinicId, username: 'owner' }).first()).id
    receptionId = (await db('users').where({ clinic_id: clinicId, username: 'reception' }).first()).id
    const templateUser = await db('users').where({ id: ownerId }).first()
    doctorUserId = randomUUID()
    await db('users').insert({ ...templateUser, id: doctorUserId, username: `agreement.${doctorUserId}`, email: `${doctorUserId}@example.invalid`, display_name: 'Synthetic agreement doctor' })
    const doctorRole = await db('roles').where({ clinic_id: clinicId, code: 'DOCTOR', is_active: true }).first()
    await db('user_roles').insert({ clinic_id: clinicId, user_id: doctorUserId, role_id: doctorRole.id })
    await db('user_branches').insert({ clinic_id: clinicId, user_id: doctorUserId, branch_id: branchId })
    const [employee] = await db('employees').insert({ clinic_id: clinicId, user_id: doctorUserId, full_name: 'Synthetic agreement doctor', created_by: ownerId }).returning('id')
    const [doctor] = await db('doctor_profiles').insert({ clinic_id: clinicId, employee_id: employee.id, specialty: 'Orthodontics', status: 'ACTIVE' }).returning('id')
    doctorId = doctor.id
    await db('employee_branches').insert({ clinic_id: clinicId, employee_id: employee.id, branch_id: branchId })
    serviceIds = (await db('services').insert([
      { clinic_id: clinicId, name: 'Synthetic agreement included service', category: 'GENERAL', reference_price: '500.00', pricing_mode: 'APPROVED_DEFAULT', pricing_unit: 'PER_CASE', status: 'ACTIVE' },
      { clinic_id: clinicId, name: 'Synthetic agreement separate service', category: 'GENERAL', reference_price: '300.00', pricing_mode: 'APPROVED_DEFAULT', pricing_unit: 'PER_CASE', status: 'ACTIVE' },
    ]).returning('id')).map(row=>row.id)
    patientId = randomUUID(); await db('patients').insert({ id: patientId, clinic_id: clinicId, file_number: `AGR-${randomUUID().slice(0, 8)}`, full_name: 'Synthetic Orthodontic Agreement Patient', phone: '01000000771', normalized_phone: '201000000771', status: 'ACTIVE', created_by: ownerId, updated_by: ownerId })
    caseId = randomUUID(); await db('orthodontic_cases').insert({ id: caseId, clinic_id: clinicId, patient_id: patientId, origin_branch_id: branchId, responsible_doctor_id: doctorId, diagnosis_summary: 'Synthetic clinical summary', estimated_duration_months: 12, status: 'ACTIVE', created_by: ownerId })
    await db('cash_days').insert({ clinic_id: clinicId, branch_id: branchId, business_date: '2026-10-15', opening_cash: '0.00', status: 'OPEN', version: 1, opened_by: ownerId, opened_at: now })
  })

  afterAll(async () => { await db.destroy() })

  it('binds a new agreement draft to the current clinical proposal and keeps unresolved acceptance free of debt', async () => {
    const modernPatientId = randomUUID(), modernCaseId = randomUUID(), proposalId = randomUUID()
    await db('patients').insert({ id: modernPatientId, clinic_id: clinicId, file_number: `MOD-${randomUUID().slice(0, 8)}`, full_name: 'Synthetic Proposal Bound Patient', phone: '01000000779', normalized_phone: '201000000779', status: 'ACTIVE', created_by: ownerId, updated_by: ownerId })
    await db('orthodontic_cases').insert({ id: modernCaseId, clinic_id: clinicId, patient_id: modernPatientId, origin_branch_id: branchId, responsible_doctor_id: doctorId, diagnosis_summary: 'Synthetic proposal-bound clinical summary', estimated_duration_months: 18, status: 'ACTIVE', created_by: doctorUserId })
    const financialTerms = {
      patientId: modernPatientId,
      orthodonticCaseId: modernCaseId,
      branchId,
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      dueBasis: 'QUALIFYING_ATTENDANCE',
      pricingMethod: 'FIXED_MONTHLY',
      agreedTotal: '11700.00',
      downPaymentAmount: '900.00',
      downPaymentDueDate: '2026-10-15',
      monthlyInstallmentCount: 12,
      monthlyInstallmentAmount: '900.00',
      finalPaymentAmount: '0.00',
      finalDueType: 'NONE',
      scopeItems: [{ serviceId: serviceIds[0], description: 'Synthetic covered orthodontic treatment', billingRelationship: 'INCLUDED_IN_AGREEMENT' }],
    }
    await expect(agreementService.createDraft(context(receptionId, ['RECEPTION']), financialTerms)).rejects.toMatchObject({ statusCode: 409, code: 'ORTHODONTIC_PROPOSAL_REQUIRED' })
    expect(await db('orthodontic_financial_agreements').where({ patient_id: modernPatientId })).toHaveLength(0)
    await db('orthodontic_case_proposals').insert({ id: proposalId, clinic_id: clinicId, case_id: modernCaseId, version: 1, status: 'CURRENT', proposed_treatment: 'Synthetic proposal-bound fixed appliance treatment', expected_duration_months: 18, follow_up_interval_days: 28, follow_up_duration_minutes: 15, created_by_doctor_id: doctorId })

    const draftAuditCountBefore = Number((await db('audit_logs').where({ action: 'ORTHODONTIC_AGREEMENT_DRAFTED' }).count({ count: '*' }).first())?.count ?? 0)
    const financialWriteSnapshot = async () => ({
      agreements: Number((await db('orthodontic_financial_agreements').where({ patient_id: modernPatientId }).count({ count: '*' }).first())?.count ?? 0),
      versions: Number((await db('orthodontic_agreement_versions as version').join('orthodontic_financial_agreements as agreement', 'agreement.id', 'version.agreement_id').where('agreement.patient_id', modernPatientId).count({ count: '*' }).first())?.count ?? 0),
      obligations: Number((await db('orthodontic_agreement_obligations as obligation').join('orthodontic_financial_agreements as agreement', 'agreement.id', 'obligation.agreement_id').where('agreement.patient_id', modernPatientId).count({ count: '*' }).first())?.count ?? 0),
      charges: Number((await db('charges').where({ patient_id: modernPatientId }).count({ count: '*' }).first())?.count ?? 0),
      draftAudits: Number((await db('audit_logs').where({ action: 'ORTHODONTIC_AGREEMENT_DRAFTED' }).count({ count: '*' }).first())?.count ?? 0),
      activationAudits: Number((await db('audit_logs').where({ action: 'ORTHODONTIC_AGREEMENT_ACTIVATED' }).count({ count: '*' }).first())?.count ?? 0),
    })
    const beforeMaliciousDraft = await financialWriteSnapshot()
    await expect(agreementService.createDraft(context(receptionId, ['RECEPTION']), {
      ...financialTerms,
      agreedTotal: [11700],
      downPaymentAmount: [900],
      monthlyInstallmentAmount: [900],
      finalPaymentAmount: [0],
      clinicalProposalId: proposalId,
      clinicalProposalVersion: 1,
    })).rejects.toMatchObject({ statusCode: 400, code: 'ORTHODONTIC_AGREEMENT_INVALID_INPUT', details: { field: 'finalPaymentAmount' } })
    expect(await financialWriteSnapshot()).toEqual(beforeMaliciousDraft)

    await expect(agreementService.createDraft(context(receptionId, ['RECEPTION']), {
      ...financialTerms,
      agreedTotal: '10000000000.00',
      downPaymentAmount: '0.00',
      monthlyInstallmentCount: 1,
      monthlyInstallmentAmount: '10000000000.00',
      finalPaymentAmount: '0.00',
      clinicalProposalId: proposalId,
      clinicalProposalVersion: 1,
    })).rejects.toMatchObject({ statusCode: 400, code: 'ORTHODONTIC_AGREEMENT_INVALID_INPUT', details: { field: 'agreedTotal' } })
    expect(await financialWriteSnapshot()).toEqual(beforeMaliciousDraft)

    const app = express()
    app.use(express.json())
    app.use('/api/orthodontic-agreements', createAgreementRouter({ authenticateRequest: async () => ({ context: context(receptionId, ['RECEPTION']), sessionId: randomUUID() }) }, agreementService))
    app.use(errorMiddleware)
    const overflowResponse = await request(app)
      .post('/api/orthodontic-agreements')
      .set('Authorization', 'Bearer synthetic-agreement-token')
      .send({
        ...financialTerms,
        agreedTotal: '10000000000.00',
        downPaymentAmount: '0.00',
        monthlyInstallmentCount: 1,
        monthlyInstallmentAmount: '10000000000.00',
        finalPaymentAmount: '0.00',
        clinicalProposalId: proposalId,
        clinicalProposalVersion: 1,
      })
      .expect(400)
    expect(overflowResponse.body.error).toMatchObject({ code: 'ORTHODONTIC_AGREEMENT_INVALID_INPUT', details: { field: 'agreedTotal' } })
    expect(await financialWriteSnapshot()).toEqual(beforeMaliciousDraft)

    const { agreedTotal: _missingTotal, ...incompleteTerms } = financialTerms
    await expect(agreementService.createDraft(context(receptionId, ['RECEPTION']), {
      ...incompleteTerms,
      clinicalProposalId: proposalId,
      clinicalProposalVersion: 1,
    })).rejects.toMatchObject({ statusCode: 400, code: 'ORTHODONTIC_AGREEMENT_INVALID_INPUT', details: { field: 'agreedTotal' } })
    expect(await db('orthodontic_financial_agreements').where({ patient_id: modernPatientId })).toHaveLength(0)

    await expect(agreementService.createDraft(context(receptionId, ['RECEPTION']), {
      ...financialTerms,
      pricingMethod: 'AGREED_TOTAL',
      agreedTotal: '1500.00',
      downPaymentAmount: '1500.00',
      monthlyInstallmentCount: false,
      clinicalProposalId: proposalId,
      clinicalProposalVersion: 1,
    })).rejects.toMatchObject({ statusCode: 400, code: 'ORTHODONTIC_AGREEMENT_INVALID_INPUT', details: { field: 'monthlyInstallmentCount' } })
    expect(await db('orthodontic_financial_agreements').where({ patient_id: modernPatientId })).toHaveLength(0)
    expect(Number((await db('audit_logs').where({ action: 'ORTHODONTIC_AGREEMENT_DRAFTED' }).count({ count: '*' }).first())?.count ?? 0)).toBe(draftAuditCountBefore)

    const draft: any = await agreementService.createDraft(context(receptionId, ['RECEPTION']), {
      ...financialTerms,
      clinicalProposalId: proposalId,
      clinicalProposalVersion: 1,
    })

    expect(draft).toMatchObject({
      patientId: modernPatientId,
      orthodonticCaseId: modernCaseId,
      status: 'DRAFT',
      acceptancePolicyStatus: 'UNRESOLVED',
      clinicalProposal: {
        id: proposalId,
        version: 1,
        proposedTreatment: 'Synthetic proposal-bound fixed appliance treatment',
        expectedDurationMonths: 18,
        followUpIntervalDays: 28,
        followUpDurationMinutes: 15,
      },
    })
    const persistedVersion = await db('orthodontic_agreement_versions').where({ agreement_id: draft.id, version: 1 }).first()
    expect(persistedVersion).toMatchObject({ clinical_proposal_id: proposalId, clinical_proposal_version: 1, acceptance_policy_status: 'UNRESOLVED', agreed_total: '11700.00', down_payment_amount: '900.00', monthly_installment_count: 12, monthly_installment_amount: '900.00', final_payment_amount: '0.00' })
    expect(await db('orthodontic_agreement_obligations').where({ agreement_id: draft.id })).toHaveLength(0)
    expect(await db('charges').where({ patient_id: modernPatientId })).toHaveLength(0)

    await agreementService.submitReview(context(receptionId, ['RECEPTION']), draft.id, { expectedVersion: 1 })
    const blockedCommands = await Promise.allSettled([
      agreementService.recordAcceptance(context(receptionId, ['RECEPTION']), draft.id, { expectedVersion: 1, method: 'UNVERIFIED_UI_VALUE', reference: null }),
      agreementService.recordAcceptance(context(receptionId, ['RECEPTION']), draft.id, { expectedVersion: 1, method: 'FORGED_RETRY', reference: 'synthetic-forged-reference' }),
      agreementService.activate(context(), draft.id, { expectedVersion: 1, idempotencyKey: `blocked-activation-${modernCaseId}` }),
      agreementService.activate(context(), draft.id, { expectedVersion: 1, idempotencyKey: `blocked-activation-retry-${modernCaseId}` }),
    ])
    expect(blockedCommands).toHaveLength(4)
    for (const result of blockedCommands) {
      expect(result.status).toBe('rejected')
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ statusCode: 409, code: 'ORTHODONTIC_ACCEPTANCE_POLICY_PENDING' })
    }
    expect(await db('orthodontic_agreement_obligations').where({ agreement_id: draft.id })).toHaveLength(0)
    expect(await db('charges').where({ patient_id: modernPatientId })).toHaveLength(0)
    expect(await db('audit_logs').where({ entity_id: draft.id }).whereIn('action', ['ORTHODONTIC_AGREEMENT_ACCEPTANCE_RECORDED', 'ORTHODONTIC_AGREEMENT_ACTIVATED'])).toHaveLength(0)

    await db('orthodontic_case_proposals').where({ id: proposalId }).update({ status: 'SUPERSEDED', superseded_at: now })
    const [replacement] = await db('orthodontic_case_proposals').insert({ clinic_id: clinicId, case_id: modernCaseId, version: 2, status: 'CURRENT', proposed_treatment: 'Synthetic revised clinical proposal', expected_duration_months: 20, follow_up_interval_days: 28, follow_up_duration_minutes: 15, created_by_doctor_id: doctorId }).returning('*')
    await expect(agreementService.updateDraft(context(receptionId, ['RECEPTION']), draft.id, {
      ...financialTerms,
      expectedVersion: 1,
      clinicalProposalId: proposalId,
      clinicalProposalVersion: 1,
    })).rejects.toMatchObject({ statusCode: 409, code: 'ORTHODONTIC_PROPOSAL_VERSION_CONFLICT' })
    expect(replacement.version).toBe(2)
    expect(await db('orthodontic_agreement_versions').where({ agreement_id: draft.id })).toHaveLength(1)
  })

  it('keeps draft/review free of debt then activates one exact canonical schedule', async () => {
    const planId = randomUUID(), includedItemId = randomUUID(), separateItemId = randomUUID(), unrelatedPlanId = randomUUID(), unrelatedItemId = randomUUID()
    await db('treatment_plans').insert({ id: planId, clinic_id: clinicId, patient_id: patientId, doctor_id: doctorId, status: 'IN_PROGRESS', version: 1, created_by: doctorUserId })
    await db('treatment_plans').insert({ id: unrelatedPlanId, clinic_id: clinicId, patient_id: patientId, doctor_id: doctorId, status: 'COMPLETED', version: 1, created_by: doctorUserId })
    await db('orthodontic_cases').where({ clinic_id: clinicId, id: caseId }).update({ treatment_plan_id: planId })
    await db('treatment_plan_items').insert([
      { id: includedItemId, clinic_id: clinicId, treatment_plan_id: planId, service_id: serviceIds[0], description: 'Synthetic included pending treatment', sequence: 1, approval_status: 'PENDING', execution_status: 'PLANNED' },
      { id: separateItemId, clinic_id: clinicId, treatment_plan_id: planId, service_id: serviceIds[1], description: 'Synthetic separate pending treatment', sequence: 2, approval_status: 'PENDING', execution_status: 'PLANNED' },
      { id: unrelatedItemId, clinic_id: clinicId, treatment_plan_id: unrelatedPlanId, service_id: serviceIds[0], description: 'Synthetic unrelated pending treatment', sequence: 1, approval_status: 'PENDING', execution_status: 'PLANNED' },
    ])
    const draft = await seedLegacyDraft({ patientId, caseId, paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'CALENDAR_DATE', pricingMethod: 'FIXED_MONTHLY', agreedTotal: '17000.00', downPaymentAmount: '5000.00', downPaymentDueDate: '2026-10-15', firstInstallmentDate: '2026-11-30', monthlyInstallmentCount: 12, monthlyInstallmentAmount: '1000.00', scopes: [{ serviceId:serviceIds[0], description: 'Synthetic covered orthodontic follow-up', billingRelationship: 'INCLUDED_IN_AGREEMENT' },{serviceId:serviceIds[1],description:'Synthetic separate service',billingRelationship:'SEPARATE_BILLABLE_SERVICE'}] }) as any
    expect(draft.agreedTotal).toBe('17000.00')
    expect(await db('charges').where({ patient_id: patientId }).count({ count: '*' }).first()).toMatchObject({ count: '0' })
    await agreementService.submitReview(context(receptionId, ['RECEPTION']), draft.id, { expectedVersion: 1 })
    await agreementService.recordAcceptance(context(receptionId, ['RECEPTION']), draft.id, { expectedVersion: 1, method: 'IN_PERSON_ADMINISTRATIVE_RECORD', reference: 'Synthetic acceptance reference' })
    const activated = await agreementService.activate(context(), draft.id, { expectedVersion: 1, idempotencyKey: 'agreement-activation-fixture' })
    expect((await agreementService.activate(context(), draft.id, { expectedVersion: 1, idempotencyKey: 'agreement-activation-fixture' })).id).toBe(activated.id)
    expect(await db('treatment_plan_items').where({ id: includedItemId }).first('approval_status')).toMatchObject({ approval_status: 'APPROVED' })
    expect(await db('treatment_plan_items').where({ id: separateItemId }).first('approval_status')).toMatchObject({ approval_status: 'PENDING' })
    expect(await db('treatment_plan_items').where({ id: unrelatedItemId }).first('approval_status')).toMatchObject({ approval_status: 'PENDING' })
    const acceptanceAudit = await db('audit_logs').where({ clinic_id: clinicId, entity_id: draft.id, action: 'ORTHODONTIC_AGREEMENT_PLAN_ITEMS_ACCEPTED' }).first()
    expect(acceptanceAudit?.metadata).toMatchObject({ agreementVersion: 1, treatmentPlanId: planId, acceptedPlanItemIds: [includedItemId] })
    const rows = await db('orthodontic_agreement_obligations').where({ agreement_id: draft.id }).orderBy('sequence')
    expect(rows).toHaveLength(13); expect(rows.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(17000)
    expect(rows.slice(1, 4).map((row) => row.due_date instanceof Date ? `${row.due_date.getFullYear()}-${String(row.due_date.getMonth() + 1).padStart(2, '0')}-${String(row.due_date.getDate()).padStart(2, '0')}` : String(row.due_date).slice(0, 10))).toEqual(['2026-11-30', '2026-12-30', '2027-01-30'])
    expect(await db('charges').where({ patient_id: patientId, source: 'AGREEMENT_OBLIGATION' }).count({ count: '*' }).first()).toMatchObject({ count: '13' })
    const account = await agreementService.patientAgreements(context(), patientId)
    expect(account.agreements[0]).toMatchObject({ agreedTotal: '17000.00', netSettled: '0.00', remaining: '17000.00', dueNow: '5000.00', futureRemaining: '12000.00' })
    const collections = await financeService.collectionOverview(context())
    expect(collections.dueToday.find((row: any) => row.patientId === patientId)).toMatchObject({ remaining: '5000.00', dueState: 'DUE_TODAY', source: 'AGREEMENT_OBLIGATION' })

  })

  it('keeps patient agreements private after branch authorization is revoked', async () => {
    const otherBranchId = randomUUID()
    await db('branches').insert({ id: otherBranchId, clinic_id: clinicId, name: 'Synthetic Agreement Branch B', code: `AGR_B_${randomUUID().slice(0, 8)}`, is_active: true })
    const restrictedContext = { ...context(), branches: [{ id: otherBranchId, name: 'Synthetic Agreement Branch B' }] }

    await expect(agreementService.patientAgreements(restrictedContext, patientId)).rejects.toMatchObject({ statusCode: 404, code: 'PATIENT_NOT_FOUND' })
    await expect(agreementService.patientAgreements(context(), patientId)).resolves.toMatchObject({ agreements: expect.arrayContaining([expect.objectContaining({ patientId })]) })
  })

  it('matures one attendance installment and returns the same Visit from cashier', async () => {
    const attendancePatientId = randomUUID(), attendanceCaseId = randomUUID()
    await db('patients').insert({ id: attendancePatientId, clinic_id: clinicId, file_number: `ATT-${randomUUID().slice(0, 8)}`, full_name: 'Synthetic Attendance Agreement Patient', phone: '01000000772', normalized_phone: '201000000772', status: 'ACTIVE', created_by: ownerId, updated_by: ownerId })
    await db('patient_medical_safety').insert({ patient_id: attendancePatientId, clinic_id: clinicId, allergies: 'No known allergies', version: 1, updated_by: doctorUserId, reviewed_by: doctorUserId, reviewed_at: now })
    await db('orthodontic_cases').insert({ id: attendanceCaseId, clinic_id: clinicId, patient_id: attendancePatientId, origin_branch_id: branchId, responsible_doctor_id: doctorId, diagnosis_summary: 'Synthetic attendance policy case', estimated_duration_months: 3, status: 'ACTIVE', created_by: ownerId })

    const draft: any = await seedLegacyDraft({ patientId: attendancePatientId, caseId: attendanceCaseId, paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'QUALIFYING_ATTENDANCE', pricingMethod: 'FIXED_MONTHLY', agreedTotal: '11700.00', downPaymentAmount: '900.00', downPaymentDueDate: '2026-10-15', monthlyInstallmentCount: 12, monthlyInstallmentAmount: '900.00', scopes: [{ serviceId: serviceIds[0], description: 'Synthetic attendance-covered orthodontics', billingRelationship: 'INCLUDED_IN_AGREEMENT' }] })
    await agreementService.submitReview(context(receptionId, ['RECEPTION']), draft.id, { expectedVersion: 1 })
    await agreementService.recordAcceptance(context(receptionId, ['RECEPTION']), draft.id, { expectedVersion: 1, method: 'IN_PERSON_ADMINISTRATIVE_RECORD', reference: 'Synthetic attendance acceptance' })
    await agreementService.activate(context(), draft.id, { expectedVersion: 1, idempotencyKey: `attendance-activation-${attendancePatientId}` })
    let agreement: any = (await agreementService.patientAgreements(context(), attendancePatientId)).agreements[0]
    expect(agreement).toMatchObject({ agreedTotal: '11700.00', dueNow: '900.00', awaitingAttendance: '10800.00' })
    expect(await db('charges').where({ patient_id: attendancePatientId, source: 'AGREEMENT_OBLIGATION' }).count({ count: '*' }).first()).toMatchObject({ count: '1' })
    expect((await financeService.patientAccount(context(), attendancePatientId)).summary).toMatchObject({ charges: '900.00', remaining: '900.00' })
    expect(agreement.obligations.filter((row: any) => row.dueType === 'ATTENDANCE').every((row: any) => row.chargeId === null)).toBe(true)
    const down = agreement.obligations.find((row: any) => row.type === 'DOWN_PAYMENT')
    await financeService.postPayment(context(receptionId, ['RECEPTION']), { patientId: attendancePatientId, branchId, amount: '900.00', method: 'CARD', allocations: [{ chargeId: down.chargeId, amount: '900.00' }], idempotencyKey: `attendance-down-${attendancePatientId}` })

    const legacyAttendance = agreement.obligations.find((row: any) => row.dueType === 'ATTENDANCE')
    await db.raw('ALTER TABLE charges DISABLE TRIGGER orthodontic_attendance_charge_due_event_guard')
    try {
      await db('charges').insert({ clinic_id: clinicId, patient_id: attendancePatientId, visit_id: null, service_line_id: null, doctor_id: null, service_id: null, service_name_snapshot: legacyAttendance.label, tooth_numbers: [], surfaces: [], source: 'AGREEMENT_OBLIGATION', agreement_obligation_id: legacyAttendance.id, amount: legacyAttendance.amount, finalized_at: now, status: 'ACTIVE' })
    } finally {
      await db.raw('ALTER TABLE charges ENABLE TRIGGER orthodontic_attendance_charge_due_event_guard')
    }
    expect((await financeService.patientAccount(context(), attendancePatientId)).summary).toMatchObject({ charges: '900.00', payments: '900.00', remaining: '0.00' })

    const journey = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => now)
    const receptionContext = context(receptionId, ['RECEPTION'], ['appointments.check_in', 'appointments.mark_waiting', 'payments.create'])
    const doctorContext = context(doctorUserId, ['DOCTOR'], ['visits.view', 'visits.start', 'visits.edit', 'visits.complete', 'patients.view_clinical'])
    const fittingStart = new Date('2026-10-15T17:00:00.000Z')
    const [fitting] = await db('appointments').insert({ clinic_id: clinicId, branch_id: branchId, patient_id: attendancePatientId, doctor_id: doctorId, planned_start_at: fittingStart, planned_end_at: new Date(fittingStart.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journey_state: 'NOT_STARTED', idempotency_key: `attendance-fitting-${attendancePatientId}`, created_by: receptionId }).returning('*')
    await journey.checkIn(receptionContext, fitting.id, { expectedVersion: 1 })
    expect(await db('orthodontic_obligation_due_events').where({ clinic_id: clinicId, appointment_id: fitting.id }).count({ count: '*' }).first()).toMatchObject({ count: '0' })
    expect(await db('charges').where({ patient_id: attendancePatientId, source: 'AGREEMENT_OBLIGATION' }).count({ count: '*' }).first()).toMatchObject({ count: '2' })

    const fittingVisitId = randomUUID()
    await db('visits').insert({ id: fittingVisitId, clinic_id: clinicId, branch_id: branchId, appointment_id: fitting.id, patient_id: attendancePatientId, doctor_id: doctorId, status: 'COMPLETED', version: 1, started_at: now, ended_at: now })
    const fittingPlanId = randomUUID(), fittingItemId = randomUUID(), fittingLineId = randomUUID()
    await db('treatment_plans').insert({ id: fittingPlanId, clinic_id: clinicId, patient_id: attendancePatientId, doctor_id: doctorId, status: 'IN_PROGRESS', version: 2, created_by: doctorUserId })
    await db('orthodontic_cases').where({ clinic_id: clinicId, id: attendanceCaseId }).update({ treatment_plan_id: fittingPlanId })
    await db('treatment_plan_items').insert({ id: fittingItemId, clinic_id: clinicId, treatment_plan_id: fittingPlanId, service_id: serviceIds[0], description: 'Synthetic initial fitting', sequence: 1, status: 'IN_PROGRESS', approval_status: 'APPROVED', execution_status: 'IN_PROGRESS' })
    await db('visit_service_lines').insert({ id: fittingLineId, client_line_id: randomUUID(), clinic_id: clinicId, visit_id: fittingVisitId, service_id: serviceIds[0], treatment_plan_item_id: fittingItemId, execution_outcome: 'PARTIAL', service_name_snapshot: 'Synthetic initial fitting', reference_price: '0.00', actual_charge: '0.00', tooth_numbers: [], surfaces: [] })
    await db('clinical_executions').insert({ id: randomUUID(), clinic_id: clinicId, patient_id: attendancePatientId, visit_id: fittingVisitId, visit_service_line_id: fittingLineId, treatment_plan_item_id: fittingItemId, treatment_billing_unit_id: null, plan_version: 1, outcome: 'PARTIAL', author_user_id: doctorUserId, performed_at: now })

    const wrongDoctor = await db('doctor_profiles').where({ clinic_id: clinicId, status: 'ACTIVE' }).whereNot({ id: doctorId }).first()
    expect(wrongDoctor).toBeTruthy()
    const rejectedStart = new Date('2026-11-15T09:00:00.000Z')
    const rejectedJourney = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => rejectedStart)
    const [wrongDoctorFollowUp, unrelatedFollowUp] = await db('appointments').insert([
      { clinic_id: clinicId, branch_id: branchId, patient_id: attendancePatientId, doctor_id: wrongDoctor.id, planned_start_at: rejectedStart, planned_end_at: new Date(rejectedStart.getTime() + 15 * 60_000), planned_duration_minutes: 15, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journey_state: 'NOT_STARTED', idempotency_key: `attendance-wrong-doctor-${attendancePatientId}`, created_by: receptionId },
      { clinic_id: clinicId, branch_id: branchId, patient_id: attendancePatientId, doctor_id: doctorId, planned_start_at: new Date(rejectedStart.getTime() + 30 * 60_000), planned_end_at: new Date(rejectedStart.getTime() + 45 * 60_000), planned_duration_minutes: 15, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journey_state: 'NOT_STARTED', idempotency_key: `attendance-unrelated-case-${attendancePatientId}`, created_by: receptionId },
    ]).returning('*')
    await rejectedJourney.checkIn(receptionContext, wrongDoctorFollowUp.id, { expectedVersion: 1 })
    await rejectedJourney.checkIn(receptionContext, unrelatedFollowUp.id, { expectedVersion: 1 })
    expect(await db('orthodontic_obligation_due_events').whereIn('appointment_id', [wrongDoctorFollowUp.id, unrelatedFollowUp.id])).toHaveLength(0)
    expect((await financeService.patientAccount(context(), attendancePatientId)).summary).toMatchObject({ charges: '900.00', payments: '900.00', remaining: '0.00' })

    const crossBranchId = randomUUID()
    await db('branches').insert({ id: crossBranchId, clinic_id: clinicId, name: 'Synthetic Cross-Branch Orthodontic Safety', code: `XBR_${crossBranchId.slice(0, 8)}`, is_active: true })
    const crossBranchStart = new Date('2026-11-16T09:00:00.000Z')
    const [crossBranchFollowUp] = await db('appointments').insert({ clinic_id: clinicId, branch_id: crossBranchId, patient_id: attendancePatientId, doctor_id: doctorId, planned_start_at: crossBranchStart, planned_end_at: new Date(crossBranchStart.getTime() + 15 * 60_000), planned_duration_minutes: 15, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journey_state: 'NOT_STARTED', idempotency_key: `attendance-cross-branch-${attendancePatientId}`, created_by: receptionId }).returning('*')
    await db('follow_up_tasks').insert({ clinic_id: clinicId, branch_id: crossBranchId, patient_id: attendancePatientId, source_visit_id: null, source_appointment_id: crossBranchFollowUp.id, preferred_doctor_id: doctorId, linked_appointment_id: crossBranchFollowUp.id, orthodontic_case_id: attendanceCaseId, specialization: 'ORTHODONTICS', booking_purpose: 'ORTHODONTIC_FOLLOW_UP', request_source: 'DOCTOR_RECOMMENDATION', suggested_duration_minutes: 15, due_date: '2026-11-16', reason_type: 'CLINICAL_RECOMMENDATION', reason: 'Synthetic cross-branch continuation must fail closed', status: 'COMPLETED', created_by: doctorUserId, completed_by: receptionId, completed_at: crossBranchStart })
    await expect(new KnexJourneyRepository(db).triggerAttendanceInstallment({ clinicId, patientId: attendancePatientId, appointmentId: crossBranchFollowUp.id, actor: receptionId, dueDate: '2026-11-16', now: crossBranchStart })).resolves.toBeNull()
    expect(await db('orthodontic_obligation_due_events').where({ clinic_id: clinicId, appointment_id: crossBranchFollowUp.id })).toHaveLength(0)

    const followUpStart = new Date('2026-12-15T09:00:00.000Z')
    const followUpJourney = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => followUpStart)
    const followUpAgreements = new AgreementService(new AgreementRepository(db), () => followUpStart)
    const followUpFinance = new FinanceService(new KnexFinanceRepository(db), () => followUpStart)
    const [followUp] = await db('appointments').insert({ clinic_id: clinicId, branch_id: branchId, patient_id: attendancePatientId, doctor_id: doctorId, planned_start_at: followUpStart, planned_end_at: new Date(followUpStart.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journey_state: 'NOT_STARTED', idempotency_key: `attendance-follow-up-${attendancePatientId}`, created_by: receptionId }).returning('*')
    await db('follow_up_tasks').insert({ clinic_id: clinicId, branch_id: branchId, patient_id: attendancePatientId, source_visit_id: fittingVisitId, source_appointment_id: fitting.id, preferred_doctor_id: doctorId, linked_appointment_id: followUp.id, orthodontic_case_id: attendanceCaseId, specialization: 'ORTHODONTICS', booking_purpose: 'ORTHODONTIC_FOLLOW_UP', request_source: 'DOCTOR_RECOMMENDATION', suggested_duration_minutes: 15, due_date: '2026-12-15', reason_type: 'CLINICAL_RECOMMENDATION', reason: 'Synthetic qualifying case continuation', status: 'COMPLETED', created_by: doctorUserId, completed_by: receptionId, completed_at: followUpStart })
    const arrivals: any[] = await Promise.all([followUpJourney.checkIn(receptionContext, followUp.id, { expectedVersion: 1 }), followUpJourney.checkIn(receptionContext, followUp.id, { expectedVersion: 1 })])
    expect(arrivals[0].id).toBe(arrivals[1].id)
    expect(await db('orthodontic_obligation_due_events').where({ clinic_id: clinicId, appointment_id: followUp.id }).count({ count: '*' }).first()).toMatchObject({ count: '1' })
    expect(await db('charges').where({ patient_id: attendancePatientId, source: 'AGREEMENT_OBLIGATION' }).count({ count: '*' }).first()).toMatchObject({ count: '2' })
    expect((await followUpFinance.patientAccount(context(), attendancePatientId)).summary).toMatchObject({ charges: '1800.00', payments: '900.00', remaining: '900.00' })
    agreement = (await followUpAgreements.patientAgreements(context(), attendancePatientId)).agreements[0]
    expect(agreement).toMatchObject({ netSettled: '900.00', dueNow: '900.00', overdue: '0.00', awaitingAttendance: '9900.00' })

    const nextDayAgreements = new AgreementService(new AgreementRepository(db), () => new Date('2026-12-16T09:00:00.000Z'))
    const nextDayFinance = new FinanceService(new KnexFinanceRepository(db), () => new Date('2026-12-16T09:00:00.000Z'))
    const nextDayAgreement: any = (await nextDayAgreements.patientAgreements(context(), attendancePatientId)).agreements[0]
    expect(nextDayAgreement).toMatchObject({ dueNow: '900.00', overdue: '0.00', awaitingAttendance: '9900.00' })
    expect(nextDayAgreement.obligations.find((row: any) => row.triggeredByAppointmentId === followUp.id)).toMatchObject({ status: 'OUTSTANDING' })
    const nextDayCollections: any = await nextDayFinance.collectionOverview(context())
    expect(nextDayCollections.outstanding.find((row: any) => row.patientId === attendancePatientId)).toMatchObject({ dueState: 'OUTSTANDING', dueType: 'ATTENDANCE' })
    expect(nextDayCollections.overdue.some((row: any) => row.patientId === attendancePatientId)).toBe(false)

    const waiting: any = await followUpJourney.markWaiting(receptionContext, followUp.id, { expectedVersion: arrivals[0].version })
    const started: any = await followUpJourney.startVisit(doctorContext, followUp.id, { expectedVersion: waiting.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })
    const current: any = (await followUpJourney.listAppointments(doctorContext, { date: '2026-12-15' })).items.find((row: any) => row.id === followUp.id)
    const sent: any = await followUpJourney.sendVisitToCashier(doctorContext, started.id, { expectedVisitVersion: started.version, expectedAppointmentVersion: current.version })
    expect(sent).toMatchObject({ appointment: { journeyState: 'AWAITING_PAYMENT' } })
    expect(sent).not.toHaveProperty('amountDue')
    const due = (await followUpAgreements.patientAgreements(context(), attendancePatientId)).agreements[0].obligations.find((row: any) => row.triggeredByAppointmentId === followUp.id)
    await followUpFinance.postPayment(context(receptionId, ['RECEPTION']), { patientId: attendancePatientId, branchId, visitId: started.id, amount: '900.00', method: 'CARD', allocations: [{ chargeId: due.chargeId, amount: '900.00' }], idempotencyKey: `attendance-installment-${attendancePatientId}` })
    const confirmed: any = await followUpJourney.confirmCashierPayment(receptionContext, followUp.id, { expectedAppointmentVersion: sent.appointment.version })
    expect(confirmed).toMatchObject({ journeyState: 'READY_TO_RETURN_TO_DOCTOR' })
    const resumed: any = await followUpJourney.startVisit(doctorContext, followUp.id, { expectedVersion: confirmed.version, healthHistoryChanged: false, medicalHistoryVersion: 1 })
    expect(resumed.id).toBe(started.id)
    expect(await db('visits').where({ clinic_id: clinicId, appointment_id: followUp.id }).count({ count: '*' }).first()).toMatchObject({ count: '1' })
    expect(await db('orthodontic_obligation_due_events').where({ clinic_id: clinicId, appointment_id: followUp.id }).count({ count: '*' }).first()).toMatchObject({ count: '1' })
    expect((await followUpAgreements.patientAgreements(context(), attendancePatientId)).agreements[0]).toMatchObject({ netSettled: '1800.00', remaining: '9900.00', awaitingAttendance: '9900.00' })

    const secondFollowUpStart = new Date('2027-01-15T09:00:00.000Z')
    const secondFollowUpJourney = new JourneyService(new KnexJourneyRepository(db), new ScheduleService(new KnexScheduleRepository(db)), () => secondFollowUpStart)
    const [secondFollowUp] = await db('appointments').insert({ clinic_id: clinicId, branch_id: branchId, patient_id: attendancePatientId, doctor_id: doctorId, planned_start_at: secondFollowUpStart, planned_end_at: new Date(secondFollowUpStart.getTime() + 30 * 60_000), planned_duration_minutes: 30, source: 'RECEPTION', purpose: 'ORTHODONTIC_FOLLOW_UP', journey_state: 'NOT_STARTED', idempotency_key: `attendance-second-follow-up-${attendancePatientId}`, created_by: receptionId }).returning('*')
    await db('follow_up_tasks').insert({ clinic_id: clinicId, branch_id: branchId, patient_id: attendancePatientId, source_visit_id: started.id, source_appointment_id: followUp.id, preferred_doctor_id: doctorId, linked_appointment_id: secondFollowUp.id, orthodontic_case_id: attendanceCaseId, specialization: 'ORTHODONTICS', booking_purpose: 'ORTHODONTIC_FOLLOW_UP', request_source: 'DOCTOR_RECOMMENDATION', suggested_duration_minutes: 15, due_date: '2027-01-15', reason_type: 'CLINICAL_RECOMMENDATION', reason: 'Synthetic second qualifying case continuation', status: 'COMPLETED', created_by: doctorUserId, completed_by: receptionId, completed_at: secondFollowUpStart })
    await secondFollowUpJourney.checkIn(receptionContext, secondFollowUp.id, { expectedVersion: 1 })
    expect(await db('orthodontic_obligation_due_events').where({ clinic_id: clinicId }).whereIn('appointment_id', [followUp.id, secondFollowUp.id]).count({ count: '*' }).first()).toMatchObject({ count: '2' })
    expect(await db('charges').where({ patient_id: attendancePatientId, source: 'AGREEMENT_OBLIGATION' }).count({ count: '*' }).first()).toMatchObject({ count: '3' })
    expect((await new FinanceService(new KnexFinanceRepository(db), () => secondFollowUpStart).patientAccount(context(), attendancePatientId)).summary).toMatchObject({ charges: '2700.00', payments: '1800.00', remaining: '900.00' })
  }, 10_000)

  it('applies existing prepayment without a second receipt or cash movement', async () => {
    const credit = await financeService.receivePrepayment(context(receptionId, ['RECEPTION']), { patientId, branchId, amount: '5000.00', method: 'CASH', idempotencyKey: 'agreement-credit-fixture' })
    const agreement = (await agreementService.patientAgreements(context(), patientId)).agreements[0]
    const down = agreement.obligations.find((row: any) => row.type === 'DOWN_PAYMENT')
    await financeService.applyPrepayment(context(receptionId, ['RECEPTION']), { patientId, branchId, amount: '5000.00', sources: [{ creditId: credit.id, amount: '5000.00' }], allocations: [{ chargeId: down.chargeId, amount: '5000.00' }], idempotencyKey: 'agreement-credit-application-fixture' })
    const result = (await agreementService.patientAgreements(context(), patientId)).agreements[0]
    expect(result).toMatchObject({ netSettled: '5000.00', remaining: '12000.00', dueNow: '0.00', futureRemaining: '12000.00' })
    expect((await financeService.patientAccount(context(), patientId)).summary.credit).toBe('0.00')
    expect(await db('patient_credits').where({ patient_id: patientId }).count({ count: '*' }).first()).toMatchObject({ count: '1' })
    expect((await financeService.collectionOverview(context())).dueToday.some((row: any) => row.patientId === patientId)).toBe(false)
  })

  it('marks a missed installment overdue without adding fees and allocates 1,500 only to explicitly selected obligations', async () => {
    const decemberView = new AgreementService(new AgreementRepository(db), () => new Date('2026-12-01T09:00:00.000Z'))
    const before = (await decemberView.patientAgreements(context(), patientId)).agreements[0]
    const obligationCount = await db('orthodontic_agreement_obligations').where({ agreement_id: before.id }).count({ count: '*' }).first()
    expect(before).toMatchObject({ agreedTotal: '17000.00', remaining: '12000.00', dueNow: '1000.00', overdue: '1000.00', futureRemaining: '11000.00' })
    expect(obligationCount).toMatchObject({ count: '13' })

    const firstTwo = before.obligations.filter((row: any) => row.type === 'MONTHLY_INSTALLMENT').slice(0, 2)
    await financeService.postPayment(context(), { patientId, branchId, amount: '1500.00', method: 'CARD', allocations: [{ chargeId: firstTwo[0].chargeId, amount: '1000.00' }, { chargeId: firstTwo[1].chargeId, amount: '500.00' }], idempotencyKey: 'agreement-explicit-split-payment', externalReference: 'SYNTHETIC-POS-1500' })
    const after = (await agreementService.patientAgreements(context(), patientId)).agreements[0]
    expect(after).toMatchObject({ agreedTotal: '17000.00', netSettled: '6500.00', remaining: '10500.00', dueNow: '0.00', futureRemaining: '10500.00' })
    expect(after.obligations.find((row: any) => row.id === firstTwo[0].id)).toMatchObject({ paid: '1000.00', remaining: '0.00' })
    expect(after.obligations.find((row: any) => row.id === firstTwo[1].id)).toMatchObject({ paid: '500.00', remaining: '500.00' })
    expect(await db('orthodontic_agreement_obligations').where({ agreement_id: before.id }).count({ count: '*' }).first()).toEqual(obligationCount)
  })

  it('supports explicit early partial payment and reopens debt after refund', async () => {
    const agreement = (await agreementService.patientAgreements(context(), patientId)).agreements[0]
    const first = agreement.obligations.find((row: any) => row.type === 'MONTHLY_INSTALLMENT' && row.remaining === '500.00')
    const payment = await financeService.postPayment(context(), { patientId, branchId, amount: '400.00', method: 'CASH', allocations: [{ chargeId: first.chargeId, amount: '400.00' }], idempotencyKey: 'agreement-wallet-payment-fixture' })
    let result = (await agreementService.patientAgreements(context(), patientId)).agreements[0]
    expect(result).toMatchObject({ netSettled: '6900.00', remaining: '10100.00' })
    const allocation = await db('payment_allocations').where({ payment_id: payment.id }).first()
    const request = await financeService.createFinanceRequest(context(receptionId, ['RECEPTION']), { type: 'PAYMENT_REFUND', patientId, branchId, paymentId: payment.id, amount: '100.00', method: 'CASH', allocations: [{ paymentAllocationId: allocation.id, amount: '100.00' }], reason: 'Synthetic refund request', idempotencyKey: 'agreement-refund-request-fixture' })
    result = (await agreementService.patientAgreements(context(), patientId)).agreements[0]; expect(result.netSettled).toBe('6900.00')
    const approved = await financeService.approveFinanceRequest(context(), request.id, {}); result = (await agreementService.patientAgreements(context(), patientId)).agreements[0]; expect(result.netSettled).toBe('6900.00')
    await financeService.executeFinanceRequest(context(), request.id, { version: approved.request_version })
    result = (await agreementService.patientAgreements(context(), patientId)).agreements[0]; expect(result).toMatchObject({ netSettled: '6800.00', remaining: '10200.00' })
  }, 10_000)

  it('records due-date amendments without changing receipts or original due date', async () => {
    const agreement = (await agreementService.patientAgreements(context(), patientId)).agreements[0]
    const installment = agreement.obligations.find((row: any) => row.type === 'MONTHLY_INSTALLMENT' && row.remaining === '1000.00')
    const amendment = await agreementService.requestDueDateAmendment(context(receptionId, ['RECEPTION']), installment.id, { proposedDueDate: '2026-12-15', reason: 'Synthetic approved reschedule', idempotencyKey: 'agreement-date-amendment-fixture' })
    const otherInstallment = agreement.obligations.find((row: any) => row.type === 'MONTHLY_INSTALLMENT' && row.id !== installment.id && row.remaining === '1000.00')
    await expect(agreementService.requestDueDateAmendment(context(receptionId, ['RECEPTION']), otherInstallment.id, { proposedDueDate: '2027-01-15', reason: 'Synthetic key reuse rejection', idempotencyKey: 'agreement-date-amendment-fixture' })).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSE' })
    const otherBranchId = randomUUID()
    await db('branches').insert({ id: otherBranchId, clinic_id: clinicId, name: 'Synthetic Amendment Branch B', code: `AMD_B_${randomUUID().slice(0, 8)}`, is_active: true })
    await expect(agreementService.reviewDueDateAmendment({ ...context(), branches: [{ id: otherBranchId, name: 'Synthetic Amendment Branch B' }] }, amendment.id, {}, true)).rejects.toMatchObject({ statusCode: 403 })
    expect(await db('orthodontic_due_date_amendments').where({ clinic_id: clinicId, id: amendment.id }).first()).toMatchObject({ status: 'PENDING' })
    await agreementService.reviewDueDateAmendment(context(), amendment.id, {}, true)
    const updated = (await agreementService.patientAgreements(context(), patientId)).agreements[0].obligations.find((row: any) => row.id === installment.id)
    expect(updated.originalDueDate).toBe(installment.originalDueDate); expect(updated.dueDate).toBe('2026-12-15')
  })

  it('links an included orthodontic service without debt and requires Reception activation for one excluded service', async()=>{
    const appointmentId=randomUUID();await db('appointments').insert({id:appointmentId,clinic_id:clinicId,branch_id:branchId,patient_id:patientId,doctor_id:doctorId,planned_start_at:now,planned_end_at:new Date(now.getTime()+30*60_000),planned_duration_minutes:30,source:'RECEPTION',purpose:'ORTHODONTIC_FOLLOW_UP',journey_state:'WITH_DOCTOR',idempotency_key:`agreement-clinical-${patientId}`,created_by:ownerId})
    const visitId=randomUUID();await db('visits').insert({id:visitId,clinic_id:clinicId,branch_id:branchId,appointment_id:appointmentId,patient_id:patientId,doctor_id:doctorId,status:'DRAFT',version:1,started_at:now,diagnosis:'Synthetic diagnosis',outcome:'PERFORMED_SERVICES',needs_follow_up:false})
    await db('orthodontic_follow_up_notes').insert({clinic_id:clinicId,case_id:caseId,visit_id:visitId,author_doctor_id:doctorId,main_note:'Synthetic orthodontic follow-up',status:'DRAFT',version:1})
    const includedLine=randomUUID(),excludedLine=randomUUID();await db('visit_service_lines').insert([{id:includedLine,clinic_id:clinicId,visit_id:visitId,service_id:serviceIds[0],service_name_snapshot:'Synthetic covered service',reference_price:'500.00',actual_charge:'500.00',tooth_numbers:[],surfaces:[]},{id:excludedLine,clinic_id:clinicId,visit_id:visitId,service_id:serviceIds[1],service_name_snapshot:'Synthetic separate service',reference_price:'300.00',actual_charge:'300.00',tooth_numbers:[],surfaces:[]}])
    const before=await db('orthodontic_agreement_obligations').where({agreement_id:(await db('orthodontic_financial_agreements').where({orthodontic_case_id:caseId}).first()).id}).count({count:'*'}).first()
    await db.transaction(async(trx)=>{await new KnexJourneyRepository(trx).completeVisit(clinicId,visitId,1,ownerId,now)})
    expect(await db('orthodontic_agreement_covered_services').where({visit_service_line_id:includedLine}).count({count:'*'}).first()).toMatchObject({count:'1'})
    expect(await db('charges').where({service_line_id:includedLine}).count({count:'*'}).first()).toMatchObject({count:'0'})
    expect(await db('charges').where({service_line_id:excludedLine,source:'PERFORMED_SERVICE'}).count({count:'*'}).first()).toMatchObject({count:'0'})
    const queue = await treatmentBillingService.clinicalServices(context(receptionId, ['RECEPTION']), patientId, branchId)
    expect(queue).toEqual(expect.arrayContaining([expect.objectContaining({id:excludedLine,financialStatus:'PENDING',authorizedAmount:'300.00'})]))
    await treatmentBillingService.activateClinicalService(context(receptionId, ['RECEPTION']),excludedLine,{branchId,idempotencyKey:`agreement-excluded-${excludedLine}`})
    expect(await db('charges').where({service_line_id:excludedLine,source:'PERFORMED_SERVICE'}).count({count:'*'}).first()).toMatchObject({count:'1'})
    expect(await db('orthodontic_agreement_obligations').where({agreement_id:(await db('orthodontic_financial_agreements').where({orthodontic_case_id:caseId}).first()).id}).count({count:'*'}).first()).toEqual(before)
    const accountWithCompletedVisit = await financeService.patientAccount(context(), patientId) as any
    expect(accountWithCompletedVisit.summary.remaining).toBe('10500.00')
    expect(await db('orthodontic_cases').where({id:caseId}).first()).toMatchObject({status:'ACTIVE'})
    const amount = centsToMoney(accountWithCompletedVisit.outstandingCharges.reduce((sum:bigint,row:any)=>sum+moneyToCents(row.remaining),0n))
    await financeService.postPayment(context(),{patientId,branchId,amount,method:'BANK_TRANSFER',allocations:accountWithCompletedVisit.outstandingCharges.map((row:any)=>({chargeId:row.id,amount:row.remaining})),idempotencyKey:'agreement-full-payment-before-clinical-completion',externalReference:'SYNTHETIC-FULL-SETTLEMENT'})
    expect((await financeService.patientAccount(context(),patientId)).summary.remaining).toBe('0.00')
    expect(await db('orthodontic_cases').where({id:caseId}).first()).toMatchObject({status:'ACTIVE'})
  })

  it('keeps Call Center outside financial agreement APIs', async () => {
    await expect(agreementService.patientAgreements(context(receptionId, ['CALL_CENTER'], ['patients.view']), patientId)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('preserves every settled and outstanding financial row when the clinical case completes', async () => {
    const agreement = (await agreementService.patientAgreements(context(), patientId)).agreements[0]
    const financialBeforeCompletion = {
      obligations: await db('orthodontic_agreement_obligations').where({ agreement_id: agreement.id }).select('id', 'amount', 'due_date').orderBy('sequence'),
      charges: await db('charges').where({ patient_id: patientId, source: 'AGREEMENT_OBLIGATION' }).select('id', 'amount', 'status').orderBy('id'),
      payments: await db('payments').where({ patient_id: patientId }).select('id', 'amount', 'status').orderBy('id'),
    }
    const [caseBeforeCompletion] = await db('orthodontic_cases').where({ id: caseId }).update({ clinical_progress_status: 'ACTIVE_TREATMENT' }).returning('*')
    const completed = await new KnexJourneyRepository(db).transitionOrthodonticCase({ clinicId, caseId, expectedCaseVersion: Number(caseBeforeCompletion.version), clinicalProgressStatus: 'COMPLETED', lifecycleStatus: 'COMPLETED', actorUserId: doctorUserId, reason: 'Synthetic financially independent clinical completion', now })
    expect(completed).toMatchObject({ status: 'COMPLETED', clinical_progress_status: 'COMPLETED' })
    expect({
      obligations: await db('orthodontic_agreement_obligations').where({ agreement_id: agreement.id }).select('id', 'amount', 'due_date').orderBy('sequence'),
      charges: await db('charges').where({ patient_id: patientId, source: 'AGREEMENT_OBLIGATION' }).select('id', 'amount', 'status').orderBy('id'),
      payments: await db('payments').where({ patient_id: patientId }).select('id', 'amount', 'status').orderBy('id'),
    }).toEqual(financialBeforeCompletion)
  })
})
