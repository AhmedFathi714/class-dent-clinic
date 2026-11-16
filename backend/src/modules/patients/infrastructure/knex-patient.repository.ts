import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import { doctorCanAccessCurrentPatient, scopePatientQueryToCurrentDoctor } from "../../../shared/authorization/doctor-patient-access";
import type { PatientRepository } from "../contracts/patient.repository";
import { patientHasBranchRelationship } from "../../../shared/authorization/patient-branch-access";
import type {
  DuplicatePatientCandidate,
  DuplicateReason,
  Patient,
  PatientPage,
  PatientSearchCriteria,
  PatientUpdateFields,
  PatientWriteFields,
} from "../patient.types";

type PatientRow = {
  id: string;
  clinic_id: string;
  file_number: string | null;
  file_number_issued_at: Date | null;
  file_number_issued_by: string | null;
  full_name: string;
  phone: string;
  normalized_phone: string;
  secondary_phone: string | null;
  email: string | null;
  date_of_birth: string | Date | null;
  gender: "male" | "female" | null;
  address: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  emergency_contact_relationship: string | null;
  occupation: string | null;
  referral_source: Patient["referralSource"];
  referral_source_note: string | null;
  status: "ACTIVE" | "INACTIVE";
  created_by: string;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
};

function dateOnly(value: string | Date | null): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function toPatient(row: PatientRow): Patient {
  return {
    id: row.id,
    clinicId: row.clinic_id,
    fileNumber: row.file_number,
    fileNumberIssuedAt: row.file_number_issued_at,
    fileNumberIssuedBy: row.file_number_issued_by,
    fullName: row.full_name,
    phone: row.phone,
    normalizedPhone: row.normalized_phone,
    secondaryPhone: row.secondary_phone,
    email: row.email,
    dateOfBirth: dateOnly(row.date_of_birth),
    gender: row.gender,
    address: row.address,
    emergencyContactName: row.emergency_contact_name,
    emergencyContactPhone: row.emergency_contact_phone,
    emergencyContactRelationship: row.emergency_contact_relationship,
    occupation: row.occupation,
    referralSource: row.referral_source,
    referralSourceNote: row.referral_source_note,
    status: row.status,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toColumns(input: PatientUpdateFields): Record<string, unknown> {
  const columns: Record<string, unknown> = {};
  const names: Array<[keyof PatientUpdateFields, string]> = [
    ["fullName", "full_name"],
    ["phone", "phone"],
    ["normalizedPhone", "normalized_phone"],
    ["secondaryPhone", "secondary_phone"],
    ["email", "email"],
    ["dateOfBirth", "date_of_birth"],
    ["gender", "gender"],
    ["address", "address"],
    ["emergencyContactName", "emergency_contact_name"],
    ["emergencyContactPhone", "emergency_contact_phone"],
    ["emergencyContactRelationship", "emergency_contact_relationship"],
    ["occupation", "occupation"],
    ["referralSource", "referral_source"],
    ["referralSourceNote", "referral_source_note"],
  ];
  for (const [property, column] of names) {
    if (Object.prototype.hasOwnProperty.call(input, property)) columns[column] = input[property];
  }
  return columns;
}

export class KnexPatientRepository implements PatientRepository {
  constructor(private readonly knex: Knex = db) {}
  async lockRegistration(clinicId: string, actorUserId: string, idempotencyKey: string, normalizedPhone: string) {
    await this.knex.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`patient-registration-key:${clinicId}:${actorUserId}:${idempotencyKey}`]);
    await this.knex.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`patient-registration-duplicates:${clinicId}`]);
    await this.knex.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`patient-registration-phone:${clinicId}:${normalizedPhone}`]);
  }
  async findByRegistrationKey(clinicId: string, actorUserId: string, idempotencyKey: string) {
    const row = await this.knex<PatientRow & { registration_branch_id: string }>("patients")
      .join("patient_registration_origins as origin", function joinOrigin() {
        this.on("origin.patient_id", "=", "patients.id").andOn("origin.clinic_id", "=", "patients.clinic_id");
      })
      .select("patients.*", "origin.branch_id as registration_branch_id")
      .where({ "origin.clinic_id": clinicId, "origin.registered_by": actorUserId, "origin.idempotency_key": idempotencyKey })
      .first();
    return row ? { patient: toPatient(row), branchId: row.registration_branch_id } : null;
  }
  async recordRegistrationOrigin(clinicId: string, patientId: string, branchId: string, actorUserId: string, idempotencyKey: string) {
    await this.knex("patient_registration_origins").insert({
      clinic_id: clinicId,
      patient_id: patientId,
      branch_id: branchId,
      registered_by: actorUserId,
      idempotency_key: idempotencyKey,
    });
  }
  async patientHasBranchRelationship(clinicId: string, patientId: string, branchIds: string[]) {
    return patientHasBranchRelationship(this.knex, clinicId, patientId, branchIds);
  }
  async doctorCanAccessPatient(clinicId: string, userId: string, patientId: string, branchIds: string[]) {
    return doctorCanAccessCurrentPatient(this.knex, clinicId, userId, patientId, branchIds);
  }

  async appointmentBelongsToPatientInBranches(clinicId: string, patientId: string, appointmentId: string, branchIds: string[]) {
    if (branchIds.length === 0) return false;
    return Boolean(await this.knex("appointments")
      .select("id")
      .where({ clinic_id: clinicId, patient_id: patientId, id: appointmentId })
      .whereIn("branch_id", branchIds)
      .first());
  }
  async healthIntakes(clinicId: string, patientId: string, branchIds?: string[]) {
    const query = this.knex("patient_health_intakes as intake").select("intake.*", "capturer.display_name as captured_by_name", "reviewer.display_name as reviewed_by_name").join("appointments", function joinAppointment() { this.on("appointments.id", "=", "intake.appointment_id").andOn("appointments.clinic_id", "=", "intake.clinic_id"); }).join("users as capturer", function joinCapturer() { this.on("capturer.id", "=", "intake.captured_by").andOn("capturer.clinic_id", "=", "intake.clinic_id"); }).leftJoin("users as reviewer", function joinReviewer() { this.on("reviewer.id", "=", "intake.reviewed_by").andOn("reviewer.clinic_id", "=", "intake.clinic_id"); }).where({ "intake.clinic_id": clinicId, "intake.patient_id": patientId }).orderBy("intake.captured_at", "desc");
    if (branchIds) query.whereIn("appointments.branch_id", branchIds.length ? branchIds : ["00000000-0000-0000-0000-000000000000"]);
    const rows = await query;
    return rows.map((row) => ({ id: row.id, patientId: row.patient_id, appointmentId: row.appointment_id, visitId: row.visit_id, complaint: row.complaint, changeStatus: row.change_status, questionnaire: row.questionnaire ?? {}, source: row.source, reviewState: row.review_state, capturedBy: row.captured_by, capturedByName: row.captured_by_name, capturedAt: row.captured_at, reviewedBy: row.reviewed_by, reviewedByName: row.reviewed_by_name, reviewedAt: row.reviewed_at, officialMedicalHistoryVersion: row.official_medical_history_version }));
  }
  async createHealthIntake(clinicId: string, patientId: string, actorUserId: string, input: { appointmentId: string; complaint: string | null; changeStatus: string; questionnaire: Record<string, { answer: "YES" | "NO" | "UNKNOWN"; details: string | null }> }) {
    const appointment = await this.knex("appointments").select("id").where({ clinic_id: clinicId, patient_id: patientId, id: input.appointmentId }).first(); if (!appointment) return null;
    const [row] = await this.knex("patient_health_intakes").insert({ clinic_id: clinicId, patient_id: patientId, appointment_id: input.appointmentId, complaint: input.complaint, change_status: input.changeStatus, questionnaire: JSON.stringify(input.questionnaire), captured_by: actorUserId }).returning("id");
    return (await this.healthIntakes(clinicId, patientId)).find((item) => item.id === row.id) ?? null;
  }
  async lockHealthIntake(clinicId: string, patientId: string, intakeId: string, branchIds: string[]) {
    if (branchIds.length === 0) return null;
    return (await this.knex("patient_health_intakes as intake")
      .join("appointments", function joinAppointment() { this.on("appointments.id", "=", "intake.appointment_id").andOn("appointments.clinic_id", "=", "intake.clinic_id"); })
      .select("intake.*")
      .where({ "intake.clinic_id": clinicId, "intake.patient_id": patientId, "intake.id": intakeId })
      .whereIn("appointments.branch_id", branchIds)
      .forUpdate()
      .first()) ?? null;
  }
  async confirmHealthIntake(clinicId: string, patientId: string, intakeId: string, actorUserId: string, officialVersion: number) {
    const [row] = await this.knex("patient_health_intakes").where({ clinic_id: clinicId, patient_id: patientId, id: intakeId, review_state: "PENDING_DOCTOR_REVIEW" }).update({ review_state: "DOCTOR_CONFIRMED", reviewed_by: actorUserId, reviewed_at: this.knex.fn.now(), official_medical_history_version: officialVersion }).returning("id");
    if (!row) return null; return (await this.healthIntakes(clinicId, patientId)).find((item) => item.id === row.id) ?? null;
  }
  async medicalSafety(clinicId: string, patientId: string) {
    const row = await this.knex("patient_medical_safety as safety").select("safety.*", "users.display_name as reviewer_name").leftJoin("users", "users.id", "safety.reviewed_by").where({ "safety.clinic_id": clinicId, "safety.patient_id": patientId }).first();
    if (!row) return null;
    const history = await this.knex("patient_medical_safety_history as history").select("history.version", "history.reviewed_at as reviewedAt", "users.display_name as reviewedBy").join("users", "users.id", "history.reviewed_by").where({ "history.clinic_id": clinicId, "history.patient_id": patientId }).orderBy("history.version", "desc");
    return { allergies: row.allergies, chronicConditions: row.chronic_conditions, currentMedications: row.current_medications, importantMedicalNotes: row.important_medical_notes, questionnaire: row.questionnaire ?? {}, version: row.version, updatedAt: row.updated_at, lastReviewedAt: row.reviewed_at, reviewedBy: row.reviewer_name, history };
  }

  async saveMedicalSafety(clinicId: string, patientId: string, actorUserId: string, expectedVersion: number, input: { allergies: string | null; chronicConditions: string | null; currentMedications: string | null; importantMedicalNotes: string | null; questionnaire: Record<string, { answer: "YES" | "NO" | "NOT_RECORDED"; details: string | null }> }) {
    const reviewedAt = this.knex.fn.now();
    const columns = { allergies: input.allergies, chronic_conditions: input.chronicConditions, current_medications: input.currentMedications, important_medical_notes: input.importantMedicalNotes, questionnaire: JSON.stringify(input.questionnaire), updated_by: actorUserId, updated_at: reviewedAt, reviewed_by: actorUserId, reviewed_at: reviewedAt };
    const existing = await this.knex("patient_medical_safety").where({ clinic_id: clinicId, patient_id: patientId }).first();
    let row;
    if (!existing) {
      if (expectedVersion !== 0) return null;
      [row] = await this.knex("patient_medical_safety").insert({ clinic_id: clinicId, patient_id: patientId, ...columns, version: 1 }).returning("*");
    } else {
      [row] = await this.knex("patient_medical_safety").where({ clinic_id: clinicId, patient_id: patientId, version: expectedVersion }).update({ ...columns, version: expectedVersion + 1 }).returning("*");
    }
    if (!row) return null;
    await this.knex("patient_medical_safety_history").insert({ clinic_id: clinicId, patient_id: patientId, version: row.version, allergies: row.allergies, chronic_conditions: row.chronic_conditions, current_medications: row.current_medications, important_medical_notes: row.important_medical_notes, questionnaire: JSON.stringify(row.questionnaire ?? input.questionnaire), reviewed_at: row.reviewed_at, reviewed_by: actorUserId });
    const reviewer = await this.knex("users").select("display_name").where({ clinic_id: clinicId, id: actorUserId }).first();
    const history = await this.knex("patient_medical_safety_history as history").select("history.version", "history.reviewed_at as reviewedAt", "users.display_name as reviewedBy").join("users", "users.id", "history.reviewed_by").where({ "history.clinic_id": clinicId, "history.patient_id": patientId }).orderBy("history.version", "desc");
    return { allergies: row.allergies, chronicConditions: row.chronic_conditions, currentMedications: row.current_medications, importantMedicalNotes: row.important_medical_notes, questionnaire: row.questionnaire ?? input.questionnaire, version: row.version, updatedAt: row.updated_at, lastReviewedAt: row.reviewed_at, reviewedBy: reviewer?.display_name ?? "", history };
  }

  async dentalChart(clinicId: string, patientId: string, branchIds?: string[]): Promise<Array<Record<string, unknown>>> {
    const query = this.knex("dental_chart_events as event")
      .select("event.*", "users.display_name as recorded_by_name")
      .leftJoin("users", function joinRecorder() {
        this.on("users.id", "=", "event.recorded_by").andOn("users.clinic_id", "=", "event.clinic_id");
      })
      .where({ "event.clinic_id": clinicId, "event.patient_id": patientId });
    if (branchIds) {
      const scopedBranches = branchIds.length ? branchIds : ["00000000-0000-0000-0000-000000000000"];
      query.andWhere(function authorizedDentalEvent() {
        this.whereExists(function visitBranch() {
          this.select(this.client.raw("1")).from("visits")
            .join("appointments", function joinAppointment() {
              this.on("appointments.id", "=", "visits.appointment_id").andOn("appointments.clinic_id", "=", "visits.clinic_id");
            })
            .whereRaw("visits.id = event.visit_id")
            .whereIn("appointments.branch_id", scopedBranches);
        }).orWhereExists(function planBranch() {
          this.select(this.client.raw("1")).from("treatment_plan_items as item")
            .join("treatment_plans as plan", "plan.id", "item.treatment_plan_id")
            .leftJoin("visits as source_visit", "source_visit.id", "plan.source_visit_id")
            .leftJoin("appointments as source_appointment", "source_appointment.id", "source_visit.appointment_id")
            .leftJoin("orthodontic_cases as source_case", function joinSourceCase() {
              this.on("source_case.treatment_plan_id", "=", "plan.id").andOn("source_case.clinic_id", "=", "plan.clinic_id");
            })
            .whereRaw("item.id = event.treatment_plan_item_id")
            .andWhere(function sourceBranch() {
              this.whereIn("source_appointment.branch_id", scopedBranches).orWhereIn("source_case.origin_branch_id", scopedBranches);
            });
        });
      });
    }
    const rows = await query.orderBy([{ column: "event.tooth_number", order: "asc" }, { column: "event.recorded_at", order: "desc" }]);
    return rows.map((row) => ({
      id: row.id,
      toothNumber: row.tooth_number,
      eventType: row.event_type,
      condition: row.condition,
      surfaces: row.surfaces ?? [],
      notes: row.notes,
      visitId: row.visit_id,
      treatmentPlanItemId: row.treatment_plan_item_id,
      recordedBy: row.recorded_by,
      recordedByName: row.recorded_by_name,
      recordedAt: row.recorded_at,
    }));
  }

  async addDentalChartEvent(clinicId: string, patientId: string, actorUserId: string, branchIds: string[], input: { toothNumber: number; eventType: string; condition: string; surfaces: string[]; notes: string | null; visitId: string | null; treatmentPlanItemId: string | null }): Promise<Record<string, unknown> | null> {
    if (branchIds.length === 0) return null;
    if (input.visitId) {
      const visit = await this.knex("visits as visit")
        .select("visit.id")
        .join("doctor_profiles as doctor", function joinDoctor() {
          this.on("doctor.id", "=", "visit.doctor_id").andOn("doctor.clinic_id", "=", "visit.clinic_id");
        })
        .join("employees as employee", function joinEmployee() {
          this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id");
        })
        .where({ "visit.clinic_id": clinicId, "visit.patient_id": patientId, "visit.id": input.visitId, "visit.status": "DRAFT", "employee.user_id": actorUserId })
        .whereIn("visit.branch_id", branchIds)
        .first();
      if (!visit) return null;
    }
    if (input.treatmentPlanItemId) {
      const item = await this.knex("treatment_plan_items as item")
        .select("item.id")
        .join("treatment_plans as plan", function joinPlan() {
          this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id");
        })
        .leftJoin("visits as source_visit", function joinSourceVisit() { this.on("source_visit.id", "=", "plan.source_visit_id").andOn("source_visit.clinic_id", "=", "plan.clinic_id"); })
        .leftJoin("orthodontic_cases as source_case", function joinSourceCase() { this.on("source_case.treatment_plan_id", "=", "plan.id").andOn("source_case.clinic_id", "=", "plan.clinic_id"); })
        .where({ "item.clinic_id": clinicId, "item.id": input.treatmentPlanItemId, "plan.patient_id": patientId })
        .andWhere(function sourceBranch() { this.whereIn("source_visit.branch_id", branchIds).orWhereIn("source_case.origin_branch_id", branchIds); })
        .first();
      if (!item) return null;
    }
    const [row] = await this.knex("dental_chart_events").insert({
      clinic_id: clinicId,
      patient_id: patientId,
      tooth_number: input.toothNumber,
      event_type: input.eventType,
      condition: input.condition,
      surfaces: input.surfaces,
      notes: input.notes,
      visit_id: input.visitId,
      treatment_plan_item_id: input.treatmentPlanItemId,
      recorded_by: actorUserId,
    }).returning("*");
    const recorder = await this.knex("users").select("display_name").where({ clinic_id: clinicId, id: actorUserId }).first();
    return {
      id: row.id,
      toothNumber: row.tooth_number,
      eventType: row.event_type,
      condition: row.condition,
      surfaces: row.surfaces ?? [],
      notes: row.notes,
      visitId: row.visit_id,
      treatmentPlanItemId: row.treatment_plan_item_id,
      recordedBy: row.recorded_by,
      recordedByName: recorder?.display_name ?? "",
      recordedAt: row.recorded_at,
    };
  }
  async deactivationBlockers(clinicId: string, patientId: string, now: Date) {
    const patient = await this.knex("patients").select("id").where({ clinic_id: clinicId, id: patientId }).forUpdate().first();
    if (!patient) return { inProgressVisits: 0, futureAppointments: 0, activeTreatmentPlans: 0, financialBalance: "0.00", availableCredit: "0.00", openFollowUps: 0 };
    const [visits, appointments, plans, balance, credit, followUps] = await Promise.all([
      this.knex("visits").where({ clinic_id: clinicId, patient_id: patientId, status: "DRAFT" }).count<{ count: string }>("* as count").first(),
      this.knex("appointments").where({ clinic_id: clinicId, patient_id: patientId }).whereNull("outcome").whereNot("journey_state", "COMPLETED").andWhere("planned_start_at", ">", now).count<{ count: string }>("* as count").first(),
      this.knex("treatment_plans").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("status", ["PROPOSED", "IN_PROGRESS"]).count<{ count: string }>("* as count").first(),
      this.knex("patient_financial_balances").select("outstanding_amount as financialBalance").where({ clinic_id: clinicId, patient_id: patientId }).first<{ financialBalance: string }>(),
      this.knex("patient_credit_balances").sum<{ availableCredit: string }>("available_amount as availableCredit").where({ clinic_id: clinicId, patient_id: patientId }).first(),
      this.knex("follow_up_tasks").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("status", ["OPEN", "IN_PROGRESS"]).count<{ count: string }>("* as count").first(),
    ]);
    return { inProgressVisits: Number(visits?.count ?? 0), futureAppointments: Number(appointments?.count ?? 0), activeTreatmentPlans: Number(plans?.count ?? 0), financialBalance: balance?.financialBalance ?? "0.00", availableCredit: credit?.availableCredit ?? "0.00", openFollowUps: Number(followUps?.count ?? 0) };
  }

  async create(clinicId: string, actorUserId: string, input: PatientWriteFields): Promise<Patient> {
    const [row] = await this.knex<PatientRow>("patients").insert({
      clinic_id: clinicId,
      file_number: null,
      ...toColumns(input),
      status: "ACTIVE",
      created_by: actorUserId,
      updated_by: actorUserId,
    }).returning("*");
    return toPatient(row);
  }

  async search(clinicId: string, criteria: PatientSearchCriteria): Promise<PatientPage> {
    const base = this.knex<PatientRow>("patients as patient").where("patient.clinic_id", clinicId);
    return this.searchPage(base, criteria, true);
  }

  async searchForDoctor(clinicId: string, userId: string, branchIds: string[], criteria: PatientSearchCriteria): Promise<PatientPage> {
    const base = this.knex<PatientRow>("patients as patient").where("patient.clinic_id", clinicId);
    await scopePatientQueryToCurrentDoctor(this.knex, base, clinicId, userId, branchIds);
    return this.searchPage(base, criteria, false);
  }

  private async searchPage(base: Knex.QueryBuilder<PatientRow, PatientRow[]>, criteria: PatientSearchCriteria, includePhone: boolean): Promise<PatientPage> {
    if (criteria.status) base.andWhere("patient.status", criteria.status);
    if (criteria.query) {
      const like = `%${criteria.query}%`;
      const phoneLike = `%${criteria.normalizedPhoneQuery ?? criteria.query}%`;
      base.andWhere((builder) => builder
        .whereILike("patient.full_name", like)
        .orWhereILike("patient.file_number", like)
        .modify((phoneQuery) => {
          if (includePhone) phoneQuery.orWhere("patient.normalized_phone", "like", phoneLike);
        }));
    }

    const countQuery = base.clone().clearSelect().clearOrder().count<{ count: string }[]>({ count: "patient.id" }).first();
    const rowsQuery = base.clone()
      .select("patient.*")
      .orderBy("patient.created_at", "desc")
      .offset((criteria.page - 1) * criteria.limit)
      .limit(criteria.limit);
    const [countRow, rows] = await Promise.all([countQuery, rowsQuery]);
    const total = Number(countRow?.count ?? 0);
    return {
      items: rows.map(toPatient),
      page: criteria.page,
      limit: criteria.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / criteria.limit),
    };
  }

  async findById(clinicId: string, patientId: string): Promise<Patient | null> {
    const row = await this.knex<PatientRow>("patients").where({ clinic_id: clinicId, id: patientId }).first();
    return row ? toPatient(row) : null;
  }

  async findByIdForDoctor(clinicId: string, userId: string, patientId: string, branchIds: string[]): Promise<Patient | null> {
    const query = this.knex<PatientRow>("patients as patient")
      .select("patient.*")
      .where("patient.clinic_id", clinicId)
      .andWhere("patient.id", patientId);
    await scopePatientQueryToCurrentDoctor(this.knex, query, clinicId, userId, branchIds);
    const row = await query.first();
    return row ? toPatient(row) : null;
  }

  async update(
    clinicId: string,
    patientId: string,
    actorUserId: string,
    input: PatientUpdateFields,
  ): Promise<Patient | null> {
    const [row] = await this.knex<PatientRow>("patients")
      .where({ clinic_id: clinicId, id: patientId })
      .update({ ...toColumns(input), updated_by: actorUserId, updated_at: this.knex.fn.now() })
      .returning("*");
    return row ? toPatient(row) : null;
  }

  async setActiveState(
    clinicId: string,
    patientId: string,
    actorUserId: string,
    active: boolean,
  ): Promise<{ patient: Patient; changed: boolean } | null> {
    return this.knex.transaction(async (trx) => {
      const existing = await trx<PatientRow>("patients")
        .where({ clinic_id: clinicId, id: patientId })
        .forUpdate()
        .first();
      if (!existing) return null;
      const status = active ? "ACTIVE" : "INACTIVE";
      if (existing.status === status) return { patient: toPatient(existing), changed: false };
      const [updated] = await trx<PatientRow>("patients")
        .where({ clinic_id: clinicId, id: patientId })
        .update({ status, updated_by: actorUserId, updated_at: trx.fn.now() })
        .returning("*");
      return { patient: toPatient(updated), changed: true };
    });
  }

  async findDuplicateCandidates(clinicId: string, input: PatientWriteFields): Promise<DuplicatePatientCandidate[]> {
    const normalizedName = input.fullName.trim().replace(/\s+/g, " ").toLowerCase();
    const rows = await this.knex<PatientRow>("patients")
      .where("clinic_id", clinicId)
      .andWhere((builder) => {
        builder.where("normalized_phone", input.normalizedPhone)
          .orWhereRaw("lower(regexp_replace(trim(full_name), '\\s+', ' ', 'g')) = ?", [normalizedName]);
        if (input.dateOfBirth) builder.orWhere("date_of_birth", input.dateOfBirth);
      })
      .orderBy("created_at", "desc")
      .limit(5);

    return rows.map((row) => {
      const reasons: DuplicateReason[] = [];
      if (row.normalized_phone === input.normalizedPhone) reasons.push("SAME_PHONE");
      if (row.full_name.trim().replace(/\s+/g, " ").toLowerCase() === normalizedName) reasons.push("SAME_NAME");
      if (input.dateOfBirth && dateOnly(row.date_of_birth) === input.dateOfBirth) reasons.push("SAME_DATE_OF_BIRTH");
      const patient = toPatient(row);
      return {
        patient: {
          id: patient.id,
          fileNumber: patient.fileNumber,
          fullName: patient.fullName,
          phone: patient.phone,
          dateOfBirth: patient.dateOfBirth,
        },
        reasons,
      };
    });
  }
}
