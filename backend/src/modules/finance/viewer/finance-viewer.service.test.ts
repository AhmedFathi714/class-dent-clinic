import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../../auth/auth.types";
import type { FinanceViewerRepository } from "./finance-viewer.repository";
import { FinanceViewerService } from "./finance-viewer.service";

const branchA = "11111111-1111-4111-8111-111111111111";
const branchB = "22222222-2222-4222-8222-222222222222";

const context = (overrides: Partial<AuthContext> = {}): AuthContext => ({
  user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: "user-viewer", username: "viewer", email: "", name: "مراجع مالي", initials: "م", status: "ACTIVE" },
  clinic: { id: "clinic-1", name: "Class Dent" },
  branches: [{ id: branchA, name: "Branch A" }],
  roles: ["FINANCE_VIEWER"],
  permissions: ["finance.viewer.read"],
  ...overrides,
});

function repository(): FinanceViewerRepository {
  return {
    clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"),
    overview: vi.fn().mockResolvedValue({
      eventTotals: { PAYMENT_RECEIPT: "100.00", PREPAYMENT_RECEIPT: "50.00", PAYMENT_REVERSAL: "20.00" },
      pendingApprovals: [{ status: "PENDING", count: 2 }],
      cashDays: [],
    }),
    transactions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  };
}

describe("FinanceViewerService", () => {
  it("returns exact receipt arithmetic without subtracting later reversals", async () => {
    const reads = repository();
    const service = new FinanceViewerService(reads);
    await expect(service.overview(context(), { from: "2026-11-01", to: "2026-11-04", branchId: branchA }))
      .resolves.toMatchObject({ moneyReceived: "150.00", eventTotals: { PAYMENT_REVERSAL: "20.00" } });
    expect(reads.overview).toHaveBeenCalledWith(expect.objectContaining({ canReviewFinanceRequests: false }));

  });

  it("fails closed before repository access for missing permission, mixed roles or a revoked branch", async () => {
    const reads = repository();
    const service = new FinanceViewerService(reads);
    await expect(service.overview(context({ permissions: [] }), { from: "2026-11-01", to: "2026-11-04" }))
      .rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    await expect(service.overview(context({ roles: ["FINANCE_VIEWER", "OWNER"] }), { from: "2026-11-01", to: "2026-11-04" }))
      .rejects.toMatchObject({ statusCode: 403, code: "AUTH_FINANCE_VIEWER_ROLE_EXCLUSIVE" });
    await expect(service.overview(context(), { from: "2026-11-01", to: "2026-11-04", branchId: branchB }))
      .rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
    expect(reads.overview).not.toHaveBeenCalled();
  });

  it("rejects invalid or unbounded date and pagination input", async () => {
    const service = new FinanceViewerService(repository());
    await expect(service.overview(context(), { from: "2026-11-04", to: "2026-11-01" }))
      .rejects.toMatchObject({ statusCode: 400, code: "FINANCE_VIEWER_INVALID_INPUT" });
    await expect(service.overview(context(), { from: "2025-01-01", to: "2026-11-04" }))
      .rejects.toMatchObject({ statusCode: 400, code: "FINANCE_VIEWER_DATE_RANGE_TOO_LARGE" });
    await expect(service.transactions(context(), { from: "2026-11-01", to: "2026-11-04", page: 0, limit: 50 }))
      .rejects.toMatchObject({ statusCode: 400, code: "FINANCE_VIEWER_INVALID_INPUT" });
  });
});
