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

async function findActiveDoctorId(connection: Connection, clinicId: string, userId: string) {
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
    .first<{ id: string }>();
  return doctor?.id ?? null;
}

export async function scopePatientQueryToCurrentDoctor(
  connection: Connection,
  query: Knex.QueryBuilder,
  clinicId: string,
  userId: string,
  branchIds: string[],
) {
  if (!branchIds.length) {
    query.whereRaw("false");
    return;
  }
  const doctorId = await findActiveDoctorId(connection, clinicId, userId);
  if (!doctorId) {
    query.whereRaw("false");
    return;
  }
  const now = createApplicationClock()();

  query.andWhere(function currentDoctorRelationship() {
    this.whereExists(function activeAppointment() {
      this.select(this.client.raw("1"))
        .from("appointments as appointment")
        .whereRaw("appointment.patient_id = patient.id")
        .where({ "appointment.clinic_id": clinicId, "appointment.doctor_id": doctorId })
        .whereNull("appointment.outcome")
        .whereIn("appointment.branch_id", branchIds)
        .andWhere((appointmentQuery) => appointmentQuery
          .whereIn("appointment.journey_state", ACTIVE_APPOINTMENT_STATES)
          .orWhere((upcoming) => upcoming
            .where("appointment.journey_state", "NOT_STARTED")
            .andWhere("appointment.planned_end_at", ">=", now)));
    }).orWhereExists(function draftVisit() {
      this.select(this.client.raw("1"))
        .from("visits as visit")
        .whereRaw("visit.patient_id = patient.id")
        .where({ "visit.clinic_id": clinicId, "visit.doctor_id": doctorId, "visit.status": "DRAFT" })
        .whereIn("visit.branch_id", branchIds);
    }).orWhereExists(function activePlan() {
      this.select(this.client.raw("1"))
        .from("treatment_plans as plan")
        .join("visits as source_visit", function joinSourceVisit() {
          this.on("source_visit.id", "=", "plan.source_visit_id").andOn("source_visit.clinic_id", "=", "plan.clinic_id");
        })
        .whereRaw("plan.patient_id = patient.id")
        .where({ "plan.clinic_id": clinicId, "plan.doctor_id": doctorId })
        .whereIn("plan.status", ["PROPOSED", "IN_PROGRESS"])
        .whereIn("source_visit.branch_id", branchIds);
    }).orWhereExists(function activeOrthodonticCase() {
      this.select(this.client.raw("1"))
        .from("orthodontic_cases as orthodontic_case")
        .whereRaw("orthodontic_case.patient_id = patient.id")
        .where({
          "orthodontic_case.clinic_id": clinicId,
          "orthodontic_case.responsible_doctor_id": doctorId,
          "orthodontic_case.status": "ACTIVE",
        })
        .whereIn("orthodontic_case.origin_branch_id", branchIds);
    });
  });
}

export async function doctorCanAccessCurrentPatient(
  connection: Connection,
  clinicId: string,
  userId: string,
  patientId: string,
  branchIds: string[],
) {
  const query = connection("patients as patient")
    .select("patient.id")
    .where({ "patient.clinic_id": clinicId, "patient.id": patientId });
  await scopePatientQueryToCurrentDoctor(connection, query, clinicId, userId, branchIds);
  return Boolean(await query.first());
}
