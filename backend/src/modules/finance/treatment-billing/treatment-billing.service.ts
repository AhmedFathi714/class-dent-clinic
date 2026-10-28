import { AppError } from "../../../shared/errors/appError";
import { financialCommandFingerprint } from "../../../shared/financial-command-identity";
import { centsToMoney, moneyToCents } from "../../../shared/money";
import type { AuthContext } from "../../auth/auth.types";
import { TreatmentBillingRepository } from "./treatment-billing.repository";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVATION_OPERATION = "TREATMENT_BILLING_ACTIVATION";

export class TreatmentBillingService {
  constructor(private readonly repository = new TreatmentBillingRepository(), private readonly now = () => new Date()) {}

  async activate(context: AuthContext, itemId: string, input: Record<string, unknown>) {
    this.require(context, "treatment_billing.activate");
    if (!context.roles.some((role) => role === "OWNER" || role === "RECEPTION")) throw new AppError("Permission denied", 403, "AUTH_FORBIDDEN");
    const id = this.uuid(itemId, "treatmentPlanItemId");
    const key = this.text(input.idempotencyKey, "idempotencyKey", 160);
    const agreedTotal = this.money(input.agreedTotal, "agreedTotal");
    const expectedPlanVersion = this.positiveInteger(input.expectedPlanVersion, "expectedPlanVersion");
    const branchId = this.uuid(input.branchId, "branchId");
    if (!context.branches.some((branch) => branch.id === branchId)) throw new AppError("Branch access denied", 403, "BRANCH_FORBIDDEN");
    const acceptanceMethod = this.oneOf(input.acceptanceMethod, ["IN_PERSON_ADMINISTRATIVE_RECORD"] as const, "acceptanceMethod");
    const acceptanceReference = input.acceptanceReference == null || input.acceptanceReference === "" ? null : this.text(input.acceptanceReference, "acceptanceReference", 180);
    const restoration = input.restoration == null ? null : this.restoration(input.restoration);
    if (!Array.isArray(input.terms) || input.terms.length === 0) throw this.invalid("terms");
    const terms = input.terms.map((raw, index) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw this.invalid(`terms.${index}`);
      const value = raw as Record<string, unknown>;
      const triggerType = this.oneOf(value.triggerType, ["UPFRONT", "FIXED_DATE", "PLAN_ITEM_COMPLETION"] as const, `terms.${index}.triggerType`);
      const dueDate = triggerType === "FIXED_DATE" ? this.date(value.dueDate, `terms.${index}.dueDate`) : null;
      if (triggerType !== "FIXED_DATE" && value.dueDate != null && value.dueDate !== "") throw this.invalid(`terms.${index}.dueDate`);
      return { sequence: index + 1, label: this.text(value.label, `terms.${index}.label`, 180), amount: this.money(value.amount, `terms.${index}.amount`), trigger_type: triggerType, due_date: dueDate };
    });
    if (terms.reduce((sum, term) => sum + moneyToCents(term.amount), 0n) !== moneyToCents(agreedTotal)) throw this.invalid("terms.total");
    const overrideReason = input.priceOverrideReason == null || input.priceOverrideReason === "" ? null : this.text(input.priceOverrideReason, "priceOverrideReason", 500);
    const requestFingerprint = financialCommandFingerprint(ACTIVATION_OPERATION, {
      treatmentPlanItemId: id,
      branchId,
      expectedPlanVersion,
      agreedTotal,
      acceptanceMethod,
      acceptanceReference,
      terms: terms.map((term) => ({
        sequence: term.sequence,
        label: term.label,
        amount: term.amount,
        triggerType: term.trigger_type,
        dueDate: term.due_date,
      })),
      restoration,
      priceOverrideReason: overrideReason,
    });
    return this.repository.transaction(async (repo) => {
      const item = await repo.planItemForUpdate(context.clinic.id, id);
      if (!item) throw new AppError("Treatment plan item not found", 404, "TREATMENT_PLAN_ITEM_NOT_FOUND");
      const sourceBranchId = this.sourceBranch(item);
      if (sourceBranchId !== branchId) throw new AppError("Branch access denied", 403, "BRANCH_FORBIDDEN");
      const [existingByKey, existingCommand] = await Promise.all([
        repo.billingUnitByKey(context.clinic.id, key),
        repo.idempotencyCommand(context.clinic.id, ACTIVATION_OPERATION, key),
      ]);
      if (existingByKey || existingCommand) {
        if (!existingByKey || !existingCommand) throw this.idempotencyConflict();
        this.assertCommandFingerprint(existingCommand, requestFingerprint);
        if (existingByKey.treatment_plan_item_id !== id) throw this.idempotencyConflict();
        if (existingByKey.branch_id !== sourceBranchId) throw new AppError("Treatment billing branch requires review", 409, "TREATMENT_BRANCH_SCOPE_MISMATCH");
        return repo.unitWithTerms(context.clinic.id, id);
      }
      if (Number(item.plan_version) !== expectedPlanVersion) throw new AppError("Treatment plan version changed", 409, "TREATMENT_PLAN_VERSION_CONFLICT");
      if (!item.service_id || !["PROPOSED", "IN_PROGRESS"].includes(item.plan_status) || item.approval_status === "DECLINED" || ["COMPLETED", "SKIPPED"].includes(item.execution_status)) throw new AppError("Active treatment eligible for patient acceptance is required", 409, "TREATMENT_NOT_AUTHORIZABLE");
      const orthodonticContext = await repo.orthodonticBillingContextForPlan(context.clinic.id, item.treatment_plan_id, item.service_id);
      if (orthodonticContext?.case_id && !orthodonticContext.agreement_id) throw new AppError("Orthodontic agreement must be active before authorizing additional treatment", 409, "ORTHODONTIC_AGREEMENT_REQUIRED");
      if (orthodonticContext?.billing_relationship === "INCLUDED_IN_AGREEMENT" || await repo.includedInActiveAgreement(context.clinic.id, item.patient_id, item.service_id)) throw new AppError("Treatment is included in the active agreement", 409, "TREATMENT_INCLUDED_IN_ACTIVE_AGREEMENT");
      if (item.estimated_cost == null || moneyToCents(item.estimated_cost) <= 0n) throw new AppError("Doctor-approved price is required", 409, "TREATMENT_PRICE_REQUIRED");
      const priceChanged = moneyToCents(agreedTotal) !== moneyToCents(item.estimated_cost);
      if (priceChanged && (!context.roles.includes("OWNER") || !overrideReason)) throw new AppError("Owner price override is required", 403, "TREATMENT_PRICE_OVERRIDE_REQUIRED");
      if (!priceChanged && overrideReason) throw this.invalid("priceOverrideReason");
      const restorationCatalog = await repo.restorationCatalog(context.clinic.id, item.service_id);
      if (Boolean(restorationCatalog) !== Boolean(restoration)) throw this.invalid("restoration");
      if (restorationCatalog && restoration && (restoration.mode !== restorationCatalog.restoration_mode || restoration.materialCode !== restorationCatalog.material_code || restoration.priceVersionId !== restorationCatalog.price_version_id || !(restorationCatalog.supported_modes as string[]).includes(restoration.mode))) throw this.invalid("restoration");
      if (await repo.billingUnitByItem(context.clinic.id, id)) throw new AppError("Billing unit already exists", 409, "TREATMENT_BILLING_UNIT_EXISTS");
      const claim = await repo.claimIdempotencyCommand(context.clinic.id, ACTIVATION_OPERATION, key, requestFingerprint);
      this.assertCommandFingerprint(claim.row, requestFingerprint);
      if (!claim.created) throw this.idempotencyConflict();
      const now = this.now();
      await repo.recordPatientAcceptance(context.clinic.id, id);
      return repo.activate({ clinic_id: context.clinic.id, branch_id: branchId, patient_id: item.patient_id, treatment_plan_item_id: id, service_id: item.service_id, agreed_total: agreedTotal, acceptance_method: acceptanceMethod, acceptance_reference: acceptanceReference, accepted_by: context.user.id, accepted_at: now, activation_idempotency_key: key, created_by: context.user.id, ...(restoration ? { restoration_mode: restoration.mode, restoration_material_code: restoration.materialCode, catalog_price_version_id: restoration.priceVersionId, prosthetic_unit_count: restoration.prostheticUnitCount } : {}) }, terms, now, { planVersion: expectedPlanVersion, doctorApprovedPrice: centsToMoney(moneyToCents(item.estimated_cost)), priceOverride: priceChanged, priceOverrideReason: overrideReason, orthodonticAdditionalTreatment: Boolean(orthodonticContext?.case_id), orthodonticCaseId: orthodonticContext?.case_id ?? null });
    });
  }

  async get(context: AuthContext, itemId: string) {
    this.requireAny(context, ["treatment_plans.view", "treatment_plans.manage", "patient_accounts.view"]);
    const id = this.uuid(itemId, "treatmentPlanItemId");
    const item = await this.repository.planItemScope(context.clinic.id, id);
    if (!item) throw new AppError("Treatment plan item not found", 404, "TREATMENT_PLAN_ITEM_NOT_FOUND");
    const sourceBranchId = this.sourceBranch(item);
    if (!context.branches.some((branch) => branch.id === sourceBranchId)) throw new AppError("Branch access denied", 403, "BRANCH_FORBIDDEN");
    const unit = await this.repository.unitWithTerms(context.clinic.id, id);
    if (unit && unit.branchId !== sourceBranchId) throw new AppError("Treatment billing branch requires review", 409, "TREATMENT_BRANCH_SCOPE_MISMATCH");
    return unit;
  }

  private sourceBranch(item: Record<string, any>) {
    if (item.source_visit_id) {
      if (!item.source_visit_branch_id) throw new AppError("Treatment source branch is unavailable", 409, "TREATMENT_BRANCH_UNATTRIBUTABLE");
      return String(item.source_visit_branch_id);
    }
    if (Number(item.active_source_case_count) !== 1 || !item.source_case_branch_id) throw new AppError("Treatment source branch is unavailable", 409, "TREATMENT_BRANCH_UNATTRIBUTABLE");
    return String(item.source_case_branch_id);
  }

  private assertCommandFingerprint(command: Record<string, unknown> | undefined, requestFingerprint: string) {
    if (!command || Number(command.canonical_version) !== 1 || command.request_fingerprint !== requestFingerprint)
      throw this.idempotencyConflict();
  }

  private idempotencyConflict() {
    return new AppError("Idempotency key was reused with a different financial intent", 409, "IDEMPOTENCY_KEY_REUSE");
  }

  private require(context: AuthContext, permission: string) { if (!context.permissions.includes(permission)) throw new AppError("Permission denied", 403, "AUTH_FORBIDDEN"); }
  private requireAny(context: AuthContext, permissions: string[]) { if (!permissions.some((permission) => context.permissions.includes(permission))) throw new AppError("Permission denied", 403, "AUTH_FORBIDDEN"); }
  private invalid(field: string) { return new AppError(`Invalid ${field}`, 400, "TREATMENT_BILLING_INVALID_INPUT", { field }); }
  private uuid(value: unknown, field: string) { if (typeof value !== "string" || !UUID.test(value)) throw this.invalid(field); return value.toLowerCase(); }
  private text(value: unknown, field: string, max: number) { if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw this.invalid(field); return value.trim(); }
  private money(value: unknown, field: string) { try { const normalized = centsToMoney(moneyToCents(value)); if (moneyToCents(normalized) <= 0n) throw new Error(); return normalized; } catch { throw this.invalid(field); } }
  private date(value: unknown, field: string) { if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw this.invalid(field); return value; }
  private positiveInteger(value: unknown, field: string) { const result = Number(value); if (!Number.isInteger(result) || result < 1) throw this.invalid(field); return result; }
  private restoration(value: unknown) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw this.invalid("restoration");
    const row = value as Record<string, unknown>;
    const mode = this.oneOf(row.mode, ["SINGLE_CROWN", "BRIDGE"] as const, "restoration.mode");
    const materialCode = this.text(row.materialCode, "restoration.materialCode", 80);
    const priceVersionId = this.uuid(row.priceVersionId, "restoration.priceVersionId");
    const prostheticUnitCount = Number(row.prostheticUnitCount);
    if (!Number.isInteger(prostheticUnitCount) || (mode === "SINGLE_CROWN" ? prostheticUnitCount !== 1 : prostheticUnitCount < 2)) throw this.invalid("restoration.prostheticUnitCount");
    return { mode, materialCode, priceVersionId, prostheticUnitCount };
  }
  private oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T { if (typeof value !== "string" || !values.includes(value as T)) throw this.invalid(field); return value as T; }
}
