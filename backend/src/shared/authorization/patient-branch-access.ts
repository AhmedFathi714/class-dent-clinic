import type { Knex } from "knex";

/** Derives access from existing branch-owned operations; it never invents patient ownership. */
export async function patientHasBranchRelationship(
  connection: Knex | Knex.Transaction,
  clinicId: string,
  patientId: string,
  branchIds: string[],
): Promise<boolean> {
  if (branchIds.length === 0) return false;
  const result = await connection.raw(`
    SELECT EXISTS (
      SELECT 1 FROM patient_registration_origins WHERE clinic_id = ? AND patient_id = ? AND branch_id = ANY(?::uuid[])
      UNION ALL
      SELECT 1 FROM appointments WHERE clinic_id = ? AND patient_id = ? AND branch_id = ANY(?::uuid[])
      UNION ALL
      SELECT 1 FROM follow_up_tasks WHERE clinic_id = ? AND patient_id = ? AND branch_id = ANY(?::uuid[])
      UNION ALL
      SELECT 1 FROM orthodontic_cases WHERE clinic_id = ? AND patient_id = ? AND origin_branch_id = ANY(?::uuid[])
      UNION ALL
      SELECT 1 FROM visits
      JOIN appointments ON appointments.id = visits.appointment_id AND appointments.clinic_id = visits.clinic_id
      WHERE visits.clinic_id = ? AND visits.patient_id = ? AND appointments.branch_id = ANY(?::uuid[])
    ) AS allowed
  `, [clinicId, patientId, branchIds, clinicId, patientId, branchIds, clinicId, patientId, branchIds, clinicId, patientId, branchIds, clinicId, patientId, branchIds]);
  return Boolean(result.rows?.[0]?.allowed);
}
