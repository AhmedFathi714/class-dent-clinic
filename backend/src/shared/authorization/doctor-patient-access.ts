import type { Knex } from "knex";
import { createApplicationClock } from "../time/application-clock";

type Connection = Knex | Knex.Transaction;

const ACTIVE_APPOINTMENT_STATES = [
  "ARRIVED",
  "WAITING",
  "WITH_DOCTOR",
  "AWAITING_PAYMENT",
  "READY_TO_RETURN_TO_DOCTOR",
  "READY_FOR_CHECKOUT",
];

export async function doctorCanAccessCurrentPatient(
  connection: Connection,
  clinicId: string,
  userId: string,
  patientId: string,
  branchIds: string[],
) {
  if (!branchIds.length) return false;

  const doctor = await connection("doctor_profiles as doctor")
    .select("doctor.id")
    .join("employees as employee", function joinEmployee() {
      this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id");
    })
    .join("users as account", function joinAccount() {
      this.on("account.id", "=", "employee.user_id").andOn("account.clinic_id", "=", "doctor.clinic_id");
    })
    .where({
      "doctor.clinic_id": clinicId,
      "account.id": userId,
      "account.status": "ACTIVE",
      "doctor.status": "ACTIVE",
      "employee.employment_status": "ACTIVE",
    })
    .first();
  if (!doctor) return false;
  const now = createApplicationClock()();

  const [appointment, activeVisit, activePlan, activeOrthodonticCase] = await Promise.all([
    connection("appointments")
      .select("id")
      .where({ clinic_id: clinicId, patient_id: patientId, doctor_id: doctor.id })
      .whereNull("outcome")
      .whereIn("branch_id", branchIds)
      .andWhere((query) => query
        .whereIn("journey_state", ACTIVE_APPOINTMENT_STATES)
        .orWhere((upcoming) => upcoming.where("journey_state", "NOT_STARTED").andWhere("planned_end_at", ">=", now)))
      .first(),
    connection("visits")
      .select("id")
      .where({ clinic_id: clinicId, patient_id: patientId, doctor_id: doctor.id, status: "DRAFT" })
      .whereIn("branch_id", branchIds)
      .first(),
    connection("treatment_plans as plan")
      .select("plan.id")
      .join("visits as source_visit", function joinSourceVisit() {
        this.on("source_visit.id", "=", "plan.source_visit_id").andOn("source_visit.clinic_id", "=", "plan.clinic_id");
      })
      .where({ "plan.clinic_id": clinicId, "plan.patient_id": patientId, "plan.doctor_id": doctor.id })
      .whereIn("plan.status", ["PROPOSED", "IN_PROGRESS"])
      .whereIn("source_visit.branch_id", branchIds)
      .first(),
    connection("orthodontic_cases")
      .select("id")
      .where({ clinic_id: clinicId, patient_id: patientId, responsible_doctor_id: doctor.id, status: "ACTIVE" })
      .whereIn("origin_branch_id", branchIds)
      .first(),
  ]);

  return Boolean(appointment || activeVisit || activePlan || activeOrthodonticCase);
}
