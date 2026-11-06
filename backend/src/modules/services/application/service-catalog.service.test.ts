import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ServiceCatalogService } from "./service-catalog.service";

describe("ServiceCatalogService future defaults", () => {
  it("removes reference prices from Call Center catalog responses", async () => {
    const repository: any = { list: vi.fn().mockResolvedValue([{ id: randomUUID(), name: "كشف", category: "GENERAL", referencePrice: "500.00", pricingMode: "APPROVED_DEFAULT", defaultDurationMinutes: 10, status: "ACTIVE" }]) };
    const service = new ServiceCatalogService(repository);
    const [item] = await service.list({ clinic: { id: randomUUID() }, roles: ["CALL_CENTER"] } as any);
    expect(item).toMatchObject({ name: "كشف", defaultDurationMinutes: 10 });
    expect(item).not.toHaveProperty("referencePrice");
    expect(item).not.toHaveProperty("pricingMode");
  });

  it("removes every monetary catalog field from Doctor responses", async () => {
    const repository: any = {
      list: vi.fn().mockResolvedValue([{
        id: randomUUID(),
        name: "تركيبة تجريبية",
        category: "PROSTHODONTIC",
        referencePrice: "3200.00",
        pricingMode: "APPROVED_DEFAULT",
        defaultDurationMinutes: 45,
        status: "ACTIVE",
        sourcePriceNote: "Synthetic private pricing note",
        restoration: {
          mode: "SINGLE_CROWN",
          materialCode: "SYNTHETIC",
          materialName: "Synthetic material",
          priceVersionId: randomUUID(),
          priceRevision: 3,
          unitPrice: "3200.00",
          supportedModes: ["SINGLE_CROWN"],
        },
      }]),
    };
    const service = new ServiceCatalogService(repository);

    const [item] = await service.list({ clinic: { id: randomUUID() }, roles: ["DOCTOR"] } as any);

    expect(item).toMatchObject({ name: "تركيبة تجريبية", category: "PROSTHODONTIC", defaultDurationMinutes: 45 });
    for (const field of ["referencePrice", "pricingMode", "sourcePriceNote"])
      expect(item).not.toHaveProperty(field);
    expect(item.restoration).toEqual({
      mode: "SINGLE_CROWN",
      materialCode: "SYNTHETIC",
      materialName: "Synthetic material",
      supportedModes: ["SINGLE_CROWN"],
    });
    expect(item.restoration).not.toHaveProperty("unitPrice");
    expect(item.restoration).not.toHaveProperty("priceVersionId");
  });

  it("passes category, price and duration as catalog defaults without touching historical records", async () => {
    const repository: any = { update: vi.fn().mockResolvedValue({ id: randomUUID(), name: "حشو تجميلي", category: "RESTORATIVE", referencePrice: "750.00", defaultDurationMinutes: 45, status: "ACTIVE" }) };
    const service = new ServiceCatalogService(repository);
    const context: any = { clinic: { id: randomUUID() }, user: { id: randomUUID() } };
    const id = randomUUID();
    await service.update(context, id, { name: "حشو تجميلي", category: "RESTORATIVE", referencePrice: "750", defaultDurationMinutes: 45 });
    expect(repository.update).toHaveBeenCalledWith(context.clinic.id, id, context.user.id, { name: "حشو تجميلي", category: "RESTORATIVE", referencePrice: "750.00", defaultDurationMinutes: 45 });
  });
});
