import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { DocumentRepository } from "./document.repository";
import { DocumentService } from "./document.service";
import { LocalPrivateObjectStorage } from "./infrastructure/local-private-object-storage";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } =
  require("../../../scripts/test-database-guard") as {
    assertSafeTestDatabase: () => string;
  };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)(
  "Private patient documents PostgreSQL and filesystem integration",
  () => {
    let clinicId = "",
      branchId = "",
      otherBranchId = "",
      ownerId = "",
      receptionId = "",
      patientId = "",
      root = "";
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const context = (
      userId = receptionId,
      permissions = [
        "patient_documents.list",
        "patient_documents.upload_administrative",
        "patient_documents.download_administrative",
        "patient_documents.print_financial",
      ],
      branchIds = [branchId],
    ): AuthContext => ({
      user: {
        id: userId,
        username: "document.fixture",
        email: "document.fixture@example.invalid",
        name: "Document Fixture",
        initials: "D",
        status: "ACTIVE",
      },
      clinic: { id: clinicId, name: "Class Dent" },
      branches: branchIds.map((id) => ({ id, name: "Synthetic Documents Branch" })),
      roles: [userId === ownerId ? "OWNER" : "RECEPTION"],
      permissions,
    });
    const dependencies = [{}, {}, {}, {}] as any[];
    const service = () =>
      new DocumentService(
        new DocumentRepository(db),
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
      );
    const metadata = (
      key: string,
      overrides: Record<string, unknown> = {},
    ) => ({
      branchId,
      category: "PATIENT_DOCUMENT",
      title: "Synthetic private document",
      originalFilename: "synthetic.png",
      idempotencyKey: key,
      ...overrides,
    });

    beforeAll(async () => {
      root = await mkdtemp(path.join(os.tmpdir(), "class-dent-documents-"));
      const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first();
      clinicId = clinic.id;
      ownerId = (
        await db("users")
          .where({ clinic_id: clinicId, username: "owner" })
          .first()
      ).id;
      receptionId = (
        await db("users")
          .where({ clinic_id: clinicId, username: "reception" })
          .first()
      ).id;
      branchId = (
        await db("user_branches")
          .select("branch_id")
          .where({ clinic_id: clinicId, user_id: receptionId })
          .first()
      ).branch_id;
      otherBranchId = randomUUID();
      await db("branches").insert({
        id: otherBranchId,
        clinic_id: clinicId,
        code: `DOC-${otherBranchId.slice(0, 6)}`,
        name: "Synthetic Documents Other Branch",
      });
      patientId = randomUUID();
      await db("patients").insert({
        id: patientId,
        clinic_id: clinicId,
        file_number: "DOC-000001",
        full_name: "Synthetic Document Patient",
        phone: "01000000888",
        normalized_phone: "201000000888",
        status: "ACTIVE",
        created_by: ownerId,
        updated_by: ownerId,
      });
    });
    afterAll(async () => {
      await rm(root, { recursive: true, force: true });
      await db.destroy();
    });

    it("persists exact bytes across reload and a new storage adapter, and retries once", async () => {
      const first = await service().upload(
        context(),
        patientId,
        metadata("document-retry-0001"),
        png,
      );
      const retry = await service().upload(
        context(),
        patientId,
        metadata("document-retry-0001"),
        png,
      );
      expect(retry.id).toBe(first.id);
      const rows = await service().list(context(), patientId);
      expect(rows.filter((row) => row.id === first.id)).toHaveLength(1);
      const downloaded = await service().download(context(), first.id);
      expect(downloaded.bytes.equals(png)).toBe(true);
      expect(downloaded.bytes.toString("hex")).toBe(png.toString("hex"));
      expect(
        (await db("patient_attachments").where({ id: first.id }).first())
          .availability_status,
      ).toBe("AVAILABLE");
    });

    it("rejects cross-clinic metadata/content and Call Center access", async () => {
      const row = await service().upload(
        context(),
        patientId,
        metadata("document-security-0002"),
        png,
      );
      const other = {
        ...context(),
        clinic: { id: randomUUID(), name: "Other" },
        branches: [{ id: randomUUID(), name: "Other" }],
      };
      await expect(service().list(other, patientId)).rejects.toMatchObject({
        code: "PATIENT_NOT_FOUND",
      });
      await expect(service().download(other, row.id)).rejects.toMatchObject({
        code: "DOCUMENT_NOT_FOUND",
      });
      const callCenter = context(receptionId, []);
      callCenter.roles = ["CALL_CENTER"];
      await expect(service().list(callCenter, patientId)).rejects.toMatchObject(
        { statusCode: 403 },
      );
      await expect(
        service().download(callCenter, row.id),
      ).rejects.toMatchObject({ statusCode: 403 });
    });

    it("denies cross-branch download, quarantine and replacement without state or audit side effects", async () => {
      const administrativePermissions = [
        "patient_documents.list",
        "patient_documents.upload_administrative",
        "patient_documents.download_administrative",
        "patient_documents.quarantine",
      ];
      const otherBranchOwner = context(ownerId, administrativePermissions, [otherBranchId]);
      const branchAOwner = context(ownerId, administrativePermissions, [branchId]);
      const protectedDocument = await service().upload(
        otherBranchOwner,
        patientId,
        metadata("document-cross-branch-0011", { branchId: otherBranchId }),
        png,
      );
      const auditBefore = await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_QUARANTINED",
        entity_id: protectedDocument.id,
      }).count<{ count: string }>("* as count").first();

      await expect(service().download(branchAOwner, protectedDocument.id)).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      await expect(service().quarantine(branchAOwner, protectedDocument.id, "Synthetic unauthorized attempt")).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      await expect(service().quarantine(branchAOwner, protectedDocument.id, "Synthetic repeated unauthorized attempt")).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("patient_attachments").where({ id: protectedDocument.id }).first()).toMatchObject({ availability_status: "AVAILABLE", quarantined_by: null, quarantined_at: null, quarantine_reason: null });
      expect(await db("audit_logs").where({ action: "PATIENT_ATTACHMENT_QUARANTINED", entity_id: protectedDocument.id }).count<{ count: string }>("* as count").first()).toEqual(auditBefore);

      await expect(service().upload(
        branchAOwner,
        patientId,
        metadata("document-cross-branch-replacement-0012", {
          supersedesAttachmentId: protectedDocument.id,
          supersessionReason: "Synthetic forbidden cross-branch replacement",
        }),
        png,
      )).rejects.toMatchObject({ statusCode: 403, code: "AUTH_FORBIDDEN" });
      expect(await db("patient_attachments").where({ idempotency_key: "document-cross-branch-replacement-0012" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });

      const quarantined = await service().quarantine(otherBranchOwner, protectedDocument.id, "Synthetic authorized quarantine");
      expect(quarantined.status).toBe("QUARANTINED");
      expect(await db("audit_logs").where({ action: "PATIENT_ATTACHMENT_QUARANTINED", entity_id: protectedDocument.id, actor_user_id: ownerId }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
      await expect(service().quarantine(otherBranchOwner, randomUUID(), "Synthetic missing document")).rejects.toMatchObject({ statusCode: 404, code: "DOCUMENT_NOT_FOUND" });
    });

    it("quarantines mismatched and unsupported bytes without making them downloadable", async () => {
      await expect(
        service().upload(
          context(),
          patientId,
          metadata("document-mismatch-0003", {
            originalFilename: "synthetic.pdf",
          }),
          png,
        ),
      ).rejects.toMatchObject({ code: "DOCUMENT_TYPE_MISMATCH" });
      const mismatch = await db("patient_attachments")
        .where({
          clinic_id: clinicId,
          idempotency_key: "document-mismatch-0003",
        })
        .first();
      expect(mismatch.availability_status).toBe("QUARANTINED");
      await expect(
        service().download(context(), mismatch.id),
      ).rejects.toMatchObject({ code: "DOCUMENT_NOT_AVAILABLE" });
      await expect(
        service().upload(
          context(),
          patientId,
          metadata("document-unsupported-0004", {
            originalFilename: "synthetic.svg",
          }),
          Buffer.from("<svg></svg>"),
        ),
      ).rejects.toMatchObject({ code: "DOCUMENT_UNSUPPORTED_FORMAT" });
    });

    it("never reports AVAILABLE when durable storage fails", async () => {
      const failingStorage = {
        stage: async () => undefined,
        commit: async () => {
          throw new Error("synthetic storage failure");
        },
        read: async () => Buffer.alloc(0),
        exists: async () => false,
        discardStage: async () => undefined,
      };
      const failing = new DocumentService(
        new DocumentRepository(db),
        failingStorage,
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
      );
      await expect(
        failing.upload(
          context(),
          patientId,
          metadata("document-storage-fail-0005"),
          png,
        ),
      ).rejects.toMatchObject({ code: "DOCUMENT_STORAGE_FAILED" });
      expect(
        (
          await db("patient_attachments")
            .where({ idempotency_key: "document-storage-fail-0005" })
            .first()
        ).availability_status,
      ).toBe("FAILED");
    });

    it("keeps a durable object retryable when the final metadata transaction fails", async () => {
      const repository = new DocumentRepository(db);
      repository.transaction = ((
        work: (scoped: DocumentRepository) => Promise<unknown>,
      ) => work(repository)) as typeof repository.transaction;
      const update = repository.updateAttachment.bind(repository);
      let failFinalization = true;
      repository.updateAttachment = async (clinic, id, fields) => {
        if (fields.availability_status === "AVAILABLE" && failFinalization) {
          failFinalization = false;
          throw new Error("synthetic metadata commit failure");
        }
        return update(clinic, id, fields);
      };
      const unstable = new DocumentService(
        repository,
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
      );
      await expect(
        unstable.upload(
          context(),
          patientId,
          metadata("document-metadata-retry-0008"),
          png,
        ),
      ).rejects.toMatchObject({ code: "DOCUMENT_METADATA_COMMIT_FAILED" });
      expect(
        (
          await db("patient_attachments")
            .where({ idempotency_key: "document-metadata-retry-0008" })
            .first()
        ).availability_status,
      ).toBe("VALIDATING");
      const completed = await service().upload(
        context(),
        patientId,
        metadata("document-metadata-retry-0008"),
        png,
      );
      expect(completed.status).toBe("AVAILABLE");
      expect(
        await db("patient_attachments")
          .where({ idempotency_key: "document-metadata-retry-0008" })
          .count<{ count: string }>("* as count")
          .first(),
      ).toMatchObject({ count: "1" });
    });

    it("preserves the original and audits an explicit replacement relation", async () => {
      const original = await service().upload(
        context(),
        patientId,
        metadata("document-replacement-original-0009"),
        png,
      );
      const replacement = await service().upload(
        context(),
        patientId,
        metadata("document-replacement-new-0010", {
          supersedesAttachmentId: original.id,
          supersessionReason: "Synthetic wrong-page replacement",
        }),
        png,
      );
      expect(replacement.supersedesAttachmentId).toBe(original.id);
      expect(
        (await service().download(context(), original.id)).bytes.equals(png),
      ).toBe(true);
      expect(
        await db("audit_logs")
          .where({
            action: "PATIENT_ATTACHMENT_SUPERSEDED",
            entity_id: original.id,
          })
          .count<{ count: string }>("* as count")
          .first(),
      ).toMatchObject({ count: "1" });
    });

    it("binds a signed scan to the exact historical agreement version", async () => {
      const doctor = await db("doctor_profiles")
        .where({ clinic_id: clinicId, status: "ACTIVE" })
        .first();
      const [orthoCase] = await db("orthodontic_cases")
        .insert({
          clinic_id: clinicId,
          patient_id: patientId,
          origin_branch_id: branchId,
          responsible_doctor_id: doctor.id,
          diagnosis_summary: "Synthetic case",
          status: "ACTIVE",
          created_by: ownerId,
        })
        .returning("*");
      const [agreement] = await db("orthodontic_financial_agreements")
        .insert({
          clinic_id: clinicId,
          branch_id: branchId,
          patient_id: patientId,
          orthodontic_case_id: orthoCase.id,
          responsible_doctor_id: doctor.id,
          agreement_number: `DOC-${randomUUID().slice(0, 8)}`,
          status: "DRAFT",
          current_version: 2,
          created_by: ownerId,
        })
        .returning("*");
      const base = {
        clinic_id: clinicId,
        agreement_id: agreement.id,
        status: "SUPERSEDED",
        currency: "EGP",
        pricing_method: "FIXED_MONTHLY",
        agreed_total: "1000.00",
        down_payment_amount: "0.00",
        monthly_installment_count: 2,
        monthly_installment_amount: "500.00",
        final_payment_amount: "0.00",
        final_due_type: "NONE",
        created_by: ownerId,
      };
      const [version1] = await db("orthodontic_agreement_versions")
        .insert({ ...base, version: 1 })
        .returning("*");
      await db("orthodontic_agreement_versions").insert({
        ...base,
        version: 2,
        status: "DRAFT",
        agreed_total: "1200.00",
        monthly_installment_amount: "600.00",
      });
      const signed = await service().upload(
        context(),
        patientId,
        metadata("document-signed-v1-0006", {
          category: "SIGNED_AGREEMENT",
          title: "Synthetic signed agreement v1",
          originalFilename: "signed-v1.pdf",
          agreementId: agreement.id,
          agreementVersionId: version1.id,
        }),
        Buffer.from("%PDF-1.4\n%%EOF"),
      );
      expect(signed.agreementVersionId).toBe(version1.id);
      expect(
        (await service().agreementVersions(context(), patientId)).find(
          (item) => item.version === 2,
        )?.versionId,
      ).not.toBe(version1.id);
    });

    it("backs up and restores metadata-compatible bytes with the same checksum", async () => {
      const row = await service().upload(
        context(),
        patientId,
        metadata("document-backup-0007"),
        png,
      );
      const stored = await db("patient_attachments")
        .where({ id: row.id })
        .first();
      const restoredRoot = await mkdtemp(
        path.join(os.tmpdir(), "class-dent-documents-restore-"),
      );
      await cp(path.join(root, "objects"), path.join(restoredRoot, "objects"), {
        recursive: true,
      });
      const restored = await new LocalPrivateObjectStorage(restoredRoot).read(
        stored.storage_key,
      );
      expect(restored.equals(png)).toBe(true);
      expect(stored.sha256_checksum).toBe(row.checksum);
      await rm(restoredRoot, { recursive: true, force: true });
    });
  },
);
