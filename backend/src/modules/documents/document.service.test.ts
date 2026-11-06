import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../auth/auth.types";
import { DocumentService } from "./document.service";

describe("DocumentService production upload safety", () => {
  it("reports uploads unavailable when the production safety gate is closed", () => {
    const dependency = {} as never;
    const service = new DocumentService(dependency, dependency, dependency, dependency, dependency, dependency, 1024, () => new Date("2026-10-20T00:00:00Z"), false);
    expect(service.capabilities()).toEqual({ uploadEnabled: false, malwareScanningConfigured: false });
  });

  it("fails closed before persistence when unscanned uploads are disabled", async () => {
    const dependency = {} as never;
    const service = new DocumentService(dependency, dependency, dependency, dependency, dependency, dependency, 1024, () => new Date("2026-10-20T00:00:00Z"), false);
    const context = { user: { id: "synthetic" }, clinic: { id: "synthetic", name: "Synthetic" }, branches: [], roles: ["RECEPTION"], permissions: ["patient_documents.upload_administrative"] } as unknown as AuthContext;

    await expect(service.upload(context, "not-a-patient-id", { category: "PATIENT_DOCUMENT" } as never, Buffer.from("synthetic"))).rejects.toMatchObject({ statusCode: 503, code: "DOCUMENT_UPLOAD_NOT_CONFIGURED" });
  });

  it("does not disclose clinical Visit or orthodontic case links to administrative-only uploaders", async () => {
    const patientId = randomUUID(), branchId = randomUUID();
    const repository = {
      patient: vi.fn().mockResolvedValue({ id: patientId }),
      patientHasBranchRelationship: vi.fn().mockResolvedValue(true),
      linkableVisits: vi.fn(),
      linkableCases: vi.fn(),
    };
    const dependency = {} as never;
    const service = new DocumentService(repository as never, dependency, dependency, dependency, dependency, dependency);
    const context = { user: { id: randomUUID() }, clinic: { id: randomUUID(), name: "Synthetic" }, branches: [{ id: branchId, name: "Synthetic Branch" }], roles: ["RECEPTION"], permissions: ["patient_documents.upload_administrative"] } as unknown as AuthContext;

    await expect(service.linkOptions(context, patientId)).resolves.toEqual({ visits: [], orthodonticCases: [] });
    expect(repository.linkableVisits).not.toHaveBeenCalled();
    expect(repository.linkableCases).not.toHaveBeenCalled();
  });

  it("returns only branch-scoped link options to an authorized clinical Owner", async () => {
    const patientId = randomUUID(), branchId = randomUUID(), visitId = randomUUID(), caseId = randomUUID();
    const repository = {
      patient: vi.fn().mockResolvedValue({ id: patientId }),
      patientHasBranchRelationship: vi.fn().mockResolvedValue(true),
      linkableVisits: vi.fn().mockResolvedValue([{ id: visitId, branch_id: branchId, started_at: new Date("2026-11-06T10:00:00Z"), status: "COMPLETED" }]),
      linkableCases: vi.fn().mockResolvedValue([{ id: caseId, origin_branch_id: branchId, clinical_stage: "ALIGNMENT", status: "ACTIVE" }]),
    };
    const dependency = {} as never;
    const service = new DocumentService(repository as never, dependency, dependency, dependency, dependency, dependency);
    const context = { user: { id: randomUUID() }, clinic: { id: randomUUID(), name: "Synthetic" }, branches: [{ id: branchId, name: "Synthetic Branch" }], roles: ["OWNER"], permissions: ["patient_documents.upload_clinical", "patients.view_clinical"] } as unknown as AuthContext;

    await expect(service.linkOptions(context, patientId)).resolves.toMatchObject({ visits: [{ id: visitId, branchId }], orthodonticCases: [{ id: caseId, branchId }] });
    expect(repository.linkableVisits).toHaveBeenCalledWith(context.clinic.id, patientId, [branchId]);
  });

  it.each([
    {
      type: "ORTHODONTIC_NOTEBOOK" as const,
      input: {},
      repositoryMethod: "orthodonticPrintData",
      existing: { orthodonticCase: { origin_branch_id: randomUUID() }, notes: [] },
      code: "ORTHODONTIC_CASE_NOT_FOUND",
      permissions: ["patient_documents.print_clinical", "patients.view_clinical"],
    },
    {
      type: "ORTHODONTIC_AGREEMENT" as const,
      input: { agreementId: randomUUID(), version: 1 },
      repositoryMethod: "agreementVersionPrintData",
      existing: { agreement: { branch_id: randomUUID() } },
      code: "ORTHODONTIC_AGREEMENT_NOT_FOUND",
      permissions: ["patient_documents.print_financial"],
    },
  ])("masks cross-branch $type records like missing records", async ({ type, input, repositoryMethod, existing, code, permissions }) => {
    const patientId = randomUUID();
    const branchId = randomUUID();
    const repository = {
      [repositoryMethod]: vi.fn()
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(null),
    } as Record<string, ReturnType<typeof vi.fn>>;
    const patients = { get: vi.fn().mockResolvedValue({ id: patientId }) };
    const dependency = {} as never;
    const service = new DocumentService(
      repository as never,
      dependency,
      patients as never,
      dependency,
      dependency,
      dependency,
    );
    const context = {
      user: { id: randomUUID() },
      clinic: { id: randomUUID(), name: "Synthetic" },
      branches: [{ id: branchId, name: "Synthetic Branch" }],
      roles: ["OWNER"],
      permissions,
    } as unknown as AuthContext;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(service.printSnapshot(context, patientId, { type, ...input })).rejects.toMatchObject({
        statusCode: 404,
        code,
      });
    }
  });
});
