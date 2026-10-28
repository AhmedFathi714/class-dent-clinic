import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

export class TreatmentBillingRepository {
  constructor(private readonly connection: Connection = db) {}

  transaction<T>(work: (repository: TreatmentBillingRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) return work(this);
    return (this.connection as Knex).transaction((trx) => work(new TreatmentBillingRepository(trx)));
  }

  private planItemScopeQuery(clinicId: string, itemId: string) {
    return this.connection("treatment_plan_items as item")
      .select(
        "item.*", "plan.patient_id", "plan.doctor_id", "plan.status as plan_status", "plan.version as plan_version",
        "plan.source_visit_id", "source_visit.branch_id as source_visit_branch_id",
        "source_case.origin_branch_id as source_case_branch_id", "service.name as service_name",
        this.connection.raw(`(
          select count(*)::int
          from orthodontic_cases as linked_case
          where linked_case.clinic_id = plan.clinic_id
            and linked_case.patient_id = plan.patient_id
            and linked_case.treatment_plan_id = plan.id
            and linked_case.status = 'ACTIVE'
        ) as active_source_case_count`),
      )
      .join("treatment_plans as plan", function () { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id"); })
      .leftJoin("visits as source_visit", function () {
        this.on("source_visit.id", "=", "plan.source_visit_id")
          .andOn("source_visit.clinic_id", "=", "plan.clinic_id")
          .andOn("source_visit.patient_id", "=", "plan.patient_id");
      })
      .leftJoin("orthodontic_cases as source_case", function () {
        this.on("source_case.treatment_plan_id", "=", "plan.id")
          .andOn("source_case.clinic_id", "=", "plan.clinic_id")
          .andOn("source_case.patient_id", "=", "plan.patient_id")
          .andOnVal("source_case.status", "=", "ACTIVE");
      })
      .leftJoin("services as service", function () { this.on("service.id", "=", "item.service_id").andOn("service.clinic_id", "=", "item.clinic_id"); })
      .where({ "item.clinic_id": clinicId, "item.id": itemId });
  }

  planItemScope(clinicId: string, itemId: string) {
    return this.planItemScopeQuery(clinicId, itemId).first();
  }

  planItemForUpdate(clinicId: string, itemId: string) {
    return this.planItemScopeQuery(clinicId, itemId).forUpdate("item").first();
  }

  orthodonticBillingContextForPlan(clinicId: string, planId: string, serviceId: string) {
    return this.connection("orthodontic_cases as orthodontic_case")
      .select("orthodontic_case.id as case_id", "agreement.id as agreement_id", "scope.billing_relationship")
      .leftJoin("orthodontic_financial_agreements as agreement", function () {
        this.on("agreement.orthodontic_case_id", "=", "orthodontic_case.id")
          .andOn("agreement.clinic_id", "=", "orthodontic_case.clinic_id")
          .andOnVal("agreement.status", "=", "ACTIVE");
      })
      .leftJoin("orthodontic_agreement_versions as version", function () {
        this.on("version.agreement_id", "=", "agreement.id")
          .andOn("version.version", "=", "agreement.current_version")
          .andOnVal("version.status", "=", "ACTIVE");
      })
      .leftJoin("orthodontic_agreement_scope_items as scope", function () {
        this.on("scope.agreement_version_id", "=", "version.id")
          .andOn("scope.clinic_id", "=", "orthodontic_case.clinic_id")
          .andOnVal("scope.service_id", "=", serviceId);
      })
      .where({ "orthodontic_case.clinic_id": clinicId, "orthodontic_case.treatment_plan_id": planId, "orthodontic_case.status": "ACTIVE" })
      .first();
  }

  billingUnitByKey(clinicId: string, key: string) {
    return this.connection("treatment_billing_units").where({ clinic_id: clinicId, activation_idempotency_key: key }).first();
  }

  idempotencyCommand(clinicId: string, operationType: string, key: string) {
    return this.connection("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key })
      .first();
  }

  async claimIdempotencyCommand(clinicId: string, operationType: string, key: string, requestFingerprint: string) {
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
    const row = inserted[0] ?? await this.connection("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key })
      .forUpdate()
      .first();
    return { created: inserted.length === 1, row };
  }

  billingUnitByItem(clinicId: string, itemId: string) {
    return this.connection("treatment_billing_units").where({ clinic_id: clinicId, treatment_plan_item_id: itemId }).first();
  }

  async includedInActiveAgreement(clinicId: string, patientId: string, serviceId: string) {
    return Boolean(await this.connection("orthodontic_financial_agreements as agreement")
      .join("orthodontic_agreement_versions as version", function () { this.on("version.agreement_id", "=", "agreement.id").andOn("version.version", "=", "agreement.current_version"); })
      .join("orthodontic_agreement_scope_items as scope", function () { this.on("scope.agreement_version_id", "=", "version.id").andOn("scope.clinic_id", "=", "agreement.clinic_id"); })
      .where({ "agreement.clinic_id": clinicId, "agreement.patient_id": patientId, "agreement.status": "ACTIVE", "version.status": "ACTIVE", "scope.service_id": serviceId, "scope.billing_relationship": "INCLUDED_IN_AGREEMENT" })
      .first("scope.id"));
  }

  restorationCatalog(clinicId: string, serviceId: string) {
    return this.connection("service_restoration_configs as config")
      .select("config.restoration_mode", "config.material_code", "rate.id as price_version_id", "rate.supported_modes")
      .join("restoration_material_rate_versions as rate", function () { this.on("rate.clinic_id", "=", "config.clinic_id").andOn("rate.material_code", "=", "config.material_code"); })
      .where({ "config.clinic_id": clinicId, "config.service_id": serviceId })
      .orderBy("rate.revision", "desc").first();
  }

  recordPatientAcceptance(clinicId: string, itemId: string) {
    return this.connection("treatment_plan_items")
      .where({ clinic_id: clinicId, id: itemId })
      .whereIn("approval_status", ["PENDING", "APPROVED"])
      .update({ approval_status: "APPROVED" });
  }

  async activate(input: Row, terms: Row[], now: Date, auditMetadata: Row) {
    const [unit] = await this.connection("treatment_billing_units").insert(input).returning("*");
    const rows = await this.connection("treatment_payment_terms").insert(terms.map((term, index) => ({
      clinic_id: input.clinic_id, billing_unit_id: unit.id, sequence: index + 1, ...term,
      status: term.trigger_type === "UPFRONT" ? "DUE" : "PLANNED",
      recognized_at: term.trigger_type === "UPFRONT" ? now : null,
    }))).returning("*");
    for (const term of rows.filter((row) => row.status === "DUE")) await this.createCharge(unit, term, now);
    await this.audit(input.clinic_id, input.created_by, "TREATMENT_BILLING_UNIT_ACTIVATED", "TREATMENT_BILLING_UNIT", unit.id, {
      treatmentPlanItemId: input.treatment_plan_item_id, agreedTotal: input.agreed_total, termCount: rows.length, ...auditMetadata,
    });
    return this.project(unit, rows);
  }

  async unitWithTerms(clinicId: string, itemId: string) {
    const unit = await this.billingUnitByItem(clinicId, itemId);
    if (!unit) return null;
    const terms = await this.connection("treatment_payment_terms").where({ clinic_id: clinicId, billing_unit_id: unit.id }).orderBy("sequence");
    return this.project(unit, terms);
  }

  private async createCharge(unit: Row, term: Row, now: Date, doctorId?: string, description?: string) {
    if (!doctorId || !description) {
      const context = await this.connection("treatment_plan_items as item").select("plan.doctor_id", "item.description")
        .join("treatment_plans as plan", function () { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id"); })
        .where({ "item.id": unit.treatment_plan_item_id, "item.clinic_id": unit.clinic_id }).first();
      if (!context) throw new Error("Treatment billing context not found");
      doctorId = context.doctor_id; description = context.description;
    }
    await this.connection("charges").insert({
      clinic_id: unit.clinic_id, patient_id: unit.patient_id, visit_id: null, service_line_id: null,
      doctor_id: doctorId, service_id: unit.service_id, service_name_snapshot: description,
      tooth_numbers: [], surfaces: [], source: "TREATMENT_PAYMENT_TERM", treatment_payment_term_id: term.id,
      amount: term.amount, finalized_at: now, status: "ACTIVE",
    }).onConflict("treatment_payment_term_id").ignore();
  }

  private project(unit: Row, terms: Row[]) {
    return { id: unit.id, treatmentPlanItemId: unit.treatment_plan_item_id, patientId: unit.patient_id, branchId: unit.branch_id, agreedTotal: String(unit.agreed_total), status: unit.status, acceptedAt: unit.accepted_at, acceptanceMethod: unit.acceptance_method, acceptanceReference: unit.acceptance_reference, restoration: unit.restoration_mode ? { mode: unit.restoration_mode, materialCode: unit.restoration_material_code, priceVersionId: unit.catalog_price_version_id, prostheticUnitCount: Number(unit.prosthetic_unit_count) } : null, terms: terms.map((term) => ({ id: term.id, sequence: Number(term.sequence), label: term.label, amount: String(term.amount), triggerType: term.trigger_type, dueDate: term.due_date ? String(term.due_date).slice(0, 10) : null, status: term.status, recognizedAt: term.recognized_at })) };
  }

  private audit(clinicId: string, actorUserId: string | null, action: string, entityType: string, entityId: string, metadata: Row) {
    return this.connection("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actorUserId, action, entity_type: entityType, entity_id: entityId, metadata: JSON.stringify(metadata) });
  }
}
