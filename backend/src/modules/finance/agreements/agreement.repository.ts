import type { Knex } from 'knex'
import { db } from '../../../shared/database/knex'
import { normalizeMoney } from '../../../shared/money'
import { patientHasBranchRelationship } from '../../../shared/authorization/patient-branch-access'

type Connection = Knex | Knex.Transaction
type Row = Record<string, any>

export class AgreementRepository {
  constructor(private readonly connection: Connection = db) {}

  transaction<T>(work: (repository: AgreementRepository) => Promise<T>): Promise<T> {
    if ('isTransaction' in this.connection && this.connection.isTransaction) return work(this)
    return (this.connection as Knex).transaction((trx) => work(new AgreementRepository(trx)))
  }

  patient(clinicId: string, patientId: string) { return this.connection('patients').where({ clinic_id: clinicId, id: patientId }).first() }
  patientHasBranchRelationship(clinicId: string, patientId: string, branchIds: string[]) { return patientHasBranchRelationship(this.connection, clinicId, patientId, branchIds) }
  orthodonticCase(clinicId: string, caseId: string, lock = false) { const query = this.connection('orthodontic_cases').where({ clinic_id: clinicId, id: caseId }); if (lock) query.forUpdate(); return query.first() }
  currentProposalForCase(clinicId: string, caseId: string, lock = false) { const query = this.connection('orthodontic_case_proposals').where({ clinic_id: clinicId, case_id: caseId, status: 'CURRENT' }); if (lock) query.forUpdate(); return query.first() }
  currentForCase(clinicId: string, caseId: string) { return this.connection('orthodontic_financial_agreements').where({ clinic_id: clinicId, orthodontic_case_id: caseId }).whereIn('status', ['DRAFT', 'REVIEW', 'ACTIVE']).first() }
  agreementByKey(clinicId: string, key: string) { return this.connection('orthodontic_financial_agreements').where({ clinic_id: clinicId, activation_idempotency_key: key }).first() }
  lockAgreement(clinicId: string, id: string) { return this.connection('orthodontic_financial_agreements').where({ clinic_id: clinicId, id }).forUpdate().first() }
  version(clinicId: string, agreementId: string, version: number) { return this.connection('orthodontic_agreement_versions').where({ clinic_id: clinicId, agreement_id: agreementId, version }).first() }
  scopes(clinicId: string, versionId: string) { return this.connection('orthodontic_agreement_scope_items').where({ clinic_id: clinicId, agreement_version_id: versionId }).orderBy('created_at') }
  services(clinicId: string, ids: string[]) { return ids.length ? this.connection('services').select('id', 'name').where({ clinic_id: clinicId, status: 'ACTIVE' }).whereIn('id', ids) : Promise.resolve([]) }

  async nextAgreementNumber(clinicId: string) {
    await this.connection('orthodontic_agreement_reference_counters').insert({ clinic_id: clinicId, last_value: 0 }).onConflict('clinic_id').ignore()
    const [row] = await this.connection('orthodontic_agreement_reference_counters').where({ clinic_id: clinicId }).increment('last_value', 1).returning('last_value')
    return `ORT-${String(row.last_value).padStart(6, '0')}`
  }

  async createAgreement(input: Row, version: Row, scopes: Row[]) {
    const [agreement] = await this.connection('orthodontic_financial_agreements').insert(input).returning('*')
    const [createdVersion] = await this.connection('orthodontic_agreement_versions').insert({ ...version, agreement_id: agreement.id }).returning('*')
    if (scopes.length) await this.connection('orthodontic_agreement_scope_items').insert(scopes.map((scope) => ({ ...scope, agreement_version_id: createdVersion.id })))
    return { agreement, version: createdVersion }
  }

  async addVersion(agreement: Row, version: Row, scopes: Row[]) {
    await this.connection('orthodontic_agreement_versions').where({ clinic_id: agreement.clinic_id, agreement_id: agreement.id, version: agreement.current_version }).update({ status: 'SUPERSEDED' })
    const [created] = await this.connection('orthodontic_agreement_versions').insert(version).returning('*')
    if (scopes.length) await this.connection('orthodontic_agreement_scope_items').insert(scopes.map((scope) => ({ ...scope, agreement_version_id: created.id })))
    await this.connection('orthodontic_financial_agreements').where({ clinic_id: agreement.clinic_id, id: agreement.id }).update({ current_version: created.version, status: 'DRAFT' })
    return created
  }

  async updateAgreementState(clinicId: string, id: string, fields: Row) { const [row] = await this.connection('orthodontic_financial_agreements').where({ clinic_id: clinicId, id }).update(fields).returning('*'); return row }
  async updateVersion(clinicId: string, id: string, fields: Row) { const [row] = await this.connection('orthodontic_agreement_versions').where({ clinic_id: clinicId, id }).update(fields).returning('*'); return row }

  async activate(agreement: Row, version: Row, schedule: Row[], actor: string, key: string, now: Date) {
    const orthodonticCase = await this.connection('orthodontic_cases')
      .select('treatment_plan_id')
      .where({ clinic_id: agreement.clinic_id, id: agreement.orthodontic_case_id, patient_id: agreement.patient_id })
      .first()
    const includedScopes = await this.connection('orthodontic_agreement_scope_items')
      .select('service_id')
      .where({ clinic_id: agreement.clinic_id, agreement_version_id: version.id, billing_relationship: 'INCLUDED_IN_AGREEMENT' })
      .whereNotNull('service_id')
    const acceptedPlanItems = orthodonticCase?.treatment_plan_id && includedScopes.length
      ? await this.connection('treatment_plan_items')
        .where({ clinic_id: agreement.clinic_id, treatment_plan_id: orthodonticCase.treatment_plan_id, approval_status: 'PENDING' })
        .whereIn('service_id', includedScopes.map((scope) => scope.service_id))
        .update({ approval_status: 'APPROVED' })
        .returning('id')
      : []
    if (acceptedPlanItems.length) {
      await this.audit(agreement.clinic_id, actor, 'ORTHODONTIC_AGREEMENT_PLAN_ITEMS_ACCEPTED', 'ORTHODONTIC_AGREEMENT', agreement.id, {
        agreementVersion: Number(version.version),
        treatmentPlanId: orthodonticCase.treatment_plan_id,
        acceptedPlanItemIds: acceptedPlanItems.map((item) => item.id),
      })
    }
    const obligations = []
    for (const item of schedule) {
      const [obligation] = await this.connection('orthodontic_agreement_obligations').insert({ clinic_id: agreement.clinic_id, branch_id: agreement.branch_id, patient_id: agreement.patient_id, agreement_id: agreement.id, agreement_version_id: version.id, obligation_type: item.type, sequence: item.sequence, label: item.label, amount: item.amount, due_type: item.dueType, due_date: item.dueDate, milestone_code: item.milestoneCode }).returning('*')
      if (item.dueType !== 'ATTENDANCE') {
        await this.connection('charges').insert({ clinic_id: agreement.clinic_id, patient_id: agreement.patient_id, visit_id: null, service_line_id: null, doctor_id: null, service_id: null, service_name_snapshot: item.label, tooth_numbers: [], surfaces: [], source: 'AGREEMENT_OBLIGATION', agreement_obligation_id: obligation.id, amount: item.amount, finalized_at: now, status: 'ACTIVE' })
      }
      obligations.push(obligation)
    }
    await this.updateVersion(agreement.clinic_id, version.id, { status: 'ACTIVE', approved_by: actor, approved_at: now, activated_at: now })
    await this.updateAgreementState(agreement.clinic_id, agreement.id, { status: 'ACTIVE', activation_idempotency_key: key })
    await this.audit(agreement.clinic_id, actor, 'ORTHODONTIC_AGREEMENT_ACTIVATED', 'ORTHODONTIC_AGREEMENT', agreement.id, { agreementNumber: agreement.agreement_number, patientId: agreement.patient_id, caseId: agreement.orthodontic_case_id, version: version.version, agreedTotal: normalizeMoney(version.agreed_total), obligationCount: obligations.length })
    return obligations
  }

  async patientAgreements(clinicId: string, patientId: string) {
    const agreements = await this.connection('orthodontic_financial_agreements as agreement')
      .select('agreement.*', 'version.id as version_id', 'version.status as version_status', 'version.currency', 'version.estimated_duration_months', 'version.pricing_method', 'version.payment_mode', 'version.due_basis', 'version.agreed_total', 'version.down_payment_amount', 'version.down_payment_percentage', 'version.down_payment_due_date', 'version.first_installment_date', 'version.monthly_installment_count', 'version.monthly_installment_amount', 'version.monthly_anchor_day', 'version.final_payment_amount', 'version.final_due_type', 'version.final_due_date', 'version.acceptance_method', 'version.acceptance_reference', 'version.accepted_at', 'version.approved_at', 'version.activated_at', 'version.acceptance_policy_status', 'version.clinical_proposal_id', 'version.clinical_proposal_version', 'proposal.status as clinical_proposal_status', 'proposal.proposed_treatment', 'proposal.expected_duration_months as proposal_expected_duration_months', 'proposal.follow_up_interval_days', 'proposal.follow_up_duration_minutes', 'employee.full_name as responsible_doctor_name')
      .join('orthodontic_agreement_versions as version', function () { this.on('version.agreement_id', '=', 'agreement.id').andOn('version.version', '=', 'agreement.current_version') })
      .leftJoin('orthodontic_case_proposals as proposal', function () { this.on('proposal.id', '=', 'version.clinical_proposal_id').andOn('proposal.clinic_id', '=', 'version.clinic_id').andOn('proposal.version', '=', 'version.clinical_proposal_version') })
      .join('doctor_profiles as doctor', function () { this.on('doctor.id', '=', 'agreement.responsible_doctor_id').andOn('doctor.clinic_id', '=', 'agreement.clinic_id') })
      .join('employees as employee', function () { this.on('employee.id', '=', 'doctor.employee_id').andOn('employee.clinic_id', '=', 'doctor.clinic_id') })
      .where({ 'agreement.clinic_id': clinicId, 'agreement.patient_id': patientId }).orderBy('agreement.created_at', 'desc')
    return Promise.all(agreements.map(async (agreement: Row) => {
      const [scope, obligations] = await Promise.all([
        this.connection('orthodontic_agreement_scope_items as scope').select('scope.id', 'scope.service_id as serviceId', 'scope.description', 'scope.billing_relationship as billingRelationship', 'service.name as serviceName').leftJoin('services as service', function () { this.on('service.id', '=', 'scope.service_id').andOn('service.clinic_id', '=', 'scope.clinic_id') }).where({ 'scope.clinic_id': clinicId, 'scope.agreement_version_id': agreement.version_id }),
        this.connection('orthodontic_agreement_obligations as obligation').select('obligation.*', 'charge.id as charge_id', this.connection.raw('coalesce(balance.net_paid, 0) as net_paid'), this.connection.raw('coalesce(balance.outstanding_amount, obligation.amount) as outstanding_amount'), 'due_event.due_date as attendance_due_date', 'due_event.appointment_id as trigger_appointment_id').leftJoin('charges as charge', function () { this.on('charge.agreement_obligation_id', '=', 'obligation.id').andOn('charge.clinic_id', '=', 'obligation.clinic_id') }).leftJoin('charge_financial_balances as balance', function () { this.on('balance.id', '=', 'charge.id').andOn('balance.clinic_id', '=', 'charge.clinic_id') }).leftJoin('orthodontic_obligation_due_events as due_event', function () { this.on('due_event.obligation_id', '=', 'obligation.id').andOn('due_event.clinic_id', '=', 'obligation.clinic_id') }).where({ 'obligation.clinic_id': clinicId, 'obligation.agreement_id': agreement.id }).orderBy('obligation.sequence'),
      ])
      const amendments = obligations.length ? await this.connection('orthodontic_due_date_amendments').where({ clinic_id: clinicId }).whereIn('obligation_id', obligations.map((row: Row) => row.id)).orderBy('requested_at', 'desc') : []
      const effective = new Map<string, string>(); for (const row of amendments.filter((item: Row) => item.status === 'APPROVED').sort((a: Row,b: Row)=>new Date(b.reviewed_at).getTime()-new Date(a.reviewed_at).getTime())) if (!effective.has(row.obligation_id)) effective.set(row.obligation_id, dateOnly(row.proposed_due_date))
      const orderedObligations = obligations.map((row: Row) => ({ ...row, due_date: row.due_date ? dateOnly(row.due_date) : null, effective_due_date: row.attendance_due_date ? dateOnly(row.attendance_due_date) : effective.get(row.id) ?? (row.due_date ? dateOnly(row.due_date) : null) })).sort((a:Row,b:Row)=>String(a.effective_due_date??'9999-12-31').localeCompare(String(b.effective_due_date??'9999-12-31'))||Number(a.sequence)-Number(b.sequence)||String(a.id).localeCompare(String(b.id)))
      return { agreement, scope, amendments: amendments.map((row:Row)=>({...row,original_due_date:dateOnly(row.original_due_date),proposed_due_date:dateOnly(row.proposed_due_date)})), obligations: orderedObligations }
    }))
  }

  activeCaseForPatient(clinicId: string, patientId: string) {
    return this.connection('orthodontic_cases as cases')
      .select('cases.*', 'employee.full_name as responsible_doctor_name', 'proposal.id as proposal_id', 'proposal.version as proposal_version', 'proposal.proposed_treatment', 'proposal.expected_duration_months as proposal_expected_duration_months', 'proposal.follow_up_interval_days', 'proposal.follow_up_duration_minutes')
      .join('doctor_profiles as doctor', function () { this.on('doctor.id', '=', 'cases.responsible_doctor_id').andOn('doctor.clinic_id', '=', 'cases.clinic_id') })
      .join('employees as employee', function () { this.on('employee.id', '=', 'doctor.employee_id').andOn('employee.clinic_id', '=', 'doctor.clinic_id') })
      .leftJoin('orthodontic_case_proposals as proposal', function () { this.on('proposal.case_id', '=', 'cases.id').andOn('proposal.clinic_id', '=', 'cases.clinic_id').andOnVal('proposal.status', '=', 'CURRENT') })
      .where({ 'cases.clinic_id': clinicId, 'cases.patient_id': patientId, 'cases.status': 'ACTIVE' }).first()
  }

  amendmentByKey(clinicId: string, key: string) { return this.connection('orthodontic_due_date_amendments').where({ clinic_id: clinicId, idempotency_key: key }).first() }
  lockObligation(clinicId: string, id: string) { return this.connection('orthodontic_agreement_obligations as obligation').select('obligation.*', 'balance.outstanding_amount').join('charges as charge', 'charge.agreement_obligation_id', 'obligation.id').join('charge_financial_balances as balance', 'balance.id', 'charge.id').where({ 'obligation.clinic_id': clinicId, 'obligation.id': id }).forUpdate('obligation').first() }
  lockAmendment(clinicId: string, id: string) {
    return this.connection('orthodontic_due_date_amendments as amendment')
      .select('amendment.*', 'obligation.branch_id')
      .join('orthodontic_agreement_obligations as obligation', function () {
        this.on('obligation.id', '=', 'amendment.obligation_id').andOn('obligation.clinic_id', '=', 'amendment.clinic_id')
      })
      .where({ 'amendment.clinic_id': clinicId, 'amendment.id': id })
      .forUpdate('amendment')
      .first()
  }
  async createAmendment(input: Row) { const [row] = await this.connection('orthodontic_due_date_amendments').insert(input).returning('*'); return row }
  async updateAmendment(clinicId: string, id: string, fields: Row) { const [row] = await this.connection('orthodontic_due_date_amendments').where({ clinic_id: clinicId, id }).update(fields).returning('*'); return row }

  async audit(clinicId: string, actor: string, action: string, entityType: string, entityId: string, metadata: Row) { await this.connection('audit_logs').insert({ clinic_id: clinicId, actor_user_id: actor, action, entity_type: entityType, entity_id: entityId, metadata: JSON.stringify(metadata) }) }
}

function dateOnly(value: unknown) { return value instanceof Date ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}` : String(value).slice(0, 10) }
