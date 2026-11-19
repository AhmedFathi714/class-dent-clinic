import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../../auth/auth.types";
import { FinanceService } from "./finance.service";

const context = (permissions: string[]): AuthContext => ({ user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: randomUUID(), username: "finance.fixture", email: "finance.fixture@example.invalid", name: "Finance Fixture", initials: "F", status: "ACTIVE" }, clinic: { id: randomUUID(), name: "Fixture" }, branches: [{ id: randomUUID(), name: "Fixture" }], roles: ["OWNER"], permissions });

describe("FinanceService validation", () => {
  it("rejects zero and negative-equivalent payment values before persistence", async () => {
    const repository = { transaction: vi.fn() };
    const service = new FinanceService(repository as never);
    const actor = context(["payments.create"]);
    await expect(service.postPayment(actor, { patientId: randomUUID(), branchId: actor.branches[0].id, amount: "0.00", method: "CASH", idempotencyKey: "fixture-payment" })).rejects.toMatchObject({ code: "FINANCE_INVALID_INPUT" });
    expect(repository.transaction).not.toHaveBeenCalled();
  });

  it("rejects patient-finance amounts beyond numeric(12,2) before repository access", async () => {
    const repository = { transaction: vi.fn() };
    const service = new FinanceService(repository as never);
    const actor = context(["payments.create"]);
    await expect(service.postPayment(actor, {
      patientId: randomUUID(),
      branchId: actor.branches[0].id,
      amount: "10000000000.00",
      method: "CARD",
      idempotencyKey: "overflow-payment-fixture",
    })).rejects.toMatchObject({ statusCode: 400, code: "FINANCE_INVALID_INPUT" });
    expect(repository.transaction).not.toHaveBeenCalled();
  });

  it("rejects overflow while preparing financial recovery before patient lookup or envelope creation", async () => {
    const repository = { patientHasBranchRelationship: vi.fn() };
    const service = new FinanceService(repository as never);
    const actor = context(["payments.create"]);
    const patientId = randomUUID();
    await expect(service.prepareRecoveryCommand(actor, {
      resourceType: "PATIENT",
      resourceId: patientId,
      operationType: "PAYMENT",
      command: {
        patientId,
        branchId: actor.branches[0].id,
        amount: "10000000000.00",
        method: "CARD",
        idempotencyKey: "overflow-recovery-fixture",
      },
    })).rejects.toMatchObject({ statusCode: 400, code: "FINANCE_INVALID_INPUT" });
    expect(repository.patientHasBranchRelationship).not.toHaveBeenCalled();
  });

  it("keeps adjustments Owner-authorized through backend permission", async () => {
    const repository = { transaction: vi.fn() };
    const service = new FinanceService(repository as never);
    await expect(service.createAdjustment(context([]), { patientId: randomUUID(), chargeId: randomUUID(), type: "DISCOUNT", amount: "10.00", reason: "Fixture", idempotencyKey: "fixture-adjustment" })).rejects.toMatchObject({ statusCode: 403 });
    expect(repository.transaction).not.toHaveBeenCalled();
  });

  it("does not collect an attendance installment before a qualifying check-in", async () => {
    const actor = context(["payments.create"]), patientId = randomUUID(), chargeId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      patientHasBranchRelationship: vi.fn().mockResolvedValue(true),
      patientChargeIds: vi.fn().mockResolvedValue([chargeId]),
      idempotencyCommand: vi.fn().mockResolvedValue(null),
      claimIdempotencyCommand: vi.fn().mockImplementation(async (_clinicId: string, _operation: string, _key: string, requestFingerprint: string) => ({ created: true, row: { canonical_version: 1, request_fingerprint: requestFingerprint } })),
      paymentByKey: vi.fn().mockResolvedValue(null), lockPatient: vi.fn().mockResolvedValue({ id: patientId }),
      clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"), lockCashDay: vi.fn().mockResolvedValue(null),
      patientBalance: vi.fn().mockResolvedValue("900.00"),
      outstandingCharges: vi.fn().mockResolvedValue([{ id: chargeId, remaining: "900.00", installmentDueType: "ATTENDANCE", installmentDueDate: null, payableNow: false }]),
    };
    const service = new FinanceService(repository as never, () => new Date("2026-10-17T10:00:00.000Z"));
    await expect(service.postPayment(actor, { patientId, branchId: actor.branches[0].id, amount: "900.00", method: "CARD", allocations: [{ chargeId, amount: "900.00" }], idempotencyKey: "attendance-not-due-fixture" })).rejects.toMatchObject({ code: "AGREEMENT_INSTALLMENT_NOT_DUE" });
  });

  it("corrects only the manual external reference with Owner permission and an immutable reason", async () => {
    const actor = context(["payments.external_reference.correct"]); const paymentId = randomUUID(); const correction = { id: randomUUID(), old_external_reference: "OLD-REF", new_external_reference: "NEW-REF" };
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      patientHasBranchRelationship: vi.fn().mockResolvedValue(true),
      idempotencyCommand: vi.fn().mockResolvedValue(null),
      claimIdempotencyCommand: vi.fn().mockImplementation(async (_clinicId: string, _operation: string, _key: string, requestFingerprint: string) => ({ created: true, row: { canonical_version: 1, request_fingerprint: requestFingerprint } })),
      externalReferenceCorrectionByKey: vi.fn().mockResolvedValue(null),
      lockPayment: vi.fn().mockResolvedValue({ id: paymentId, patient_id: randomUUID(), branch_id: actor.branches[0].id, external_reference: "OLD-REF" }),
      correctPaymentExternalReference: vi.fn().mockResolvedValue(correction),
    };
    const service = new FinanceService(repository as never, () => new Date("2026-10-15T10:00:00.000Z"));
    await expect(service.correctPaymentExternalReference(actor, paymentId, { newExternalReference: "NEW-REF", reason: "Manual entry correction", idempotencyKey: "reference-correction-fixture" })).resolves.toEqual(correction);
    expect(repository.correctPaymentExternalReference).toHaveBeenCalledWith(expect.objectContaining({ payment_id: paymentId, old_external_reference: "OLD-REF", new_external_reference: "NEW-REF", reason: "Manual entry correction", corrected_by: actor.user.id }));
    await expect(service.correctPaymentExternalReference({ ...actor, permissions: [] }, paymentId, { newExternalReference: "X", reason: "Y", idempotencyKey: "forbidden" })).rejects.toMatchObject({ statusCode: 403 });
  });
});
