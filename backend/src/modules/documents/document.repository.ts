import type { Knex } from "knex";
import { db } from "../../shared/database/knex";
import { doctorCanAccessCurrentPatient } from "../../shared/authorization/doctor-patient-access";
import { patientHasBranchRelationship } from "../../shared/authorization/patient-branch-access";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

export class DocumentRepository {
  constructor(private readonly connection: Connection = db) {}
  transaction<T>(work: (repository: DocumentRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) return work(this);
    return (this.connection as Knex).transaction((trx) => work(new DocumentRepository(trx)));
  }

  patient(clinicId: string, patientId: string) { return this.connection("patients").where({ clinic_id: clinicId, id: patientId }).first(); }
  patientHasBranchRelationship(clinicId: string, patientId: string, branchIds: string[]) {
    return patientHasBranchRelationship(this.connection, clinicId, patientId, branchIds);
  }
  attachmentByRetry(clinicId: string, userId: string, key: string) { return this.connection("patient_attachments").where({ clinic_id: clinicId, uploaded_by: userId, idempotency_key: key }).first(); }
  attachment(clinicId: string, id: string) { return this.connection("patient_attachments").where({ clinic_id: clinicId, id }).first(); }
  lockAttachment(clinicId: string, id: string) { return this.connection("patient_attachments").where({ clinic_id: clinicId, id }).forUpdate().first(); }
  async createAttachment(input: Row) { const [row] = await this.connection("patient_attachments").insert(input).returning("*"); return row; }
  async updateAttachment(clinicId: string, id: string, fields: Row) { const [row] = await this.connection("patient_attachments").where({ clinic_id: clinicId, id }).update(fields).returning("*"); return row; }
  async beginAttachmentValidation(clinicId: string, id: string, fields: Row) {
    const [row] = await this.connection("patient_attachments")
      .where({ clinic_id: clinicId, id })
      .whereIn("availability_status", ["UPLOADING", "VALIDATING"])
      .update(fields)
      .returning("*");
    return row;
  }
  async updateCurrentAttachmentOperation(clinicId: string, id: string, checksum: string, scanStatus: string, fields: Row) {
    const [row] = await this.connection("patient_attachments")
      .where({
        clinic_id: clinicId,
        id,
        availability_status: "VALIDATING",
        malware_scan_status: scanStatus,
        sha256_checksum: checksum,
      })
      .update(fields)
      .returning("*");
    return row;
  }
  async quarantineCurrentUploadOperation(
    clinicId: string,
    id: string,
    storageKey: string,
    expectedStatus: string,
    expectedScanStatus: string,
    expectedChecksum: string | null,
    fields: Row,
  ) {
    const query = this.connection("patient_attachments")
      .where({
        clinic_id: clinicId,
        id,
        storage_key: storageKey,
        availability_status: expectedStatus,
        malware_scan_status: expectedScanStatus,
      });
    if (expectedChecksum === null) query.whereNull("sha256_checksum");
    else query.where("sha256_checksum", expectedChecksum);
    const [row] = await query.update(fields).returning("*");
    return row;
  }
  async finalizeAttachmentAvailable(clinicId: string, id: string, storageKey: string, checksum: string, fields: Row) {
    const [row] = await this.connection("patient_attachments")
      .where({
        clinic_id: clinicId,
        id,
        storage_key: storageKey,
        availability_status: "VALIDATING",
        malware_scan_status: "PASSED",
        sha256_checksum: checksum,
      })
      .update(fields)
      .returning("*");
    return row;
  }
  listAttachments(clinicId: string, patientId: string, categories: string[], branchIds: string[]) {
    return this.connection("patient_attachments as attachment")
      .select("attachment.*", "users.display_name as uploaded_by_name", "visit.started_at as related_visit_at", "ortho.clinical_stage as related_case_stage", "agreement.agreement_number as related_agreement_number", "agreement_version.version as related_agreement_version")
      .join("users", function joinUploader() { this.on("users.id", "=", "attachment.uploaded_by").andOn("users.clinic_id", "=", "attachment.clinic_id"); })
      .leftJoin("visits as visit", function joinVisit() { this.on("visit.id", "=", "attachment.visit_id").andOn("visit.clinic_id", "=", "attachment.clinic_id"); })
      .leftJoin("orthodontic_cases as ortho", function joinCase() { this.on("ortho.id", "=", "attachment.orthodontic_case_id").andOn("ortho.clinic_id", "=", "attachment.clinic_id"); })
      .leftJoin("orthodontic_financial_agreements as agreement", function joinAgreement() { this.on("agreement.id", "=", "attachment.agreement_id").andOn("agreement.clinic_id", "=", "attachment.clinic_id"); })
      .leftJoin("orthodontic_agreement_versions as agreement_version", function joinAgreementVersion() { this.on("agreement_version.id", "=", "attachment.agreement_version_id").andOn("agreement_version.clinic_id", "=", "attachment.clinic_id"); })
      .where({ "attachment.clinic_id": clinicId, "attachment.patient_id": patientId })
      .whereIn("attachment.category", categories)
      .whereIn("attachment.branch_id", branchIds.length ? branchIds : ["00000000-0000-0000-0000-000000000000"])
      .orderBy("attachment.uploaded_at", "desc");
  }
  linkedVisit(clinicId: string, patientId: string, id: string) { return this.connection("visits").where({ clinic_id: clinicId, patient_id: patientId, id }).first(); }
  linkedCase(clinicId: string, patientId: string, id: string) { return this.connection("orthodontic_cases").where({ clinic_id: clinicId, patient_id: patientId, id }).first(); }
  linkableVisits(clinicId: string, patientId: string, branchIds: string[]) { return this.connection("visits").select("id", "branch_id", "started_at", "status").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("branch_id", branchIds).orderBy("started_at", "desc").limit(50); }
  linkableCases(clinicId: string, patientId: string, branchIds: string[]) { return this.connection("orthodontic_cases").select("id", "origin_branch_id", "clinical_stage", "status").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("origin_branch_id", branchIds).orderBy("created_at", "desc").limit(20); }
  linkedAgreement(clinicId: string, patientId: string, id: string) { return this.connection("orthodontic_financial_agreements").where({ clinic_id: clinicId, patient_id: patientId, id }).first(); }
  linkedAgreementVersion(clinicId: string, agreementId: string, id: string) { return this.connection("orthodontic_agreement_versions").where({ clinic_id: clinicId, agreement_id: agreementId, id }).first(); }
  async doctorCanAccessPatient(clinicId: string, userId: string, patientId: string, branchIds: string[]) {
    return doctorCanAccessCurrentPatient(this.connection, clinicId, userId, patientId, branchIds);
  }
  async doctorIdForUser(clinicId: string, userId: string) {
    const row = await this.connection("doctor_profiles as doctor").select("doctor.id")
      .join("employees as employee", function joinEmployee() { this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id"); })
      .where({ "doctor.clinic_id": clinicId, "employee.user_id": userId, "doctor.status": "ACTIVE" }).first();
    return row?.id ?? null;
  }
  async audit(clinicId: string, actor: string, action: string, entityType: string, entityId: string, metadata: Row) {
    await this.connection("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actor, action, entity_type: entityType, entity_id: entityId, metadata: JSON.stringify(metadata) });
  }

  async orthodonticPrintData(clinicId: string, patientId: string, caseId?: string) {
    const caseQuery = this.connection("orthodontic_cases as ortho")
      .select("ortho.*", "employee.full_name as responsible_doctor_name")
      .join("doctor_profiles as doctor", function joinDoctor() { this.on("doctor.id", "=", "ortho.responsible_doctor_id").andOn("doctor.clinic_id", "=", "ortho.clinic_id"); })
      .join("employees as employee", function joinEmployee() { this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id"); })
      .where({ "ortho.clinic_id": clinicId, "ortho.patient_id": patientId });
    if (caseId) caseQuery.andWhere("ortho.id", caseId); else caseQuery.orderBy("ortho.created_at", "desc");
    const orthodonticCase = await caseQuery.first();
    if (!orthodonticCase) return null;
    const notes = await this.connection("orthodontic_follow_up_notes as note")
      .select("note.*", "employee.full_name as doctor_name", "visit.ended_at", "visit.outcome as visit_outcome")
      .join("doctor_profiles as doctor", function joinDoctor() { this.on("doctor.id", "=", "note.author_doctor_id").andOn("doctor.clinic_id", "=", "note.clinic_id"); })
      .join("employees as employee", function joinEmployee() { this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id"); })
      .join("visits as visit", function joinVisit() { this.on("visit.id", "=", "note.visit_id").andOn("visit.clinic_id", "=", "note.clinic_id"); })
      .where({ "note.clinic_id": clinicId, "note.case_id": orthodonticCase.id }).orderBy("visit.started_at", "asc");
    const addenda = notes.length ? await this.connection("orthodontic_note_addenda as addendum")
      .select("addendum.*", "employee.full_name as doctor_name")
      .join("doctor_profiles as doctor", function joinDoctor() { this.on("doctor.id", "=", "addendum.author_doctor_id").andOn("doctor.clinic_id", "=", "addendum.clinic_id"); })
      .join("employees as employee", function joinEmployee() { this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id"); })
      .where({ "addendum.clinic_id": clinicId }).whereIn("addendum.note_id", notes.map((row) => row.id)).orderBy("addendum.created_at", "asc") : [];
    return { orthodonticCase, notes: notes.map((note) => ({ ...note, addenda: addenda.filter((item) => item.note_id === note.id) })) };
  }

  async agreementVersionPrintData(clinicId: string, patientId: string, agreementId: string, versionNumber: number) {
    const agreement = await this.connection("orthodontic_financial_agreements as agreement")
      .select("agreement.*", "version.id as version_id", "version.version", "version.status as version_status", "version.currency", "version.estimated_duration_months", "version.pricing_method", "version.payment_mode", "version.due_basis", "version.agreed_total", "version.down_payment_amount", "version.down_payment_percentage", "version.down_payment_due_date", "version.first_installment_date", "version.monthly_installment_count", "version.monthly_installment_amount", "version.monthly_anchor_day", "version.final_payment_amount", "version.final_due_type", "version.final_due_date", "version.administrative_notes", "version.acceptance_method", "version.acceptance_reference", "version.accepted_at", "version.approved_at", "version.activated_at", "employee.full_name as responsible_doctor_name")
      .join("orthodontic_agreement_versions as version", function joinVersion() { this.on("version.agreement_id", "=", "agreement.id").andOn("version.clinic_id", "=", "agreement.clinic_id"); })
      .join("doctor_profiles as doctor", function joinDoctor() { this.on("doctor.id", "=", "agreement.responsible_doctor_id").andOn("doctor.clinic_id", "=", "agreement.clinic_id"); })
      .join("employees as employee", function joinEmployee() { this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id"); })
      .where({ "agreement.clinic_id": clinicId, "agreement.patient_id": patientId, "agreement.id": agreementId, "version.version": versionNumber }).first();
    if (!agreement) return null;
    const scope = await this.connection("orthodontic_agreement_scope_items as scope").select("scope.*", "services.name as service_name")
      .leftJoin("services", function joinService() { this.on("services.id", "=", "scope.service_id").andOn("services.clinic_id", "=", "scope.clinic_id"); })
      .where({ "scope.clinic_id": clinicId, "scope.agreement_version_id": agreement.version_id }).orderBy("scope.created_at");
    const obligations = await this.connection("orthodontic_agreement_obligations as obligation")
      .select("obligation.*", "balance.net_paid", "balance.outstanding_amount", "due_event.due_date as effective_due_date", "due_event.appointment_id as triggered_by_appointment_id")
      .join("charges as charge", function joinCharge() { this.on("charge.agreement_obligation_id", "=", "obligation.id").andOn("charge.clinic_id", "=", "obligation.clinic_id"); })
      .join("charge_financial_balances as balance", function joinBalance() { this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("orthodontic_obligation_due_events as due_event", function joinDueEvent() { this.on("due_event.obligation_id", "=", "obligation.id").andOn("due_event.clinic_id", "=", "obligation.clinic_id"); })
      .where({ "obligation.clinic_id": clinicId, "obligation.agreement_version_id": agreement.version_id }).orderBy("obligation.sequence");
    const amendments = obligations.length ? await this.connection("orthodontic_due_date_amendments").where({ clinic_id: clinicId, status: "APPROVED" }).whereIn("obligation_id", obligations.map((row) => row.id)).orderBy("reviewed_at", "asc") : [];
    return { agreement, scope, obligations, amendments };
  }

  agreementVersionOptions(clinicId: string, patientId: string) {
    return this.connection("orthodontic_financial_agreements as agreement")
      .select("agreement.id as agreement_id", "agreement.agreement_number", "agreement.branch_id", "version.id as version_id", "version.version", "version.status", "version.created_at")
      .join("orthodontic_agreement_versions as version", function joinVersion() { this.on("version.agreement_id", "=", "agreement.id").andOn("version.clinic_id", "=", "agreement.clinic_id"); })
      .where({ "agreement.clinic_id": clinicId, "agreement.patient_id": patientId })
      .orderBy([{ column: "agreement.created_at", order: "desc" }, { column: "version.version", order: "desc" }]);
  }
}
