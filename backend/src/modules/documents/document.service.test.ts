import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../auth/auth.types";
import { DocumentService } from "./document.service";
import type { MalwareScanner } from "./contracts/malware-scanner";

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

  it("reports scanning available only when a scanner is configured", () => {
    const dependency = {} as never;
    const scanner = { configured: true, scan: vi.fn() } as unknown as MalwareScanner;
    const service = new DocumentService(dependency, dependency, dependency, dependency, dependency, dependency, 1024, () => new Date("2026-10-20T00:00:00Z"), false, scanner);

    expect(service.capabilities()).toEqual({ uploadEnabled: true, malwareScanningConfigured: true });
  });

  it("never advertises uploads as available when malware scanning is not configured", () => {
    const dependency = {} as never;
    const service = new DocumentService(
      dependency,
      dependency,
      dependency,
      dependency,
      dependency,
      dependency,
      1024,
      () => new Date("2026-10-20T00:00:00Z"),
      true,
    );

    expect(service.capabilities()).toEqual({ uploadEnabled: false, malwareScanningConfigured: false });
  });

  it("fails closed when a configured scanner returns an ambiguous result", async () => {
    const patientId = randomUUID(), branchId = randomUUID(), clinicId = randomUUID(), userId = randomUUID(), attachmentId = randomUUID();
    const updates: Array<Record<string, unknown>> = [];
    const repository = {
      transaction: vi.fn(async (work: (scoped: unknown) => Promise<unknown>) => work(repository)),
      patient: vi.fn().mockResolvedValue({ id: patientId }),
      patientHasBranchRelationship: vi.fn().mockResolvedValue(true),
      attachmentByRetry: vi.fn().mockResolvedValue(null),
      createAttachment: vi.fn().mockImplementation(async (input: Record<string, unknown>) => ({ ...input, id: attachmentId })),
      updateAttachment: vi.fn().mockImplementation(async (_clinicId: string, _id: string, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      beginAttachmentValidation: vi.fn().mockImplementation(async (_clinicId: string, _id: string, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      updateCurrentAttachmentOperation: vi.fn().mockImplementation(async (_clinicId: string, _id: string, _checksum: string, _scanStatus: string, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      quarantineCurrentUploadOperation: vi.fn().mockImplementation(async (_clinicId: string, _id: string, _storageKey: string, _status: string, _scanStatus: string, _checksum: string | null, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      audit: vi.fn().mockResolvedValue(undefined),
    };
    const storage = { exists: vi.fn(), read: vi.fn(), stage: vi.fn(), commit: vi.fn(), discardStage: vi.fn().mockResolvedValue(undefined) };
    const scanner = { configured: true, scan: vi.fn().mockResolvedValue({ status: "UNKNOWN" }) } as unknown as MalwareScanner;
    const dependency = {} as never;
    const service = new DocumentService(repository as never, storage as never, dependency, dependency, dependency, dependency, 1024, () => new Date("2026-10-20T00:00:00Z"), false, scanner);
    const context = { user: { id: userId }, clinic: { id: clinicId, name: "Synthetic" }, branches: [{ id: branchId, name: "Synthetic Branch" }], roles: ["RECEPTION"], permissions: ["patient_documents.upload_administrative"] } as unknown as AuthContext;
    const metadata = { branchId, category: "PATIENT_DOCUMENT", title: "Synthetic", originalFilename: "synthetic.png", idempotencyKey: "synthetic-ambiguous-scan" };
    const png = Buffer.from([137,80,78,71,13,10,26,10,0]);

    await expect(service.upload(context, patientId, metadata, png)).rejects.toMatchObject({ statusCode: 503, code: "DOCUMENT_MALWARE_SCAN_FAILED" });
    expect(storage.stage).not.toHaveBeenCalled();
    expect(storage.commit).not.toHaveBeenCalled();
    expect(updates).toContainEqual(expect.objectContaining({ availability_status: "FAILED", malware_scan_status: "FAILED" }));
    expect(updates).not.toContainEqual(expect.objectContaining({ availability_status: "AVAILABLE" }));
  });

  it("quarantines an infected file before private storage and never makes it available", async () => {
    const patientId = randomUUID(), branchId = randomUUID(), clinicId = randomUUID(), userId = randomUUID(), attachmentId = randomUUID();
    const updates: Array<Record<string, unknown>> = [];
    const repository = {
      transaction: vi.fn(async (work: (scoped: unknown) => Promise<unknown>) => work(repository)),
      patient: vi.fn().mockResolvedValue({ id: patientId }),
      patientHasBranchRelationship: vi.fn().mockResolvedValue(true),
      attachmentByRetry: vi.fn().mockResolvedValue(null),
      createAttachment: vi.fn().mockImplementation(async (input: Record<string, unknown>) => ({ ...input, id: attachmentId })),
      updateAttachment: vi.fn().mockImplementation(async (_clinicId: string, _id: string, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      beginAttachmentValidation: vi.fn().mockImplementation(async (_clinicId: string, _id: string, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      updateCurrentAttachmentOperation: vi.fn().mockImplementation(async (_clinicId: string, _id: string, _checksum: string, _scanStatus: string, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      quarantineCurrentUploadOperation: vi.fn().mockImplementation(async (_clinicId: string, _id: string, _storageKey: string, _status: string, _scanStatus: string, _checksum: string | null, fields: Record<string, unknown>) => {
        updates.push(fields);
        return { id: attachmentId, ...fields };
      }),
      audit: vi.fn().mockResolvedValue(undefined),
    };
    const storage = { exists: vi.fn(), read: vi.fn(), stage: vi.fn(), commit: vi.fn(), discardStage: vi.fn().mockResolvedValue(undefined) };
    const scanner = { configured: true, scan: vi.fn().mockResolvedValue({ status: "INFECTED", signature: "Synthetic.Test.Signature" }) } as unknown as MalwareScanner;
    const dependency = {} as never;
    const service = new DocumentService(repository as never, storage as never, dependency, dependency, dependency, dependency, 1024, () => new Date("2026-10-20T00:00:00Z"), false, scanner);
    const context = { user: { id: userId }, clinic: { id: clinicId, name: "Synthetic" }, branches: [{ id: branchId, name: "Synthetic Branch" }], roles: ["RECEPTION"], permissions: ["patient_documents.upload_administrative"] } as unknown as AuthContext;
    const metadata = { branchId, category: "PATIENT_DOCUMENT", title: "Synthetic", originalFilename: "synthetic.png", idempotencyKey: "synthetic-idempotency" };
    const png = Buffer.from([137,80,78,71,13,10,26,10,0]);

    await expect(service.upload(context, patientId, metadata, png)).rejects.toMatchObject({ statusCode: 422, code: "DOCUMENT_MALWARE_DETECTED" });
    expect(scanner.scan).toHaveBeenCalledWith(png);
    expect(storage.stage).not.toHaveBeenCalled();
    expect(storage.commit).not.toHaveBeenCalled();
    expect(updates).toContainEqual(expect.objectContaining({ availability_status: "QUARANTINED", malware_scan_status: "FAILED", failure_code: "DOCUMENT_MALWARE_DETECTED" }));
    expect(updates).not.toContainEqual(expect.objectContaining({ availability_status: "AVAILABLE" }));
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
