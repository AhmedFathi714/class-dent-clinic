import { describe, expect, it } from "vitest";
import { financialCommandFingerprint } from "../../../shared/financial-command-identity";

const financeCommandMigration = require(
  "../../../../database/migrations/202610270002_finance_idempotency_commands",
) as { down: () => Promise<void> };

describe("financial command identity", () => {
  it("canonicalizes object keys, allocation order, and money representation", () => {
    const first = financialCommandFingerprint("PAYMENT", {
      patientId: "patient-a",
      amount: "100.00",
      allocations: [
        { chargeId: "charge-b", amount: "60.00" },
        { chargeId: "charge-a", amount: "40.00" },
      ],
    });
    const second = financialCommandFingerprint("PAYMENT", {
      allocations: [
        { amount: "40.00", chargeId: "charge-a" },
        { amount: "60.00", chargeId: "charge-b" },
      ],
      amount: "100.00",
      patientId: "patient-a",
    });

    expect(first).toEqual(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps materially different financial intent distinct", () => {
    const original = financialCommandFingerprint("PAYMENT", {
      patientId: "patient-a",
      allocationMode: "EXPLICIT",
      allocations: [{ chargeId: "charge-a", amount: "100.00" }],
    });
    const changedTarget = financialCommandFingerprint("PAYMENT", {
      patientId: "patient-a",
      allocationMode: "EXPLICIT",
      allocations: [{ chargeId: "charge-b", amount: "100.00" }],
    });
    const automatic = financialCommandFingerprint("PAYMENT", {
      patientId: "patient-a",
      allocationMode: "AUTO",
      allocations: [],
    });

    expect(changedTarget).not.toBe(original);
    expect(automatic).not.toBe(original);
  });

  it("refuses to roll back canonical financial command history", async () => {
    await expect(financeCommandMigration.down()).rejects.toThrow(
      "Finance idempotency command history is irreversible",
    );
  });
});
