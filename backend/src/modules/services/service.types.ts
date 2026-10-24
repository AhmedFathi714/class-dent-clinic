export type ServiceStatus = "ACTIVE" | "INACTIVE";
export type ServicePricingMode = "MANUAL_REQUIRED" | "APPROVED_DEFAULT";
export type RestorationMode = "SINGLE_CROWN" | "BRIDGE";
export interface RestorationPricing {
  mode: RestorationMode;
  materialCode: string;
  materialName: string;
  priceVersionId: string;
  priceRevision: number;
  unitPrice: string;
  supportedModes: RestorationMode[];
}
export interface ClinicService { id: string; clinicId: string; name: string; category: string; referencePrice: string | null; pricingMode: ServicePricingMode; pricingUnit?: "PER_TOOTH" | "PER_UNIT" | "PER_CASE" | null; defaultDurationMinutes: number | null; currency: "EGP"; status: ServiceStatus; businessCode: string | null; sourcePriceNote: string | null; restoration: RestorationPricing | null; createdAt: Date; updatedAt: Date; }
