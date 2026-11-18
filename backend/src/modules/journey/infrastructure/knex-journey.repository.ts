import type { Knex } from "knex";
import { patientHasBranchRelationship } from "../../../shared/authorization/patient-branch-access";
import { nextFinanceReference, type FinanceReferenceType } from "../../../shared/finance-reference";
import { db } from "../../../shared/database/knex";
import { centsToMoney, moneyToCents, normalizeMoney } from "../../../shared/money";
import { AppError } from "../../../shared/errors/appError";
import { doctorCanAccessCurrentPatient } from "../../../shared/authorization/doctor-patient-access";
import type { VisitDraftInput } from "../journey.types";
import { calculateExpectedCashCents, lockCashDay, readCashDrawerExpectedCents } from "../../../shared/cash-drawer";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

const dateOnly = (value: string | Date) => value instanceof Date
  ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`
  : String(value).slice(0, 10);
const money = (value: unknown) => normalizeMoney(value ?? 0);
const filePrefix = (code: string) => {
  const parts = code.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  if (parts.length > 1) return parts.map((part) => part[0]).join("").slice(0, 5);
  return (parts[0] ?? "PT").slice(0, 2).padEnd(2, "P");
};

export class KnexJourneyRepository {
  constructor(private readonly connection: Connection = db) {}

  async patientHasBranchRelationship(clinicId: string, patientId: string, branchIds: string[]) {
    return patientHasBranchRelationship(this.connection, clinicId, patientId, branchIds);
  }

  transaction<T>(work: (repository: KnexJourneyRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) return work(this);
    return (this.connection as Knex).transaction((trx) => work(new KnexJourneyRepository(trx)));
  }

  idempotencyCommand(clinicId: string, operationType: string, key: string) {
    return this.connection("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key })
      .first();
  }

  async claimIdempotencyCommand(
    clinicId: string,
    operationType: string,
    key: string,
    requestFingerprint: string,
  ) {
    const inserted = await this.connection("finance_idempotency_commands")
      .insert({
        clinic_id: clinicId,
        operation_type: operationType,
        idempotency_key: key,
        canonical_version: 1,
        request_fingerprint: requestFingerprint,
      })
      .onConflict(["clinic_id", "operation_type", "idempotency_key"])
      .ignore()
      .returning("*");
    const row =
      inserted[0] ??
      (await this.connection("finance_idempotency_commands")
        .where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key })
        .forUpdate()
        .first());
    return { created: inserted.length === 1, row };
  }

  async lockAppointment(clinicId: string, id: string) { return this.connection("appointments").where({ clinic_id: clinicId, id }).forUpdate().first(); }
  async lockAuthorizedDoctorAppointmentMutation(
    clinicId: string,
    appointmentId: string,
    userId: string,
    permissionGroups: string[][],
  ) {
    const query = this.connection("appointments as authorized_target")
      .where({
        "authorized_target.clinic_id": clinicId,
        "authorized_target.id": appointmentId,
      });
    this.applyLiveDoctorMutationAuthorization(
      query,
      "authorized_target",
      userId,
      permissionGroups,
    );
    query.comment("live_doctor_mutation_authorization");
    const target = await query
      .select("authorized_target.*")
      .forUpdate([
        "authorized_target",
        "authorized_doctor",
        "authorized_employee",
        "authorized_user",
        "authorized_user_branch",
        "authorized_employee_branch",
        "authorized_user_role",
      ])
      .first();
    if (!target) return undefined;
    const sharedAuthorization = await this.lockSharedDoctorMutationAuthorization(
      clinicId,
      target.branch_id,
      userId,
      permissionGroups,
    );
    return sharedAuthorization ? target : undefined;
  }
  async issuePatientFileNumber(clinicId: string, patientId: string, actorUserId: string, issuedAt: Date) {
    const patient = await this.connection("patients").where({ clinic_id: clinicId, id: patientId }).forUpdate().first();
    if (!patient || patient.status !== "ACTIVE") return null;
    if (patient.file_number) return { patient, issued: false };

    const clinic = await this.connection("clinics").select("code").where({ id: clinicId }).first();
    if (!clinic) return null;
    const counter = await this.connection.raw(`
      INSERT INTO patient_file_counters (clinic_id, prefix, last_value, updated_at)
      VALUES (?, ?, 1, now())
      ON CONFLICT (clinic_id) DO UPDATE
      SET last_value = patient_file_counters.last_value + 1, updated_at = now()
      RETURNING prefix, last_value
    `, [clinicId, filePrefix(clinic.code)]);
    const fileNumber = `${counter.rows[0].prefix}-${String(counter.rows[0].last_value).padStart(6, "0")}`;
    const [updated] = await this.connection("patients")
      .where({ clinic_id: clinicId, id: patientId })
      .whereNull("file_number")
      .update({ file_number: fileNumber, file_number_issued_at: issuedAt, file_number_issued_by: actorUserId, updated_by: actorUserId })
      .returning("*");
    if (!updated) {
      const current = await this.connection("patients").where({ clinic_id: clinicId, id: patientId }).first();
      return current ? { patient: current, issued: false } : null;
    }
    await this.audit(clinicId, actorUserId, "PATIENT_FILE_ISSUED", "PATIENT", patientId, { fileNumber, issuedAt });
    return { patient: updated, issued: true };
  }
  async initialExaminationForPatient(clinicId: string, patientId: string) {
    return this.connection("patient_initial_examinations")
      .where({ clinic_id: clinicId, patient_id: patientId })
      .whereIn("outcome_status", ["PENDING", "COMPLETED"])
      .orderBy("created_at", "desc").first();
  }
  async prepareInitialExamination(input: { clinicId: string; patientId: string; appointmentId: string; examKind: string; decision: "NO_PRIOR_COMPLETED_EXAM" | "PRIOR_COMPLETED_EXAM"; actor: string; now: Date }) {
    const existing = await this.initialExaminationForPatient(input.clinicId, input.patientId);
    if (existing) return existing;
    if (input.decision === "PRIOR_COMPLETED_EXAM") {
      const [verified] = await this.connection("patient_initial_examinations").insert({ clinic_id: input.clinicId, patient_id: input.patientId, appointment_id: null, exam_kind: input.examKind, source: "HISTORY_VERIFICATION", fee_amount: null, outcome_status: "COMPLETED", verified_by: input.actor, verified_at: input.now, completed_at: input.now }).returning("*");
      await this.audit(input.clinicId, input.actor, "INITIAL_EXAM_HISTORY_VERIFIED", "PATIENT_INITIAL_EXAMINATION", verified.id, { patientId: input.patientId, decision: input.decision });
      return verified;
    }
    const [exam] = await this.connection("patient_initial_examinations").insert({ clinic_id: input.clinicId, patient_id: input.patientId, appointment_id: input.appointmentId, exam_kind: input.examKind, source: "ATTENDANCE", fee_amount: "150.00", outcome_status: "PENDING", verified_by: input.actor, verified_at: input.now }).returning("*");
    await this.connection("charges").insert({ clinic_id: input.clinicId, patient_id: input.patientId, visit_id: null, service_line_id: null, doctor_id: null, service_id: null, service_name_snapshot: "الكشف الأول", tooth_numbers: [], surfaces: [], source: "INITIAL_EXAMINATION", agreement_obligation_id: null, initial_examination_id: exam.id, amount: "150.00", finalized_at: input.now, status: "ACTIVE" });
    await this.audit(input.clinicId, input.actor, "INITIAL_EXAM_OBLIGATION_CREATED", "PATIENT_INITIAL_EXAMINATION", exam.id, { patientId: input.patientId, appointmentId: input.appointmentId, amount: "150.00", examKind: input.examKind });
    return exam;
  }
  async initialExaminationState(clinicId: string, appointmentId: string) {
    const row = await this.connection("patient_initial_examinations as exam")
      .select("exam.id", "exam.source", "exam.outcome_status", "exam.fee_amount", "charge.id as charge_id", "balance.net_paid", "balance.outstanding_amount")
      .leftJoin("charges as charge", function joinCharge(){this.on("charge.initial_examination_id", "=", "exam.id").andOn("charge.clinic_id", "=", "exam.clinic_id")})
      .leftJoin("charge_financial_balances as balance", function joinBalance(){this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id")})
      .where({ "exam.clinic_id": clinicId, "exam.appointment_id": appointmentId }).first();
    return row ? { id: row.id, source: row.source, outcomeStatus: row.outcome_status, feeAmount: row.fee_amount == null ? null : money(row.fee_amount), chargeId: row.charge_id ?? null, paid: money(row.net_paid), remaining: money(row.outstanding_amount) } : null;
  }
  async completeInitialExamination(clinicId: string, appointmentId: string, visitId: string, actor: string, now: Date) {
    const [row] = await this.connection("patient_initial_examinations").where({ clinic_id: clinicId, appointment_id: appointmentId, outcome_status: "PENDING" }).update({ outcome_status: "COMPLETED", completed_visit_id: visitId, completed_at: now }).returning("*");
    if (row) await this.audit(clinicId, actor, "INITIAL_EXAM_COMPLETED", "PATIENT_INITIAL_EXAMINATION", row.id, { appointmentId, visitId });
    return row ?? null;
  }
  async triggerAttendanceInstallment(input: { clinicId: string; patientId: string; appointmentId: string; actor: string; dueDate: string; now: Date }) {
    const existing = await this.connection("orthodontic_obligation_due_events").where({ clinic_id: input.clinicId, appointment_id: input.appointmentId }).first();
    if (existing) return existing;
    const appointment = await this.connection("appointments")
      .select("id", "patient_id", "doctor_id", "branch_id", "purpose")
      .where({ clinic_id: input.clinicId, id: input.appointmentId, patient_id: input.patientId, purpose: "ORTHODONTIC_FOLLOW_UP" })
      .forUpdate()
      .first();
    if (!appointment) return null;
    const agreements = await this.connection("orthodontic_financial_agreements as agreement")
      .select("agreement.id", "agreement.orthodontic_case_id", "agreement.branch_id", "agreement.responsible_doctor_id", "version.id as version_id", "ortho_case.origin_branch_id", "ortho_case.responsible_doctor_id as case_doctor_id")
      .join("orthodontic_agreement_versions as version", function joinVersion(){this.on("version.agreement_id", "=", "agreement.id").andOn("version.version", "=", "agreement.current_version")})
      .join("orthodontic_cases as ortho_case", function joinCase(){this.on("ortho_case.id", "=", "agreement.orthodontic_case_id").andOn("ortho_case.clinic_id", "=", "agreement.clinic_id")})
      .where({ "agreement.clinic_id": input.clinicId, "agreement.patient_id": input.patientId, "agreement.status": "ACTIVE", "version.status": "ACTIVE", "version.due_basis": "QUALIFYING_ATTENDANCE", "ortho_case.status": "ACTIVE" })
      .orderBy("agreement.id")
      .forUpdate(["agreement", "ortho_case"]);
    if (agreements.length !== 1) return null;
    const agreement = agreements[0];
    if (appointment.doctor_id !== agreement.case_doctor_id || appointment.doctor_id !== agreement.responsible_doctor_id || appointment.branch_id !== agreement.origin_branch_id || appointment.branch_id !== agreement.branch_id) return null;
    const linkedContinuation = await this.connection("follow_up_tasks")
      .select("id")
      .where({
        clinic_id: input.clinicId,
        patient_id: input.patientId,
        linked_appointment_id: input.appointmentId,
        orthodontic_case_id: agreement.orthodontic_case_id,
        branch_id: appointment.branch_id,
        preferred_doctor_id: appointment.doctor_id,
        booking_purpose: "ORTHODONTIC_FOLLOW_UP",
        status: "COMPLETED",
      })
      .first();
    if (!linkedContinuation) return null;
    const priorFinalizedFollowUp = await this.connection("orthodontic_follow_up_notes")
      .where({ clinic_id: input.clinicId, case_id: agreement.orthodontic_case_id, status: "FINALIZED" })
      .first("id");
    const priorClinicalExecution = priorFinalizedFollowUp ? null : await this.connection("clinical_executions as execution")
      .select("execution.id")
      .join("treatment_plan_items as item", function joinItem() { this.on("item.id", "=", "execution.treatment_plan_item_id").andOn("item.clinic_id", "=", "execution.clinic_id"); })
      .join("orthodontic_cases as ortho_case", function joinCase() { this.on("ortho_case.treatment_plan_id", "=", "item.treatment_plan_id").andOn("ortho_case.clinic_id", "=", "item.clinic_id"); })
      .where({ "execution.clinic_id": input.clinicId, "execution.patient_id": input.patientId, "ortho_case.id": agreement.orthodontic_case_id })
      .first();
    if (!priorFinalizedFollowUp && !priorClinicalExecution) return null;
    const down = await this.connection("orthodontic_agreement_obligations as obligation").select("balance.outstanding_amount")
      .join("charges as charge", "charge.agreement_obligation_id", "obligation.id")
      .join("charge_financial_balances as balance", "balance.id", "charge.id")
      .where({ "obligation.clinic_id": input.clinicId, "obligation.agreement_id": agreement.id, "obligation.obligation_type": "DOWN_PAYMENT" }).first();
    if (down && moneyToCents(money(down.outstanding_amount)) > 0n) return null;
    const next = await this.connection("orthodontic_agreement_obligations as obligation").select("obligation.id", "obligation.clinic_id", "obligation.patient_id", "obligation.label", "obligation.amount")
      .leftJoin("orthodontic_obligation_due_events as event", "event.obligation_id", "obligation.id")
      .where({ "obligation.clinic_id": input.clinicId, "obligation.agreement_id": agreement.id, "obligation.obligation_type": "MONTHLY_INSTALLMENT", "obligation.due_type": "ATTENDANCE" })
      .whereNull("event.id").orderBy("obligation.sequence").forUpdate("obligation").first();
    if (!next) return null;
    const [event] = await this.connection("orthodontic_obligation_due_events").insert({ clinic_id: input.clinicId, obligation_id: next.id, appointment_id: input.appointmentId, due_date: input.dueDate, triggered_by: input.actor, triggered_at: input.now }).onConflict(["clinic_id", "appointment_id"]).ignore().returning("*");
    if (event) {
      const [createdCharge] = await this.connection("charges").insert({ clinic_id: next.clinic_id, patient_id: next.patient_id, visit_id: null, service_line_id: null, doctor_id: null, service_id: null, service_name_snapshot: next.label, tooth_numbers: [], surfaces: [], source: "AGREEMENT_OBLIGATION", agreement_obligation_id: next.id, amount: next.amount, finalized_at: input.now, status: "ACTIVE" }).onConflict("agreement_obligation_id").ignore().returning("id");
      const charge = createdCharge ?? await this.connection("charges as charge")
        .select("charge.id", "charge.amount", "charge.status", "charge.source", "balance.effective_amount", "balance.net_paid", "balance.outstanding_amount")
        .join("charge_financial_balances as balance", function joinBalance() { this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id"); })
        .where({ "charge.clinic_id": input.clinicId, "charge.patient_id": input.patientId, "charge.agreement_obligation_id": next.id })
        .first();
      const pristineLegacyCharge = charge
        && charge.source === "AGREEMENT_OBLIGATION"
        && charge.status === "ACTIVE"
        && moneyToCents(money(charge.amount)) === moneyToCents(money(next.amount))
        && moneyToCents(money(charge.effective_amount)) === moneyToCents(money(next.amount))
        && moneyToCents(money(charge.net_paid)) === 0n
        && moneyToCents(money(charge.outstanding_amount)) === moneyToCents(money(next.amount));
      if (!createdCharge && !pristineLegacyCharge) {
        throw new AppError("Existing attendance charge requires financial review", 409, "ORTHODONTIC_LEGACY_CHARGE_REQUIRES_REVIEW");
      }
      await this.audit(input.clinicId, input.actor, "ORTHODONTIC_INSTALLMENT_MADE_PAYABLE", "ORTHODONTIC_AGREEMENT_OBLIGATION", next.id, { appointmentId: input.appointmentId, dueDate: input.dueDate, chargeId: charge.id, reusedExistingCharge: !createdCharge });
    }
    return event ?? this.connection("orthodontic_obligation_due_events").where({ clinic_id: input.clinicId, appointment_id: input.appointmentId }).first();
  }
  async cashierPayableAmount(clinicId: string, patientId: string, appointmentId: string) {
    const orthodontic = await this.connection("charges as charge")
      .join("charge_financial_balances as balance", function joinBalance() { this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id"); })
      .join("orthodontic_agreement_obligations as obligation", function joinObligation() { this.on("obligation.id", "=", "charge.agreement_obligation_id").andOn("obligation.clinic_id", "=", "charge.clinic_id"); })
      .join("orthodontic_financial_agreements as agreement", function joinAgreement() { this.on("agreement.id", "=", "obligation.agreement_id").andOn("agreement.clinic_id", "=", "obligation.clinic_id"); })
      .leftJoin("orthodontic_obligation_due_events as due_event", function joinEvent() { this.on("due_event.obligation_id", "=", "obligation.id").andOn("due_event.clinic_id", "=", "obligation.clinic_id"); })
      .where({ "charge.clinic_id": clinicId, "charge.patient_id": patientId, "charge.status": "ACTIVE", "agreement.status": "ACTIVE" })
      .andWhere("balance.outstanding_amount", ">", 0)
      .andWhere(function currentCarePayment() { this.where("due_event.appointment_id", appointmentId).orWhere("obligation.obligation_type", "DOWN_PAYMENT"); })
      .sum({ total: "balance.outstanding_amount" }).first();
    const ordinaryTreatment = await this.connection("charges as charge")
      .join("charge_financial_balances as balance", function joinBalance() { this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id"); })
      .join("treatment_payment_terms as term", function joinTerm() { this.on("term.id", "=", "charge.treatment_payment_term_id").andOn("term.clinic_id", "=", "charge.clinic_id"); })
      .join("treatment_billing_units as unit", function joinUnit() { this.on("unit.id", "=", "term.billing_unit_id").andOn("unit.clinic_id", "=", "term.clinic_id"); })
      .join("treatment_plan_items as item", function joinItem() { this.on("item.id", "=", "unit.treatment_plan_item_id").andOn("item.clinic_id", "=", "unit.clinic_id"); })
      .join("treatment_plans as plan", function joinPlan() { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id"); })
      .join("visits as visit", function joinVisit() {
        this.on("visit.clinic_id", "=", "plan.clinic_id").andOn(function currentVisitPlan() {
          this.on("visit.reviewed_plan_id", "=", "plan.id").orOn("visit.id", "=", "plan.source_visit_id");
        });
      })
      .where({ "charge.clinic_id": clinicId, "charge.patient_id": patientId, "charge.status": "ACTIVE", "charge.source": "TREATMENT_PAYMENT_TERM", "term.status": "DUE", "unit.status": "ACTIVE", "visit.appointment_id": appointmentId, "visit.patient_id": patientId })
      .andWhere("balance.outstanding_amount", ">", 0)
      .sum({ total: "balance.outstanding_amount" }).first();
    return centsToMoney(moneyToCents(money(orthodontic?.total)) + moneyToCents(money(ordinaryTreatment?.total)));
  }
  async lockVisit(clinicId: string, id: string) { return this.connection("visits").where({ clinic_id: clinicId, id }).forUpdate().first(); }
  async lockAuthorizedDoctorVisitMutation(
    clinicId: string,
    visitId: string,
    userId: string,
    permissionGroups: string[][],
  ) {
    const query = this.authorizedDoctorVisitTarget(clinicId, visitId, userId, permissionGroups);
    query.comment("live_doctor_mutation_authorization");
    const target = await query
      .select("authorized_target.*")
      .forUpdate([
        "authorized_target",
        "authorized_appointment",
        "authorized_doctor",
        "authorized_employee",
        "authorized_user",
        "authorized_user_branch",
        "authorized_employee_branch",
        "authorized_user_role",
      ])
      .first();
    if (!target) return undefined;
    const sharedAuthorization = await this.lockSharedDoctorMutationAuthorization(
      clinicId,
      target.branch_id,
      userId,
      permissionGroups,
    );
    return sharedAuthorization ? target : undefined;
  }

  async lockAuthorizedDoctorOrthodonticNoteMutation(
    clinicId: string,
    noteId: string,
    userId: string,
    permissionGroups: string[][],
  ) {
    const query = this.connection("orthodontic_follow_up_notes as authorized_note")
      .join("visits as authorized_target", function joinVisit() {
        this.on("authorized_target.id", "=", "authorized_note.visit_id")
          .andOn("authorized_target.clinic_id", "=", "authorized_note.clinic_id");
      })
      .join("appointments as authorized_appointment", function joinAppointment() {
        this.on("authorized_appointment.id", "=", "authorized_target.appointment_id")
          .andOn("authorized_appointment.clinic_id", "=", "authorized_target.clinic_id")
          .andOn("authorized_appointment.branch_id", "=", "authorized_target.branch_id")
          .andOn("authorized_appointment.doctor_id", "=", "authorized_target.doctor_id");
      })
      .where({
        "authorized_note.clinic_id": clinicId,
        "authorized_note.id": noteId,
      });
    this.applyLiveDoctorMutationAuthorization(
      query,
      "authorized_target",
      userId,
      permissionGroups,
    );
    query.comment("live_doctor_mutation_authorization");
    const target = await query
      .select(
        "authorized_note.*",
        "authorized_target.doctor_id as authorized_doctor_id",
        "authorized_target.branch_id as authorized_branch_id",
      )
      .forUpdate([
        "authorized_note",
        "authorized_target",
        "authorized_appointment",
        "authorized_doctor",
        "authorized_employee",
        "authorized_user",
        "authorized_user_branch",
        "authorized_employee_branch",
        "authorized_user_role",
      ])
      .first();
    if (!target) return undefined;
    const sharedAuthorization = await this.lockSharedDoctorMutationAuthorization(
      clinicId,
      target.authorized_branch_id,
      userId,
      permissionGroups,
    );
    return sharedAuthorization ? target : undefined;
  }
  async lockPatientAccount(clinicId: string, patientId: string) { return this.connection("patients").select("id").where({ clinic_id: clinicId, id: patientId }).forUpdate().first(); }
  async lockCashDay(clinicId: string, branchId: string, businessDate: string) {
    return lockCashDay(this.connection, clinicId, branchId, businessDate);
  }
  cashDrawerExpectedCents(input: { clinicId: string; branchId: string; businessDate: string; start: Date; end: Date }) {
    return readCashDrawerExpectedCents(this.connection, input);
  }
  async openCashDay(input: Row) { const [row] = await this.connection("cash_days").insert(input).returning("*"); await this.connection("cash_day_events").insert({ clinic_id: input.clinic_id, branch_id: input.branch_id, cash_day_id: row.id, event_type: "OPENED", opening_cash: input.opening_cash, actor_id: input.opened_by, occurred_at: input.opened_at }); await this.audit(input.clinic_id, input.opened_by, "CASH_DAY_OPENED", "CASH_DAY", row.id, { branchId: input.branch_id, businessDate: input.business_date, openingCash: money(input.opening_cash) }); return row; }
  async updateCashDay(clinicId: string, id: string, fields: Row, actor: string, action: string, metadata: Row) { const [row] = await this.connection("cash_days").where({ clinic_id: clinicId, id }).update(fields).returning("*"); if (row) { const eventType = action === "CASH_DAY_CLOSED" ? "CLOSED" : action === "CASH_DAY_REOPENED" ? "REOPENED" : null; if (eventType) await this.connection("cash_day_events").insert({ clinic_id: clinicId, branch_id: row.branch_id, cash_day_id: id, event_type: eventType, opening_cash: eventType === "REOPENED" ? row.opening_cash : null, expected_cash: eventType === "CLOSED" ? fields.expected_closing_cash : null, actual_cash: eventType === "CLOSED" ? fields.actual_counted_cash : null, variance: eventType === "CLOSED" ? fields.variance : null, reason: eventType === "CLOSED" ? fields.note : fields.reopen_reason, actor_id: actor, occurred_at: eventType === "CLOSED" ? fields.closed_at : fields.reopened_at }); await this.audit(clinicId, actor, action, "CASH_DAY", id, metadata); } return row ?? null; }

  async clinicTimezone(clinicId: string) { return (await this.connection("clinics").select("timezone").where({ id: clinicId }).first())?.timezone as string | undefined; }
  async branchExists(clinicId: string, id: string) { return Boolean(await this.connection("branches").select("id").where({ clinic_id: clinicId, id, is_active: true }).first()); }
  async patientExists(clinicId: string, id: string) { return Boolean(await this.connection("patients").select("id").where({ clinic_id: clinicId, id, status: "ACTIVE" }).first()); }
  async doctorContext(clinicId: string, id: string) {
    return this.connection("doctor_profiles").select("doctor_profiles.id", "employees.user_id", "doctor_profiles.status", "employees.employment_status")
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "doctor_profiles.clinic_id"); })
      .where({ "doctor_profiles.clinic_id": clinicId, "doctor_profiles.id": id }).first();
  }
  async doctorIdForUser(clinicId: string, userId: string) {
    return (await this.connection("doctor_profiles").select("doctor_profiles.id")
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "doctor_profiles.clinic_id"); })
      .where({ "doctor_profiles.clinic_id": clinicId, "employees.user_id": userId }).first())?.id as string | undefined;
  }
  async doctorCanAccessPatient(clinicId: string, userId: string, patientId: string, branchIds: string[]) {
    return doctorCanAccessCurrentPatient(this.connection, clinicId, userId, patientId, branchIds);
  }
  async orthodonticAppointment(clinicId: string, appointmentId: string) {
    return this.connection("appointments")
      .select("appointments.*", "patients.full_name as patient_name", "patients.file_number", "employees.full_name as doctor_name")
      .join("patients", function joinPatient() { this.on("patients.id", "=", "appointments.patient_id").andOn("patients.clinic_id", "=", "appointments.clinic_id"); })
      .join("doctor_profiles", function joinDoctor() { this.on("doctor_profiles.id", "=", "appointments.doctor_id").andOn("doctor_profiles.clinic_id", "=", "appointments.clinic_id"); })
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "doctor_profiles.clinic_id"); })
      .where({ "appointments.clinic_id": clinicId, "appointments.id": appointmentId }).first();
  }
  async orthodonticFilesToday(clinicId: string, doctorId: string, branchIds: string[], start: Date, end: Date) {
    return this.connection("appointments")
      .select("appointments.id as appointment_id", "appointments.patient_id", "patients.full_name as patient_name", "patients.file_number", "appointments.planned_start_at", "appointments.purpose", "appointments.journey_state", "appointments.outcome", "appointments.version", "orthodontic_cases.id as case_id", "orthodontic_cases.responsible_doctor_id")
      .select(this.connection.raw("(SELECT finalized_at FROM orthodontic_follow_up_notes notes WHERE notes.clinic_id = appointments.clinic_id AND notes.case_id = orthodontic_cases.id AND notes.status = 'FINALIZED' ORDER BY notes.finalized_at DESC LIMIT 1) AS last_follow_up_at"))
      .join("patients", function joinPatient() { this.on("patients.id", "=", "appointments.patient_id").andOn("patients.clinic_id", "=", "appointments.clinic_id"); })
      .leftJoin("orthodontic_cases", function joinCase() { this.on("orthodontic_cases.patient_id", "=", "appointments.patient_id").andOn("orthodontic_cases.clinic_id", "=", "appointments.clinic_id").andOnVal("orthodontic_cases.status", "=", "ACTIVE"); })
      .where({ "appointments.clinic_id": clinicId, "appointments.doctor_id": doctorId })
      .whereIn("appointments.branch_id", branchIds)
      .whereIn("appointments.purpose", ["DENTAL_EXAM", "ORTHODONTIC_EXAM", "ORTHODONTIC_FOLLOW_UP"])
      .andWhere((query) => query.whereNot("appointments.purpose", "DENTAL_EXAM").orWhereNotNull("orthodontic_cases.id"))
      .andWhere((query) => query.whereNull("orthodontic_cases.id").orWhere("orthodontic_cases.responsible_doctor_id", doctorId))
      .andWhere("appointments.planned_start_at", ">=", start).andWhere("appointments.planned_start_at", "<", end)
      .orderBy("appointments.planned_start_at");
  }
  async orthodonticCasesForDoctor(clinicId: string, doctorId: string, branchIds: string[], filters: { search?: string; status?: string; stage?: string }) {
    const query = this.connection("orthodontic_cases as cases")
      .select("cases.id as case_id", "cases.patient_id", "patients.full_name as patient_name", "patients.file_number", "cases.clinical_stage", "cases.status", "cases.actual_start_date")
      .select(this.connection.raw("(SELECT appointment.id FROM appointments appointment WHERE appointment.clinic_id=cases.clinic_id AND appointment.patient_id=cases.patient_id AND appointment.doctor_id=cases.responsible_doctor_id AND appointment.branch_id = ANY(?::uuid[]) AND appointment.purpose IN ('DENTAL_EXAM','ORTHODONTIC_EXAM','ORTHODONTIC_FOLLOW_UP') ORDER BY CASE WHEN appointment.purpose='ORTHODONTIC_FOLLOW_UP' THEN 0 ELSE 1 END, appointment.planned_start_at DESC, appointment.id DESC LIMIT 1) AS appointment_id", [branchIds]))
      .select(this.connection.raw("(SELECT appointment.planned_start_at FROM appointments appointment WHERE appointment.clinic_id=cases.clinic_id AND appointment.patient_id=cases.patient_id AND appointment.doctor_id=cases.responsible_doctor_id AND appointment.branch_id = ANY(?::uuid[]) AND appointment.purpose='ORTHODONTIC_FOLLOW_UP' AND appointment.outcome IS NULL AND appointment.planned_start_at >= now() ORDER BY appointment.planned_start_at, appointment.id LIMIT 1) AS next_appointment_at", [branchIds]))
      .select(this.connection.raw("(SELECT note.finalized_at FROM orthodontic_follow_up_notes note WHERE note.clinic_id=cases.clinic_id AND note.case_id=cases.id AND note.status='FINALIZED' ORDER BY note.finalized_at DESC, note.id DESC LIMIT 1) AS last_follow_up_at"))
      .select(this.connection.raw("(SELECT count(*)::integer FROM orthodontic_diagnostic_requests request WHERE request.clinic_id=cases.clinic_id AND request.case_id=cases.id AND request.status='REQUESTED') AS pending_diagnostic_count"))
      .select(this.connection.raw("(SELECT count(*)::integer FROM orthodontic_diagnostic_requests request WHERE request.clinic_id=cases.clinic_id AND request.case_id=cases.id AND request.status='RESULT_ATTACHED') AS waiting_review_count"))
      .select(this.connection.raw("exists (SELECT 1 FROM orthodontic_case_proposals proposal WHERE proposal.clinic_id=cases.clinic_id AND proposal.case_id=cases.id AND proposal.status='CURRENT') AS has_current_proposal"))
      .join("patients", function joinPatient(){this.on("patients.id","=","cases.patient_id").andOn("patients.clinic_id","=","cases.clinic_id")})
      .where({ "cases.clinic_id": clinicId, "cases.responsible_doctor_id": doctorId })
      .whereIn("cases.origin_branch_id", branchIds)
      .modify((builder)=>{if(filters.status)builder.where("cases.status",filters.status);if(filters.stage)builder.whereILike("cases.clinical_stage",`%${filters.stage}%`);if(filters.search)builder.where((nested)=>nested.whereILike("patients.full_name",`%${filters.search}%`).orWhereILike("patients.file_number",`%${filters.search}%`))})
      .orderByRaw("CASE WHEN cases.status='ACTIVE' THEN 0 ELSE 1 END")
      .orderBy("patients.full_name").orderBy("cases.id").limit(100);
    return query;
  }
  async createOrthodonticCase({ sourceAppointmentId, ...input }: Row & { sourceAppointmentId: string }) {
    await this.connection("patients").where({ clinic_id: input.clinic_id, id: input.patient_id }).forUpdate().first();
    const existing = await this.connection("orthodontic_cases").where({ clinic_id: input.clinic_id, patient_id: input.patient_id, status: "ACTIVE" }).first();
    if (existing) return existing;
    const sourceVisit = await this.connection("visits")
      .where({
        clinic_id: input.clinic_id, patient_id: input.patient_id, appointment_id: sourceAppointmentId,
        branch_id: input.origin_branch_id, doctor_id: input.responsible_doctor_id, status: "DRAFT",
      })
      .first("id");
    const plan = await this.connection("treatment_plans").where({ clinic_id: input.clinic_id, patient_id: input.patient_id }).whereIn("status", ["PROPOSED", "IN_PROGRESS"]).forUpdate().first();
    const [row] = await this.connection("orthodontic_cases").insert({ ...input, source_visit_id: sourceVisit?.id ?? null, treatment_plan_id: plan?.id ?? null }).returning("*");
    await this.audit(input.clinic_id, input.created_by, "ORTHODONTIC_CASE_CREATED", "ORTHODONTIC_CASE", row.id, { patientId: input.patient_id, responsibleDoctorId: input.responsible_doctor_id, treatmentPlanId: plan?.id ?? null });
    return row;
  }
  async createOrthodonticDiagnosticRequest(input: { clinicId:string;caseId:string;expectedCaseVersion:number;doctorId:string;actorUserId:string;requestedStudy:string;clinicalReason:string;now:Date }) {
    const [updatedCase] = await this.connection("orthodontic_cases").where({ clinic_id: input.clinicId, id: input.caseId, status: "ACTIVE", version: input.expectedCaseVersion }).update({ version: input.expectedCaseVersion + 1 }).returning("version");
    if (!updatedCase) return null;
    const [request] = await this.connection("orthodontic_diagnostic_requests").insert({ clinic_id:input.clinicId,case_id:input.caseId,requested_by_doctor_id:input.doctorId,requested_study:input.requestedStudy,clinical_reason:input.clinicalReason,status:"REQUESTED",created_at:input.now,updated_at:input.now }).returning("*");
    await this.audit(input.clinicId,input.actorUserId,"ORTHODONTIC_DIAGNOSTIC_REQUESTED","ORTHODONTIC_DIAGNOSTIC_REQUEST",request.id,{caseId:input.caseId,caseVersion:updatedCase.version});
    return { request, caseVersion:Number(updatedCase.version) };
  }
  async diagnosticRequestForCase(clinicId:string,caseId:string,requestId:string,lock=false) {
    const query=this.connection("orthodontic_diagnostic_requests").where({clinic_id:clinicId,case_id:caseId,id:requestId});
    if(lock)query.forUpdate();
    return query.first();
  }
  diagnosticAttachmentForCase(clinicId:string,patientId:string,caseId:string,branchId:string,attachmentId:string,lock=false){
    const query=this.connection("patient_attachments").where({clinic_id:clinicId,patient_id:patientId,orthodontic_case_id:caseId,branch_id:branchId,id:attachmentId,availability_status:"AVAILABLE"}).whereIn("category",["RADIOGRAPH","DIAGNOSTIC_IMAGE"]);
    if(lock)query.forUpdate();
    return query.first();
  }
  async availableDiagnosticResultForRequest(clinicId:string,caseId:string,requestId:string,patientId:string,branchId:string,lock=false){
    const digital=this.connection("orthodontic_diagnostic_results as result").select("result.id").join("orthodontic_diagnostic_requests as request",function(){this.on("request.id","=","result.request_id").andOn("request.clinic_id","=","result.clinic_id")}).join("patient_attachments as attachment",function(){this.on("attachment.id","=","result.attachment_id").andOn("attachment.clinic_id","=","result.clinic_id")}).where({"result.clinic_id":clinicId,"result.request_id":requestId,"request.case_id":caseId,"attachment.patient_id":patientId,"attachment.orthodontic_case_id":caseId,"attachment.branch_id":branchId,"attachment.availability_status":"AVAILABLE"}).whereIn("attachment.category",["RADIOGRAPH","DIAGNOSTIC_IMAGE"]);
    if(lock)digital.forUpdate("attachment");
    const availableDigital=await digital.first();
    if(availableDigital)return availableDigital;
    const paper=this.connection("orthodontic_diagnostic_paper_results as result").select("result.id").join("orthodontic_diagnostic_requests as request",function(){this.on("request.id","=","result.request_id").andOn("request.clinic_id","=","result.clinic_id")}).where({"result.clinic_id":clinicId,"result.request_id":requestId,"request.case_id":caseId});
    if(lock)paper.forUpdate("result");
    return paper.first();
  }
  lockDiagnosticEvidenceForCase(clinicId:string,caseId:string,patientId:string,branchId:string){
    return this.connection("patient_attachments as attachment")
      .select("attachment.id")
      .join("orthodontic_diagnostic_results as result",function(){this.on("result.attachment_id","=","attachment.id").andOn("result.clinic_id","=","attachment.clinic_id")})
      .join("orthodontic_diagnostic_requests as request",function(){this.on("request.id","=","result.request_id").andOn("request.clinic_id","=","result.clinic_id")})
      .where({"attachment.clinic_id":clinicId,"attachment.patient_id":patientId,"attachment.orthodontic_case_id":caseId,"attachment.branch_id":branchId,"request.case_id":caseId})
      .whereIn("attachment.category",["RADIOGRAPH","DIAGNOSTIC_IMAGE"])
      .forUpdate("attachment");
  }
  async linkOrthodonticDiagnosticResult(input:{clinicId:string;caseId:string;requestId:string;attachmentId:string;expectedCaseVersion:number;actorUserId:string;now:Date}){
    const [updatedCase]=await this.connection("orthodontic_cases").where({clinic_id:input.clinicId,id:input.caseId,status:"ACTIVE",version:input.expectedCaseVersion}).update({version:input.expectedCaseVersion+1}).returning("version");
    if(!updatedCase)return null;
    const [result]=await this.connection("orthodontic_diagnostic_results").insert({clinic_id:input.clinicId,request_id:input.requestId,attachment_id:input.attachmentId,linked_by:input.actorUserId,linked_at:input.now}).returning("*");
    await this.connection("orthodontic_diagnostic_requests").where({clinic_id:input.clinicId,id:input.requestId}).whereIn("status",["REQUESTED","RESULT_ATTACHED","REVIEWED"]).update({status:"RESULT_ATTACHED",reviewed_findings:null,reviewed_by_doctor_id:null,reviewed_at:null,updated_at:input.now});
    await this.audit(input.clinicId,input.actorUserId,"ORTHODONTIC_DIAGNOSTIC_RESULT_LINKED","ORTHODONTIC_DIAGNOSTIC_REQUEST",input.requestId,{caseId:input.caseId,attachmentId:input.attachmentId,caseVersion:updatedCase.version});
    return {result,caseVersion:Number(updatedCase.version)};
  }
  async createOrthodonticPaperDiagnosticResult(input:{clinicId:string;caseId:string;requestId:string;expectedCaseVersion:number;title:string;documentDate:string|null;note:string|null;actorUserId:string;now:Date}){
    const [updatedCase]=await this.connection("orthodontic_cases").where({clinic_id:input.clinicId,id:input.caseId,status:"ACTIVE",version:input.expectedCaseVersion}).update({version:input.expectedCaseVersion+1}).returning("version");
    if(!updatedCase)return null;
    const [result]=await this.connection("orthodontic_diagnostic_paper_results").insert({clinic_id:input.clinicId,request_id:input.requestId,title:input.title,document_date:input.documentDate,note:input.note,recorded_by:input.actorUserId,received_at:input.now}).returning("*");
    await this.connection("orthodontic_diagnostic_requests").where({clinic_id:input.clinicId,id:input.requestId}).whereIn("status",["REQUESTED","RESULT_ATTACHED"]).update({status:"RESULT_ATTACHED",reviewed_findings:null,reviewed_by_doctor_id:null,reviewed_at:null,updated_at:input.now});
    await this.audit(input.clinicId,input.actorUserId,"ORTHODONTIC_PAPER_DIAGNOSTIC_RECEIVED","ORTHODONTIC_DIAGNOSTIC_REQUEST",input.requestId,{caseId:input.caseId,paperResultId:result.id,caseVersion:updatedCase.version});
    return {result,caseVersion:Number(updatedCase.version)};
  }
  async reviewOrthodonticDiagnostic(input:{clinicId:string;caseId:string;requestId:string;expectedCaseVersion:number;doctorId:string;actorUserId:string;findings:string;now:Date}){
    const [updatedCase]=await this.connection("orthodontic_cases").where({clinic_id:input.clinicId,id:input.caseId,status:"ACTIVE",version:input.expectedCaseVersion}).update({version:input.expectedCaseVersion+1}).returning("version");
    if(!updatedCase)return null;
    const [request]=await this.connection("orthodontic_diagnostic_requests").where({clinic_id:input.clinicId,case_id:input.caseId,id:input.requestId,status:"RESULT_ATTACHED"}).update({status:"REVIEWED",reviewed_findings:input.findings,reviewed_by_doctor_id:input.doctorId,reviewed_at:input.now,updated_at:input.now}).returning("*");
    if(!request)throw Object.assign(new Error("ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED"),{code:"ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED"});
    await this.connection("orthodontic_diagnostic_reviews").insert({clinic_id:input.clinicId,request_id:input.requestId,reviewed_by_doctor_id:input.doctorId,findings:input.findings,reviewed_at:input.now});
    await this.audit(input.clinicId,input.actorUserId,"ORTHODONTIC_DIAGNOSTIC_REVIEWED","ORTHODONTIC_DIAGNOSTIC_REQUEST",input.requestId,{caseId:input.caseId,caseVersion:updatedCase.version});
    return {request,caseVersion:Number(updatedCase.version)};
  }
  async orthodonticDiagnosticSummary(clinicId:string,caseId:string,patientId:string,branchId:string){
    const row=await this.connection("orthodontic_diagnostic_requests as request")
      .where({"request.clinic_id":clinicId,"request.case_id":caseId})
      .whereNot({"request.status":"CANCELLED"})
      .select(
        this.connection.raw("count(*)::integer as total"),
        this.connection.raw(`count(*) filter (where request.status='REVIEWED' and (exists (
          select 1 from orthodontic_diagnostic_results result
          join patient_attachments attachment on attachment.id=result.attachment_id and attachment.clinic_id=result.clinic_id
          where result.clinic_id=request.clinic_id and result.request_id=request.id
            and attachment.patient_id=? and attachment.orthodontic_case_id=? and attachment.branch_id=?
            and attachment.availability_status='AVAILABLE' and attachment.category in ('RADIOGRAPH','DIAGNOSTIC_IMAGE')
        ) or exists (
          select 1 from orthodontic_diagnostic_paper_results paper_result
          where paper_result.clinic_id=request.clinic_id and paper_result.request_id=request.id
        )))::integer as reviewed`,[patientId,caseId,branchId]),
      ).first();
    return {total:Number(row?.total??0),reviewed:Number(row?.reviewed??0)};
  }
  async createOrthodonticProposal(input:{clinicId:string;caseId:string;expectedCaseVersion:number;doctorId:string;actorUserId:string;proposedTreatment:string;expectedDurationMonths:number;followUpIntervalDays:number;followUpDurationMinutes:number;now:Date}){
    const [updatedCase]=await this.connection("orthodontic_cases").where({clinic_id:input.clinicId,id:input.caseId,status:"ACTIVE",version:input.expectedCaseVersion}).update({version:input.expectedCaseVersion+1,estimated_duration_months:input.expectedDurationMonths}).returning("version");
    if(!updatedCase)return null;
    const current=await this.connection("orthodontic_case_proposals").where({clinic_id:input.clinicId,case_id:input.caseId,status:"CURRENT"}).forUpdate().first();
    if(current)await this.connection("orthodontic_case_proposals").where({clinic_id:input.clinicId,id:current.id}).update({status:"SUPERSEDED",superseded_at:input.now});
    const version=current?Number(current.version)+1:1;
    const [proposal]=await this.connection("orthodontic_case_proposals").insert({clinic_id:input.clinicId,case_id:input.caseId,version,status:"CURRENT",proposed_treatment:input.proposedTreatment,expected_duration_months:input.expectedDurationMonths,follow_up_interval_days:input.followUpIntervalDays,follow_up_duration_minutes:input.followUpDurationMinutes,created_by_doctor_id:input.doctorId,created_at:input.now}).returning("*");
    await this.audit(input.clinicId,input.actorUserId,"ORTHODONTIC_TREATMENT_PROPOSED","ORTHODONTIC_CASE_PROPOSAL",proposal.id,{caseId:input.caseId,proposalVersion:version,caseVersion:updatedCase.version});
    return {proposal,caseVersion:Number(updatedCase.version)};
  }
  async transitionOrthodonticCase(input:{clinicId:string;caseId:string;expectedCaseVersion:number;clinicalProgressStatus:string;lifecycleStatus:string;actorUserId:string;reason:string;now:Date}){
    const [row]=await this.connection("orthodontic_cases")
      .where({clinic_id:input.clinicId,id:input.caseId,status:"ACTIVE",version:input.expectedCaseVersion})
      .update({clinical_progress_status:input.clinicalProgressStatus,status:input.lifecycleStatus,version:input.expectedCaseVersion+1,updated_at:input.now})
      .returning("*");
    if(!row)return null;
    await this.audit(input.clinicId,input.actorUserId,"ORTHODONTIC_CASE_PROGRESS_CHANGED","ORTHODONTIC_CASE",input.caseId,{fromVersion:input.expectedCaseVersion,toVersion:Number(row.version),clinicalProgressStatus:input.clinicalProgressStatus,lifecycleStatus:input.lifecycleStatus,reason:input.reason});
    return row;
  }
  currentOrthodonticProposal(clinicId:string,caseId:string,lock=false){const query=this.connection("orthodontic_case_proposals").where({clinic_id:clinicId,case_id:caseId,status:"CURRENT"});if(lock)query.forUpdate();return query.first();}
  async orthodonticWorkspace(clinicId: string, appointmentId: string, limit: number, offset: number, includeDiagnosticDocuments = false) {
    const appointment = await this.orthodonticAppointment(clinicId, appointmentId);
    if (!appointment) return null;
    const orthodonticCase = await this.connection("orthodontic_cases as cases")
      .select("cases.*", "employees.full_name as responsible_doctor_name")
      .join("doctor_profiles", function joinDoctor() { this.on("doctor_profiles.id", "=", "cases.responsible_doctor_id").andOn("doctor_profiles.clinic_id", "=", "cases.clinic_id"); })
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "cases.clinic_id"); })
      .where({ "cases.clinic_id": clinicId, "cases.patient_id": appointment.patient_id })
      .orderByRaw("CASE WHEN cases.status = 'ACTIVE' THEN 0 ELSE 1 END")
      .orderBy("cases.created_at", "desc").first();
    if (!orthodonticCase) return { appointment, orthodonticCase: null, notes: [], diagnostics: [], diagnosticAttachments: [], currentProposal: null, total: 0 };
    const notes = await this.connection("orthodontic_follow_up_notes as notes")
      .select("notes.*", "employees.full_name as author_doctor_name", "visits.outcome", "visits.ended_at")
      .join("doctor_profiles", function joinDoctor() { this.on("doctor_profiles.id", "=", "notes.author_doctor_id").andOn("doctor_profiles.clinic_id", "=", "notes.clinic_id"); })
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "notes.clinic_id"); })
      .join("visits", function joinVisit() { this.on("visits.id", "=", "notes.visit_id").andOn("visits.clinic_id", "=", "notes.clinic_id"); })
      .where({ "notes.clinic_id": clinicId, "notes.case_id": orthodonticCase.id, "notes.status": "FINALIZED" })
      .orderBy("notes.finalized_at", "desc").limit(limit).offset(offset);
    const totalRow = await this.connection("orthodontic_follow_up_notes").where({ clinic_id: clinicId, case_id: orthodonticCase.id, status: "FINALIZED" }).count<{ count: string }>("id as count").first();
    const hydrated = await Promise.all(notes.map(async (note) => ({ ...note, addenda: await this.connection("orthodontic_note_addenda as addenda").select("addenda.*", "employees.full_name as author_doctor_name").join("doctor_profiles", function joinDoctor() { this.on("doctor_profiles.id", "=", "addenda.author_doctor_id").andOn("doctor_profiles.clinic_id", "=", "addenda.clinic_id"); }).join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "addenda.clinic_id"); }).where({ "addenda.clinic_id": clinicId, "addenda.note_id": note.id }).orderBy("addenda.created_at") })));
    const diagnostics=await this.connection("orthodontic_diagnostic_requests").where({clinic_id:clinicId,case_id:orthodonticCase.id}).orderBy(["created_at","id"]);
    const diagnosticsWithResults=await Promise.all(diagnostics.map(async(request)=>{
      const availableResult=await this.availableDiagnosticResultForRequest(clinicId,orthodonticCase.id,request.id,appointment.patient_id,appointment.branch_id);
      const results=includeDiagnosticDocuments?await this.connection("orthodontic_diagnostic_results as result").select("result.*","attachment.title","attachment.category","attachment.document_date","attachment.available_at").join("patient_attachments as attachment",function(){this.on("attachment.id","=","result.attachment_id").andOn("attachment.clinic_id","=","result.clinic_id")}).where({"result.clinic_id":clinicId,"result.request_id":request.id,"attachment.patient_id":appointment.patient_id,"attachment.orthodontic_case_id":orthodonticCase.id,"attachment.branch_id":appointment.branch_id,"attachment.availability_status":"AVAILABLE"}).whereIn("attachment.category",["RADIOGRAPH","DIAGNOSTIC_IMAGE"]).orderBy(["result.linked_at","result.id"]):[];
      const paperResults=await this.connection("orthodontic_diagnostic_paper_results").where({clinic_id:clinicId,request_id:request.id}).orderBy(["received_at","id"]);
      return {...request,has_available_result:Boolean(availableResult),results,paperResults};
    }));
    const diagnosticAttachments=includeDiagnosticDocuments?await this.connection("patient_attachments").select("id","title","category","document_date","available_at").where({clinic_id:clinicId,patient_id:appointment.patient_id,orthodontic_case_id:orthodonticCase.id,branch_id:appointment.branch_id,availability_status:"AVAILABLE"}).whereIn("category",["RADIOGRAPH","DIAGNOSTIC_IMAGE"]).orderBy("available_at","desc"):[];
    const currentProposal=await this.connection("orthodontic_case_proposals").where({clinic_id:clinicId,case_id:orthodonticCase.id,status:"CURRENT"}).first();
    return { appointment, orthodonticCase, notes: hydrated, diagnostics:diagnosticsWithResults, diagnosticAttachments, currentProposal, total: Number(totalRow?.count ?? 0) };
  }
  async addOrthodonticAddendum(clinicId: string, noteId: string, doctorId: string, userId: string, clarification: string, reason: string) {
    const note = await this.connection("orthodontic_follow_up_notes as notes").select("notes.id", "cases.responsible_doctor_id").join("orthodontic_cases as cases", function joinCase() { this.on("cases.id", "=", "notes.case_id").andOn("cases.clinic_id", "=", "notes.clinic_id"); }).where({ "notes.clinic_id": clinicId, "notes.id": noteId, "notes.status": "FINALIZED" }).first();
    if (!note || note.responsible_doctor_id !== doctorId) return null;
    const [row] = await this.connection("orthodontic_note_addenda").insert({ clinic_id: clinicId, note_id: noteId, clarification, reason, author_user_id: userId, author_doctor_id: doctorId }).returning("*");
    await this.audit(clinicId, userId, "ORTHODONTIC_NOTE_ADDENDUM_CREATED", "ORTHODONTIC_FOLLOW_UP_NOTE", noteId, { addendumId: row.id, reason });
    return row;
  }
  async medicalSafetySnapshot(clinicId: string, patientId: string) {
    return this.connection("patient_medical_safety").select("version", "reviewed_at").where({ clinic_id: clinicId, patient_id: patientId }).first();
  }
  async serviceDefaultDuration(clinicId: string, serviceId: string) {
    return (await this.connection("services").select("default_duration_minutes").where({ clinic_id: clinicId, id: serviceId, status: "ACTIVE" }).first())?.default_duration_minutes as number | null | undefined;
  }
  async serviceForBooking(clinicId: string, serviceId: string) { return this.connection("services").select("id", "name", "reference_price", "default_duration_minutes").where({ clinic_id: clinicId, id: serviceId, status: "ACTIVE" }).first(); }
  async bookingDoctors(clinicId: string, branchId: string, doctorId?: string) {
    const query = this.connection("doctor_profiles").distinct("doctor_profiles.id", "employees.full_name as name")
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "doctor_profiles.clinic_id"); })
      .join("employee_branches", function joinBranch() { this.on("employee_branches.employee_id", "=", "employees.id").andOn("employee_branches.clinic_id", "=", "employees.clinic_id"); })
      .where({ "doctor_profiles.clinic_id": clinicId, "doctor_profiles.status": "ACTIVE", "employees.employment_status": "ACTIVE", "employee_branches.branch_id": branchId });
    if (doctorId) query.andWhere("doctor_profiles.id", doctorId);
    return query.orderBy("employees.full_name") as Promise<Array<{ id: string; name: string }>>;
  }
  async ownerAppointmentSummary(clinicId: string, branchIds: string[], start: Date, end: Date, now: Date) {
    const states = await this.connection("appointments")
      .select(this.connection.raw("coalesce(outcome, journey_state) AS status"))
      .count({ count: "id" })
      .where({ clinic_id: clinicId }).whereIn("branch_id", branchIds)
      .andWhere("planned_start_at", ">=", start).andWhere("planned_start_at", "<", end)
      .groupByRaw("coalesce(outcome, journey_state)");
    const [eligibleNoShow] = await this.connection("appointments").count({ count: "id" })
      .where({ clinic_id: clinicId, journey_state: "NOT_STARTED" }).whereNull("outcome")
      .whereIn("branch_id", branchIds).andWhere("planned_start_at", ">=", start).andWhere("planned_start_at", "<", end)
      .andWhere("planned_start_at", "<=", new Date(now.getTime() - 30 * 60_000));
    const [waitingTooLong] = await this.connection("appointments").countDistinct({ count: "appointments.id" })
      .join("appointment_history", function joinHistory() { this.on("appointment_history.appointment_id", "=", "appointments.id").andOn("appointment_history.clinic_id", "=", "appointments.clinic_id"); })
      .where({ "appointments.clinic_id": clinicId, "appointments.journey_state": "WAITING", "appointment_history.event_type": "WAITING" }).whereNull("appointments.outcome")
      .whereIn("appointments.branch_id", branchIds).andWhere("appointments.planned_start_at", ">=", start).andWhere("appointments.planned_start_at", "<", end)
      .andWhere("appointment_history.created_at", "<=", new Date(now.getTime() - 30 * 60_000));
    return { states, eligibleNoShow: Number(eligibleNoShow?.count ?? 0), waitingTooLong: Number(waitingTooLong?.count ?? 0) };
  }
  async ownerDoctorMetrics(clinicId: string, branchIds: string[], start: Date, end: Date) {
    const doctors = await this.connection("doctor_profiles")
      .select("doctor_profiles.id", "doctor_profiles.specialty", "employees.full_name as name", "employee_branches.branch_id")
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "doctor_profiles.clinic_id"); })
      .join("employee_branches", function joinBranch() { this.on("employee_branches.employee_id", "=", "employees.id").andOn("employee_branches.clinic_id", "=", "employees.clinic_id"); })
      .where({ "doctor_profiles.clinic_id": clinicId, "doctor_profiles.status": "ACTIVE", "employees.employment_status": "ACTIVE" }).whereIn("employee_branches.branch_id", branchIds);
    const metrics = await this.connection("appointments")
      .select("doctor_id").count({ appointments_count: "id" })
      .select(this.connection.raw("count(*) filter (where journey_state = 'WAITING' and outcome is null) AS waiting_count"))
      .select(this.connection.raw("count(*) filter (where journey_state = 'WITH_DOCTOR' and outcome is null) AS with_doctor_count"))
      .select(this.connection.raw("count(*) filter (where journey_state = 'COMPLETED' and outcome is null) AS completed_count"))
      .where({ clinic_id: clinicId }).whereIn("branch_id", branchIds)
      .andWhere("planned_start_at", ">=", start).andWhere("planned_start_at", "<", end).groupBy("doctor_id") as Row[];
    const byDoctor = new Map(metrics.map((row) => [row.doctor_id, row]));
    return doctors.map((doctor) => ({ id: doctor.id, name: doctor.name, specialty: doctor.specialty, branchId: doctor.branch_id, appointmentsCount: Number(byDoctor.get(doctor.id)?.appointments_count ?? 0), waitingCount: Number(byDoctor.get(doctor.id)?.waiting_count ?? 0), completedCount: Number(byDoctor.get(doctor.id)?.completed_count ?? 0), withDoctorCount: Number(byDoctor.get(doctor.id)?.with_doctor_count ?? 0), withPatient: Number(byDoctor.get(doctor.id)?.with_doctor_count ?? 0) > 0 }));
  }
  async ownerFollowUpAlerts(clinicId: string, today: string) {
    const [overdue] = await this.connection("follow_up_tasks").count({ count: "id" }).where({ clinic_id: clinicId }).whereIn("status", ["OPEN", "IN_PROGRESS"]).andWhere("due_date", "<", today);
    const [noShowRecovery] = await this.connection("follow_up_tasks").count({ count: "id" }).where({ clinic_id: clinicId, reason_type: "NO_SHOW" }).whereIn("status", ["OPEN", "IN_PROGRESS"]);
    return { overdue: Number(overdue?.count ?? 0), noShowRecovery: Number(noShowRecovery?.count ?? 0) };
  }
  async ownerOperationalAlerts(clinicId: string, branchIds: string[]) {
    const [[lowStock], [pendingFinance]] = await Promise.all([
      this.connection("inventory_items").count({ count: "inventory_items.id" })
        .join("inventory_balances", function joinBalance() { this.on("inventory_balances.item_id", "=", "inventory_items.id").andOn("inventory_balances.clinic_id", "=", "inventory_items.clinic_id"); })
        .where({ "inventory_items.clinic_id": clinicId, "inventory_items.status": "ACTIVE" }).whereIn("inventory_balances.branch_id", branchIds)
        .andWhereRaw("inventory_balances.quantity <= inventory_items.minimum_level"),
      this.connection("finance_approval_requests").count({ count: "id" }).where({ clinic_id: clinicId }).whereIn("branch_id", branchIds).whereIn("status", ["PENDING", "APPROVED", "READY_TO_EXECUTE"]),
    ]);
    return { lowStock: Number(lowStock?.count ?? 0), pendingFinance: Number(pendingFinance?.count ?? 0) };
  }
  async ownerCallCenterPerformance(clinicId: string, start: Date, end: Date) {
    const attempts = await this.connection("contact_attempts")
      .select("employees.id", "employees.full_name as name")
      .count({ attempts_count: "contact_attempts.id" })
      .select(this.connection.raw("count(*) filter (where contact_attempts.result = 'CONTACTED') AS contacted_count"))
      .select(this.connection.raw("count(*) filter (where contact_attempts.result = 'NO_ANSWER') AS no_answer_count"))
      .select(this.connection.raw("count(*) filter (where contact_attempts.result = 'CALL_BACK_LATER') AS call_back_later_count"))
      .select(this.connection.raw("count(*) filter (where contact_attempts.result = 'BOOKED') AS booked_count"))
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "contact_attempts.employee_id").andOn("employees.clinic_id", "=", "contact_attempts.clinic_id"); })
      .where({ "contact_attempts.clinic_id": clinicId })
      .andWhere("contact_attempts.occurred_at", ">=", start)
      .andWhere("contact_attempts.occurred_at", "<", end)
      .groupBy("employees.id", "employees.full_name") as Row[];
    const completed = await this.connection("follow_up_tasks")
      .select("employees.id")
      .count({ completed_count: "follow_up_tasks.id" })
      .join("employees", function joinEmployee() { this.on("employees.user_id", "=", "follow_up_tasks.completed_by").andOn("employees.clinic_id", "=", "follow_up_tasks.clinic_id"); })
      .where({ "follow_up_tasks.clinic_id": clinicId, "follow_up_tasks.status": "COMPLETED" })
      .andWhere("follow_up_tasks.completed_at", ">=", start)
      .andWhere("follow_up_tasks.completed_at", "<", end)
      .groupBy("employees.id") as Row[];
    const completedByEmployee = new Map(completed.map((row) => [row.id, Number(row.completed_count)]));
    return attempts.map((row) => ({
      employeeId: row.id,
      employeeName: row.name,
      attempts: Number(row.attempts_count),
      contacted: Number(row.contacted_count),
      noAnswer: Number(row.no_answer_count),
      callBackLater: Number(row.call_back_later_count),
      booked: Number(row.booked_count),
      completedFollowUps: completedByEmployee.get(row.id) ?? 0,
    }));
  }
  async doctorHasBranch(clinicId: string, doctorId: string, branchId: string) {
    return Boolean(await this.connection("doctor_profiles").select("doctor_profiles.id")
      .join("employee_branches", function joinBranch() { this.on("employee_branches.employee_id", "=", "doctor_profiles.employee_id").andOn("employee_branches.clinic_id", "=", "doctor_profiles.clinic_id"); })
      .join("branches", function joinActiveBranch() { this.on("branches.id", "=", "employee_branches.branch_id").andOn("branches.clinic_id", "=", "employee_branches.clinic_id"); })
      .where({ "doctor_profiles.clinic_id": clinicId, "doctor_profiles.id": doctorId, "employee_branches.branch_id": branchId, "branches.is_active": true }).first());
  }

  async lockBookableDoctor(clinicId: string, doctorId: string, branchId: string) {
    const doctor = await this.connection("doctor_profiles").select("id", "employee_id", "status")
      .where({ clinic_id: clinicId, id: doctorId }).forUpdate().first();
    if (!doctor || doctor.status !== "ACTIVE") return false;
    return Boolean(await this.connection("employees")
      .join("employee_branches", function joinBranch() { this.on("employee_branches.employee_id", "=", "employees.id").andOn("employee_branches.clinic_id", "=", "employees.clinic_id"); })
      .join("branches", function joinActiveBranch() { this.on("branches.id", "=", "employee_branches.branch_id").andOn("branches.clinic_id", "=", "employee_branches.clinic_id"); })
      .where({ "employees.clinic_id": clinicId, "employees.id": doctor.employee_id, "employees.employment_status": "ACTIVE", "employee_branches.branch_id": branchId, "branches.is_active": true })
      .first("employees.id"));
  }

  async lockAppointmentMutationAuthorization(
    clinicId: string,
    userId: string,
    branchId: string,
    permissionCode: string,
  ) {
    const authorized = await this.connection("users as appointment_authorized_user")
      .join("clinics as appointment_authorized_clinic", function joinClinic() {
        this.on("appointment_authorized_clinic.id", "=", "appointment_authorized_user.clinic_id")
          .andOnVal("appointment_authorized_clinic.is_active", "=", true);
      })
      .join("branches as appointment_authorized_branch", function joinBranch() {
        this.on("appointment_authorized_branch.clinic_id", "=", "appointment_authorized_user.clinic_id")
          .andOnVal("appointment_authorized_branch.id", "=", branchId)
          .andOnVal("appointment_authorized_branch.is_active", "=", true);
      })
      .join("user_branches as appointment_authorized_user_branch", function joinUserBranch() {
        this.on("appointment_authorized_user_branch.user_id", "=", "appointment_authorized_user.id")
          .andOn("appointment_authorized_user_branch.clinic_id", "=", "appointment_authorized_user.clinic_id")
          .andOn("appointment_authorized_user_branch.branch_id", "=", "appointment_authorized_branch.id");
      })
      .join("user_roles as appointment_authorized_user_role", function joinUserRole() {
        this.on("appointment_authorized_user_role.user_id", "=", "appointment_authorized_user.id")
          .andOn("appointment_authorized_user_role.clinic_id", "=", "appointment_authorized_user.clinic_id");
      })
      .join("roles as appointment_authorized_role", function joinRole() {
        this.on("appointment_authorized_role.id", "=", "appointment_authorized_user_role.role_id")
          .andOn("appointment_authorized_role.clinic_id", "=", "appointment_authorized_user_role.clinic_id")
          .andOnVal("appointment_authorized_role.is_active", "=", true);
      })
      .join("role_permissions as appointment_authorized_role_permission", function joinRolePermission() {
        this.on("appointment_authorized_role_permission.role_id", "=", "appointment_authorized_role.id")
          .andOn("appointment_authorized_role_permission.clinic_id", "=", "appointment_authorized_role.clinic_id");
      })
      .join("permissions as appointment_authorized_permission", function joinPermission() {
        this.on("appointment_authorized_permission.id", "=", "appointment_authorized_role_permission.permission_id")
          .andOnVal("appointment_authorized_permission.is_active", "=", true);
      })
      .where({
        "appointment_authorized_user.id": userId,
        "appointment_authorized_user.clinic_id": clinicId,
        "appointment_authorized_user.status": "ACTIVE",
        "appointment_authorized_permission.code": permissionCode,
      })
      .select("appointment_authorized_user.id")
      .comment("live_appointment_mutation_authorization")
      .forShare(
        "appointment_authorized_user",
        "appointment_authorized_clinic",
        "appointment_authorized_branch",
        "appointment_authorized_user_branch",
        "appointment_authorized_user_role",
        "appointment_authorized_role",
        "appointment_authorized_role_permission",
        "appointment_authorized_permission",
      )
      .first();
    return Boolean(authorized);
  }

  async appointmentByIdempotency(clinicId: string, key: string) {
    const row = await this.appointmentBase()
      .where({ "appointments.clinic_id": clinicId, "appointments.idempotency_key": key })
      .first();
    return row
      ? {
          appointment: this.mapAppointment(row),
          requestCanonicalVersion: row.request_canonical_version == null ? null : Number(row.request_canonical_version),
          requestFingerprint: row.request_fingerprint ?? null,
        }
      : null;
  }
  async appointment(clinicId: string, id: string) { const row = await this.appointmentBase().where({ "appointments.clinic_id": clinicId, "appointments.id": id }).first(); return row ? this.mapAppointment(row) : null; }
  async listAppointments(clinicId: string, start: Date, end: Date, filters: { doctorId?: string; patientId?: string; journeyStates?: string[]; openDoctorVisits?: boolean }) {
    const query = this.appointmentBase().where("appointments.clinic_id", clinicId);
    if (filters.openDoctorVisits) {
      query.whereNull("appointments.outcome").whereExists(function () {
        this.select(1).from("visits as open_visit")
          .whereRaw("?? = ??", ["open_visit.appointment_id", "appointments.id"])
          .whereRaw("?? = ??", ["open_visit.clinic_id", "appointments.clinic_id"])
          .where("open_visit.status", "DRAFT");
      });
    } else query.andWhere("planned_start_at", ">=", start).andWhere("planned_start_at", "<", end);
    if (filters.doctorId) query.andWhere("appointments.doctor_id", filters.doctorId);
    if (filters.patientId) query.andWhere("appointments.patient_id", filters.patientId);
    if (filters.journeyStates) query.whereNull("appointments.outcome").whereIn("appointments.journey_state", filters.journeyStates);
    return (await query.orderBy("planned_start_at")).map((row) => this.mapAppointment(row));
  }
  async blockingAppointments(clinicId: string, doctorId: string, start: Date, end: Date, excludeId?: string) {
    const query = this.connection("appointments").select("id", "planned_start_at", "planned_end_at")
      .where({ clinic_id: clinicId, doctor_id: doctorId }).whereNull("outcome")
      .andWhere("planned_start_at", "<", end).andWhere("planned_end_at", ">", start);
    if (excludeId) query.whereNot("id", excludeId);
    return query;
  }
  async createAppointment(input: Row) {
    const [row] = await this.connection("appointments").insert(input).returning("id");
    await this.history(input.clinic_id, row.id, "CREATED", input.created_by, { toState: "NOT_STARTED", newDoctorId: input.doctor_id, newStartAt: input.planned_start_at });
    await this.audit(input.clinic_id, input.created_by, "APPOINTMENT_CREATED", "APPOINTMENT", row.id, { doctorId: input.doctor_id, branchId: input.branch_id });
    return this.appointment(input.clinic_id, row.id);
  }
  async updateAppointment(clinicId: string, id: string, expectedVersion: number, columns: Row, event: string, actor: string, history: Row) {
    const [row] = await this.connection("appointments").where({ clinic_id: clinicId, id, version: expectedVersion }).update({ ...columns, version: expectedVersion + 1 }).returning("id");
    if (!row) return null;
    await this.history(clinicId, id, event, actor, history);
    await this.audit(clinicId, actor, `APPOINTMENT_${event}`, "APPOINTMENT", id, { fromState: history.fromState, toState: history.toState });
    return this.appointment(clinicId, id);
  }
  async correctAppointmentOutcome(clinicId: string, appointment: Row, reason: string, actor: string, now: Date) {
    const [correction] = await this.connection("appointment_outcome_corrections").insert({ clinic_id: clinicId, appointment_id: appointment.id, original_outcome: appointment.outcome, reason, corrected_by: actor, corrected_at: now }).returning("*");
    const [updated] = await this.connection("appointments").where({ clinic_id: clinicId, id: appointment.id, version: appointment.version, outcome: appointment.outcome }).update({ outcome: null, version: Number(appointment.version) + 1 }).returning("id");
    if (!updated) return null;
    await this.history(clinicId, appointment.id, "OUTCOME_CORRECTED", actor, { fromState: appointment.journey_state, toState: appointment.journey_state, reason });
    await this.audit(clinicId, actor, "APPOINTMENT_OUTCOME_CORRECTED", "APPOINTMENT", appointment.id, { correctionId: correction.id, originalOutcome: appointment.outcome });
    return this.appointment(clinicId, appointment.id);
  }
  async cancelOutcomeRecoveryTasks(clinicId: string, appointmentId: string, actor: string, now: Date) {
    const rows = await this.connection("follow_up_tasks").where({ clinic_id: clinicId, source_appointment_id: appointmentId }).whereIn("status", ["OPEN", "IN_PROGRESS"]).update({ status: "CANCELLED", completed_by: actor, completed_at: now }).returning("id");
    for (const row of rows) await this.audit(clinicId, actor, "FOLLOW_UP_CANCELLED_AFTER_OUTCOME_CORRECTION", "FOLLOW_UP_TASK", row.id, { sourceAppointmentId: appointmentId });
  }

  async visitByAppointment(clinicId: string, appointmentId: string) { const row = await this.visitBase().where({ "visits.clinic_id": clinicId, "visits.appointment_id": appointmentId }).first(); return row ? this.hydrateVisit(row) : null; }

  unresolvedCompletedServiceLines(clinicId: string, visitId: string) {
    return this.connection("visit_service_lines as line")
      .select("line.id", "line.service_name_snapshot", "service.pricing_mode")
      .join("services as service", function joinService() {
        this.on("service.id", "=", "line.service_id")
          .andOn("service.clinic_id", "=", "line.clinic_id");
      })
      .leftJoin("charges as charge", function joinCharge() {
        this.on("charge.service_line_id", "=", "line.id")
          .andOn("charge.clinic_id", "=", "line.clinic_id")
          .andOnVal("charge.status", "=", "ACTIVE");
      })
      .leftJoin("orthodontic_agreement_covered_services as coverage", function joinCoverage() {
        this.on("coverage.visit_service_line_id", "=", "line.id")
          .andOn("coverage.clinic_id", "=", "line.clinic_id");
      })
      .where({
        "line.clinic_id": clinicId,
        "line.visit_id": visitId,
        "line.clinical_status": "COMPLETED",
      })
      .whereNull("line.treatment_plan_item_id")
      .whereNull("charge.id")
      .whereNull("coverage.id")
      .forUpdate("line");
  }
  async visitById(clinicId: string, id: string) { const row = await this.visitBase().where({ "visits.clinic_id": clinicId, "visits.id": id }).first(); return row ? this.hydrateVisit(row) : null; }
  async addVisitAddendum(clinicId: string, visitId: string, doctorId: string, actor: string, clarification: string, reason: string) {
    const visit = await this.connection("visits").where({ clinic_id: clinicId, id: visitId, doctor_id: doctorId, status: "COMPLETED" }).first();
    if (!visit) return null;
    const [row] = await this.connection("clinical_visit_addenda").insert({ clinic_id: clinicId, visit_id: visitId, author_doctor_id: doctorId, clarification, reason }).returning("*");
    await this.audit(clinicId, actor, "CLINICAL_VISIT_ADDENDUM_ADDED", "VISIT", visitId, { addendumId: row.id, authorDoctorId: doctorId, reason });
    return row;
  }

  async scheduleReviewInvitation(input: Row) {
    const [created] = await this.connection("review_invitation_jobs").insert(input).onConflict(["clinic_id", "visit_id", "purpose"]).ignore().returning("*");
    const row = created ?? await this.connection("review_invitation_jobs").where({ clinic_id: input.clinic_id, visit_id: input.visit_id, purpose: input.purpose }).first();
    if (created) await this.audit(input.clinic_id, input.created_by, "REVIEW_INVITATION_SCHEDULED", "VISIT", input.visit_id, { jobId: row.id, scheduledFor: input.scheduled_for, deliveryStatus: input.status, sourceEvent: input.source_event });
    return row;
  }
  async reviewInvitationJobs(clinicId: string, branchIds: string[], patientId?: string) {
    const query = this.connection("review_invitation_jobs as job")
      .select("job.id", "job.patient_id as patientId", "job.appointment_id as appointmentId", "job.visit_id as visitId", "job.status", "job.scheduled_for as scheduledFor", "job.checkout_at as checkoutAt", "job.sent_at as sentAt", "job.source_event as sourceEvent", "patient.full_name as patientName", "patient.file_number as fileNumber", "branch.name as branchName")
      .join("patients as patient", function joinPatient() { this.on("patient.id", "=", "job.patient_id").andOn("patient.clinic_id", "=", "job.clinic_id"); })
      .join("branches as branch", function joinBranch() { this.on("branch.id", "=", "job.branch_id").andOn("branch.clinic_id", "=", "job.clinic_id"); })
      .where("job.clinic_id", clinicId).whereIn("job.branch_id", branchIds);
    if (patientId) query.andWhere("job.patient_id", patientId);
    return query.orderBy("job.scheduled_for", "desc").orderBy("job.id", "desc").limit(100);
  }
  async startVisit(appointment: Row, actorUserId: string, now: Date, healthHistoryChanged: boolean, healthHistoryVersion: number) {
    const [row] = await this.connection("visits").insert({ clinic_id: appointment.clinicId, branch_id: appointment.branchId, patient_id: appointment.patientId, appointment_id: appointment.id, doctor_id: appointment.doctorId, started_at: now, health_history_changed: healthHistoryChanged, health_history_version: healthHistoryVersion, health_history_reviewed_at: now, health_history_reviewed_by: actorUserId }).returning("id");
    await this.audit(appointment.clinicId, actorUserId, "VISIT_STARTED", "VISIT", row.id, { appointmentId: appointment.id, doctorId: appointment.doctorId, healthHistoryChanged });
    return this.visitById(appointment.clinicId, row.id);
  }
  async lockDoctorConsultation(clinicId: string, doctorId: string) {
    return this.connection("doctor_profiles").select("id").where({ clinic_id: clinicId, id: doctorId }).forUpdate().first();
  }
  async activeDoctorConsultation(clinicId: string, doctorId: string, excludeAppointmentId: string) {
    return this.connection("appointments")
      .select("id", "patient_id", "journey_state")
      .where({ clinic_id: clinicId, doctor_id: doctorId, journey_state: "WITH_DOCTOR" })
      .whereNull("outcome")
      .whereNot("id", excludeAppointmentId)
      .first();
  }
  async saveVisitDraft(clinicId: string, visitId: string, expectedVersion: number, draft: VisitDraftInput, actor: string) {
    const [row] = await this.connection("visits").where({ clinic_id: clinicId, id: visitId, status: "DRAFT", version: expectedVersion }).update({
      reason: draft.reason, diagnosis: draft.diagnosis, doctor_notes: draft.doctorNotes, administrative_handoff_note: draft.administrativeHandoffNote,
      administrative_diagnosis_summary: draft.administrativeDiagnosisSummary, payment_notes: draft.paymentNotes,
      needs_follow_up: draft.needsFollowUp, follow_up_reason: draft.followUpReason, recommended_date: draft.recommendedDate,
      suggested_duration_minutes: draft.suggestedDurationMinutes, preferred_doctor_id: draft.preferredDoctorId,
      follow_up_plan_item_id: draft.followUpPlanItemId, follow_up_plan_version: draft.followUpPlanVersion,
      follow_up_specialization: draft.followUpSpecialization, follow_up_booking_purpose: draft.followUpBookingPurpose,
      follow_up_preferred_time_minutes: draft.followUpPreferredTimeMinutes, outcome: draft.outcome, version: expectedVersion + 1,
    }).returning("id");
    if (!row) return null;
    if (draft.orthodonticNote) {
      const visit = await this.connection("visits").select("visits.patient_id", "visits.doctor_id", "appointments.purpose")
        .join("appointments", function joinAppointment() { this.on("appointments.id", "=", "visits.appointment_id").andOn("appointments.clinic_id", "=", "visits.clinic_id"); })
        .where({ "visits.clinic_id": clinicId, "visits.id": visitId }).first();
      if (!visit || visit.purpose !== "ORTHODONTIC_FOLLOW_UP") throw Object.assign(new Error("ORTHODONTIC_VISIT_REQUIRED"), { code: "ORTHODONTIC_VISIT_REQUIRED" });
      const orthodonticCase = await this.connection("orthodontic_cases").where({ clinic_id: clinicId, patient_id: visit.patient_id, status: "ACTIVE" }).forUpdate().first();
      if (!orthodonticCase || orthodonticCase.responsible_doctor_id !== visit.doctor_id) throw Object.assign(new Error("ORTHODONTIC_CASE_REQUIRED"), { code: "ORTHODONTIC_CASE_REQUIRED" });
      const fields = { main_note: draft.orthodonticNote.mainNote, upper_arch_note: draft.orthodonticNote.upperArchNote, lower_arch_note: draft.orthodonticNote.lowerArchNote, patient_instructions: draft.orthodonticNote.patientInstructions, next_step_note: draft.orthodonticNote.nextStepNote };
      const existing = await this.connection("orthodontic_follow_up_notes").where({ clinic_id: clinicId, visit_id: visitId }).first();
      if (existing) await this.connection("orthodontic_follow_up_notes").where({ clinic_id: clinicId, id: existing.id, status: "DRAFT" }).update({ ...fields, version: Number(existing.version) + 1 });
      else await this.connection("orthodontic_follow_up_notes").insert({ clinic_id: clinicId, case_id: orthodonticCase.id, visit_id: visitId, author_doctor_id: visit.doctor_id, ...fields });
      await this.audit(clinicId, actor, "ORTHODONTIC_NOTE_DRAFT_SAVED", "VISIT", visitId, { changedFields: ["orthodonticNote"] });
    }
    const visitContext = await this.connection("visits").select("patient_id", "doctor_id", "branch_id").where({ clinic_id: clinicId, id: visitId }).first();
    await this.connection("visit_service_lines").where({ clinic_id: clinicId, visit_id: visitId }).delete();
    for (const line of draft.serviceLines) {
      const service = await this.connection("services").select("id", "name", "reference_price", "pricing_mode", "pricing_unit", "category").where({ clinic_id: clinicId, id: line.serviceId, status: "ACTIVE" }).first();
      if (!service) throw Object.assign(new Error("SERVICE_NOT_FOUND"), { code: "SERVICE_NOT_FOUND" });
      if (!line.treatmentPlanItemId && service.pricing_unit === "PER_TOOTH" && line.toothNumbers.length !== 1)
        throw Object.assign(new Error("SERVICE_SINGLE_TOOTH_REQUIRED"), { code: "SERVICE_SINGLE_TOOTH_REQUIRED" });
      if (["RESTORATIVE", "ENDODONTIC", "SURGERY", "PROSTHODONTIC", "IMPLANTOLOGY"].includes(service.category) && line.toothNumbers.length === 0) throw Object.assign(new Error("SERVICE_TEETH_REQUIRED"), { code: "SERVICE_TEETH_REQUIRED" });
      const config = await this.connection("service_restoration_configs").where({ clinic_id: clinicId, service_id: service.id }).first();
      if (config) {
        if (
          (config.restoration_mode === "SINGLE_CROWN" && line.quantity !== 1) ||
          (config.restoration_mode === "BRIDGE" && line.quantity < 2)
        ) throw Object.assign(new Error("RESTORATION_QUANTITY_INVALID"), { code: "RESTORATION_QUANTITY_INVALID" });
      }
      if (line.treatmentPlanItemId) {
        const planned = await this.connection("treatment_plan_items as item")
          .select("item.*", "plan.patient_id", "plan.status as plan_status", "plan.version as plan_version")
          .join("treatment_plans as plan", function () { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id"); })
          .where({ "item.clinic_id": clinicId, "item.id": line.treatmentPlanItemId }).forUpdate().first();
        if (!planned || planned.patient_id !== visitContext.patient_id || !["PROPOSED", "IN_PROGRESS"].includes(planned.plan_status)) throw Object.assign(new Error("TREATMENT_PLAN_ITEM_NOT_FOUND"), { code: "TREATMENT_PLAN_ITEM_NOT_FOUND" });
        if (service.pricing_unit === "PER_TOOTH" && planned.pricing_unit_snapshot == null && planned.tooth_number == null)
          throw Object.assign(new Error("HISTORICAL_TREATMENT_SCOPE_REVIEW_REQUIRED"), { code: "HISTORICAL_TREATMENT_SCOPE_REVIEW_REQUIRED" });
        if (planned.pricing_unit_snapshot === "PER_TOOTH" && line.toothNumbers.length !== 1)
          throw Object.assign(new Error("SERVICE_SINGLE_TOOTH_REQUIRED"), { code: "SERVICE_SINGLE_TOOTH_REQUIRED" });
        if (planned.service_id !== service.id || planned.approval_status !== "APPROVED") throw Object.assign(new Error("TREATMENT_PLAN_ITEM_NOT_APPROVED"), { code: "TREATMENT_PLAN_ITEM_NOT_APPROVED" });
        if (["COMPLETED", "SKIPPED"].includes(planned.execution_status)) throw Object.assign(new Error("TREATMENT_PLAN_ITEM_NOT_EXECUTABLE"), { code: "TREATMENT_PLAN_ITEM_NOT_EXECUTABLE" });
        if (planned.tooth_number != null && (line.toothNumbers.length !== 1 || Number(line.toothNumbers[0]) !== Number(planned.tooth_number))) throw Object.assign(new Error("TREATMENT_PLAN_SCOPE_MISMATCH"), { code: "TREATMENT_PLAN_SCOPE_MISMATCH" });
        const plannedSurfaces = [...(planned.surfaces ?? [])].sort();
        if (plannedSurfaces.length && JSON.stringify([...line.surfaces].sort()) !== JSON.stringify(plannedSurfaces)) throw Object.assign(new Error("TREATMENT_PLAN_SCOPE_MISMATCH"), { code: "TREATMENT_PLAN_SCOPE_MISMATCH" });
        const billingUnit = await this.connection("treatment_billing_units").where({ clinic_id: clinicId, treatment_plan_item_id: planned.id, status: "ACTIVE" }).first();
        const activeAgreement = await this.connection("orthodontic_financial_agreements as agreement")
          .select("version.id as version_id")
          .join("orthodontic_agreement_versions as version", function () { this.on("version.agreement_id", "=", "agreement.id").andOn("version.version", "=", "agreement.current_version"); })
          .where({ "agreement.clinic_id": clinicId, "agreement.patient_id": visitContext.patient_id, "agreement.status": "ACTIVE", "version.status": "ACTIVE" }).first();
        const covered = activeAgreement ? await this.connection("orthodontic_agreement_scope_items").where({ clinic_id: clinicId, agreement_version_id: activeAgreement.version_id, service_id: service.id, billing_relationship: "INCLUDED_IN_AGREEMENT" }).first() : null;
        if (!billingUnit && !covered) throw Object.assign(new Error("TREATMENT_BILLING_UNIT_REQUIRED"), { code: "TREATMENT_BILLING_UNIT_REQUIRED" });
        if (billingUnit) {
          const unpaidUpfront = await this.connection("treatment_payment_terms as term")
            .join("charges as charge", function () { this.on("charge.treatment_payment_term_id", "=", "term.id").andOn("charge.clinic_id", "=", "term.clinic_id"); })
            .join("charge_financial_balances as balance", function () { this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id"); })
            .where({ "term.clinic_id": clinicId, "term.billing_unit_id": billingUnit.id, "term.trigger_type": "UPFRONT" }).andWhere("balance.outstanding_amount", ">", 0).first();
          if (unpaidUpfront) throw Object.assign(new Error("TREATMENT_UPFRONT_PAYMENT_REQUIRED"), { code: "TREATMENT_UPFRONT_PAYMENT_REQUIRED" });
        }
      }
      await this.connection("visit_service_lines").insert({ clinic_id: clinicId, visit_id: visitId, client_line_id: line.clientLineId, treatment_plan_item_id: line.treatmentPlanItemId, execution_outcome: line.executionOutcome, service_id: service.id, service_name_snapshot: service.name, reference_price: service.reference_price, actual_charge: null, price_source: "MANUAL", clinical_status: line.clinicalStatus, quantity: line.quantity, tooth_numbers: line.toothNumbers, surfaces: line.surfaces, note: line.note, zero_charge_reason: null });
    }
    if (draft.treatmentPlan) {
      const visit = await this.connection("visits").select("patient_id", "doctor_id").where({ clinic_id: clinicId, id: visitId }).first();
      let plan = await this.connection("treatment_plans").where({ clinic_id: clinicId, patient_id: visit.patient_id }).whereIn("status", ["PROPOSED", "IN_PROGRESS"]).forUpdate().first();
      let previousValue: Row | null = null;
      let lockedPlanItems: Row[] | null = null;
      if (!plan) {
        if (draft.treatmentPlan.expectedVersion !== null)
          throw Object.assign(new Error("TREATMENT_PLAN_VERSION_CONFLICT"), { code: "TREATMENT_PLAN_VERSION_CONFLICT" });
        if (draft.treatmentPlan.items.some((item) => item.executionStatus !== "PLANNED"))
          throw Object.assign(new Error("TREATMENT_PLAN_EXECUTION_STATUS_MANAGED"), { code: "TREATMENT_PLAN_EXECUTION_STATUS_MANAGED" });
        [plan] = await this.connection("treatment_plans").insert({ clinic_id: clinicId, patient_id: visit.patient_id, doctor_id: visit.doctor_id, source_visit_id: visitId, notes: draft.treatmentPlan.notes, created_by: actor }).returning("*");
        await this.audit(clinicId, actor, "TREATMENT_PLAN_CREATED", "TREATMENT_PLAN", plan.id, { sourceVisitId: visitId, itemCount: draft.treatmentPlan.items.length });
      } else {
        if (plan.doctor_id !== visit.doctor_id)
          throw Object.assign(new Error("TREATMENT_PLAN_DOCTOR_MISMATCH"), { code: "TREATMENT_PLAN_DOCTOR_MISMATCH" });
        if (draft.treatmentPlan.expectedVersion !== Number(plan.version))
          throw Object.assign(new Error("TREATMENT_PLAN_VERSION_CONFLICT"), { code: "TREATMENT_PLAN_VERSION_CONFLICT" });
        const previousItems = await this.connection("treatment_plan_items").where({ clinic_id: clinicId, treatment_plan_id: plan.id }).orderBy("sequence");
        lockedPlanItems = previousItems;
        for (const item of draft.treatmentPlan.items) {
          if (!item.id) {
            if (item.executionStatus !== "PLANNED")
              throw Object.assign(new Error("TREATMENT_PLAN_EXECUTION_STATUS_MANAGED"), { code: "TREATMENT_PLAN_EXECUTION_STATUS_MANAGED" });
            continue;
          }
          const persisted = previousItems.find((value) => value.id === item.id);
          if (persisted && item.executionStatus !== persisted.execution_status)
            throw Object.assign(new Error("TREATMENT_PLAN_EXECUTION_STATUS_MANAGED"), { code: "TREATMENT_PLAN_EXECUTION_STATUS_MANAGED" });
        }
        previousValue = { plan: { id: plan.id, status: plan.status, notes: plan.notes, version: plan.version }, items: previousItems };
        [plan] = await this.connection("treatment_plans").where({ clinic_id: clinicId, id: plan.id, status: plan.status, version: plan.version }).update({ notes: draft.treatmentPlan.notes, version: plan.version + 1 }).returning("*");
        if (!plan) throw Object.assign(new Error("TREATMENT_PLAN_READ_ONLY"), { code: "TREATMENT_PLAN_READ_ONLY" });
      }
      const [linkedCase] = await this.connection("orthodontic_cases")
        .where({ clinic_id: clinicId, patient_id: visit.patient_id, status: "ACTIVE" })
        .whereNull("treatment_plan_id")
        .update({ treatment_plan_id: plan.id })
        .returning("id");
      if (linkedCase) {
        await this.audit(clinicId, actor, "ORTHODONTIC_CASE_PLAN_LINKED", "ORTHODONTIC_CASE", linkedCase.id, { treatmentPlanId: plan.id, sourceVisitId: visitId });
      }
      const existingItems = lockedPlanItems ?? await this.connection("treatment_plan_items").where({ clinic_id: clinicId, treatment_plan_id: plan.id }).orderBy("sequence");
      const existingIds = new Set(existingItems.map((item) => item.id));
      let nextSequence = existingItems.reduce((maximum, item) => Math.max(maximum, Number(item.sequence)), 0) + 1;
      for (const item of draft.treatmentPlan.items) {
        const service = item.serviceId ? await this.connection("services").where({ clinic_id: clinicId, id: item.serviceId, status: "ACTIVE" }).first() : null;
        if (item.serviceId && !service) throw Object.assign(new Error("SERVICE_NOT_FOUND"), { code: "SERVICE_NOT_FOUND" });
        const existingItem = item.id ? existingItems.find(value => value.id === item.id) : null;
        const pricingUnit = existingItem && existingItem.service_id === item.serviceId ? existingItem.pricing_unit_snapshot : service?.pricing_unit ?? null;
        if (pricingUnit === "PER_TOOTH" && item.toothNumber == null)
          throw Object.assign(new Error("SERVICE_SINGLE_TOOTH_REQUIRED"), { code: "SERVICE_SINGLE_TOOTH_REQUIRED" });
        const values = { service_id: item.serviceId, description: item.description, notes: item.notes, tooth_number: item.toothNumber, surfaces: item.surfaces, priority: item.priority, estimated_cost: item.estimatedCost, approval_status: existingItem?.approval_status ?? "PENDING", execution_status: item.executionStatus };
        if (item.id) {
          if (!existingIds.has(item.id)) throw Object.assign(new Error("TREATMENT_PLAN_ITEM_NOT_FOUND"), { code: "TREATMENT_PLAN_ITEM_NOT_FOUND" });
          const persisted = existingItems.find((value) => value.id === item.id);
          const hasDurableHistory = Boolean(await this.connection("treatment_billing_units").where({ clinic_id: clinicId, treatment_plan_item_id: item.id }).first()) || Boolean(await this.connection("clinical_executions").where({ clinic_id: clinicId, treatment_plan_item_id: item.id }).first());
          if (hasDurableHistory && persisted) {
            const stableBefore = JSON.stringify({ serviceId: persisted.service_id, description: persisted.description, notes: persisted.notes ?? null, toothNumber: persisted.tooth_number == null ? null : Number(persisted.tooth_number), surfaces: [...(persisted.surfaces ?? [])].sort(), priority: persisted.priority, estimatedCost: persisted.estimated_cost == null ? null : money(persisted.estimated_cost), approvalStatus: persisted.approval_status, executionStatus: persisted.execution_status });
            const stableAfter = JSON.stringify({ serviceId: item.serviceId, description: item.description, notes: item.notes ?? null, toothNumber: item.toothNumber == null ? null : Number(item.toothNumber), surfaces: [...(item.surfaces ?? [])].sort(), priority: item.priority, estimatedCost: item.estimatedCost == null ? null : money(item.estimatedCost), approvalStatus: existingItem?.approval_status ?? "PENDING", executionStatus: item.executionStatus });
            if (stableBefore !== stableAfter) throw Object.assign(new Error("TREATMENT_PLAN_ITEM_READ_ONLY"), { code: "TREATMENT_PLAN_ITEM_READ_ONLY" });
          }
          await this.connection("treatment_plan_items").where({ clinic_id: clinicId, treatment_plan_id: plan.id, id: item.id }).update({ ...values, pricing_unit_snapshot: pricingUnit });
        } else {
          await this.connection("treatment_plan_items").insert({ clinic_id: clinicId, treatment_plan_id: plan.id, sequence: nextSequence++, pricing_unit_snapshot: pricingUnit, ...values });
        }
      }
      const currentItems = await this.connection("treatment_plan_items").where({ clinic_id: clinicId, treatment_plan_id: plan.id }).orderBy("sequence");
      const newValue = { plan: { id: plan.id, status: plan.status, notes: plan.notes, version: plan.version }, items: currentItems };
      await this.connection("treatment_plan_revisions").insert({ clinic_id: clinicId, treatment_plan_id: plan.id, source_visit_id: visitId, changed_by: actor, previous_value: previousValue, new_value: newValue, change_reason: previousValue ? "Clinical plan updated during visit" : "Clinical plan created during visit" });
      if (previousValue) await this.audit(clinicId, actor, "TREATMENT_PLAN_UPDATED", "TREATMENT_PLAN", plan.id, { changedFields: ["notes", "items"], previousVersion: previousValue.plan.version, newVersion: plan.version });
    }
    await this.audit(clinicId, actor, "VISIT_DRAFT_UPDATED", "VISIT", visitId, { changedFields: ["clinicalDraft", "serviceLines", "treatmentPlan"] });
    return this.visitById(clinicId, visitId);
  }
  async completeVisit(clinicId: string, visitId: string, expectedVersion: number, actor: string, now: Date, interruptionReason?: string) {
    const scopedLines = await this.connection("visit_service_lines as line")
      .join("services as service", function () { this.on("service.id", "=", "line.service_id").andOn("service.clinic_id", "=", "line.clinic_id"); })
      .leftJoin("treatment_plan_items as item", function () { this.on("item.id", "=", "line.treatment_plan_item_id").andOn("item.clinic_id", "=", "line.clinic_id"); })
      .where({ "line.clinic_id": clinicId, "line.visit_id": visitId })
      .select("line.tooth_numbers", "line.treatment_plan_item_id", "service.pricing_unit", "item.tooth_number", "item.pricing_unit_snapshot");
    for (const line of scopedLines) {
      const perTooth = line.pricing_unit_snapshot === "PER_TOOTH" || line.pricing_unit === "PER_TOOTH";
      if (perTooth && ((line.tooth_numbers?.length ?? 0) !== 1 || (line.treatment_plan_item_id && line.tooth_number == null)))
        throw Object.assign(new Error("HISTORICAL_TREATMENT_SCOPE_REVIEW_REQUIRED"), { code: "HISTORICAL_TREATMENT_SCOPE_REVIEW_REQUIRED" });
    }
    const interrupted = Boolean(interruptionReason);
    const [row] = await this.connection("visits").where({ clinic_id: clinicId, id: visitId, status: "DRAFT", version: expectedVersion }).update({ status: "COMPLETED", completion_type: interrupted ? "INTERRUPTED" : "NORMAL", interruption_reason: interruptionReason ?? null, interrupted_at: interrupted ? now : null, interrupted_by: interrupted ? actor : null, ended_at: now, version: expectedVersion + 1 }).returning("*");
    if (!row) return null;
    const appointment = await this.connection("appointments").select("purpose").where({ clinic_id: clinicId, id: row.appointment_id }).first();
    if (appointment?.purpose === "ORTHODONTIC_FOLLOW_UP") {
      const note = await this.connection("orthodontic_follow_up_notes").where({ clinic_id: clinicId, visit_id: visitId, status: "DRAFT" }).forUpdate().first();
      if (!interrupted && !note?.main_note?.trim()) throw Object.assign(new Error("ORTHODONTIC_NOTE_REQUIRED"), { code: "ORTHODONTIC_NOTE_REQUIRED" });
      if (note?.main_note?.trim()) {
        await this.connection("orthodontic_follow_up_notes").where({ clinic_id: clinicId, id: note.id, status: "DRAFT" }).update({ status: "FINALIZED", finalized_at: now, version: Number(note.version) + 1 });
        await this.audit(clinicId, actor, "ORTHODONTIC_NOTE_FINALIZED", "ORTHODONTIC_FOLLOW_UP_NOTE", note.id, { visitId, interrupted });
      }
    }
    const lines = await this.connection("visit_service_lines").where({ clinic_id: clinicId, visit_id: visitId });
    let activeAgreement: Row | null = null;
    let billingRelationships = new Map<string, string>();
    if (
      appointment &&
      ["ORTHODONTIC_EXAM", "ORTHODONTIC_FOLLOW_UP"].includes(
        appointment.purpose,
      )
    ) {
      activeAgreement = await this.connection("orthodontic_financial_agreements as agreement")
        .select("agreement.id", "agreement.orthodontic_case_id", "version.id as version_id")
        .join("orthodontic_agreement_versions as version", function () { this.on("version.agreement_id", "=", "agreement.id").andOn("version.version", "=", "agreement.current_version"); })
        .where({ "agreement.clinic_id": clinicId, "agreement.patient_id": row.patient_id, "agreement.status": "ACTIVE", "version.status": "ACTIVE" }).first();
      if (activeAgreement) {
        const scope = await this.connection("orthodontic_agreement_scope_items").select("service_id", "billing_relationship").where({ clinic_id: clinicId, agreement_version_id: activeAgreement.version_id }).whereNotNull("service_id");
        billingRelationships = new Map(scope.map((item) => [item.service_id, item.billing_relationship]));
      }
    }
    let recognizedTreatmentTermTotal = 0n;
    let recognizedTreatmentTermCount = 0;
    for (const line of lines) {
      if (line.clinical_status === "PLANNED") continue;
      let relationship = activeAgreement ? billingRelationships.get(line.service_id) : "SEPARATE_BILLABLE_SERVICE";
      const independentlyAuthorized = line.treatment_plan_item_id ? await this.connection("treatment_billing_units").where({ clinic_id: clinicId, treatment_plan_item_id: line.treatment_plan_item_id, status: "ACTIVE" }).first() : null;
      if (!relationship && independentlyAuthorized) relationship = "SEPARATE_BILLABLE_SERVICE";
      if (!relationship) throw Object.assign(new Error("ORTHODONTIC_SERVICE_BILLING_CLASSIFICATION_REQUIRED"), { code: "ORTHODONTIC_SERVICE_BILLING_CLASSIFICATION_REQUIRED" });
      if (relationship === "INCLUDED_IN_AGREEMENT" && activeAgreement) {
        await this.connection("orthodontic_agreement_covered_services").insert({ clinic_id: clinicId, agreement_version_id: activeAgreement.version_id, orthodontic_case_id: activeAgreement.orthodontic_case_id, visit_service_line_id: line.id, linked_by: actor }).onConflict("visit_service_line_id").ignore();
      }
      if (line.treatment_plan_item_id) {
        const planned = await this.connection("treatment_plan_items as item")
          .select("item.*", "plan.id as plan_id", "plan.patient_id", "plan.version as plan_version", "plan.status as plan_status", "plan.doctor_id")
          .join("treatment_plans as plan", function () { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id"); })
          .where({ "item.clinic_id": clinicId, "item.id": line.treatment_plan_item_id }).forUpdate().first();
        if (!planned || planned.patient_id !== row.patient_id || ["COMPLETED", "SKIPPED"].includes(planned.execution_status)) throw Object.assign(new Error("TREATMENT_PLAN_ITEM_NOT_EXECUTABLE"), { code: "TREATMENT_PLAN_ITEM_NOT_EXECUTABLE" });
        const billingUnit = await this.connection("treatment_billing_units").where({ clinic_id: clinicId, treatment_plan_item_id: planned.id, status: "ACTIVE" }).forUpdate().first();
        if (!billingUnit && relationship !== "INCLUDED_IN_AGREEMENT") throw Object.assign(new Error("TREATMENT_BILLING_UNIT_REQUIRED"), { code: "TREATMENT_BILLING_UNIT_REQUIRED" });
        const nextStatus = line.execution_outcome === "COMPLETE" ? "COMPLETED" : "IN_PROGRESS";
        await this.connection("clinical_executions").insert({ id: line.client_line_id, clinic_id: clinicId, patient_id: row.patient_id, visit_id: visitId, visit_service_line_id: line.id, treatment_plan_item_id: planned.id, treatment_billing_unit_id: billingUnit?.id ?? null, plan_version: planned.plan_version, outcome: line.execution_outcome, author_user_id: actor, performed_at: now }).onConflict("id").ignore();
        const updated = await this.connection("treatment_plan_items").where({ clinic_id: clinicId, id: planned.id, execution_status: planned.execution_status }).update({ execution_status: nextStatus, status: nextStatus === "COMPLETED" ? "COMPLETED" : "IN_PROGRESS" });
        if (!updated) throw Object.assign(new Error("TREATMENT_PLAN_VERSION_CONFLICT"), { code: "TREATMENT_PLAN_VERSION_CONFLICT" });
        const [updatedPlan] = await this.connection("treatment_plans").where({ clinic_id: clinicId, id: planned.plan_id, version: planned.plan_version }).update({ status: "IN_PROGRESS", version: Number(planned.plan_version) + 1 }).returning("*");
        if (!updatedPlan) throw Object.assign(new Error("TREATMENT_PLAN_VERSION_CONFLICT"), { code: "TREATMENT_PLAN_VERSION_CONFLICT" });
        await this.connection("treatment_plan_revisions").insert({ clinic_id: clinicId, treatment_plan_id: planned.plan_id, source_visit_id: visitId, changed_by: actor, previous_value: { itemId: planned.id, executionStatus: planned.execution_status, version: planned.plan_version }, new_value: { itemId: planned.id, executionStatus: nextStatus, version: updatedPlan.version }, change_reason: `Clinical execution ${line.execution_outcome}` });
        await this.audit(clinicId, actor, "CLINICAL_EXECUTION_RECORDED", "CLINICAL_EXECUTION", line.client_line_id, { visitId, treatmentPlanItemId: planned.id, billingUnitId: billingUnit?.id ?? null, outcome: line.execution_outcome });
        if (line.execution_outcome === "COMPLETE" && billingUnit) {
          const terms = await this.connection("treatment_payment_terms").where({ clinic_id: clinicId, billing_unit_id: billingUnit.id, trigger_type: "PLAN_ITEM_COMPLETION", status: "PLANNED" }).forUpdate();
          for (const term of terms) {
            const [recognized] = await this.connection("treatment_payment_terms").where({ clinic_id: clinicId, id: term.id, status: "PLANNED" }).update({ status: "DUE", recognized_at: now, recognized_by_visit_id: visitId }).returning("*");
            if (!recognized) continue;
            await this.connection("charges").insert({ clinic_id: clinicId, patient_id: row.patient_id, visit_id: null, service_line_id: null, doctor_id: planned.doctor_id, service_id: line.service_id, service_name_snapshot: term.label, tooth_numbers: line.tooth_numbers ?? [], surfaces: line.surfaces ?? [], source: "TREATMENT_PAYMENT_TERM", treatment_payment_term_id: term.id, amount: term.amount, finalized_at: now, status: "ACTIVE" }).onConflict("treatment_payment_term_id").ignore();
            recognizedTreatmentTermTotal += moneyToCents(term.amount);
            recognizedTreatmentTermCount += 1;
            await this.audit(clinicId, actor, "TREATMENT_PAYMENT_TERM_MILESTONE_RECOGNIZED", "TREATMENT_PAYMENT_TERM", term.id, { visitId, treatmentPlanItemId: planned.id });
          }
        }
        continue;
      }
      if (relationship === "INCLUDED_IN_AGREEMENT" && activeAgreement) continue;
    }
    const total = centsToMoney(recognizedTreatmentTermTotal);
    const visitSummary = lines.map((line) => line.service_name_snapshot).join("، ") || row.administrative_handoff_note || (interrupted ? "تم إيقاف الجلسة قبل الإكمال بدون خدمات مالية" : "تم إنهاء الزيارة بدون خدمات مالية");
    await this.connection("reception_handoffs").insert({
      clinic_id: clinicId, branch_id: row.branch_id, visit_id: visitId, appointment_id: row.appointment_id,
      patient_id: row.patient_id, doctor_id: row.doctor_id,
      diagnosis_summary: row.administrative_diagnosis_summary, visit_summary: visitSummary, amount_due: total,
      payment_notes: row.payment_notes, follow_up_needed: row.needs_follow_up,
      call_center_follow_up_needed: row.needs_follow_up, follow_up_date: row.recommended_date, preferred_doctor_id: row.preferred_doctor_id, created_by: actor,
    }).onConflict("visit_id").ignore();
    if (row.needs_follow_up) {
      const appointmentContext = await this.connection("appointments as appointment")
        .select("appointment.branch_id", "appointment.planned_start_at", "clinic.timezone")
        .join("clinics as clinic", "clinic.id", "appointment.clinic_id")
        .where({ "appointment.clinic_id": clinicId, "appointment.id": row.appointment_id }).first();
      const orthodonticCase = row.follow_up_specialization === "ORTHODONTICS"
        ? await this.activeOrthodonticCase(clinicId, row.patient_id) : null;
      const assigned = await this.eligiblePrimaryAssignee(clinicId, appointmentContext.branch_id, row.follow_up_specialization);
      const preferredTimeMinutes = row.follow_up_preferred_time_minutes ?? await this.appointmentLocalTimeMinutes(clinicId, row.appointment_id);
      const continuationItem = row.follow_up_plan_item_id
        ? await this.treatmentSessionItem(clinicId, row.patient_id, row.follow_up_plan_item_id) : null;
      await this.connection("follow_up_tasks").insert({
        clinic_id: clinicId, branch_id: appointmentContext.branch_id, patient_id: row.patient_id, source_visit_id: visitId,
        preferred_doctor_id: orthodonticCase?.responsible_doctor_id ?? row.preferred_doctor_id, orthodontic_case_id: orthodonticCase?.id ?? null,
        assigned_employee_id: assigned?.employee_id ?? null, specialization: row.follow_up_specialization,
        booking_purpose: row.follow_up_booking_purpose, preferred_time_minutes: preferredTimeMinutes,
        request_source: "DOCTOR_RECOMMENDATION", due_date: row.recommended_date,
        reason: row.follow_up_reason || row.administrative_handoff_note || "متابعة موصى بها من الطبيب",
        suggested_duration_minutes: row.suggested_duration_minutes,
        treatment_plan_item_id: row.follow_up_plan_item_id, treatment_plan_version: continuationItem?.version ?? null,
        administrative_note: row.administrative_handoff_note, created_by: actor,
      }).onConflict("source_visit_id").ignore();
      const task = await this.connection("follow_up_tasks").select("id").where({ source_visit_id: visitId }).first();
      if (task) await this.audit(clinicId, actor, "FOLLOW_UP_CREATED", "FOLLOW_UP_TASK", task.id, { sourceVisitId: visitId });
    }
    await this.audit(clinicId, actor, interrupted ? "VISIT_INTERRUPTED" : "VISIT_COMPLETED", "VISIT", visitId, { appointmentId: row.appointment_id, serviceLineCount: lines.length, interruptionReason: interruptionReason ?? null });
    if (recognizedTreatmentTermCount > 0) await this.audit(clinicId, actor, "CHARGE_FINALIZED", "VISIT", visitId, { directServiceLineCount: 0, recognizedTreatmentTermCount });
    return this.visitById(clinicId, visitId);
  }

  async receptionHandoffs(clinicId: string, userId: string, status: "PENDING" | "ACKNOWLEDGED") {
    const authorized = this.connection("users as handoff_authorized_user")
      .select(this.connection.raw("1"))
      .join("user_branches as handoff_authorized_user_branch", function joinUserBranch() {
        this.on("handoff_authorized_user_branch.user_id", "=", "handoff_authorized_user.id")
          .andOn("handoff_authorized_user_branch.clinic_id", "=", "handoff_authorized_user.clinic_id");
      })
      .join("branches as handoff_authorized_branch", function joinBranch() {
        this.on("handoff_authorized_branch.id", "=", "handoff_authorized_user_branch.branch_id")
          .andOn("handoff_authorized_branch.clinic_id", "=", "handoff_authorized_user.clinic_id")
          .andOnVal("handoff_authorized_branch.is_active", "=", true);
      })
      .join("user_roles as handoff_authorized_user_role", function joinUserRole() {
        this.on("handoff_authorized_user_role.user_id", "=", "handoff_authorized_user.id")
          .andOn("handoff_authorized_user_role.clinic_id", "=", "handoff_authorized_user.clinic_id");
      })
      .join("roles as handoff_authorized_role", function joinRole() {
        this.on("handoff_authorized_role.id", "=", "handoff_authorized_user_role.role_id")
          .andOn("handoff_authorized_role.clinic_id", "=", "handoff_authorized_user.clinic_id")
          .andOnVal("handoff_authorized_role.is_active", "=", true);
      })
      .join("role_permissions as handoff_authorized_role_permission", function joinRolePermission() {
        this.on("handoff_authorized_role_permission.role_id", "=", "handoff_authorized_role.id")
          .andOn("handoff_authorized_role_permission.clinic_id", "=", "handoff_authorized_user.clinic_id");
      })
      .join("permissions as handoff_authorized_permission", function joinPermission() {
        this.on("handoff_authorized_permission.id", "=", "handoff_authorized_role_permission.permission_id")
          .andOnVal("handoff_authorized_permission.is_active", "=", true);
      })
      .where({
        "handoff_authorized_user.id": userId,
        "handoff_authorized_user.clinic_id": clinicId,
        "handoff_authorized_user.status": "ACTIVE",
        "handoff_authorized_permission.code": "checkout.complete",
      })
      .whereIn("handoff_authorized_role.code", ["RECEPTION", "OWNER"])
      .whereRaw("handoff_authorized_user_branch.branch_id = handoff.branch_id");
    return this.connection("reception_handoffs as handoff")
      .select(
        "handoff.id",
        "handoff.branch_id",
        "handoff.visit_id",
        "handoff.appointment_id",
        "handoff.patient_id",
        "handoff.doctor_id",
        "handoff.follow_up_needed",
        "handoff.follow_up_date",
        "handoff.preferred_doctor_id",
        "handoff.call_center_follow_up_needed",
        "handoff.status",
        "handoff.created_at",
        "patients.full_name as patient_name",
        "patients.file_number",
        "employees.full_name as doctor_name",
      )
      .join("patients", function joinPatient() { this.on("patients.id", "=", "handoff.patient_id").andOn("patients.clinic_id", "=", "handoff.clinic_id"); })
      .join("doctor_profiles", function joinDoctor() { this.on("doctor_profiles.id", "=", "handoff.doctor_id").andOn("doctor_profiles.clinic_id", "=", "handoff.clinic_id"); })
      .join("employees", function joinEmployee() { this.on("employees.id", "=", "doctor_profiles.employee_id").andOn("employees.clinic_id", "=", "handoff.clinic_id"); })
      .where({ "handoff.clinic_id": clinicId, "handoff.status": status })
      .whereExists(authorized)
      .orderBy("handoff.created_at", "desc");
  }

  lockAuthorizedReceptionHandoffMutation(
    clinicId: string,
    id: string,
    userId: string,
  ) {
    return this.lockAuthorizedBranchMutation(
      "reception_handoffs",
      "authorized_handoff",
      clinicId,
      id,
      userId,
      ["checkout.complete"],
      { status: "PENDING" },
      ["RECEPTION", "OWNER"],
    );
  }

  async acknowledgeReceptionHandoff(clinicId: string, id: string, actor: string, now: Date) {
    const [row] = await this.connection("reception_handoffs").where({ clinic_id: clinicId, id, status: "PENDING" }).update({ status: "ACKNOWLEDGED", acknowledged_by: actor, acknowledged_at: now }).returning("*");
    if (row) await this.audit(clinicId, actor, "RECEPTION_HANDOFF_ACKNOWLEDGED", "RECEPTION_HANDOFF", id, { visitId: row.visit_id });
    return row ?? null;
  }

  async patientJourney(clinicId: string, patientId: string, branchIds: string[]) {
    const patient = await this.connection("patients").select("id").where({ clinic_id: clinicId, id: patientId }).first();
    if (!patient) return null;
    const scopedBranches = branchIds.length ? branchIds : ["00000000-0000-0000-0000-000000000000"];
    const appointments = (await this.appointmentBase().where({ "appointments.clinic_id": clinicId, "appointments.patient_id": patientId }).whereIn("appointments.branch_id", scopedBranches).orderBy("planned_start_at", "desc")).map((row) => this.mapAppointment(row));
    const visits = await this.connection("visits").select("visits.*", "employees.full_name as doctor_name", "appointments.purpose")
      .join("doctor_profiles", "doctor_profiles.id", "visits.doctor_id").join("employees", "employees.id", "doctor_profiles.employee_id")
      .join("appointments", "appointments.id", "visits.appointment_id").where({ "visits.clinic_id": clinicId, "visits.patient_id": patientId }).whereIn("appointments.branch_id", scopedBranches).orderBy("started_at", "desc");
    const [treatmentPlans, appointmentEvents, payments, followUps, contactAttempts, appointmentDispositions] = await Promise.all([
      this.treatmentPlans(clinicId, patientId, scopedBranches),
      this.connection("appointment_history")
        .select("appointment_history.id", "appointment_history.appointment_id", "appointment_history.event_type", "appointment_history.from_state", "appointment_history.to_state", "appointment_history.reason", "appointment_history.created_at", "users.display_name as actor_name", "employees.full_name as doctor_name")
        .join("appointments", function joinAppointment() { this.on("appointments.id", "=", "appointment_history.appointment_id").andOn("appointments.clinic_id", "=", "appointment_history.clinic_id"); })
        .join("users", function joinActor() { this.on("users.id", "=", "appointment_history.actor_user_id").andOn("users.clinic_id", "=", "appointment_history.clinic_id"); })
        .join("doctor_profiles", "doctor_profiles.id", "appointments.doctor_id")
        .join("employees", "employees.id", "doctor_profiles.employee_id")
        .where({ "appointment_history.clinic_id": clinicId, "appointments.patient_id": patientId })
        .whereIn("appointments.branch_id", scopedBranches),
      this.connection("payments").select("payments.id", "payments.visit_id", "payments.amount", "payments.method", "payments.status", "payments.occurred_at", "users.display_name as actor_name")
        .join("users", function joinActor() { this.on("users.id", "=", "payments.created_by").andOn("users.clinic_id", "=", "payments.clinic_id"); })
        .where({ "payments.clinic_id": clinicId, "payments.patient_id": patientId })
        .whereIn("payments.branch_id", scopedBranches),
      this.connection("follow_up_tasks").select("id", "source_visit_id", "source_appointment_id", "linked_appointment_id", "due_date", "reason_type", "reason", "administrative_note", "status", "created_at", "completed_at")
        .where({ clinic_id: clinicId, patient_id: patientId })
        .whereIn("branch_id", scopedBranches),
      this.connection("contact_attempts").select("contact_attempts.id", "contact_attempts.follow_up_task_id", "contact_attempts.appointment_id", "contact_attempts.channel", "contact_attempts.result", "contact_attempts.note", "contact_attempts.no_show_reason", "contact_attempts.rebook_result", "contact_attempts.occurred_at", "employees.full_name as employee_name")
        .join("employees", function joinEmployee() { this.on("employees.id", "=", "contact_attempts.employee_id").andOn("employees.clinic_id", "=", "contact_attempts.clinic_id"); })
        .where({ "contact_attempts.clinic_id": clinicId, "contact_attempts.patient_id": patientId })
        .andWhere(function scopeContactAttempt() {
          this.whereIn("contact_attempts.appointment_id", function appointmentsInBranch() {
            this.select("id").from("appointments").where({ clinic_id: clinicId }).whereIn("branch_id", scopedBranches);
          }).orWhereIn("contact_attempts.follow_up_task_id", function followUpsInBranch() {
            this.select("id").from("follow_up_tasks").where({ clinic_id: clinicId }).whereIn("branch_id", scopedBranches);
          });
        }),
      this.connection("audit_logs")
        .select("audit_logs.id", "audit_logs.entity_id as appointment_id", "audit_logs.metadata", "audit_logs.created_at", "users.display_name as actor_name")
        .join("appointments", function joinAppointment() { this.on("appointments.id", "=", "audit_logs.entity_id").andOn("appointments.clinic_id", "=", "audit_logs.clinic_id"); })
        .join("users", function joinActor() { this.on("users.id", "=", "audit_logs.actor_user_id").andOn("users.clinic_id", "=", "audit_logs.clinic_id"); })
        .where({ "audit_logs.clinic_id": clinicId, "audit_logs.action": "APPOINTMENT_COMMUNICATION_UPDATED", "appointments.patient_id": patientId })
        .whereIn("appointments.branch_id", scopedBranches),
    ]);
    const completedVisits = await Promise.all(visits.filter((row) => row.status === "COMPLETED").map((row) => this.hydrateVisit(row)));
    const lastCompletedVisit = completedVisits.sort((a, b) => new Date(b.endedAt).getTime() - new Date(a.endedAt).getTime())[0] ?? null;
    const activeFollowUp = followUps.filter((task) => ["OPEN", "IN_PROGRESS"].includes(task.status)).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0] ?? null;
    const hasCompletedVisit = Boolean(await this.connection("visits")
      .select("visits.id")
      .join("appointments", function joinAppointment() { this.on("appointments.id", "=", "visits.appointment_id").andOn("appointments.clinic_id", "=", "visits.clinic_id"); })
      .where({ "visits.clinic_id": clinicId, "visits.patient_id": patientId, "visits.status": "COMPLETED" })
      .whereIn("appointments.branch_id", scopedBranches)
      .first());
    return {
      appointments,
      visits: await Promise.all(visits.map((row) => this.hydrateVisit(row))),
      account: null,
      treatmentPlans,
      appointmentEvents,
      payments,
      followUps,
      contactAttempts,
      appointmentDispositions,
      bookingContext: {
        classification: hasCompletedVisit ? "RETURNING" : "NEW",
        lastCompletedVisit: lastCompletedVisit ? {
          completedAt: lastCompletedVisit.endedAt,
          purpose: lastCompletedVisit.purpose,
          doctorId: lastCompletedVisit.doctorId,
          doctorName: lastCompletedVisit.doctorName,
          serviceNames: lastCompletedVisit.serviceLines.map((line: Row) => line.serviceName).filter(Boolean),
        } : null,
        activeFollowUp: activeFollowUp ? {
          dueDate: dateOnly(activeFollowUp.due_date),
          administrativeNote: activeFollowUp.administrative_note,
          preferredDoctorId: activeFollowUp.preferred_doctor_id,
        } : null,
      },
    };
  }

  async treatmentPlans(clinicId: string, patientId: string, branchIds?: string[]) {
    const planQuery = this.connection("treatment_plans")
      .select("treatment_plans.*", "employees.full_name as doctor_name")
      .select(this.connection.raw("coalesce(source_visit.branch_id, source_case.origin_branch_id) as source_branch_id"))
      .join("doctor_profiles", "doctor_profiles.id", "treatment_plans.doctor_id")
      .join("employees", "employees.id", "doctor_profiles.employee_id")
      .leftJoin("visits as source_visit", function joinSourceVisit() {
        this.on("source_visit.id", "=", "treatment_plans.source_visit_id").andOn("source_visit.clinic_id", "=", "treatment_plans.clinic_id");
      })
      .leftJoin("orthodontic_cases as source_case", function joinSourceCase() {
        this.on("source_case.treatment_plan_id", "=", "treatment_plans.id").andOn("source_case.clinic_id", "=", "treatment_plans.clinic_id");
      })
      .where({ "treatment_plans.clinic_id": clinicId, "treatment_plans.patient_id": patientId });
    if (branchIds) {
      const scopedBranches = branchIds.length ? branchIds : ["00000000-0000-0000-0000-000000000000"];
      planQuery.andWhere((scope) => scope
        .whereIn("source_visit.branch_id", scopedBranches)
        .orWhere((caseScope) => caseScope.whereNull("source_visit.id").whereIn("source_case.origin_branch_id", scopedBranches)));
    }
    const plans = await planQuery.orderBy("treatment_plans.created_at", "desc");
    return Promise.all(plans.map(async (plan) => {
      const [items, orthodonticCase] = await Promise.all([
        this.connection("treatment_plan_items").select("*").where({ clinic_id: clinicId, treatment_plan_id: plan.id }).orderBy("sequence"),
        this.connection("orthodontic_cases").select("id").where({ clinic_id: clinicId, treatment_plan_id: plan.id, status: "ACTIVE" })
          .modify((query) => { if (branchIds) query.whereIn("origin_branch_id", branchIds); }).first(),
      ]);
      const activeAgreement = orthodonticCase ? await this.connection("orthodontic_financial_agreements as agreement")
        .select("agreement.id", "version.id as version_id")
        .join("orthodontic_agreement_versions as version", function () { this.on("version.agreement_id", "=", "agreement.id").andOn("version.version", "=", "agreement.current_version"); })
        .where({ "agreement.clinic_id": clinicId, "agreement.orthodontic_case_id": orthodonticCase.id, "agreement.status": "ACTIVE", "version.status": "ACTIVE" }).first() : null;
      const agreementScope = activeAgreement ? await this.connection("orthodontic_agreement_scope_items")
        .select("service_id", "billing_relationship")
        .where({ clinic_id: clinicId, agreement_version_id: activeAgreement.version_id }).whereNotNull("service_id") : [];
      const billingRelationships = new Map(agreementScope.map((row) => [row.service_id, row.billing_relationship]));
      const projectedItems = await Promise.all(items.map(async (item) => {
        const unitQuery = this.connection("treatment_billing_units").where({ clinic_id: clinicId, treatment_plan_item_id: item.id });
        if (branchIds) unitQuery.whereIn("branch_id", branchIds);
        const unit = await unitQuery.first();
        const [terms, executions] = await Promise.all([
          unit ? this.connection("treatment_payment_terms").where({ clinic_id: clinicId, billing_unit_id: unit.id }).orderBy("sequence") : Promise.resolve([]),
          this.connection("clinical_executions as execution")
            .select("execution.id", "execution.visit_id as visitId", "execution.outcome", "execution.performed_at as performedAt", "user.display_name as authorName")
            .join("users as user", function joinAuthor() { this.on("user.id", "=", "execution.author_user_id").andOn("user.clinic_id", "=", "execution.clinic_id"); })
            .join("visits as visit", function joinVisit() { this.on("visit.id", "=", "execution.visit_id").andOn("visit.clinic_id", "=", "execution.clinic_id"); })
            .where({ "execution.clinic_id": clinicId, "execution.treatment_plan_item_id": item.id })
            .modify((query) => { if (branchIds) query.whereIn("visit.branch_id", branchIds); })
            .orderBy("execution.performed_at"),
        ]);
        const relationship = item.service_id ? billingRelationships.get(item.service_id) : null;
        const financialActivationType = !orthodonticCase || (activeAgreement && relationship !== "INCLUDED_IN_AGREEMENT") ? "ORDINARY_TREATMENT" : "ORTHODONTIC_AGREEMENT";
        return { id: item.id, serviceId: item.service_id, description: item.description, sequence: item.sequence, status: item.status, notes: item.notes, toothNumber: item.tooth_number, surfaces: item.surfaces ?? [], priority: item.priority, estimatedCost: item.estimated_cost == null ? null : money(item.estimated_cost), approvalStatus: item.approval_status, executionStatus: item.execution_status, financialActivationType, orthodonticBillingRelationship: relationship ?? null, billingUnit: unit ? { id: unit.id, agreedTotal: money(unit.agreed_total), branchId: unit.branch_id, terms: terms.map((term) => ({ id: term.id, label: term.label, amount: money(term.amount), triggerType: term.trigger_type, dueDate: term.due_date ? dateOnly(term.due_date) : null, status: term.status })) } : null, executions };
      }));
      return { id: plan.id, patientId: plan.patient_id, doctorId: plan.doctor_id, doctorName: plan.doctor_name, sourceVisitId: plan.source_visit_id, sourceBranchId: plan.source_branch_id, status: plan.status, notes: plan.notes, version: plan.version, createdAt: plan.created_at, financialActivationType: orthodonticCase ? "ORTHODONTIC_AGREEMENT" : "ORDINARY_TREATMENT", items: projectedItems };
    }));
  }

  async employeeIdForUser(clinicId: string, userId: string) { return (await this.connection("employees").select("id").where({ clinic_id: clinicId, user_id: userId, employment_status: "ACTIVE" }).first())?.id as string | undefined; }
  async confirmationLeadHours(clinicId: string) { return Number((await this.connection("clinics").select("confirmation_lead_hours").where({ id: clinicId }).first())?.confirmation_lead_hours ?? 24); }
  async contactAttempt(clinicId: string, id: string) { return this.connection("contact_attempts").where({ clinic_id: clinicId, id }).first(); }
  async latestFollowUpContactAttempt(clinicId:string,followUpId:string){return this.connection("contact_attempts").where({clinic_id:clinicId,follow_up_task_id:followUpId}).orderBy([{column:"occurred_at",order:"desc"},{column:"id",order:"desc"}]).first();}
  async failedContactAttempts(clinicId: string, target: { appointmentId?: string; followUpId?: string }) { const query = this.connection("contact_attempts").count({ count: "id" }).where({ clinic_id: clinicId }).whereIn("result", ["NO_ANSWER", "BUSY"]); if (target.appointmentId) query.andWhere("appointment_id", target.appointmentId); if (target.followUpId) query.andWhere("follow_up_task_id", target.followUpId); const row = await query.first(); return Number(row?.count ?? 0); }
  async listFollowUps(clinicId: string, status?: string, assignedEmployeeId?: string, branchIds?: string[]) {
    const query = this.connection("follow_up_tasks")
      .select("follow_up_tasks.*", "patients.full_name as patient_name", "patients.file_number", "patients.phone", "doctor_employee.full_name as preferred_doctor_name", "assigned_employee.full_name as assigned_employee_name", "branches.name as branch_name", "linked_appointment.outcome as linked_appointment_outcome", "linked_appointment.planned_start_at as linked_appointment_start_at")
      .select(this.connection.raw("(SELECT result FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC LIMIT 1) AS last_contact_result"))
      .select(this.connection.raw("(SELECT rebook_result FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC LIMIT 1) AS last_rebook_result"))
      .select(this.connection.raw("(SELECT occurred_at FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC LIMIT 1) AS last_contact_at"))
      .select(this.connection.raw("(SELECT staff.full_name FROM contact_attempts attempts JOIN employees staff ON staff.id = attempts.employee_id AND staff.clinic_id = attempts.clinic_id WHERE attempts.follow_up_task_id = follow_up_tasks.id ORDER BY attempts.occurred_at DESC LIMIT 1) AS last_contact_actor"))
      .select(this.connection.raw("(SELECT count(*)::integer FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id) AS contact_attempt_count"))
      .select(this.connection.raw("(SELECT count(*)::integer FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id AND result IN ('NO_ANSWER','BUSY')) AS failed_contact_attempt_count"))
      .select(this.connection.raw("(SELECT note FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC, id DESC LIMIT 1) AS last_contact_note"))
      .select(this.connection.raw("(SELECT next_retry_at FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC, id DESC LIMIT 1) AS next_retry_at"))
      .join("patients", function joinPatient() { this.on("patients.id", "=", "follow_up_tasks.patient_id").andOn("patients.clinic_id", "=", "follow_up_tasks.clinic_id"); })
      .leftJoin("doctor_profiles", "doctor_profiles.id", "follow_up_tasks.preferred_doctor_id")
      .leftJoin("employees as doctor_employee", "doctor_employee.id", "doctor_profiles.employee_id")
      .leftJoin("employees as assigned_employee", "assigned_employee.id", "follow_up_tasks.assigned_employee_id")
      .join("branches", function joinBranch() { this.on("branches.id", "=", "follow_up_tasks.branch_id").andOn("branches.clinic_id", "=", "follow_up_tasks.clinic_id"); })
      .leftJoin("appointments as linked_appointment", function joinLinkedAppointment() { this.on("linked_appointment.id", "=", "follow_up_tasks.linked_appointment_id").andOn("linked_appointment.clinic_id", "=", "follow_up_tasks.clinic_id"); })
      .where("follow_up_tasks.clinic_id", clinicId);
    if (status) query.where("follow_up_tasks.status", status);
    if (assignedEmployeeId) query.where("follow_up_tasks.assigned_employee_id", assignedEmployeeId);
    if (branchIds) query.whereIn("follow_up_tasks.branch_id", branchIds.length ? branchIds : ["00000000-0000-0000-0000-000000000000"]);
    return query.orderBy([{ column: "follow_up_tasks.due_date", order: "asc" }, { column: "follow_up_tasks.created_at", order: "asc" }]);
  }
  async lockFollowUp(clinicId: string, id: string) { return this.connection("follow_up_tasks").where({ clinic_id: clinicId, id }).forUpdate().first(); }
  lockAuthorizedFollowUpAssignment(
    clinicId: string,
    id: string,
    userId: string,
    permissionCode: string,
  ) {
    return this.lockAuthorizedBranchMutation(
      "follow_up_tasks",
      "authorized_follow_up",
      clinicId,
      id,
      userId,
      [permissionCode],
    );
  }
  async slotException(clinicId: string, id: string, lock = false) {
    const query = this.connection("treatment_slot_exceptions").where({ clinic_id: clinicId, id });
    if (lock) query.forUpdate();
    return query.first();
  }
  async slotExceptionByKey(clinicId: string, key: string) {
    return this.connection("treatment_slot_exceptions").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }
  async activeSlotException(clinicId: string, taskId: string, startsAt: Date, duration: number) {
    return this.connection("treatment_slot_exceptions")
      .where({ clinic_id: clinicId, follow_up_task_id: taskId, starts_at: startsAt, proposed_duration: duration })
      .whereIn("status", ["PENDING_APPROVAL", "APPROVED"]).first();
  }
  async createSlotException(input: Row) {
    const [row] = await this.connection("treatment_slot_exceptions").insert(input).returning("*");
    await this.audit(input.clinic_id, input.requested_by, "TREATMENT_SLOT_EXCEPTION_REQUESTED", "TREATMENT_SLOT_EXCEPTION", row.id, { followUpTaskId: input.follow_up_task_id, originalDuration: input.original_duration, proposedDuration: input.proposed_duration });
    return row;
  }
  async updateSlotException(clinicId: string, id: string, fields: Row, actor: string) {
    const [row] = await this.connection("treatment_slot_exceptions").where({ clinic_id: clinicId, id }).update({ ...fields, version: this.connection.raw("version + 1") }).returning("*");
    await this.audit(clinicId, actor, "TREATMENT_SLOT_EXCEPTION_UPDATED", "TREATMENT_SLOT_EXCEPTION", id, { status: row.status, doctorId: row.doctor_id, method: row.decision_method, recordedOnBehalfOfDoctor: row.decision_method !== "DOCTOR_ACCOUNT", approvedDuration: row.approved_duration });
    return row;
  }
  async listSlotExceptions(clinicId: string, branchIds: string[], doctorId?: string, actorId?: string) {
    const query = this.connection("treatment_slot_exceptions as request")
      .join("patients as patient", "patient.id", "request.patient_id")
      .leftJoin("users as decision_actor", function () { this.on("decision_actor.id", "=", "request.decided_by").andOn("decision_actor.clinic_id", "=", "request.clinic_id"); })
      .select("request.*", "patient.full_name as patient_name", "patient.file_number", "decision_actor.display_name as decision_actor_name")
      .where("request.clinic_id", clinicId).whereIn("request.branch_id", branchIds);
    if (doctorId) query.where("request.doctor_id", doctorId);
    if (actorId) query.where("request.requested_by", actorId);
    return query.orderBy("request.created_at", "desc").limit(100);
  }
  async treatmentSessionItem(clinicId: string, patientId: string, itemId: string) {
    return this.connection("treatment_plan_items as item")
      .join("treatment_plans as plan", function () { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id"); })
      .select("item.id", "item.execution_status", "plan.id as plan_id", "plan.version", "plan.status")
      .where({ "item.clinic_id": clinicId, "item.id": itemId, "plan.patient_id": patientId }).first();
  }
  async waitlistById(clinicId: string, id: string) { return this.connection("appointment_waitlist_requests").where({ clinic_id: clinicId, id }).first(); }
  async lockWaitlist(clinicId: string, id: string) { return this.connection("appointment_waitlist_requests").where({ clinic_id: clinicId, id }).forUpdate().first(); }
  async completeWaitlist(clinicId: string, id: string, version: number, actor: string, appointmentId: string, now: Date) {
    const [row] = await this.connection("appointment_waitlist_requests").where({ clinic_id: clinicId, id, version }).whereIn("status", ["OPEN", "OFFERED"]).update({ status: "BOOKED", booked_appointment_id: appointmentId, closed_by: actor, closed_at: now, version: version + 1 }).returning("*");
    if (!row) return null;
    await this.connection("appointment_waitlist_contact_history").insert({ clinic_id: clinicId, waitlist_request_id: id, actor_user_id: actor, action: "BOOKED", safe_note: null, occurred_at: now });
    await this.audit(clinicId, actor, "WAITLIST_BOOKED", "APPOINTMENT_WAITLIST", id, { appointmentId, fromVersion: version, toVersion: version + 1 });
    return row;
  }
  async followUpById(clinicId: string, id: string) { return this.connection("follow_up_tasks").where({ clinic_id: clinicId, id }).first(); }
  async followUpByLinkedAppointment(clinicId: string, appointmentId: string) { return this.connection("follow_up_tasks").where({ clinic_id: clinicId, linked_appointment_id: appointmentId }).first(); }
  async activeOrthodonticCase(clinicId: string, patientId: string) { return this.connection("orthodontic_cases").where({ clinic_id: clinicId, patient_id: patientId, status: "ACTIVE" }).first(); }
  async lockActiveOrthodonticCase(clinicId: string, patientId: string) { return this.connection("orthodontic_cases").where({ clinic_id: clinicId, patient_id: patientId, status: "ACTIVE" }).forUpdate().first(); }

  async lockOrthodonticCaseForVisit(clinicId: string, patientId: string) {
    return this.connection("orthodontic_cases")
      .where({ clinic_id: clinicId, patient_id: patientId })
      .orderByRaw("CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END")
      .orderBy("created_at", "desc").orderBy("id", "desc").forUpdate().first();
  }

  async openVisitRequiringOrthodonticCase(clinicId: string, orthodonticCase: Row) {
    // The caller holds the live responsible-Doctor lock also used by visit
    // start/resume/finish, followed by the case lock. Do not acquire other
    // appointment locks here in the opposite order.
    const explicitlyLinked = await this.connection("visits as v")
      .join("appointments as a", function () {
        this.on("a.id", "v.appointment_id").andOn("a.clinic_id", "v.clinic_id");
      })
      .where({ "v.clinic_id": clinicId, "v.patient_id": orthodonticCase.patient_id, "v.status": "DRAFT" })
      .andWhere(function () {
        this.where("v.reviewed_case_id", orthodonticCase.id)
          .orWhere("v.id", orthodonticCase.source_visit_id ?? null)
          .orWhereExists(function () {
            this.select(1).from("treatment_plans as p")
              .where("p.id", orthodonticCase.treatment_plan_id ?? null)
              .whereRaw("?? = ??", ["p.clinic_id", "v.clinic_id"])
              .whereRaw("?? = ??", ["p.patient_id", "v.patient_id"])
              .whereRaw("?? = ??", ["p.source_visit_id", "v.id"]);
          })
          .orWhereExists(function () {
            this.select(1).from("orthodontic_follow_up_notes as n")
              .whereRaw("?? = ??", ["n.visit_id", "v.id"]).whereRaw("?? = ??", ["n.clinic_id", "v.clinic_id"])
              .where("n.case_id", orthodonticCase.id);
          })
          .orWhere(function () {
            this.where("a.purpose", "ORTHODONTIC_FOLLOW_UP")
              .where("a.doctor_id", orthodonticCase.responsible_doctor_id)
              .where("a.branch_id", orthodonticCase.origin_branch_id);
          });
      })
      .select("v.id").orderBy("v.started_at").orderBy("v.id").first();
    if (explicitlyLinked || orthodonticCase.source_visit_id) return explicitlyLinked;

    // Pre-87 cases did not persist the creation appointment/Visit. A matching
    // old examination is only potentially related, never proven authorship.
    // The creation endpoint requires an already committed, server-generated
    // appointment ID. A later-created appointment therefore cannot have been
    // its source. Do not compare Visit/app timestamps: start may race creation.
    // A later Visit on a prebooked appointment remains ambiguous (fail closed).
    const unresolved = await this.connection("visits as v")
      .join("appointments as a", function () {
        this.on("a.id", "v.appointment_id").andOn("a.clinic_id", "v.clinic_id")
          .andOn("a.patient_id", "v.patient_id").andOn("a.doctor_id", "v.doctor_id")
          .andOn("a.branch_id", "v.branch_id");
      })
      .where({ "v.clinic_id": clinicId, "v.patient_id": orthodonticCase.patient_id,
        "v.doctor_id": orthodonticCase.responsible_doctor_id,
        "v.branch_id": orthodonticCase.origin_branch_id, "v.status": "DRAFT" })
      .whereIn("a.purpose", ["DENTAL_EXAM", "ORTHODONTIC_EXAM"])
      .whereExists(function () {
        // Compare stored timestamps in PostgreSQL: JS Date drops microseconds.
        this.select(1).from("orthodontic_cases as legacy_case")
          .where({ "legacy_case.id": orthodonticCase.id, "legacy_case.clinic_id": clinicId })
          .whereRaw("?? <= ??", ["a.created_at", "legacy_case.created_at"]);
      })
      .select("v.id").orderBy("a.created_at").orderBy("v.id").first();
    return unresolved ? { ...unresolved, legacyAmbiguous: true } : undefined;
  }

  async authorizedBlockingVisitAppointment(clinicId: string, visitId: string, userId: string, branchIds: string[]) {
    // The case transition already owns the Doctor and case locks. Read the
    // exact target's live grants without acquiring a second appointment lock.
    const target = await this.authorizedDoctorVisitTarget(clinicId, visitId, userId, [
      ["visits.view"], ["visits.complete"], ["patients.view"],
    ])
      .whereIn("authorized_target.branch_id", branchIds)
      .where("authorized_target.status", "DRAFT")
      .whereNull("authorized_appointment.outcome")
      .first("authorized_target.appointment_id");
    return target?.appointment_id as string | undefined;
  }
  async activeTreatmentPlan(clinicId: string, patientId: string) { return this.connection("treatment_plans").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("status", ["PROPOSED", "IN_PROGRESS"]).first(); }
  async lockActiveTreatmentPlan(clinicId: string, patientId: string) { return this.connection("treatment_plans").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("status", ["PROPOSED", "IN_PROGRESS"]).forUpdate().first(); }
  async recordCaseContextReview(clinicId: string, visitId: string, expectedVersion: number, actor: string, reviewedAt: Date, orthodonticCase: Row, treatmentPlan: Row | null) {
    const nextVersion = expectedVersion + 1;
    const [row] = await this.connection("visits").where({ clinic_id: clinicId, id: visitId, status: "DRAFT", version: expectedVersion }).update({
      case_context_reviewed_at: reviewedAt,
      case_context_reviewed_by: actor,
      reviewed_case_id: orthodonticCase.id,
      reviewed_case_version: orthodonticCase.version,
      reviewed_plan_id: treatmentPlan?.id ?? null,
      reviewed_plan_version: treatmentPlan?.version ?? null,
      case_context_visit_version: nextVersion,
      version: nextVersion,
    }).returning("id");
    if (!row) return null;
    await this.audit(clinicId, actor, "ORTHODONTIC_CASE_CONTEXT_REVIEWED", "VISIT", visitId, { visitVersion: nextVersion, caseId: orthodonticCase.id, caseVersion: orthodonticCase.version, planId: treatmentPlan?.id ?? null, planVersion: treatmentPlan?.version ?? null });
    return this.visitById(clinicId, visitId);
  }
  async appointmentLocalTimeMinutes(clinicId: string, appointmentId: string) { const row=await this.connection("appointments as appointment").select(this.connection.raw("extract(hour from appointment.planned_start_at AT TIME ZONE clinic.timezone)::integer * 60 + extract(minute from appointment.planned_start_at AT TIME ZONE clinic.timezone)::integer AS minute")).join("clinics as clinic","clinic.id","appointment.clinic_id").where({"appointment.clinic_id":clinicId,"appointment.id":appointmentId}).first();return row?.minute==null?null:Number(row.minute); }
  private eligibleAssigneeQuery(clinicId: string, branchId: string, specialization: string) { return this.connection("call_center_specialization_assignments as assignment").select("assignment.employee_id").join("employees as employee",function joinEmployee(){this.on("employee.id","=","assignment.employee_id").andOn("employee.clinic_id","=","assignment.clinic_id");}).join("users as account",function joinUser(){this.on("account.id","=","employee.user_id").andOn("account.clinic_id","=","employee.clinic_id");}).join("employee_branches as work_branch",function joinWorkBranch(){this.on("work_branch.employee_id","=","employee.id").andOn("work_branch.clinic_id","=","employee.clinic_id");}).join("user_branches as access_branch",function joinAccessBranch(){this.on("access_branch.user_id","=","account.id").andOn("access_branch.clinic_id","=","account.clinic_id");}).join("user_roles as user_role",function joinUserRole(){this.on("user_role.user_id","=","account.id").andOn("user_role.clinic_id","=","account.clinic_id");}).join("roles as role",function joinRole(){this.on("role.id","=","user_role.role_id").andOn("role.clinic_id","=","user_role.clinic_id");}).join("role_permissions as role_permission",function joinRolePermission(){this.on("role_permission.role_id","=","role.id").andOn("role_permission.clinic_id","=","role.clinic_id");}).join("permissions as permission",function joinPermission(){this.on("permission.id","=","role_permission.permission_id");}).where({"assignment.clinic_id":clinicId,"assignment.branch_id":branchId,"assignment.specialization":specialization,"employee.employment_status":"ACTIVE","account.status":"ACTIVE","work_branch.branch_id":branchId,"access_branch.branch_id":branchId,"role.code":"CALL_CENTER","permission.code":"followups.manage","permission.is_active":true}); }
  async eligiblePrimaryAssignee(clinicId: string, branchId: string, specialization: string) { return this.eligibleAssigneeQuery(clinicId,branchId,specialization).first(); }
  async isEligibleAssignee(clinicId:string,branchId:string,_specialization:string,employeeId:string){return Boolean(await this.connection("employees as employee").join("users as account",function(){this.on("account.id","=","employee.user_id").andOn("account.clinic_id","=","employee.clinic_id");}).join("employee_branches as work_branch",function(){this.on("work_branch.employee_id","=","employee.id").andOn("work_branch.clinic_id","=","employee.clinic_id");}).join("user_branches as access_branch",function(){this.on("access_branch.user_id","=","account.id").andOn("access_branch.clinic_id","=","account.clinic_id");}).join("user_roles as user_role",function(){this.on("user_role.user_id","=","account.id").andOn("user_role.clinic_id","=","account.clinic_id");}).join("roles as role",function(){this.on("role.id","=","user_role.role_id").andOn("role.clinic_id","=","user_role.clinic_id");}).join("role_permissions as role_permission",function(){this.on("role_permission.role_id","=","role.id").andOn("role_permission.clinic_id","=","role.clinic_id");}).join("permissions as permission","permission.id","role_permission.permission_id").where({"employee.clinic_id":clinicId,"employee.id":employeeId,"employee.employment_status":"ACTIVE","account.status":"ACTIVE","work_branch.branch_id":branchId,"access_branch.branch_id":branchId,"role.code":"CALL_CENTER","permission.code":"followups.manage","permission.is_active":true}).first());}
  async createReceptionFollowUp(input: Row) { const [row]=await this.connection("follow_up_tasks").insert(input).returning("*");await this.audit(input.clinic_id,input.created_by,"FOLLOW_UP_REQUESTED","FOLLOW_UP_TASK",row.id,{branchId:input.branch_id,specialization:input.specialization,assignedEmployeeId:input.assigned_employee_id});return row; }
  async reassignFollowUp(clinicId:string,id:string,employeeId:string|null,actor:string){const [row]=await this.connection("follow_up_tasks").where({clinic_id:clinicId,id}).update({assigned_employee_id:employeeId}).returning("*");if(row)await this.audit(clinicId,actor,"FOLLOW_UP_REASSIGNED","FOLLOW_UP_TASK",id,{assignedEmployeeId:employeeId});return row??null;}
  async reopenFollowUp(clinicId:string,id:string,actor:string,reason:string){
    const [row]=await this.connection("follow_up_tasks").where({clinic_id:clinicId,id,status:"COMPLETED"}).update({status:"OPEN",completed_by:null,completed_at:null}).returning("*");
    if(row){
      await this.audit(clinicId,actor,"FOLLOW_UP_REOPENED","FOLLOW_UP_TASK",id,{reason,linkedAppointmentId:row.linked_appointment_id});
      if(row.orthodontic_case_id&&reason==="NO_SHOW")await this.recordOperationalOrthodonticProgress(clinicId,row.orthodontic_case_id,"FOLLOW_UP_MISSED",actor,"FOLLOW_UP_REOPENED_NO_SHOW");
    }
    return row??null;
  }
  async createNoShowFollowUp(input: Row) {
    let row: Row | undefined;
    try {
      [row] = await this.connection("follow_up_tasks").insert(input).returning("*");
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
    }
    if (row) {
      await this.audit(input.clinic_id, input.created_by, "FOLLOW_UP_CREATED", "FOLLOW_UP_TASK", row.id, {
        sourceAppointmentId: input.source_appointment_id,
        reasonType: "NO_SHOW",
      });
      if(input.orthodontic_case_id)await this.recordOperationalOrthodonticProgress(input.clinic_id,input.orthodontic_case_id,"FOLLOW_UP_MISSED",input.created_by,"APPOINTMENT_NO_SHOW");
      return row;
    }
    return this.connection("follow_up_tasks")
      .where({ clinic_id: input.clinic_id, source_appointment_id: input.source_appointment_id })
      .first();
  }
  async createLeftBeforeSeenFollowUp(input: Row) {
    let row: Row | undefined;
    try { [row] = await this.connection("follow_up_tasks").insert(input).returning("*"); }
    catch (error) { if ((error as { code?: string }).code !== "23505") throw error; }
    if (row) { await this.audit(input.clinic_id, input.created_by, "FOLLOW_UP_CREATED", "FOLLOW_UP_TASK", row.id, { sourceAppointmentId: input.source_appointment_id, reasonType: "LEFT_BEFORE_SEEN" }); return row; }
    return this.connection("follow_up_tasks").where({ clinic_id: input.clinic_id, source_appointment_id: input.source_appointment_id }).first();
  }
  async appointmentArrivalAt(clinicId: string, appointmentId: string) { return (await this.connection("appointment_history").select("created_at").where({ clinic_id: clinicId, appointment_id: appointmentId, event_type: "CHECKED_IN" }).orderBy("created_at", "asc").first())?.created_at as Date | undefined; }
  async communication(clinicId: string, appointmentId: string) { return this.connection("appointment_communications").where({ clinic_id: clinicId, appointment_id: appointmentId }).first(); }
  async setCommunication(input: Row) { const [row] = await this.connection("appointment_communications").insert(input).onConflict("appointment_id").merge({ status: input.status, note: input.note, updated_by: input.updated_by, updated_at: input.updated_at }).returning("*"); await this.audit(input.clinic_id, input.updated_by, "APPOINTMENT_COMMUNICATION_UPDATED", "APPOINTMENT", input.appointment_id, { status: input.status }); return row; }
  async createContactAttempt(input: Row, actorUserId: string) {
    const [created] = await this.connection("contact_attempts").insert(input).onConflict("id").ignore().returning("*");
    if (!created) return this.connection("contact_attempts").where({ clinic_id: input.clinic_id, patient_id: input.patient_id, id: input.id }).first();
    const row = created;
    if (input.follow_up_task_id) await this.connection("follow_up_tasks").where({ clinic_id: input.clinic_id, id: input.follow_up_task_id, status: "OPEN" }).update({ status: "IN_PROGRESS" });
    await this.audit(input.clinic_id, actorUserId, "CONTACT_ATTEMPT_RECORDED", input.follow_up_task_id ? "FOLLOW_UP_TASK" : "PATIENT", input.follow_up_task_id ?? input.patient_id, { channel: input.channel, result: input.result, appointmentId: input.appointment_id ?? null });
    return row;
  }
  async completeFollowUp(clinicId: string, id: string, actor: string, linkedAppointmentId: string | null, now: Date) {
    const [row] = await this.connection("follow_up_tasks").where({ clinic_id: clinicId, id }).whereIn("status", ["OPEN", "IN_PROGRESS"]).update({ status: "COMPLETED", linked_appointment_id: linkedAppointmentId, completed_by: actor, completed_at: now }).returning("*");
    if (row) {
      await this.audit(clinicId, actor, "FOLLOW_UP_COMPLETED", "FOLLOW_UP_TASK", id, { linkedAppointmentId });
      if(row.orthodontic_case_id&&linkedAppointmentId)await this.recordOperationalOrthodonticProgress(clinicId,row.orthodontic_case_id,"FOLLOW_UP_SCHEDULED",actor,"FOLLOW_UP_BOOKED");
    }
    return row ?? null;
  }

  private async recordOperationalOrthodonticProgress(clinicId:string,caseId:string,clinicalProgressStatus:"FOLLOW_UP_SCHEDULED"|"FOLLOW_UP_MISSED",actor:string,reason:string){
    const [row]=await this.connection("orthodontic_cases")
      .where({clinic_id:clinicId,id:caseId,status:"ACTIVE"})
      .whereNot({clinical_progress_status:clinicalProgressStatus})
      .update({clinical_progress_status:clinicalProgressStatus,version:this.connection.raw("version + 1"),updated_at:this.connection.fn.now()})
      .returning(["id","version"]);
    if(row)await this.audit(clinicId,actor,"ORTHODONTIC_CASE_PROGRESS_CHANGED","ORTHODONTIC_CASE",caseId,{toVersion:Number(row.version),clinicalProgressStatus,lifecycleStatus:"ACTIVE",reason});
  }

  async expenseCategories(clinicId: string) { return this.connection("expense_categories").select("id", "name", "status").where({ clinic_id: clinicId, status: "ACTIVE" }).orderBy("name"); }
  async expenseCategory(clinicId: string, id: string) { return this.connection("expense_categories").select("id", "name").where({ clinic_id: clinicId, id, status: "ACTIVE" }).first(); }

  async accountSummary(clinicId: string, patientId: string) {
    const balance = await this.connection("patient_financial_balances").select("effective_charges as charges", "net_paid as payments", "outstanding_amount as remaining").where({ clinic_id: clinicId, patient_id: patientId }).first();
    return { charges: money(balance?.charges), payments: money(balance?.payments), remaining: money(balance?.remaining) };
  }
  async expenseByKey(clinicId: string, key: string) { return this.connection("expenses").where({ clinic_id: clinicId, idempotency_key: key }).first(); }
  async cashMovementByKey(clinicId: string, key: string) { return this.connection("cash_movements").where({ clinic_id: clinicId, idempotency_key: key }).first(); }
  async createExpense(input: Row) { const [row] = await this.connection("expenses").insert(input).returning("*"); await this.audit(input.clinic_id, input.created_by, "EXPENSE_POSTED", "EXPENSE", row.id, { amount: money(row.amount), method: row.method, branchId: row.branch_id }); return row; }
  nextFinanceReference(clinicId: string, type: Extract<FinanceReferenceType, "EXP" | "CSH">) { return nextFinanceReference(this.connection, clinicId, type); }
  async createCashMovement(input: Row) { const [row] = await this.connection("cash_movements").insert(input).returning("*"); await this.audit(input.clinic_id, input.created_by, "CASH_MOVEMENT_POSTED", "CASH_MOVEMENT", row.id, { amount: money(row.amount), direction: row.direction, branchId: row.branch_id }); return row; }
  async financeRecord(clinicId: string, table: "payments" | "expenses" | "cash_movements", id: string) { return this.connection(table).where({ clinic_id: clinicId, id }).first(); }
  async reverseFinance(input: { clinicId: string; actor: string; table: "payments" | "expenses" | "cash_movements"; reversalTable: "payment_reversals" | "expense_reversals" | "cash_movement_reversals"; foreignKey: string; id: string; reason: string; action: string; reversedAt: Date }) {
    const [row] = await this.connection(input.table).where({ clinic_id: input.clinicId, id: input.id, status: "POSTED" }).update({ status: "REVERSED" }).returning("*");
    if (!row) return null;
    await this.connection(input.reversalTable).insert({ clinic_id: input.clinicId, [input.foreignKey]: input.id, reason: input.reason, reversed_by: input.actor, reversed_at: input.reversedAt });
    await this.audit(input.clinicId, input.actor, input.action, input.table.slice(0, -1).toUpperCase(), input.id, { amount: money(row.amount), branchId: row.branch_id });
    return row;
  }
  async financeList(clinicId: string, table: "payments" | "expenses" | "cash_movements", start: Date, end: Date, branchIds: string[], search?: string) {
    const query = this.connection(table).select(`${table}.*`, "users.display_name as actor_name").join("users", "users.id", `${table}.created_by`).where(`${table}.clinic_id`, clinicId).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end);
    query.whereIn(`${table}.branch_id`, branchIds);
    if (table === "payments") {
      query.select("patients.full_name as patient_name", "patients.file_number")
        .select(this.connection.raw(`COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'chargeId', allocation.charge_id,
            'serviceName', charge.service_name_snapshot,
            'amount', allocation.amount,
            'refunded', COALESCE((SELECT sum(refund_allocation.amount) FROM refund_allocations refund_allocation JOIN refunds refund ON refund.id = refund_allocation.refund_id AND refund.status = 'POSTED' WHERE refund_allocation.payment_allocation_id = allocation.id), 0)
          ) ORDER BY charge.finalized_at)
          FROM payment_allocations allocation
          JOIN charges charge ON charge.id = allocation.charge_id AND charge.clinic_id = allocation.clinic_id
          WHERE allocation.clinic_id = payments.clinic_id AND allocation.payment_id = payments.id
        ), '[]'::jsonb) AS allocations`))
        .select(this.connection.raw(`COALESCE((
          SELECT jsonb_agg(jsonb_build_object('reference', refund.reference_number, 'amount', refund.amount, 'reason', refund.reason, 'occurredAt', refund.occurred_at) ORDER BY refund.occurred_at)
          FROM refunds refund WHERE refund.clinic_id = payments.clinic_id AND refund.payment_id = payments.id AND refund.status = 'POSTED'
        ), '[]'::jsonb) AS refunds`))
        .select(this.connection.raw(`(
          SELECT jsonb_build_object('reason', reversal.reason, 'occurredAt', reversal.reversed_at, 'actorName', actor.display_name)
          FROM payment_reversals reversal JOIN users actor ON actor.id = reversal.reversed_by
          WHERE reversal.clinic_id = payments.clinic_id AND reversal.payment_id = payments.id
        ) AS reversal`))
        .join("patients", "patients.id", "payments.patient_id");
      if (search) query.andWhere((builder) => builder.whereILike("patients.full_name", `%${search}%`).orWhereILike("patients.file_number", `%${search}%`).orWhereILike("payments.reference_number", `%${search}%`).orWhereILike("payments.external_reference", `%${search}%`));
    }
    if (table === "expenses") query.select("expense_categories.name as category_name").join("expense_categories", "expense_categories.id", "expenses.category_id");
    return query.orderBy("occurred_at", "desc");
  }
  async dailySummary(clinicId: string, branchId: string, start: Date, end: Date, businessDate: string) {
    const queries = [
      this.connection("charges as charge").leftJoin("visits as visit", "visit.id", "charge.visit_id").leftJoin("treatment_payment_terms as treatment_term", "treatment_term.id", "charge.treatment_payment_term_id").leftJoin("treatment_billing_units as treatment_unit", "treatment_unit.id", "treatment_term.billing_unit_id").where({ "charge.clinic_id": clinicId, "charge.status": "ACTIVE" }).andWhereRaw("coalesce(visit.branch_id, treatment_unit.branch_id) = ?", [branchId]).andWhere("charge.finalized_at", ">=", start).andWhere("charge.finalized_at", "<", end).sum({ total: "charge.amount" }).first(),
      this.connection("payments").select("method").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).groupBy("method"),
      this.connection("payment_reversals as reversal").select("payment.method").sum({ total: "payment.amount" }).join("payments as payment", function joinPayment() { this.on("payment.id", "=", "reversal.payment_id").andOn("payment.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "payment.branch_id": branchId }).andWhere("reversal.reversed_at", ">=", start).andWhere("reversal.reversed_at", "<", end).groupBy("payment.method"),
      this.connection("patient_credits").select("method").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, status: "POSTED" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).groupBy("method"),
      this.connection("patient_credit_applications").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
      this.connection("expenses").select("method").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).groupBy("method"),
      this.connection("expense_reversals as reversal").select("expense.method").sum({ total: "expense.amount" }).join("expenses as expense", function joinExpense() { this.on("expense.id", "=", "reversal.expense_id").andOn("expense.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "expense.branch_id": branchId }).andWhere("reversal.reversed_at", ">=", start).andWhere("reversal.reversed_at", "<", end).groupBy("expense.method"),
      this.connection("cash_movements").select("direction").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).groupBy("direction"),
      this.connection("cash_movement_reversals as reversal").select("movement.direction").sum({ total: "movement.amount" }).join("cash_movements as movement", function joinMovement() { this.on("movement.id", "=", "reversal.cash_movement_id").andOn("movement.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "movement.branch_id": branchId }).andWhere("reversal.reversed_at", ">=", start).andWhere("reversal.reversed_at", "<", end).groupBy("movement.direction"),
      this.connection("refunds").select("method").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, status: "POSTED" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).groupBy("method"),
      this.connection("patient_credit_refunds").select("method").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).groupBy("method"),
      this.connection("supplier_payments as supplier_payment")
        .select("supplier_payment.method")
        .sum({ total: "supplier_payment.amount" })
        .where({
          "supplier_payment.clinic_id": clinicId,
          "supplier_payment.branch_id": branchId,
          "supplier_payment.business_date": businessDate,
          "supplier_payment.record_origin": "ERP_V1",
        })
        .whereNotExists(function activeSupplierPayment() {
          this.select(1).from("supplier_payment_reversals as supplier_reversal")
            .whereRaw("supplier_reversal.clinic_id = supplier_payment.clinic_id")
            .whereRaw("supplier_reversal.supplier_payment_id = supplier_payment.id");
        })
        .groupBy("supplier_payment.method"),
      this.connection("supplier_payment_reversals as supplier_reversal")
        .select("supplier_payment.method")
        .sum({ total: "supplier_payment.amount" })
        .join("supplier_payments as supplier_payment", function joinSupplierPayment() {
          this.on("supplier_payment.id", "=", "supplier_reversal.supplier_payment_id")
            .andOn("supplier_payment.clinic_id", "=", "supplier_reversal.clinic_id");
        })
        .where({
          "supplier_reversal.clinic_id": clinicId,
          "supplier_payment.branch_id": branchId,
          "supplier_payment.business_date": businessDate,
        })
        .groupBy("supplier_payment.method"),
      this.connection("supplier_refunds as supplier_refund")
        .select("supplier_refund.method")
        .sum({ total: "supplier_refund.amount" })
        .where({
          "supplier_refund.clinic_id": clinicId,
          "supplier_refund.branch_id": branchId,
          "supplier_refund.business_date": businessDate,
        })
        .groupBy("supplier_refund.method"),
      this.connection("cash_days").where({ clinic_id: clinicId, branch_id: branchId, business_date: businessDate }).first(),
    ];
    const values: any[] = [];
    if ("isTransaction" in this.connection && this.connection.isTransaction) {
      for (const query of queries) values.push(await query);
    } else {
      values.push(...await Promise.all(queries));
    }
    const [
      charges,
      payments,
      paymentReversals,
      credits,
      creditApplications,
      expenses,
      expenseReversals,
      movements,
      movementReversals,
      refunds,
      creditRefunds,
      supplierPayments,
      supplierPaymentReversals,
      supplierRefunds,
      day,
    ] = values;
    const by = (rows: Row[], key: string, value: string) => money(rows.find((row) => row[key] === value)?.total);
    const paymentTotal = payments.reduce((sum: bigint, row: Row) => sum + BigInt(money(row.total).replace(".", "")), 0n);
    const creditTotal = credits.reduce((sum: bigint, row: Row) => sum + BigInt(money(row.total).replace(".", "")), 0n);
    const expenseTotal = expenses.reduce((sum: bigint, row: Row) => sum + BigInt(money(row.total).replace(".", "")), 0n);
    const opening = BigInt(money(day?.opening_cash).replace(".", ""));
    const cashRefunds = BigInt(by(refunds, "method", "CASH").replace(".", "")) + BigInt(by(creditRefunds, "method", "CASH").replace(".", ""));
    const cashSupplierPayments = moneyToCents(by(supplierPayments, "method", "CASH"));
    const cashSupplierRefunds = moneyToCents(by(supplierRefunds, "method", "CASH"));
    const expected = calculateExpectedCashCents({
      opening,
      cashPayments: moneyToCents(by(payments, "method", "CASH")),
      cashCredits: moneyToCents(by(credits, "method", "CASH")),
      cashMovementIn: moneyToCents(by(movements, "direction", "IN")),
      cashExpenseReversals: moneyToCents(by(expenseReversals, "method", "CASH")),
      cashMovementOutReversals: moneyToCents(by(movementReversals, "direction", "OUT")),
      cashSupplierRefunds,
      cashExpenses: moneyToCents(by(expenses, "method", "CASH")),
      cashRefunds,
      cashPaymentReversals: moneyToCents(by(paymentReversals, "method", "CASH")),
      cashMovementOut: moneyToCents(by(movements, "direction", "OUT")),
      cashMovementInReversals: moneyToCents(by(movementReversals, "direction", "IN")),
      cashSupplierPayments,
    });
    const fmt = (cents: bigint) => `${cents < 0n ? "-" : ""}${String(cents < 0n ? -cents : cents).padStart(3, "0").slice(0, -2)}.${String(cents < 0n ? -cents : cents).padStart(2, "0").slice(-2)}`;
    const refundTotal = refunds.reduce((sum: bigint, row: Row) => sum + BigInt(money(row.total).replace(".", "")), 0n);
    const creditRefundTotal = creditRefunds.reduce((sum: bigint, row: Row) => sum + BigInt(money(row.total).replace(".", "")), 0n);
    const supplierPaymentTotal = supplierPayments.reduce((sum: bigint, row: Row) => sum + moneyToCents(row.total), 0n);
    const supplierRefundTotal = supplierRefunds.reduce((sum: bigint, row: Row) => sum + moneyToCents(row.total), 0n);
    return {
      businessDate,
      charges: money(charges?.total),
      payments: fmt(paymentTotal),
      prepayments: fmt(creditTotal),
      moneyReceived: fmt(paymentTotal + creditTotal),
      creditApplied: money(creditApplications?.total),
      refunds: fmt(refundTotal),
      creditRefunds: fmt(creditRefundTotal),
      paymentMethods: { CASH: by(payments, "method", "CASH"), CARD: by(payments, "method", "CARD"), INSTAPAY: by(payments, "method", "INSTAPAY"), BANK_TRANSFER: by(payments, "method", "BANK_TRANSFER"), ELECTRONIC_WALLET: by(payments, "method", "ELECTRONIC_WALLET") },
      prepaymentMethods: { CASH: by(credits, "method", "CASH"), CARD: by(credits, "method", "CARD"), INSTAPAY: by(credits, "method", "INSTAPAY"), BANK_TRANSFER: by(credits, "method", "BANK_TRANSFER"), ELECTRONIC_WALLET: by(credits, "method", "ELECTRONIC_WALLET") },
      supplierPayments: centsToMoney(supplierPaymentTotal),
      supplierPaymentMethods: { CASH: by(supplierPayments, "method", "CASH"), CARD: by(supplierPayments, "method", "CARD"), INSTAPAY: by(supplierPayments, "method", "INSTAPAY"), BANK_TRANSFER: by(supplierPayments, "method", "BANK_TRANSFER"), ELECTRONIC_WALLET: by(supplierPayments, "method", "ELECTRONIC_WALLET") },
      cashSupplierPayments: centsToMoney(cashSupplierPayments),
      supplierRefunds: centsToMoney(supplierRefundTotal),
      cashSupplierRefunds: centsToMoney(cashSupplierRefunds),
      cashSupplierPaymentReversals: by(supplierPaymentReversals, "method", "CASH"),
      expenses: fmt(expenseTotal),
      cashExpenses: by(expenses, "method", "CASH"),
      cashPrepayments: by(credits, "method", "CASH"),
      cashRefunds: fmt(cashRefunds),
      cashPaymentReversals: by(paymentReversals, "method", "CASH"),
      cashMovementIn: by(movements, "direction", "IN"),
      cashMovementOut: by(movements, "direction", "OUT"),
      openingCash: money(day?.opening_cash),
      expectedPhysicalCash: fmt(expected),
      cashDay: day ? { status: day.status, actualCountedCash: day.actual_counted_cash ? money(day.actual_counted_cash) : null, variance: day.variance ? money(day.variance) : null, version: day.version } : null,
    };
  }
  async latestFinancialTransactions(clinicId: string, branchIds: string[], limit = 5) {
    if (!branchIds.length) return [];
    const c = this.connection;
    const patientColumns = (type: string, table: string, occurredAt = "occurred_at", persistedStatus = false, hasMethod = true) => [
      c.raw("?::text as type", [type]), `${table}.id`, `${table}.reference_number as reference`, `${table}.amount`, hasMethod ? `${table}.method` : c.raw("null::text as method"),
      persistedStatus ? `${table}.status` : c.raw("'POSTED'::text as status"), `${table}.${occurredAt} as occurredAt`, `${table}.branch_id as branchId`,
      "patient.id as patientId", "patient.full_name as patientName", "patient.file_number as fileNumber", c.raw("null::text as payee"), c.raw("null::text as reason"),
    ];
    const patientEvent = (tableName: string, alias: string, type: string, persistedStatus = false, hasMethod = true) =>
      c(`${tableName} as ${alias}`).select(patientColumns(type, alias, "occurred_at", persistedStatus, hasMethod))
        .join("patients as patient", function joinPatient() { this.on("patient.id", "=", `${alias}.patient_id`).andOn("patient.clinic_id", "=", `${alias}.clinic_id`); })
        .where(`${alias}.clinic_id`, clinicId).whereIn(`${alias}.branch_id`, branchIds);
    const payments = patientEvent("payments", "payment", "PAYMENT", true);
    const credits = patientEvent("patient_credits", "credit", "PREPAYMENT", true);
    const applications = patientEvent("patient_credit_applications", "application", "CREDIT_APPLICATION", false, false);
    const refunds = patientEvent("refunds", "refund", "REFUND", true);
    const creditRefunds = patientEvent("patient_credit_refunds", "creditRefund", "CREDIT_REFUND");
    const reversals = c("payment_reversals as reversal")
      .select(c.raw("'PAYMENT_REVERSAL'::text as type"), "reversal.id", "reversal.reference_number as reference", "payment.amount", "payment.method", c.raw("'POSTED'::text as status"), "reversal.reversed_at as occurredAt", "payment.branch_id as branchId", "patient.id as patientId", "patient.full_name as patientName", "patient.file_number as fileNumber", c.raw("null::text as payee"), "reversal.reason")
      .join("payments as payment", function joinPayment() { this.on("payment.id", "=", "reversal.payment_id").andOn("payment.clinic_id", "=", "reversal.clinic_id"); })
      .join("patients as patient", function joinPatient() { this.on("patient.id", "=", "payment.patient_id").andOn("patient.clinic_id", "=", "payment.clinic_id"); })
      .where("reversal.clinic_id", clinicId).whereIn("payment.branch_id", branchIds);
    const expenses = c("expenses as expense")
      .select(c.raw("'EXPENSE'::text as type"), "expense.id", "expense.reference_number as reference", "expense.amount", "expense.method", "expense.status", "expense.occurred_at as occurredAt", "expense.branch_id as branchId", c.raw("null::uuid as \"patientId\""), c.raw("null::text as \"patientName\""), c.raw("null::text as \"fileNumber\""), "expense.paid_to as payee", "expense.description as reason")
      .where("expense.clinic_id", clinicId).whereIn("expense.branch_id", branchIds);
    const cash = c("cash_movements as movement")
      .select(c.raw("'CASH_MOVEMENT'::text as type"), "movement.id", "movement.reference_number as reference", "movement.amount", c.raw("'CASH'::text as method"), "movement.status", "movement.occurred_at as occurredAt", "movement.branch_id as branchId", c.raw("null::uuid as \"patientId\""), c.raw("null::text as \"patientName\""), c.raw("null::text as \"fileNumber\""), c.raw("null::text as payee"), "movement.reason")
      .where("movement.clinic_id", clinicId).whereIn("movement.branch_id", branchIds);
    const transactions = c.unionAll([payments, credits, applications, refunds, creditRefunds, reversals, expenses, cash], true);
    return c.from(transactions.as("transactions")).select("*").orderBy("occurredAt", "desc").orderBy("id", "desc").limit(limit);
  }
  private async lockSharedDoctorMutationAuthorization(
    clinicId: string,
    branchId: string,
    userId: string,
    permissionGroups: string[][],
  ) {
    const query = this.connection("branches as shared_authorized_branch")
      .join("user_roles as shared_authorized_user_role", function joinUserRole() {
        this.onVal("shared_authorized_user_role.user_id", "=", userId)
          .andOn("shared_authorized_user_role.clinic_id", "=", "shared_authorized_branch.clinic_id");
      })
      .join("roles as shared_authorized_role", function joinRole() {
        this.on("shared_authorized_role.id", "=", "shared_authorized_user_role.role_id")
          .andOn("shared_authorized_role.clinic_id", "=", "shared_authorized_user_role.clinic_id")
          .andOnVal("shared_authorized_role.code", "=", "DOCTOR")
          .andOnVal("shared_authorized_role.is_active", "=", true);
      })
      .where({
        "shared_authorized_branch.clinic_id": clinicId,
        "shared_authorized_branch.id": branchId,
        "shared_authorized_branch.is_active": true,
      });
    const sharedLockTables = ["shared_authorized_branch", "shared_authorized_role"];
    permissionGroups.forEach((permissionCodes, index) => {
      const rolePermissionAlias = `shared_authorized_role_permission_${index}`;
      const permissionAlias = `shared_authorized_permission_${index}`;
      query
        .join(`role_permissions as ${rolePermissionAlias}`, function joinRolePermission() {
          this.on(`${rolePermissionAlias}.role_id`, "=", "shared_authorized_role.id")
            .andOn(`${rolePermissionAlias}.clinic_id`, "=", "shared_authorized_role.clinic_id");
        })
        .join(`permissions as ${permissionAlias}`, function joinPermission() {
          this.on(`${permissionAlias}.id`, "=", `${rolePermissionAlias}.permission_id`)
            .andOnVal(`${permissionAlias}.is_active`, "=", true);
        })
        .whereIn(`${permissionAlias}.code`, permissionCodes);
      sharedLockTables.push(rolePermissionAlias, permissionAlias);
    });
    query.comment("live_doctor_shared_authorization");
    return query
      .select("shared_authorized_branch.id")
      .forShare(...sharedLockTables)
      .first();
  }

  private lockAuthorizedBranchMutation(
    table: string,
    targetAlias: string,
    clinicId: string,
    id: string,
    userId: string,
    permissionCodes: string[],
    extraWhere: Row = {},
    allowedRoleCodes?: string[],
  ) {
    const branchAlias = `${targetAlias}_branch`;
    const userAlias = `${targetAlias}_user`;
    const userBranchAlias = `${targetAlias}_user_branch`;
    const userRoleAlias = `${targetAlias}_user_role`;
    const roleAlias = `${targetAlias}_role`;
    const rolePermissionAlias = `${targetAlias}_role_permission`;
    const permissionAlias = `${targetAlias}_permission`;
    return this.connection(`${table} as ${targetAlias}`)
      .join(`branches as ${branchAlias}`, function joinBranch() {
        this.on(`${branchAlias}.id`, "=", `${targetAlias}.branch_id`)
          .andOn(`${branchAlias}.clinic_id`, "=", `${targetAlias}.clinic_id`)
          .andOnVal(`${branchAlias}.is_active`, "=", true);
      })
      .join(`users as ${userAlias}`, function joinUser() {
        this.on(`${userAlias}.clinic_id`, "=", `${targetAlias}.clinic_id`)
          .andOnVal(`${userAlias}.id`, "=", userId)
          .andOnVal(`${userAlias}.status`, "=", "ACTIVE");
      })
      .join(`user_branches as ${userBranchAlias}`, function joinUserBranch() {
        this.on(`${userBranchAlias}.user_id`, "=", `${userAlias}.id`)
          .andOn(`${userBranchAlias}.clinic_id`, "=", `${targetAlias}.clinic_id`)
          .andOn(`${userBranchAlias}.branch_id`, "=", `${targetAlias}.branch_id`);
      })
      .join(`user_roles as ${userRoleAlias}`, function joinUserRole() {
        this.on(`${userRoleAlias}.user_id`, "=", `${userAlias}.id`)
          .andOn(`${userRoleAlias}.clinic_id`, "=", `${targetAlias}.clinic_id`);
      })
      .join(`roles as ${roleAlias}`, function joinRole() {
        this.on(`${roleAlias}.id`, "=", `${userRoleAlias}.role_id`)
          .andOn(`${roleAlias}.clinic_id`, "=", `${targetAlias}.clinic_id`)
          .andOnVal(`${roleAlias}.is_active`, "=", true);
      })
      .join(`role_permissions as ${rolePermissionAlias}`, function joinRolePermission() {
        this.on(`${rolePermissionAlias}.role_id`, "=", `${roleAlias}.id`)
          .andOn(`${rolePermissionAlias}.clinic_id`, "=", `${targetAlias}.clinic_id`);
      })
      .join(`permissions as ${permissionAlias}`, function joinPermission() {
        this.on(`${permissionAlias}.id`, "=", `${rolePermissionAlias}.permission_id`)
          .andOnVal(`${permissionAlias}.is_active`, "=", true);
      })
      .where({
        [`${targetAlias}.clinic_id`]: clinicId,
        [`${targetAlias}.id`]: id,
        ...Object.fromEntries(Object.entries(extraWhere).map(([key, value]) => [`${targetAlias}.${key}`, value])),
      })
      .whereIn(`${permissionAlias}.code`, permissionCodes)
      .modify((query) => {
        if (allowedRoleCodes?.length)
          query.whereIn(`${roleAlias}.code`, allowedRoleCodes);
      })
      .select(`${targetAlias}.*`)
      .comment("live_branch_mutation_authorization")
      .forUpdate([
        targetAlias,
        branchAlias,
        userAlias,
        userBranchAlias,
        userRoleAlias,
        roleAlias,
        rolePermissionAlias,
        permissionAlias,
      ])
      .first();
  }

  private authorizedDoctorVisitTarget(clinicId: string, visitId: string, userId: string, permissionGroups: string[][]) {
    const query = this.connection("visits as authorized_target")
      .join("appointments as authorized_appointment", function joinAppointment() {
        this.on("authorized_appointment.id", "=", "authorized_target.appointment_id")
          .andOn("authorized_appointment.clinic_id", "=", "authorized_target.clinic_id")
          .andOn("authorized_appointment.branch_id", "=", "authorized_target.branch_id")
          .andOn("authorized_appointment.doctor_id", "=", "authorized_target.doctor_id");
      })
      .where({ "authorized_target.clinic_id": clinicId, "authorized_target.id": visitId });
    this.applyLiveDoctorMutationAuthorization(query, "authorized_target", userId, permissionGroups);
    return query;
  }

  private applyLiveDoctorMutationAuthorization(
    query: Knex.QueryBuilder,
    targetAlias: string,
    userId: string,
    permissionGroups: string[][],
  ) {
    query
      .join("doctor_profiles as authorized_doctor", function joinDoctor() {
        this.on("authorized_doctor.id", "=", `${targetAlias}.doctor_id`)
          .andOn("authorized_doctor.clinic_id", "=", `${targetAlias}.clinic_id`)
          .andOnVal("authorized_doctor.status", "=", "ACTIVE");
      })
      .join("employees as authorized_employee", function joinEmployee() {
        this.on("authorized_employee.id", "=", "authorized_doctor.employee_id")
          .andOn("authorized_employee.clinic_id", "=", "authorized_doctor.clinic_id")
          .andOnVal("authorized_employee.employment_status", "=", "ACTIVE");
      })
      .join("users as authorized_user", function joinUser() {
        this.on("authorized_user.id", "=", "authorized_employee.user_id")
          .andOn("authorized_user.clinic_id", "=", "authorized_employee.clinic_id")
          .andOnVal("authorized_user.id", "=", userId)
          .andOnVal("authorized_user.status", "=", "ACTIVE");
      })
      .join("branches as authorized_branch", function joinBranch() {
        this.on("authorized_branch.id", "=", `${targetAlias}.branch_id`)
          .andOn("authorized_branch.clinic_id", "=", `${targetAlias}.clinic_id`)
          .andOnVal("authorized_branch.is_active", "=", true);
      })
      .join("user_branches as authorized_user_branch", function joinUserBranch() {
        this.on("authorized_user_branch.user_id", "=", "authorized_user.id")
          .andOn("authorized_user_branch.branch_id", "=", "authorized_branch.id")
          .andOn("authorized_user_branch.clinic_id", "=", "authorized_branch.clinic_id");
      })
      .join("employee_branches as authorized_employee_branch", function joinEmployeeBranch() {
        this.on("authorized_employee_branch.employee_id", "=", "authorized_employee.id")
          .andOn("authorized_employee_branch.branch_id", "=", "authorized_branch.id")
          .andOn("authorized_employee_branch.clinic_id", "=", "authorized_branch.clinic_id");
      })
      .join("user_roles as authorized_user_role", function joinUserRole() {
        this.on("authorized_user_role.user_id", "=", "authorized_user.id")
          .andOn("authorized_user_role.clinic_id", "=", "authorized_user.clinic_id");
      })
      .join("roles as authorized_role", function joinRole() {
        this.on("authorized_role.id", "=", "authorized_user_role.role_id")
          .andOn("authorized_role.clinic_id", "=", "authorized_user_role.clinic_id")
          .andOnVal("authorized_role.code", "=", "DOCTOR")
          .andOnVal("authorized_role.is_active", "=", true);
      });

    permissionGroups.forEach((permissionCodes, index) => {
      const rolePermissionAlias = `authorized_role_permission_${index}`;
      const permissionAlias = `authorized_permission_${index}`;
      query
        .join(`role_permissions as ${rolePermissionAlias}`, function joinRolePermission() {
          this.on(`${rolePermissionAlias}.role_id`, "=", "authorized_role.id")
            .andOn(`${rolePermissionAlias}.clinic_id`, "=", "authorized_role.clinic_id");
        })
        .join(`permissions as ${permissionAlias}`, function joinPermission() {
          this.on(`${permissionAlias}.id`, "=", `${rolePermissionAlias}.permission_id`)
            .andOnVal(`${permissionAlias}.is_active`, "=", true);
        })
        .whereIn(`${permissionAlias}.code`, permissionCodes);
    });
  }
  async audit(clinicId: string, actor: string, action: string, type: string, id: string, metadata: Row) { await this.connection("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actor, action, entity_type: type, entity_id: id, metadata: JSON.stringify(metadata) }); }
  private async history(clinicId: string, appointmentId: string, eventType: string, actor: string, input: Row) { await this.connection("appointment_history").insert({ clinic_id: clinicId, appointment_id: appointmentId, event_type: eventType, from_state: input.fromState, to_state: input.toState, old_doctor_id: input.oldDoctorId, new_doctor_id: input.newDoctorId, old_start_at: input.oldStartAt, new_start_at: input.newStartAt, reason: input.reason, actor_user_id: actor }); }
  private appointmentBase() {
    return this.connection("appointments")
      .select(
        "appointments.*", "patients.full_name as patient_name", "patients.file_number", "patients.phone",
        "employees.full_name as doctor_name", "doctor_profiles.specialty as doctor_specialty", "branches.name as branch_name",
        "appointment_communications.status as communication_status", "appointment_communications.note as communication_note",
        "follow_up_tasks.status as no_show_follow_up_status",
        "cancelled_users.display_name as cancelled_by_name",
        "no_show_users.display_name as no_show_by_name",
        this.connection.raw("(SELECT started_at FROM visits WHERE visits.clinic_id = appointments.clinic_id AND visits.appointment_id = appointments.id LIMIT 1) AS visit_started_at"),
        this.connection.raw("(SELECT ended_at FROM visits WHERE visits.clinic_id = appointments.clinic_id AND visits.appointment_id = appointments.id LIMIT 1) AS visit_ended_at"),
        this.connection.raw("(SELECT result FROM contact_attempts WHERE appointment_id = appointments.id OR follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC LIMIT 1) AS last_contact_result"),
        this.connection.raw("(SELECT occurred_at FROM contact_attempts WHERE appointment_id = appointments.id OR follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC LIMIT 1) AS last_contact_at"),
        this.connection.raw("(SELECT count(*)::integer FROM contact_attempts WHERE appointment_id = appointments.id AND result IN ('NO_ANSWER','BUSY')) AS failed_contact_attempt_count"),
        this.connection.raw("(SELECT count(*)::integer FROM contact_attempts WHERE appointment_id = appointments.id) AS contact_attempt_count"),
        this.connection.raw("(SELECT note FROM contact_attempts WHERE appointment_id = appointments.id ORDER BY occurred_at DESC, id DESC LIMIT 1) AS last_contact_note"),
        this.connection.raw("(SELECT next_retry_at FROM contact_attempts WHERE appointment_id = appointments.id ORDER BY occurred_at DESC, id DESC LIMIT 1) AS next_retry_at"),
        this.connection.raw("(SELECT staff.full_name FROM contact_attempts attempt JOIN employees staff ON staff.id=attempt.employee_id AND staff.clinic_id=attempt.clinic_id WHERE attempt.appointment_id=appointments.id ORDER BY attempt.occurred_at DESC, attempt.id DESC LIMIT 1) AS last_contact_actor"),
        this.connection.raw("(SELECT no_show_reason FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC LIMIT 1) AS no_show_reason"),
        this.connection.raw("(SELECT rebook_result FROM contact_attempts WHERE follow_up_task_id = follow_up_tasks.id ORDER BY occurred_at DESC LIMIT 1) AS rebook_result"),
        this.connection.raw("EXISTS (SELECT 1 FROM visits prior_visit WHERE prior_visit.clinic_id = appointments.clinic_id AND prior_visit.patient_id = appointments.patient_id AND prior_visit.status = 'COMPLETED' AND prior_visit.ended_at < appointments.planned_start_at) AS is_returning_patient"),
        this.connection.raw(`(SELECT jsonb_build_object(
          'id', exam.id, 'outcomeStatus', exam.outcome_status, 'feeAmount', exam.fee_amount,
          'chargeId', charge.id, 'paid', COALESCE(balance.net_paid, 0),
          'remaining', COALESCE(balance.outstanding_amount, 0)
        ) FROM patient_initial_examinations exam
        LEFT JOIN charges charge ON charge.initial_examination_id = exam.id AND charge.clinic_id = exam.clinic_id
        LEFT JOIN charge_financial_balances balance ON balance.id = charge.id AND balance.clinic_id = charge.clinic_id
        WHERE exam.clinic_id = appointments.clinic_id AND exam.patient_id = appointments.patient_id
          AND exam.outcome_status IN ('PENDING','COMPLETED')
        ORDER BY exam.created_at DESC LIMIT 1) AS initial_examination`),
      )
      .join("patients", function joinPatient() { this.on("patients.id", "=", "appointments.patient_id").andOn("patients.clinic_id", "=", "appointments.clinic_id"); })
      .join("doctor_profiles", function joinDoctor() { this.on("doctor_profiles.id", "=", "appointments.doctor_id").andOn("doctor_profiles.clinic_id", "=", "appointments.clinic_id"); })
      .join("employees", "employees.id", "doctor_profiles.employee_id")
      .join("branches", function joinBranch() { this.on("branches.id", "=", "appointments.branch_id").andOn("branches.clinic_id", "=", "appointments.clinic_id"); })
      .leftJoin("appointment_communications", "appointment_communications.appointment_id", "appointments.id")
      .leftJoin("follow_up_tasks", "follow_up_tasks.source_appointment_id", "appointments.id")
      .leftJoin("users as cancelled_users", function joinCancellationActor() { this.on("cancelled_users.id", "=", "appointments.cancelled_by").andOn("cancelled_users.clinic_id", "=", "appointments.clinic_id"); })
      .leftJoin("users as no_show_users", function joinNoShowActor() { this.on("no_show_users.id", "=", "appointments.no_show_by").andOn("no_show_users.clinic_id", "=", "appointments.clinic_id"); });
  }
  private mapAppointment(row: Row) { const exam=row.initial_examination; return { id: row.id, clinicId: row.clinic_id, branchId: row.branch_id, branchName: row.branch_name, patientId: row.patient_id, patientName: row.patient_name, fileNumber: row.file_number, phone: row.phone, doctorId: row.doctor_id, doctorName: row.doctor_name, doctorSpecialty: row.doctor_specialty, plannedStartAt: row.planned_start_at, plannedEndAt: row.planned_end_at, durationMinutes: row.planned_duration_minutes, source: row.source, purpose: row.purpose, journeyState: row.journey_state, outcome: row.outcome, version: row.version, patientClassification: row.is_returning_patient ? "RETURNING" : "NEW", visitStartedAt: row.visit_started_at ?? null, visitEndedAt: row.visit_ended_at ?? null, initialExamination: exam ? { id: exam.id, outcomeStatus: exam.outcomeStatus, feeAmount: money(exam.feeAmount), chargeId: exam.chargeId, paid: money(exam.paid), remaining: money(exam.remaining) } : null, cancelledAt: row.cancelled_at, cancelledByName: row.cancelled_by_name ?? null, cancellationReason: row.cancellation_reason, noShowAt: row.no_show_at, noShowByName: row.no_show_by_name ?? null, noShowFollowUpStatus: row.no_show_follow_up_status ?? null, lastContactResult: row.last_contact_result ?? null, lastContactAt: row.last_contact_at ?? null, lastContactActor: row.last_contact_actor ?? null, lastContactNote: row.last_contact_note ?? null, nextRetryAt: row.next_retry_at ?? null, contactAttemptCount: Number(row.contact_attempt_count ?? 0), failedContactAttemptCount: Number(row.failed_contact_attempt_count ?? 0), noShowReason: row.no_show_reason ?? null, rebookResult: row.rebook_result ?? null, communicationStatus: row.communication_status ?? "NOT_CONTACTED", communicationNote: row.communication_note ?? null, quotedServiceId: row.quoted_service_id ?? null, quotedServiceName: row.quoted_service_name ?? null, quotedAmount: row.quoted_amount == null ? null : money(row.quoted_amount), quotedAt: row.quoted_at ?? null, quoteSource: row.quote_source ?? null, leftAt: row.left_at ?? null, leftReason: row.left_reason ?? null, leftNote: row.left_note ?? null, waitingDurationMinutes: row.waiting_duration_minutes == null ? null : Number(row.waiting_duration_minutes) }; }
  private visitBase() { return this.connection("visits").select("visits.*", "employees.full_name as doctor_name", "appointments.purpose").join("doctor_profiles", "doctor_profiles.id", "visits.doctor_id").join("employees", "employees.id", "doctor_profiles.employee_id").join("appointments", "appointments.id", "visits.appointment_id"); }
  private async hydrateVisit(row: Row) {
    const lines = await this.connection("visit_service_lines").where({ clinic_id: row.clinic_id, visit_id: row.id }).orderBy("created_at");
    let plan = await this.connection("treatment_plans").where({ clinic_id: row.clinic_id, patient_id: row.patient_id }).whereIn("status", ["PROPOSED", "IN_PROGRESS"]).first();
    if (!plan) plan = await this.connection("treatment_plans").where({ clinic_id: row.clinic_id, source_visit_id: row.id }).first();
    const planItems = plan ? await this.connection("treatment_plan_items").where({ clinic_id: row.clinic_id, treatment_plan_id: plan.id }).orderBy("sequence") : [];
    const projectedPlanItems = await Promise.all(planItems.map(async (item) => {
      const billingUnit = await this.connection("treatment_billing_units").where({ clinic_id: row.clinic_id, treatment_plan_item_id: item.id, status: "ACTIVE" }).first();
      const terms = billingUnit ? await this.connection("treatment_payment_terms").where({ clinic_id: row.clinic_id, billing_unit_id: billingUnit.id }).orderBy("sequence") : [];
      const executions = await this.connection("clinical_executions as execution").select("execution.id", "execution.visit_id as visitId", "execution.outcome", "execution.performed_at as performedAt", "user.display_name as authorName")
        .join("users as user", function () { this.on("user.id", "=", "execution.author_user_id").andOn("user.clinic_id", "=", "execution.clinic_id"); })
        .where({ "execution.clinic_id": row.clinic_id, "execution.treatment_plan_item_id": item.id }).orderBy("execution.performed_at");
      return { id: item.id, serviceId: item.service_id, description: item.description, sequence: item.sequence, status: item.status, notes: item.notes, toothNumber: item.tooth_number, surfaces: item.surfaces ?? [], priority: item.priority, estimatedCost: item.estimated_cost == null ? null : money(item.estimated_cost), approvalStatus: item.approval_status, executionStatus: item.execution_status, billingUnit: billingUnit ? { id: billingUnit.id, agreedTotal: money(billingUnit.agreed_total), branchId: billingUnit.branch_id, terms: terms.map((term) => ({ id: term.id, label: term.label, amount: money(term.amount), triggerType: term.trigger_type, dueDate: term.due_date ? dateOnly(term.due_date) : null, status: term.status })) } : null, executions };
    }));
    const orthodonticNote = await this.connection("orthodontic_follow_up_notes").where({ clinic_id: row.clinic_id, visit_id: row.id }).first();
    const initialExamination = await this.initialExaminationState(row.clinic_id, row.appointment_id);
    const addenda = await this.connection("clinical_visit_addenda as addendum").select("addendum.id", "addendum.clarification", "addendum.reason", "addendum.created_at as createdAt", "employee.full_name as authorDoctorName").join("doctor_profiles as doctor", function joinDoctor(){this.on("doctor.id","=","addendum.author_doctor_id").andOn("doctor.clinic_id","=","addendum.clinic_id");}).join("employees as employee", function joinEmployee(){this.on("employee.id","=","doctor.employee_id").andOn("employee.clinic_id","=","doctor.clinic_id");}).where({"addendum.clinic_id":row.clinic_id,"addendum.visit_id":row.id}).orderBy("addendum.created_at").orderBy("addendum.id");
    return { followUpPlanItemId: row.follow_up_plan_item_id, followUpPlanVersion: row.follow_up_plan_version, id: row.id, appointmentId: row.appointment_id, patientId: row.patient_id, doctorId: row.doctor_id, doctorName: row.doctor_name, purpose: row.purpose, branchId: row.branch_id, initialExamination, healthHistoryChanged: row.health_history_changed, healthHistoryVersion: row.health_history_version, healthHistoryReviewedAt: row.health_history_reviewed_at, caseContextReviewedAt: row.case_context_reviewed_at, caseContextReviewedBy: row.case_context_reviewed_by, reviewedCaseId: row.reviewed_case_id, reviewedCaseVersion: row.reviewed_case_version, reviewedPlanId: row.reviewed_plan_id, reviewedPlanVersion: row.reviewed_plan_version, caseContextVisitVersion: row.case_context_visit_version, reason: row.reason, diagnosis: row.diagnosis, doctorNotes: row.doctor_notes, administrativeHandoffNote: row.administrative_handoff_note, administrativeDiagnosisSummary: row.administrative_diagnosis_summary, paymentNotes: row.payment_notes, needsFollowUp: row.needs_follow_up, followUpReason: row.follow_up_reason, recommendedDate: row.recommended_date ? dateOnly(row.recommended_date) : null, suggestedDurationMinutes: row.suggested_duration_minutes, preferredDoctorId: row.preferred_doctor_id, followUpSpecialization: row.follow_up_specialization, followUpBookingPurpose: row.follow_up_booking_purpose, followUpPreferredTimeMinutes: row.follow_up_preferred_time_minutes, outcome: row.outcome, status: row.status, completionType: row.completion_type, interruptionReason: row.interruption_reason, interruptedAt: row.interrupted_at, version: row.version, startedAt: row.started_at, endedAt: row.ended_at, addenda, serviceLines: lines.map((line) => ({ id: line.id, clientLineId: line.client_line_id, treatmentPlanItemId: line.treatment_plan_item_id, executionOutcome: line.execution_outcome, clinicalStatus: line.clinical_status, quantity: Number(line.quantity ?? 1), serviceId: line.service_id, serviceName: line.service_name_snapshot, referencePrice: line.reference_price == null ? null : money(line.reference_price), actualCharge: line.actual_charge == null ? null : money(line.actual_charge), priceSource: line.price_source, toothNumbers: line.tooth_numbers ?? [], surfaces: line.surfaces ?? [], note: line.note, zeroChargeReason: line.zero_charge_reason, restoration: line.restoration_mode ? { mode: line.restoration_mode, materialCode: line.restoration_material_code, priceVersionId: line.catalog_price_version_id, prostheticUnitCount: Number(line.prosthetic_unit_count), referenceUnitPrice: money(line.reference_unit_price), authorizedUnitPrice: money(line.authorized_unit_price), acceptanceContext: line.pricing_acceptance_context } : null })), treatmentPlan: plan ? { id: plan.id, notes: plan.notes, status: plan.status, version: plan.version, items: projectedPlanItems } : null, orthodonticNote: orthodonticNote ? { id: orthodonticNote.id, mainNote: orthodonticNote.main_note, upperArchNote: orthodonticNote.upper_arch_note, lowerArchNote: orthodonticNote.lower_arch_note, patientInstructions: orthodonticNote.patient_instructions, nextStepNote: orthodonticNote.next_step_note, status: orthodonticNote.status, version: orthodonticNote.version, finalizedAt: orthodonticNote.finalized_at } : null };
  }
}
