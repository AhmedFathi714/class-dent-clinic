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

  it("passes category, price and duration as catalog defaults without touching historical records", async () => {
    const repository: any = { update: vi.fn().mockResolvedValue({ id: randomUUID(), name: "حشو تجميلي", category: "RESTORATIVE", referencePrice: "750.00", defaultDurationMinutes: 45, status: "ACTIVE" }) };
    const service = new ServiceCatalogService(repository);
    const context: any = { clinic: { id: randomUUID() }, user: { id: randomUUID() } };
    const id = randomUUID();
    await service.update(context, id, { name: "حشو تجميلي", category: "RESTORATIVE", referencePrice: "750", defaultDurationMinutes: 45 });
    expect(repository.update).toHaveBeenCalledWith(context.clinic.id, id, context.user.id, { name: "حشو تجميلي", category: "RESTORATIVE", referencePrice: "750.00", defaultDurationMinutes: 45 });
  });
});
