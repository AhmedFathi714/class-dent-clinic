import { AppError } from '../../../shared/errors/appError'
import { centsToMoney, moneyToCents } from '../../../shared/money'
import type { AuthContext } from '../../auth/auth.types'
import { localDateAt } from '../../schedules/domain/clinic-time'
import { AgreementScheduleError, calculateAgreementSchedule, type AgreementCalculation, type AgreementScheduleInput } from './agreement-schedule'
import { AgreementRepository } from './agreement.repository'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type Row = Record<string, any>

export class AgreementService {
  constructor(private readonly repository: AgreementRepository, private readonly now = () => new Date()) {}

  preview(context: AuthContext, input: Record<string, unknown>) {
    this.requireDraft(context)
    return this.calculation(input)
  }

  async patientAgreements(context: AuthContext, patientIdValue: string) {
    this.requireView(context)
    const patientId = this.uuid(patientIdValue, 'patientId')
    const allowed = await this.repository.patientHasBranchRelationship(context.clinic.id, patientId, context.branches.map((branch) => branch.id))
    if (!allowed) throw this.notFound('PATIENT_NOT_FOUND')
    if (!(await this.repository.patient(context.clinic.id, patientId))) throw this.notFound('PATIENT_NOT_FOUND')
    const [caseRow, records] = await Promise.all([this.repository.activeCaseForPatient(context.clinic.id, patientId), this.repository.patientAgreements(context.clinic.id, patientId)])
    const today = localDateAt(this.now(), 'Africa/Cairo')
    return { activeCase: caseRow ? { id: caseRow.id, patientId: caseRow.patient_id, branchId: caseRow.origin_branch_id, responsibleDoctorId: caseRow.responsible_doctor_id, responsibleDoctorName: caseRow.responsible_doctor_name, estimatedDurationMonths: caseRow.estimated_duration_months, clinicalProgressStatus: caseRow.clinical_progress_status, currentProposal: caseRow.proposal_id ? this.proposalSummary({ id: caseRow.proposal_id, version: caseRow.proposal_version, status: 'CURRENT', proposed_treatment: caseRow.proposed_treatment, expected_duration_months: caseRow.proposal_expected_duration_months, follow_up_interval_days: caseRow.follow_up_interval_days, follow_up_duration_minutes: caseRow.follow_up_duration_minutes }) : null } : null, agreements: records.map((record) => this.project(record, today)) }
  }

  async createDraft(context: AuthContext, input: Record<string, unknown>) {
    this.requireDraft(context)
    const patientId = this.uuid(input.patientId, 'patientId'), caseId = this.uuid(input.orthodonticCaseId, 'orthodonticCaseId'), branchId = this.branch(context, input.branchId)
    const calculation = this.calculation(input), scopes = await this.scope(context.clinic.id, input.scopeItems)
    return this.repository.transaction(async (repo) => {
      const caseRow = await repo.orthodonticCase(context.clinic.id, caseId, true)
      if (!caseRow || caseRow.patient_id !== patientId || caseRow.status !== 'ACTIVE') throw this.conflict('ORTHODONTIC_AGREEMENT_CASE_MISMATCH')
      if (caseRow.origin_branch_id !== branchId) throw this.conflict('ORTHODONTIC_AGREEMENT_BRANCH_MISMATCH')
      if (await repo.currentForCase(context.clinic.id, caseId)) throw this.conflict('ORTHODONTIC_AGREEMENT_ALREADY_EXISTS')
      const proposal = await this.boundProposal(repo, context.clinic.id, caseRow, input, true)
      const agreementNumber = await repo.nextAgreementNumber(context.clinic.id)
      const { agreement } = await repo.createAgreement({ clinic_id: context.clinic.id, branch_id: branchId, patient_id: patientId, orthodontic_case_id: caseId, responsible_doctor_id: caseRow.responsible_doctor_id, agreement_number: agreementNumber, status: 'DRAFT', current_version: 1, created_by: context.user.id }, this.versionRow(context, calculation, 1, input, proposal), scopes.map((scope) => ({ clinic_id: context.clinic.id, ...scope })))
      await repo.audit(context.clinic.id, context.user.id, 'ORTHODONTIC_AGREEMENT_DRAFTED', 'ORTHODONTIC_AGREEMENT', agreement.id, { agreementNumber, patientId, caseId, version: 1, agreedTotal: calculation.agreedTotal, clinicalProposalId: proposal?.id ?? null, clinicalProposalVersion: proposal ? Number(proposal.version) : null, acceptancePolicyStatus: proposal ? 'UNRESOLVED' : 'LEGACY_WORKFLOW' })
      return (await repo.patientAgreements(context.clinic.id, patientId)).map((record) => this.project(record, localDateAt(this.now(), 'Africa/Cairo'))).find((item) => item.id === agreement.id)
    })
  }

  async updateDraft(context: AuthContext, idValue: string, input: Record<string, unknown>) {
    this.requireDraft(context)
    const id = this.uuid(idValue, 'agreementId'), expected = this.integer(input.expectedVersion, 'expectedVersion', 1, 10000), calculation = this.calculation(input), scopes = await this.scope(context.clinic.id, input.scopeItems)
    return this.repository.transaction(async (repo) => {
      const agreement = await repo.lockAgreement(context.clinic.id, id)
      if (!agreement) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND')
      this.assertBranch(context, agreement.branch_id)
      if (!['DRAFT', 'REVIEW'].includes(agreement.status) || agreement.current_version !== expected) throw this.conflict('ORTHODONTIC_AGREEMENT_VERSION_CONFLICT')
      const caseRow = await repo.orthodonticCase(context.clinic.id, agreement.orthodontic_case_id, true)
      if (!caseRow || caseRow.patient_id !== agreement.patient_id || caseRow.origin_branch_id !== agreement.branch_id) throw this.conflict('ORTHODONTIC_AGREEMENT_CASE_MISMATCH')
      const currentVersion = await repo.version(context.clinic.id, id, expected)
      if (!currentVersion) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND')
      const proposal = await this.boundProposal(repo, context.clinic.id, caseRow, input, true)
      const nextVersion = expected + 1
      await repo.addVersion(agreement, { ...this.versionRow(context, calculation, nextVersion, input, proposal), agreement_id: agreement.id }, scopes.map((scope) => ({ clinic_id: context.clinic.id, ...scope })))
      await repo.audit(context.clinic.id, context.user.id, 'ORTHODONTIC_AGREEMENT_DRAFT_REVISED', 'ORTHODONTIC_AGREEMENT', id, { previousVersion: expected, version: nextVersion, acceptanceInvalidated: true, agreedTotal: calculation.agreedTotal, clinicalProposalId: proposal?.id ?? null, clinicalProposalVersion: proposal ? Number(proposal.version) : null, acceptancePolicyStatus: proposal ? 'UNRESOLVED' : 'LEGACY_WORKFLOW' })
      return { id, version: nextVersion, status: 'DRAFT', preview: calculation }
    })
  }

  async submitReview(context: AuthContext, idValue: string, input: Record<string, unknown>) {
    this.requireDraft(context); const id = this.uuid(idValue, 'agreementId'), expected = this.integer(input.expectedVersion, 'expectedVersion', 1, 10000)
    return this.repository.transaction(async (repo) => {
      const agreement = await repo.lockAgreement(context.clinic.id, id); if (!agreement) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND'); this.assertBranch(context, agreement.branch_id)
      if (agreement.status !== 'DRAFT' || agreement.current_version !== expected) throw this.conflict('ORTHODONTIC_AGREEMENT_VERSION_CONFLICT')
      const version = await repo.version(context.clinic.id, id, expected); if (!version) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND')
      await repo.updateVersion(context.clinic.id, version.id, { status: 'REVIEW', submitted_for_review_by: context.user.id, submitted_for_review_at: this.now() })
      await repo.updateAgreementState(context.clinic.id, id, { status: 'REVIEW' })
      await repo.audit(context.clinic.id, context.user.id, 'ORTHODONTIC_AGREEMENT_SUBMITTED', 'ORTHODONTIC_AGREEMENT', id, { version: expected })
      return { id, version: expected, status: 'REVIEW' }
    })
  }

  async recordAcceptance(context: AuthContext, idValue: string, input: Record<string, unknown>) {
    this.requireDraft(context); const id = this.uuid(idValue, 'agreementId'), expected = this.integer(input.expectedVersion, 'expectedVersion', 1, 10000), method = this.text(input.method, 'method', 80), reference = this.optionalText(input.reference, 'reference', 180)
    return this.repository.transaction(async (repo) => {
      const agreement = await repo.lockAgreement(context.clinic.id, id); if (!agreement) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND'); this.assertBranch(context, agreement.branch_id)
      if (agreement.status !== 'REVIEW' || agreement.current_version !== expected) throw this.conflict('ORTHODONTIC_AGREEMENT_VERSION_CONFLICT')
      const version = await repo.version(context.clinic.id, id, expected); if (!version) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND')
      if (version.acceptance_policy_status === 'UNRESOLVED') throw this.conflict('ORTHODONTIC_ACCEPTANCE_POLICY_PENDING')
      if (version.accepted_at) return { id, version: expected, acceptedAt: version.accepted_at }
      const acceptedAt = this.now(); await repo.updateVersion(context.clinic.id, version.id, { acceptance_method: method, acceptance_reference: reference, acceptance_recorded_by: context.user.id, accepted_at: acceptedAt })
      await repo.audit(context.clinic.id, context.user.id, 'ORTHODONTIC_AGREEMENT_ACCEPTANCE_RECORDED', 'ORTHODONTIC_AGREEMENT', id, { version: expected, method, hasReference: Boolean(reference), administrativeRecordOnly: true })
      return { id, version: expected, acceptedAt }
    })
  }

  async activate(context: AuthContext, idValue: string, input: Record<string, unknown>) {
    this.requireOwner(context); const id = this.uuid(idValue, 'agreementId'), expected = this.integer(input.expectedVersion, 'expectedVersion', 1, 10000), key = this.idempotency(input.idempotencyKey)
    return this.repository.transaction(async (repo) => {
      const agreement = await repo.lockAgreement(context.clinic.id, id); if (!agreement) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND'); this.assertBranch(context, agreement.branch_id)
      const retry = await repo.agreementByKey(context.clinic.id, key)
      if (retry) {
        if (retry.id !== id) throw this.conflict('IDEMPOTENCY_KEY_REUSE')
        return { id: retry.id, status: retry.status, version: retry.current_version }
      }
      if (agreement.status === 'ACTIVE') return { id, status: 'ACTIVE', version: agreement.current_version }
      if (agreement.status !== 'REVIEW' || agreement.current_version !== expected) throw this.conflict('ORTHODONTIC_AGREEMENT_VERSION_CONFLICT')
      const version = await repo.version(context.clinic.id, id, expected); if (!version) throw this.notFound('ORTHODONTIC_AGREEMENT_NOT_FOUND')
      if (version.acceptance_policy_status === 'UNRESOLVED') throw this.conflict('ORTHODONTIC_ACCEPTANCE_POLICY_PENDING')
      if (!version.accepted_at) throw this.conflict('ORTHODONTIC_AGREEMENT_ACCEPTANCE_REQUIRED')
      if (version.final_due_type === 'MILESTONE') throw this.conflict('ORTHODONTIC_MILESTONE_NOT_SUPPORTED')
      const calculation = calculateAgreementSchedule(this.scheduleInput(version))
      await repo.activate(agreement, version, calculation.rows, context.user.id, key, this.now())
      return { id, status: 'ACTIVE', version: expected, agreementNumber: agreement.agreement_number }
    })
  }

  async requestDueDateAmendment(context: AuthContext, obligationIdValue: string, input: Record<string, unknown>) {
    this.requireDraft(context); const obligationId = this.uuid(obligationIdValue, 'obligationId'), proposed = this.date(input.proposedDueDate, 'proposedDueDate'), reason = this.text(input.reason, 'reason', 1000), key = this.idempotency(input.idempotencyKey)
    return this.repository.transaction(async (repo) => {
      const obligation = await repo.lockObligation(context.clinic.id, obligationId); if (!obligation) throw this.notFound('ORTHODONTIC_OBLIGATION_NOT_FOUND'); this.assertBranch(context, obligation.branch_id)
      const retry = await repo.amendmentByKey(context.clinic.id, key)
      if (retry) {
        if (retry.obligation_id !== obligationId) throw this.conflict('IDEMPOTENCY_KEY_REUSE')
        return retry
      }
      if (!obligation.due_date || moneyToCents(obligation.outstanding_amount) <= 0n) throw this.conflict('ORTHODONTIC_OBLIGATION_NOT_RESCHEDULABLE')
      const original = this.date(obligation.due_date, 'dueDate'); if (original === proposed) throw this.invalid('proposedDueDate')
      const row = await repo.createAmendment({ clinic_id: context.clinic.id, obligation_id: obligationId, original_due_date: original, proposed_due_date: proposed, reason, status: 'PENDING', requested_by: context.user.id, idempotency_key: key })
      await repo.audit(context.clinic.id, context.user.id, 'ORTHODONTIC_DUE_DATE_CHANGE_REQUESTED', 'ORTHODONTIC_DUE_DATE_AMENDMENT', row.id, { obligationId, originalDueDate: original, proposedDueDate: proposed })
      return row
    })
  }

  async reviewDueDateAmendment(context: AuthContext, amendmentIdValue: string, input: Record<string, unknown>, approved: boolean) {
    this.requireOwner(context); const id = this.uuid(amendmentIdValue, 'amendmentId'), note = this.optionalText(input.note, 'note', 1000)
    return this.repository.transaction(async (repo) => {
      const row = await repo.lockAmendment(context.clinic.id, id); if (!row) throw this.notFound('ORTHODONTIC_AMENDMENT_NOT_FOUND')
      this.assertBranch(context, row.branch_id)
      if (row.status !== 'PENDING') return row
      if (row.requested_by === context.user.id) throw this.conflict('ORTHODONTIC_AMENDMENT_SELF_APPROVAL_FORBIDDEN')
      const updated = await repo.updateAmendment(context.clinic.id, id, { status: approved ? 'APPROVED' : 'REJECTED', reviewed_by: context.user.id, reviewed_at: this.now(), reviewer_note: note })
      await repo.audit(context.clinic.id, context.user.id, approved ? 'ORTHODONTIC_DUE_DATE_CHANGE_APPROVED' : 'ORTHODONTIC_DUE_DATE_CHANGE_REJECTED', 'ORTHODONTIC_DUE_DATE_AMENDMENT', id, { obligationId: row.obligation_id, originalDueDate: this.date(row.original_due_date, 'date'), proposedDueDate: this.date(row.proposed_due_date, 'date') })
      return updated
    })
  }

  private calculation(input: Record<string, unknown>) { try { return calculateAgreementSchedule(input as unknown as AgreementScheduleInput) } catch (error) { if (error instanceof AgreementScheduleError) throw this.invalid(error.field); throw error } }
  private versionRow(context: AuthContext, calculation: AgreementCalculation, version: number, input: Record<string, unknown>, proposal: Row | null) { const duration=input.estimatedDurationMonths===undefined||input.estimatedDurationMonths===null||input.estimatedDurationMonths===''?null:this.integer(input.estimatedDurationMonths,'estimatedDurationMonths',1,120); return { clinic_id: context.clinic.id, version, status: 'DRAFT', currency: 'EGP', estimated_duration_months: duration, pricing_method: calculation.pricingMethod, payment_mode: calculation.paymentMode, due_basis: calculation.dueBasis, agreed_total: calculation.agreedTotal, down_payment_amount: calculation.downPaymentAmount, down_payment_due_date: calculation.downPaymentDueDate, down_payment_percentage: calculation.downPaymentPercentage, first_installment_date: calculation.firstInstallmentDate, monthly_installment_count: calculation.monthlyInstallmentCount, monthly_installment_amount: calculation.monthlyInstallmentAmount, monthly_anchor_day: calculation.monthlyAnchorDay, final_payment_amount: calculation.finalPaymentAmount, final_due_type: calculation.finalDueType, final_due_date: calculation.finalDueDate, final_milestone_code: calculation.finalMilestoneCode, administrative_notes:this.optionalText(input.administrativeNotes,'administrativeNotes',2000), clinical_proposal_id:proposal?.id??null, clinical_proposal_version:proposal?Number(proposal.version):null, acceptance_policy_status:proposal?'UNRESOLVED':'LEGACY_WORKFLOW', created_by: context.user.id } }
  private scheduleInput(version: Row): AgreementScheduleInput { return { pricingMethod: version.pricing_method, paymentMode: version.payment_mode, dueBasis: version.due_basis, agreedTotal: version.agreed_total, downPaymentAmount: version.down_payment_percentage == null ? version.down_payment_amount : undefined, downPaymentPercentage: version.down_payment_percentage, downPaymentDueDate: version.down_payment_due_date ? this.date(version.down_payment_due_date, 'date') : undefined, firstInstallmentDate: version.first_installment_date ? this.date(version.first_installment_date, 'date') : undefined, monthlyInstallmentCount: Number(version.monthly_installment_count), monthlyInstallmentAmount: version.monthly_installment_amount, finalPaymentAmount: version.final_payment_amount, finalDueType: version.final_due_type, finalDueDate: version.final_due_date ? this.date(version.final_due_date, 'date') : undefined, finalMilestoneCode: version.final_milestone_code } }
  private async scope(clinicId: string, value: unknown) { if (!Array.isArray(value) || value.length === 0) throw this.invalid('scopeItems'); const ids = new Set<string>(); const rows = value.map((item) => { if (!item || typeof item !== 'object') throw this.invalid('scopeItems'); const row = item as Record<string, unknown>, serviceId = row.serviceId ? this.uuid(row.serviceId, 'serviceId') : null, description = this.text(row.description, 'description', 240), relationship = this.oneOf(row.billingRelationship, ['INCLUDED_IN_AGREEMENT', 'SEPARATE_BILLABLE_SERVICE'] as const, 'billingRelationship'); if (serviceId && ids.has(serviceId)) throw this.invalid('scopeItems'); if (serviceId) ids.add(serviceId); return { service_id: serviceId, description, billing_relationship: relationship } }); const services = await this.repository.services(clinicId, [...ids]); if (services.length !== ids.size) throw this.notFound('SERVICE_NOT_FOUND'); return rows }
  private project(record: Row, today: string) { const agreement = record.agreement; const preview=record.obligations.length?null:calculateAgreementSchedule(this.scheduleInput(agreement)); const sourceRows=record.obligations.length?record.obligations:preview!.rows.map((row)=>({id:`preview-${row.sequence}`,charge_id:null,obligation_type:row.type,label:row.label,amount:row.amount,net_paid:'0.00',outstanding_amount:row.amount,due_type:row.dueType,due_date:row.dueDate,effective_due_date:row.dueDate,milestone_code:row.milestoneCode})); const obligations = sourceRows.map((row: Row) => { const remaining = centsToMoney(moneyToCents(row.outstanding_amount)), paid = centsToMoney(moneyToCents(row.net_paid)), dueDate = row.effective_due_date; const settled = moneyToCents(remaining) === 0n; const attendanceTriggered = row.due_type === 'ATTENDANCE' && Boolean(dueDate); const due = !settled && Boolean(dueDate) && (attendanceTriggered || dueDate <= today); const overdue = due && row.due_type !== 'ATTENDANCE' && dueDate < today; const awaitingAttendance = row.due_type === 'ATTENDANCE' && !dueDate; return { id: row.id, chargeId: row.charge_id, type: row.obligation_type, label: row.label, amount: centsToMoney(moneyToCents(row.amount)), paid, remaining, dueType: row.due_type, dueDate, originalDueDate: row.due_date, triggeredByAppointmentId: row.trigger_appointment_id ?? null, milestoneCode: row.milestone_code, status: settled ? 'PAID' : moneyToCents(paid) > 0n ? 'PARTIALLY_PAID' : attendanceTriggered ? 'OUTSTANDING' : overdue ? 'OVERDUE' : due ? 'DUE_TODAY' : awaitingAttendance ? 'AWAITING_ATTENDANCE' : 'UPCOMING' } }); const sum = (filter: (row: Row) => boolean) => centsToMoney(obligations.filter(filter).reduce((value: bigint, row: Row) => value + moneyToCents(row.remaining), 0n)); const settled = centsToMoney(obligations.reduce((value: bigint, row: Row) => value + moneyToCents(row.paid), 0n)); return { id: agreement.id, agreementNumber: agreement.agreement_number, patientId: agreement.patient_id, orthodonticCaseId: agreement.orthodontic_case_id, branchId: agreement.branch_id, responsibleDoctorId: agreement.responsible_doctor_id, responsibleDoctorName: agreement.responsible_doctor_name, status: agreement.status, version: Number(agreement.current_version), pricingMethod: agreement.pricing_method, paymentMode: agreement.payment_mode, dueBasis: agreement.due_basis, currency: agreement.currency, agreedTotal: centsToMoney(moneyToCents(agreement.agreed_total)), netSettled: settled, remaining: sum(() => true), dueNow: sum((row) => row.dueDate !== null && (row.dueType === 'ATTENDANCE' || row.dueDate <= today)), overdue: sum((row) => row.dueType !== 'ATTENDANCE' && row.dueDate !== null && row.dueDate < today), futureRemaining: sum((row) => row.dueDate === null || (row.dueType !== 'ATTENDANCE' && row.dueDate > today)), awaitingAttendance: sum((row) => row.dueType === 'ATTENDANCE' && row.dueDate === null), acceptedAt: agreement.accepted_at, acceptanceMethod: agreement.acceptance_method, acceptanceReference: agreement.acceptance_reference, acceptancePolicyStatus: agreement.acceptance_policy_status, clinicalProposal: agreement.clinical_proposal_id ? this.proposalSummary({ id: agreement.clinical_proposal_id, version: agreement.clinical_proposal_version, status: agreement.clinical_proposal_status, proposed_treatment: agreement.proposed_treatment, expected_duration_months: agreement.proposal_expected_duration_months, follow_up_interval_days: agreement.follow_up_interval_days, follow_up_duration_minutes: agreement.follow_up_duration_minutes }) : null, approvedAt: agreement.approved_at, scope: record.scope, obligations, amendments:(record.amendments??[]).map((row:Row)=>({id:row.id,obligationId:row.obligation_id,originalDueDate:row.original_due_date,proposedDueDate:row.proposed_due_date,reason:row.reason,status:row.status,requestedAt:row.requested_at})) } }
  private proposalSummary(proposal: Row) { return { id: proposal.id, version: Number(proposal.version), status: proposal.status, proposedTreatment: proposal.proposed_treatment, expectedDurationMonths: Number(proposal.expected_duration_months), followUpIntervalDays: Number(proposal.follow_up_interval_days), followUpDurationMinutes: Number(proposal.follow_up_duration_minutes) } }
  private async boundProposal(repo: AgreementRepository, clinicId: string, caseRow: Row, input: Record<string, unknown>, required: boolean) { const current = await repo.currentProposalForCase(clinicId, caseRow.id, true); if (!current) { if (required) throw this.conflict('ORTHODONTIC_PROPOSAL_REQUIRED'); return null } const id = this.uuid(input.clinicalProposalId, 'clinicalProposalId'), version = this.integer(input.clinicalProposalVersion, 'clinicalProposalVersion', 1, 10000); if (current.id !== id || Number(current.version) !== version || current.case_id !== caseRow.id || current.status !== 'CURRENT') throw this.conflict('ORTHODONTIC_PROPOSAL_VERSION_CONFLICT'); return current }
  private requireView(context: AuthContext) { if (!['patient_accounts.view', 'payments.view'].some((permission) => context.permissions.includes(permission))) throw this.forbidden() }
  private requireDraft(context: AuthContext) { if (!['finance_requests.create', 'financial_adjustments.create'].some((permission) => context.permissions.includes(permission))) throw this.forbidden() }
  private requireOwner(context: AuthContext) { if (!context.roles.includes('OWNER') || !context.permissions.includes('finance_requests.review')) throw this.forbidden() }
  private branch(context: AuthContext, value: unknown) { const id = this.uuid(value, 'branchId'); this.assertBranch(context, id); return id }
  private assertBranch(context: AuthContext, id: string) { if (!context.branches.some((branch) => branch.id === id)) throw this.forbidden() }
  private uuid(value: unknown, field: string) { if (typeof value !== 'string' || !UUID.test(value)) throw this.invalid(field); return value }
  private integer(value: unknown, field: string, min: number, max: number) { const number = Number(value); if (!Number.isInteger(number) || number < min || number > max) throw this.invalid(field); return number }
  private date(value: unknown, field: string) { const text = value instanceof Date ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}` : value; if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw this.invalid(field); return text }
  private text(value: unknown, field: string, max: number) { if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw this.invalid(field); return value.trim() }
  private optionalText(value: unknown, field: string, max: number) { return value === undefined || value === null || value === '' ? null : this.text(value, field, max) }
  private oneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string) { if (typeof value !== 'string' || !allowed.includes(value)) throw this.invalid(field); return value as T[number] }
  private idempotency(value: unknown) { if (typeof value !== 'string' || value.trim().length < 8 || value.length > 120) throw this.invalid('idempotencyKey'); return value.trim() }
  private invalid(field: string) { return new AppError('Invalid orthodontic agreement input', 400, 'ORTHODONTIC_AGREEMENT_INVALID_INPUT', { field }) }
  private conflict(code: string) { return new AppError('Orthodontic agreement conflicts with current state', 409, code) }
  private notFound(code: string) { return new AppError('Orthodontic agreement record not found', 404, code) }
  private forbidden() { return new AppError('Forbidden', 403, 'AUTH_FORBIDDEN') }
}
