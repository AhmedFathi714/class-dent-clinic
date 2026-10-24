import type { ClinicService, ServicePricingMode, ServiceStatus } from "../service.types";
export interface ServiceRepository {
  list(clinicId: string, status?: ServiceStatus): Promise<ClinicService[]>;
  findById(clinicId: string, id: string): Promise<ClinicService | null>;
  create(clinicId: string, actorUserId: string, fields: { name: string; category: string; referencePrice: string; pricingMode: ServicePricingMode; defaultDurationMinutes: number | null }): Promise<ClinicService>;
  update(clinicId: string, id: string, actorUserId: string, fields: { name?: string; category?: string; referencePrice?: string; pricingMode?: ServicePricingMode; defaultDurationMinutes?: number | null }): Promise<ClinicService | null>;
  setStatus(clinicId: string, id: string, actorUserId: string, status: ServiceStatus): Promise<ClinicService | null>;
  restorationRateHistory(clinicId: string): Promise<Array<{ id: string; materialCode: string; materialName: string; revision: number; unitPrice: string; supportedModes: string[]; createdAt: Date }>>;
  createRestorationRateVersion(clinicId: string, materialCode: string, actorUserId: string, expectedCurrentRevision: number, unitPrice: string): Promise<{ id: string; materialCode: string; materialName: string; revision: number; unitPrice: string; supportedModes: string[]; createdAt: Date } | null>;
}
