import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../../auth/auth.types";
import { SupplierService } from "./supplier.service";

const context = (): AuthContext => ({
  user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: randomUUID(), username: "supplier.fixture", email: "supplier.fixture@example.invalid", name: "Supplier Fixture", initials: "SF", status: "ACTIVE" },
  clinic: { id: randomUUID(), name: "Fixture" },
  branches: [{ id: randomUUID(), name: "Fixture Branch" }],
  roles: ["OWNER"],
  permissions: ["supplier_invoices.create"],
});

describe("SupplierService money boundaries", () => {
  it("keeps the numeric(14,2) range independent from patient-finance limits", async () => {
    const repository = { transaction: vi.fn().mockResolvedValue({ amount: "999999999999.99" }) };
    const service = new SupplierService(repository as never);
    const actor = context();

    await expect(service.invoice(actor, randomUUID(), {
      branchId: actor.branches[0].id,
      invoiceNumber: "MAX-14-2",
      invoiceDate: "2026-11-07",
      amount: "999999999999.99",
      idempotencyKey: "supplier-max-boundary",
    })).resolves.toMatchObject({ amount: "999999999999.99" });
    expect(repository.transaction).toHaveBeenCalledTimes(1);
  });

  it("rejects one cent beyond numeric(14,2) before repository access", async () => {
    const repository = { transaction: vi.fn() };
    const service = new SupplierService(repository as never);
    const actor = context();

    await expect(service.invoice(actor, randomUUID(), {
      branchId: actor.branches[0].id,
      invoiceNumber: "OVERFLOW-14-2",
      invoiceDate: "2026-11-07",
      amount: "1000000000000.00",
      idempotencyKey: "supplier-overflow-boundary",
    })).rejects.toMatchObject({ statusCode: 400, code: "SUPPLIER_INVALID_INPUT" });
    expect(repository.transaction).not.toHaveBeenCalled();
  });
});
