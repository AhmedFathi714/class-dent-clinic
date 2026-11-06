import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import type { ServiceRepository } from "../contracts/service.repository";
import type { ClinicService, ServicePricingMode, ServiceStatus } from "../service.types";
export class ServiceCatalogService {
  constructor(private readonly repository: ServiceRepository) {}
  async list(context: AuthContext, status: ServiceStatus | null = "ACTIVE") { return (await this.repository.list(context.clinic.id, status ?? undefined)).map((item) => this.project(context, item)); }
  async get(context: AuthContext, id: string) { this.uuid(id); const item = await this.repository.findById(context.clinic.id, id); if (!item) throw new AppError("Service was not found", 404, "SERVICE_NOT_FOUND"); return this.project(context, item); }
  create(context: AuthContext, input: Record<string, unknown>) { return this.repository.create(context.clinic.id, context.user.id, { name: this.name(input.name), category: this.category(input.category), referencePrice: this.price(input.referencePrice), pricingMode: this.pricingMode(input.pricingMode), defaultDurationMinutes: this.duration(input.defaultDurationMinutes) }); }
  async update(context: AuthContext, id: string, input: Record<string, unknown>) { this.uuid(id); const fields: { name?: string; category?: string; referencePrice?: string; pricingMode?: ServicePricingMode; defaultDurationMinutes?: number | null } = {}; if ("name" in input) fields.name = this.name(input.name); if ("category" in input) fields.category = this.category(input.category); if ("referencePrice" in input) fields.referencePrice = this.price(input.referencePrice); if ("pricingMode" in input) fields.pricingMode = this.pricingMode(input.pricingMode); if ("defaultDurationMinutes" in input) fields.defaultDurationMinutes = this.duration(input.defaultDurationMinutes); if (!Object.keys(fields).length) throw this.invalid("body"); const item = await this.repository.update(context.clinic.id, id, context.user.id, fields); if (!item) throw new AppError("Service was not found", 404, "SERVICE_NOT_FOUND"); return item; }
  deactivate(context: AuthContext, id: string) { return this.status(context, id, "INACTIVE"); }
  reactivate(context: AuthContext, id: string) { return this.status(context, id, "ACTIVE"); }
  restorationRateHistory(context: AuthContext) { return this.repository.restorationRateHistory(context.clinic.id); }
  async createRestorationRateVersion(context: AuthContext, materialCode: string, input: Record<string, unknown>) { if (!/^[A-Z][A-Z0-9_]{1,79}$/.test(materialCode)) throw this.invalid("materialCode"); const revision = Number(input.expectedCurrentRevision); if (!Number.isInteger(revision) || revision < 1) throw this.invalid("expectedCurrentRevision"); const created = await this.repository.createRestorationRateVersion(context.clinic.id, materialCode, context.user.id, revision, this.price(input.unitPrice)); if (!created) throw new AppError("Restoration rate changed", 409, "RESTORATION_RATE_VERSION_CONFLICT"); return created; }
  private async status(context: AuthContext, id: string, status: ServiceStatus) { this.uuid(id); const item = await this.repository.setStatus(context.clinic.id, id, context.user.id, status); if (!item) throw new AppError("Service was not found", 404, "SERVICE_NOT_FOUND"); return item; }
  private name(value: unknown) { if (typeof value !== "string" || value.trim().length < 1 || value.trim().length > 160) throw this.invalid("name"); return value.trim().replace(/\s+/g, " "); }
  private category(value: unknown) { const values = ["GENERAL", "PREVENTIVE", "RESTORATIVE", "ENDODONTIC", "SURGERY", "PROSTHODONTIC", "ORTHODONTIC", "IMPLANTOLOGY", "COSMETIC"] as const; if (typeof value !== "string" || !values.includes(value as typeof values[number])) throw this.invalid("category"); return value; }
  private duration(value: unknown) { if (value === null || value === undefined || value === "") return null; const number = Number(value); if (!Number.isInteger(number) || number < 1 || number > 720) throw this.invalid("defaultDurationMinutes"); return number; }
  private price(value: unknown) { if (typeof value !== "string" || !/^\d+(?:\.\d{1,2})?$/.test(value)) throw this.invalid("referencePrice"); const [whole, fraction = ""] = value.split("."); if (whole.length > 10) throw this.invalid("referencePrice"); return `${BigInt(whole)}.${fraction.padEnd(2, "0")}`; }
  private pricingMode(value: unknown): ServicePricingMode { if (value === undefined || value === "") return "MANUAL_REQUIRED"; if (value !== "MANUAL_REQUIRED" && value !== "APPROVED_DEFAULT") throw this.invalid("pricingMode"); return value; }
  private project(context: AuthContext, item: ClinicService) {
    const moneyHidden = context.roles.some((role) => role === "CALL_CENTER" || role === "DOCTOR") && !context.roles.includes("OWNER");
    if (!moneyHidden) return item;
    const { referencePrice: _referencePrice, pricingMode: _pricingMode, sourcePriceNote: _sourcePriceNote, restoration, ...safe } = item;
    return {
      ...safe,
      restoration: restoration ? {
        mode: restoration.mode,
        materialCode: restoration.materialCode,
        materialName: restoration.materialName,
        supportedModes: restoration.supportedModes,
      } : null,
    };
  }
  private uuid(value: string) { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw this.invalid("id"); }
  private invalid(field: string) { return new AppError(`Invalid ${field}`, 400, "SERVICE_INVALID_INPUT", { field }); }
}
