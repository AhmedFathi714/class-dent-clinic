import { AppError } from "../../../shared/errors/appError";
import { financialCommandFingerprint } from "../../../shared/financial-command-identity";
import { MONEY_NUMERIC_12_2_MAX_CENTS, assertMoneyCentsWithin, centsToMoney, moneyToCents, normalizeMoneyWithin } from "../../../shared/money";
import type { AuthContext } from "../../auth/auth.types";
import { TreatmentBillingRepository } from "./treatment-billing.repository";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVATION_OPERATION = "TREATMENT_BILLING_ACTIVATION";
const CLINICAL_SERVICE_ACTIVATION_OPERATION = "CLINICAL_SERVICE_FINANCE_ACTIVATION";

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
    if (overrideReason && !context.roles.includes("OWNER")) throw new AppError("Owner price override is required", 403, "TREATMENT_PRICE_OVERRIDE_REQUIRED");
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
      const restorationCatalog = await repo.restorationCatalog(context.clinic.id, item.service_id);
      if (Boolean(restorationCatalog) !== Boolean(restoration)) throw this.invalid("restoration");
      if (restorationCatalog && restoration && (restoration.mode !== restorationCatalog.restoration_mode || restoration.materialCode !== restorationCatalog.material_code || restoration.priceVersionId !== restorationCatalog.price_version_id || !(restorationCatalog.supported_modes as string[]).includes(restoration.mode))) throw this.invalid("restoration");
      const legacyAmount = item.estimated_cost != null && moneyToCents(item.estimated_cost) > 0n ? centsToMoney(moneyToCents(item.estimated_cost)) : null;
      const approvedCatalogAmount = restorationCatalog && restoration
        ? this.calculatedMoney(moneyToCents(restorationCatalog.unit_price) * BigInt(restoration.prostheticUnitCount), "agreedTotal")
        : item.service_status === "ACTIVE" && item.service_pricing_mode === "APPROVED_DEFAULT" && item.service_reference_price != null && moneyToCents(item.service_reference_price) > 0n
          ? centsToMoney(moneyToCents(item.service_reference_price))
          : null;
      const canonicalAmount = approvedCatalogAmount;
      const priceChanged = canonicalAmount == null || moneyToCents(agreedTotal) !== moneyToCents(canonicalAmount);
      if (priceChanged && (!context.roles.includes("OWNER") || !overrideReason)) throw new AppError("Owner price override is required", 403, "TREATMENT_PRICE_OVERRIDE_REQUIRED");
      if (!priceChanged && overrideReason) throw this.invalid("priceOverrideReason");
      if (await repo.billingUnitByItem(context.clinic.id, id)) throw new AppError("Billing unit already exists", 409, "TREATMENT_BILLING_UNIT_EXISTS");
      const claim = await repo.claimIdempotencyCommand(context.clinic.id, ACTIVATION_OPERATION, key, requestFingerprint);
      this.assertCommandFingerprint(claim.row, requestFingerprint);
      if (!claim.created) throw this.idempotencyConflict();
      const now = this.now();
      await repo.recordPatientAcceptance(context.clinic.id, id);
      return repo.activate({ clinic_id: context.clinic.id, branch_id: branchId, patient_id: item.patient_id, treatment_plan_item_id: id, service_id: item.service_id, agreed_total: agreedTotal, acceptance_method: acceptanceMethod, acceptance_reference: acceptanceReference, accepted_by: context.user.id, accepted_at: now, activation_idempotency_key: key, created_by: context.user.id, ...(restoration ? { restoration_mode: restoration.mode, restoration_material_code: restoration.materialCode, catalog_price_version_id: restoration.priceVersionId, prosthetic_unit_count: restoration.prostheticUnitCount } : {}) }, terms, now, { planVersion: expectedPlanVersion, canonicalApprovedPrice: canonicalAmount, canonicalPriceSource: approvedCatalogAmount ? "APPROVED_CATALOG" : "OWNER_EXCEPTION", legacyEstimatedPrice: legacyAmount, priceOverride: priceChanged, priceOverrideReason: overrideReason, orthodonticAdditionalTreatment: Boolean(orthodonticContext?.case_id), orthodonticCaseId: orthodonticContext?.case_id ?? null });
    });
  }

  async clinicalServices(context: AuthContext, patientId: string, branchId: string) {
    this.requireAny(context, ["treatment_billing.activate", "patient_accounts.view"]);
    if (!context.roles.some((role) => role === "OWNER" || role === "RECEPTION")) throw new AppError("Permission denied", 403, "AUTH_FORBIDDEN");
    const patient = this.uuid(patientId, "patientId");
    const branch = this.uuid(branchId, "branchId");
    if (!context.branches.some((item) => item.id === branch)) throw new AppError("Branch access denied", 403, "BRANCH_FORBIDDEN");
    const rows = await this.repository.clinicalServiceLines(context.clinic.id, patient, [branch]);
    return Promise.all(rows.map(async (line: any) => {
      const covered = await this.repository.includedInActiveAgreement(context.clinic.id, line.patient_id, line.service_id);
      const catalog = await this.catalogAmount(context.clinic.id, line);
      return {
        id: line.id,
        visitId: line.visit_id,
        branchId: line.branch_id,
        serviceId: line.service_id,
        serviceName: line.service_name_snapshot,
        clinicalStatus: line.clinical_status,
        quantity: Number(line.quantity ?? 1),
        toothNumbers: line.tooth_numbers ?? [],
        surfaces: line.surfaces ?? [],
        note: line.note,
        completedAt: line.ended_at,
        financialStatus: line.charge_id ? "ACTIVATED" : covered ? "COVERED" : catalog ? "PENDING" : "OWNER_PRICING_REQUIRED",
        authorizedAmount: line.charge_id ? centsToMoney(moneyToCents(line.charge_amount)) : catalog?.amount ?? null,
        pricingSource: line.charge_id ? "ACTIVATED_CHARGE" : catalog?.priceSource ?? null,
      };
    }));
  }

  async activateClinicalService(context: AuthContext, lineId: string, input: Record<string, unknown>) {
    this.require(context, "treatment_billing.activate");
    if (!context.roles.some((role) => role === "OWNER" || role === "RECEPTION")) throw new AppError("Permission denied", 403, "AUTH_FORBIDDEN");
    const id = this.uuid(lineId, "serviceLineId");
    const branchId = this.uuid(input.branchId, "branchId");
    if (!context.branches.some((branch) => branch.id === branchId)) throw new AppError("Branch access denied", 403, "BRANCH_FORBIDDEN");
    const key = this.text(input.idempotencyKey, "idempotencyKey", 160);
    const overrideAmount = input.overrideAmount == null || input.overrideAmount === "" ? null : this.money(input.overrideAmount, "overrideAmount");
    const overrideReason = input.overrideReason == null || input.overrideReason === "" ? null : this.text(input.overrideReason, "overrideReason", 500);
    const requestFingerprint = financialCommandFingerprint(CLINICAL_SERVICE_ACTIVATION_OPERATION, { serviceLineId: id, branchId, overrideAmount, overrideReason });
    return this.repository.transaction(async (repo) => {
      const line = await repo.clinicalServiceLineForUpdate(context.clinic.id, id);
      if (!line) throw new AppError("Clinical service was not found", 404, "CLINICAL_SERVICE_NOT_FOUND");
      if (line.branch_id !== branchId || !context.branches.some((branch) => branch.id === line.branch_id)) throw new AppError("Branch access denied", 403, "BRANCH_FORBIDDEN");
      const [existingCharge, existingCommand] = await Promise.all([
        repo.chargeByServiceLine(context.clinic.id, id),
        repo.idempotencyCommand(context.clinic.id, CLINICAL_SERVICE_ACTIVATION_OPERATION, key),
      ]);
      if (existingCharge || existingCommand) {
        if (!existingCharge || !existingCommand) throw this.idempotencyConflict();
        this.assertCommandFingerprint(existingCommand, requestFingerprint);
        if (existingCharge.service_line_id !== id) throw this.idempotencyConflict();
        return this.projectClinicalCharge(existingCharge);
      }
      if (line.visit_status !== "COMPLETED" || line.clinical_status !== "COMPLETED" || line.treatment_plan_item_id)
        throw new AppError("Completed standalone clinical service is required", 409, "CLINICAL_SERVICE_NOT_FINANCE_ELIGIBLE");
      if (line.service_status !== "ACTIVE") throw new AppError("Service catalog item is inactive", 409, "CLINICAL_SERVICE_PRICING_UNAVAILABLE");
      if (await repo.includedInActiveAgreement(context.clinic.id, line.patient_id, line.service_id))
        throw new AppError("Clinical service is included in the active agreement", 409, "TREATMENT_INCLUDED_IN_ACTIVE_AGREEMENT");
      const catalog = await this.catalogAmount(context.clinic.id, line, repo);
      const ownerOverride = overrideAmount !== null;
      if (ownerOverride && (!context.roles.includes("OWNER") || !overrideReason))
        throw new AppError("Owner price override is required", 403, "TREATMENT_PRICE_OVERRIDE_REQUIRED");
      if (!ownerOverride && overrideReason) throw this.invalid("overrideReason");
      if (!catalog && !ownerOverride) throw new AppError("Approved catalog price is required", 409, "CLINICAL_SERVICE_PRICING_UNAVAILABLE");
      if (catalog && ownerOverride && moneyToCents(overrideAmount) === moneyToCents(catalog.amount)) throw this.invalid("overrideAmount");
      const amount = overrideAmount ?? catalog!.amount;
      const quantity = BigInt(Number(line.quantity ?? 1));
      if (ownerOverride && catalog?.restoration && moneyToCents(amount) % quantity !== 0n) throw this.invalid("overrideAmount");
      const claim = await repo.claimIdempotencyCommand(context.clinic.id, CLINICAL_SERVICE_ACTIVATION_OPERATION, key, requestFingerprint);
      this.assertCommandFingerprint(claim.row, requestFingerprint);
      if (!claim.created) throw this.idempotencyConflict();
      const charge = await repo.activateClinicalServiceLine(line, amount, context.user.id, this.now(), {
        priceSource: ownerOverride ? "MANUAL" : "APPROVED_DEFAULT",
        ownerOverride,
        overrideReason,
        restoration: !ownerOverride ? catalog?.restoration ?? null : catalog?.restoration ? { ...catalog.restoration, authorizedUnitPrice: centsToMoney(moneyToCents(amount) / BigInt(Number(line.quantity ?? 1))) } : null,
      });
      return this.projectClinicalCharge(charge);
    });
  }

  async get(context: AuthContext, itemId: string) {
    this.require(context, "patient_accounts.view");
    if (!context.roles.some((role) => role === "OWNER" || role === "RECEPTION")) {
      throw new AppError("Permission denied", 403, "AUTH_FORBIDDEN");
    }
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

  private async catalogAmount(clinicId: string, line: Record<string, any>, repository = this.repository) {
    const quantity = BigInt(Number(line.quantity ?? 1));
    if (line.restoration_mode && line.material_code) {
      const rate = await repository.latestRestorationRate(clinicId, line.material_code, line.restoration_mode);
      if (!rate) return null;
      return {
        amount: this.calculatedMoney(moneyToCents(rate.unit_price) * quantity, "catalogAmount"),
        priceSource: "APPROVED_DEFAULT",
        restoration: {
          mode: line.restoration_mode,
          materialCode: line.material_code,
          priceVersionId: rate.id,
          unitPrice: centsToMoney(moneyToCents(rate.unit_price)),
          authorizedUnitPrice: centsToMoney(moneyToCents(rate.unit_price)),
        },
      };
    }
    if (line.pricing_mode !== "APPROVED_DEFAULT" || line.reference_price == null || moneyToCents(line.reference_price) <= 0n) return null;
    const multiplier = ["PER_UNIT", "PER_TOOTH"].includes(line.pricing_unit) ? quantity : 1n;
    return { amount: this.calculatedMoney(moneyToCents(line.reference_price) * multiplier, "catalogAmount"), priceSource: "APPROVED_DEFAULT", restoration: null };
  }

  private projectClinicalCharge(charge: Record<string, any>) {
    return { id: charge.id, serviceLineId: charge.service_line_id, amount: centsToMoney(moneyToCents(charge.amount)), status: charge.status, finalizedAt: charge.finalized_at };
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
  private money(value: unknown, field: string) { try { const normalized = normalizeMoneyWithin(value, MONEY_NUMERIC_12_2_MAX_CENTS); if (moneyToCents(normalized) <= 0n) throw new Error(); return normalized; } catch { throw this.invalid(field); } }
  private calculatedMoney(value: bigint, field: string) { try { return centsToMoney(assertMoneyCentsWithin(value, MONEY_NUMERIC_12_2_MAX_CENTS)); } catch { throw this.invalid(field); } }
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
