import type { Knex } from 'knex'

const canonicalSourceBranchSql = `
  case
    when charge.visit_id is not null
      and (visit.id is null or visit.branch_id is null)
      then null
    when charge.initial_examination_id is not null
      and (exam.id is null or exam.appointment_id is null or appointment.id is null or appointment.branch_id is null)
      then null
    when charge.treatment_payment_term_id is not null
      and ("treatmentTerm".id is null or "treatmentTerm".billing_unit_id is null or "treatmentUnit".id is null or "treatmentUnit".branch_id is null)
      then null
    when coalesce(visit.branch_id, appointment.branch_id, "treatmentUnit".branch_id) is null
      then null
    when visit.branch_id is not null
      and visit.branch_id is distinct from coalesce(visit.branch_id, appointment.branch_id, "treatmentUnit".branch_id)
      then null
    when appointment.branch_id is not null
      and appointment.branch_id is distinct from coalesce(visit.branch_id, appointment.branch_id, "treatmentUnit".branch_id)
      then null
    when "treatmentUnit".branch_id is not null
      and "treatmentUnit".branch_id is distinct from coalesce(visit.branch_id, appointment.branch_id, "treatmentUnit".branch_id)
      then null
    else coalesce(visit.branch_id, appointment.branch_id, "treatmentUnit".branch_id)
  end
`

export function applyFinancialAdjustmentBranchScope(query: Knex.QueryBuilder, authorizedBranchIds: string[]) {
  query.whereRaw(`(${canonicalSourceBranchSql}) = any(?::uuid[])`, [authorizedBranchIds])
}
