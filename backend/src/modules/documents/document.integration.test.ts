import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { AuthContext } from "../auth/auth.types";
import { DocumentRepository } from "./document.repository";
import { createDocumentRouter } from "./document.routes";
import { DocumentService } from "./document.service";
import { LocalPrivateObjectStorage } from "./infrastructure/local-private-object-storage";
import type { MalwareScanner } from "./contracts/malware-scanner";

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
      otherBranchPatientId = "",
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
      user: { mustChangePassword: false, temporaryPasswordExpiresAt: null,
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
    const cleanScanner = {
      configured: true,
      scan: async () => ({ status: "CLEAN" as const }),
    } satisfies MalwareScanner;
    const service = () =>
      new DocumentService(
        new DocumentRepository(db),
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
        20 * 1024 * 1024,
        () => new Date(),
        false,
        cleanScanner,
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
    const encodedMetadata = (value: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
    const uploadApp = () => {
      const receptionPermissions = [
        "patient_documents.list",
        "patient_documents.upload_administrative",
        "patient_documents.download_administrative",
        "patient_documents.print_financial",
      ];
      const contexts: Record<string, AuthContext> = {
        finance: {
          ...context(receptionId, ["finance.viewer.read"]),
          roles: ["FINANCE_VIEWER"],
        },
        noUpload: {
          ...context(receptionId, ["appointments.view"]),
          roles: ["CALL_CENTER"],
        },
        reception: context(receptionId, receptionPermissions),
        revokedList: context(receptionId, ["patient_documents.list"]),
        revokedQuarantine: context(receptionId, ["patient_documents.quarantine"]),
        clinicalOnly: {
          ...context(receptionId, [
            "patient_documents.download_clinical",
            "patients.view_clinical",
          ]),
          roles: ["DOCTOR"],
        },
        clinicalUploader: {
          ...context(receptionId, [
            "patient_documents.upload_clinical",
            "patients.view_clinical",
          ]),
          roles: ["DOCTOR"],
        },
        revokedBranch: context(receptionId, receptionPermissions, []),
      };
      const authenticator: RequestAuthenticator = {
        authenticateRequest: async (token) => ({
          context: contexts[token] ?? contexts.noUpload,
          sessionId: token,
        }),
      };
      const app = express();
      app.use(express.json());
      app.use("/api/documents", createDocumentRouter(authenticator, service()));
      app.use(notFoundMiddleware);
      app.use(errorMiddleware);
      return app;
    };
    const postUpload = (
      app: ReturnType<typeof express>,
      token: string,
      targetPatientId: string,
      input: Record<string, unknown>,
      body = png,
    ) => request(app)
      .post(`/api/documents/patients/${targetPatientId}/attachments`)
      .set("Authorization", `Bearer ${token}`)
      .set("Content-Type", "application/octet-stream")
      .set("X-Document-Metadata", encodedMetadata(input))
      .send(body);
    const storageFiles = async () => (await readdir(root, { recursive: true }))
      .filter((entry) => !entry.endsWith(".DS_Store"))
      .sort();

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
      await db("patient_registration_origins").insert({
        clinic_id: clinicId,
        patient_id: patientId,
        branch_id: branchId,
        registered_by: ownerId,
        idempotency_key: "document-patient-origin-branch-a",
      });
      otherBranchPatientId = randomUUID();
      await db("patients").insert({
        id: otherBranchPatientId,
        clinic_id: clinicId,
        file_number: "DOC-000002",
        full_name: "Synthetic Other Branch Document Patient",
        phone: "01000000889",
        normalized_phone: "201000000889",
        status: "ACTIVE",
        created_by: ownerId,
        updated_by: ownerId,
      });
      await db("patient_registration_origins").insert({
        clinic_id: clinicId,
        patient_id: otherBranchPatientId,
        branch_id: otherBranchId,
        registered_by: ownerId,
        idempotency_key: "document-patient-origin-branch-b",
      });
    });
    afterAll(async () => {
      await rm(root, { recursive: true, force: true });
      await db.destroy();
    });

    it("denies callers without document-upload capability before body parsing or patient lookup without side effects", async () => {
      const app = uploadApp();
      const missingPatientId = randomUUID();
      const attachmentCountBefore = await db("patient_attachments").count<{ count: string }>("* as count").first();
      const auditCountBefore = await db("audit_logs").count<{ count: string }>("* as count").first();
      const filesBefore = await storageFiles();

      for (const token of ["finance", "noUpload"]) {
        for (const targetPatientId of [patientId, missingPatientId, otherBranchPatientId]) {
          const response = await postUpload(
            app,
            token,
            targetPatientId,
            metadata(`document-oracle-${token}-${targetPatientId}`),
          );
          expect(response.status).toBe(403);
          expect(response.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
        }
      }

      const missingMetadata = await request(app)
        .post(`/api/documents/patients/${patientId}/attachments`)
        .set("Authorization", "Bearer finance")
        .set("Content-Type", "application/octet-stream")
        .send(png);
      expect(missingMetadata.status).toBe(403);
      expect(missingMetadata.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
      expect(await db("patient_attachments").count<{ count: string }>("* as count").first()).toEqual(attachmentCountBefore);
      expect(await db("audit_logs").count<{ count: string }>("* as count").first()).toEqual(auditCountBefore);
      expect(await storageFiles()).toEqual(filesBefore);
    });

    it("enforces the requested document category permission before patient lookup", async () => {
      const app = uploadApp();
      const missingPatientId = randomUUID();
      for (const targetPatientId of [patientId, missingPatientId]) {
        const response = await postUpload(
          app,
          "reception",
          targetPatientId,
          metadata(`document-category-oracle-${targetPatientId}`, {
            category: "RADIOGRAPH",
          }),
        );
        expect(response.status).toBe(403);
        expect(response.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
      }
    });

    it("projects patient-scoped upload categories without weakening Doctor relationship checks", async () => {
      const app = uploadApp();
      const administrative = await request(app)
        .get(`/api/documents/patients/${patientId}/upload-policy`)
        .set("Authorization", "Bearer reception");
      expect(administrative.status).toBe(200);
      expect(administrative.body.data).toEqual({
        categories: ["PATIENT_DOCUMENT", "SIGNED_AGREEMENT", "ADMINISTRATIVE_OTHER"],
      });

      const clinicalWithoutRelationship = await request(app)
        .get(`/api/documents/patients/${patientId}/upload-policy`)
        .set("Authorization", "Bearer clinicalUploader");
      expect(clinicalWithoutRelationship.status).toBe(404);
      expect(clinicalWithoutRelationship.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });
      expect(clinicalWithoutRelationship.body.error.message).not.toBe("Document record not found");

      const crossBranch = await request(app)
        .get(`/api/documents/patients/${otherBranchPatientId}/upload-policy`)
        .set("Authorization", "Bearer reception");
      expect(crossBranch.status).toBe(404);
      expect(crossBranch.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });
    });

    it("hides patient existence from clinical uploaders without a current Doctor relationship", async () => {
      const app = uploadApp();
      const attachmentCountBefore = await db("patient_attachments").count<{ count: string }>("* as count").first();
      const auditCountBefore = await db("audit_logs").count<{ count: string }>("* as count").first();
      const filesBefore = await storageFiles();

      for (const targetPatientId of [patientId, randomUUID()]) {
        const response = await postUpload(
          app,
          "clinicalUploader",
          targetPatientId,
          metadata(`document-clinical-patient-oracle-${targetPatientId}`, {
            category: "RADIOGRAPH",
          }),
        );
        expect(response.status).toBe(404);
        expect(response.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });
        expect(response.body.error.message).not.toBe("Document record not found");
      }

      expect(await db("patient_attachments").count<{ count: string }>("* as count").first()).toEqual(attachmentCountBefore);
      expect(await db("audit_logs").count<{ count: string }>("* as count").first()).toEqual(auditCountBefore);
      expect(await storageFiles()).toEqual(filesBefore);
    });

    it("keeps authorized upload, not-found, and patient branch authorization distinct", async () => {
      const app = uploadApp();
      const permitted = await postUpload(
        app,
        "reception",
        patientId,
        metadata("document-authorized-http-0013"),
      );
      expect(permitted.status).toBe(201);

      const missing = await postUpload(
        app,
        "reception",
        randomUUID(),
        metadata("document-authorized-missing-0014"),
      );
      expect(missing.status).toBe(404);
      expect(missing.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });

      const crossBranch = await postUpload(
        app,
        "reception",
        otherBranchPatientId,
        metadata("document-authorized-cross-branch-0015"),
      );
      expect(crossBranch.status).toBe(404);
      expect(crossBranch.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });
    });

    it("denies document download before attachment lookup for callers without generic download capability", async () => {
      const attachment = await service().upload(
        context(),
        patientId,
        metadata("document-download-oracle-fixture-0016"),
        png,
      );
      const app = uploadApp();
      const auditBefore = await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_DOWNLOADED",
        entity_id: attachment.id,
      }).count<{ count: string }>("* as count").first();
      const filesBefore = await storageFiles();
      let attachmentLookups = 0;
      const countAttachmentLookup = (query: { sql?: string }) => {
        if (query.sql?.includes('from "patient_attachments"')) attachmentLookups += 1;
      };
      db.on("query", countAttachmentLookup);
      try {
        for (const token of ["finance", "noUpload"]) {
          const existing = await request(app)
            .get(`/api/documents/attachments/${attachment.id}/content`)
            .set("Authorization", `Bearer ${token}`);
          const missing = await request(app)
            .get(`/api/documents/attachments/${randomUUID()}/content`)
            .set("Authorization", `Bearer ${token}`);
          for (const response of [existing, missing]) {
            expect(response.status).toBe(403);
            expect(response.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
            expect(JSON.stringify(response.body)).not.toMatch(/DOCUMENT_NOT_FOUND|synthetic\.png|PATIENT_DOCUMENT/i);
          }
        }
      } finally {
        db.off("query", countAttachmentLookup);
      }
      expect(attachmentLookups).toBe(0);
      expect(await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_DOWNLOADED",
        entity_id: attachment.id,
      }).count<{ count: string }>("* as count").first()).toEqual(auditBefore);
      expect(await storageFiles()).toEqual(filesBefore);
    });

    it("closes patient attachment-list branch or partial-permission oracles", async () => {
      const app = uploadApp();
      const missingPatientId = randomUUID();

      for (const targetPatientId of [patientId, missingPatientId]) {
        const partialList = await request(app)
          .get(`/api/documents/patients/${targetPatientId}/attachments`)
          .set("Authorization", "Bearer revokedList");
        expect(partialList.status).toBe(403);
        expect(partialList.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
      }

      await request(app)
        .get(`/api/documents/patients/${patientId}/attachments`)
        .set("Authorization", "Bearer reception")
        .expect(200);
      const crossBranchList = await request(app)
        .get(`/api/documents/patients/${otherBranchPatientId}/attachments`)
        .set("Authorization", "Bearer reception");
      expect(crossBranchList.status).toBe(404);
      expect(crossBranchList.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });
    });

    it("closes agreement-version patient branch oracle while preserving authorized reads", async () => {
      const app = uploadApp();
      await request(app)
        .get(`/api/documents/patients/${patientId}/agreement-versions`)
        .set("Authorization", "Bearer reception")
        .expect(200);
      const crossBranchVersions = await request(app)
        .get(`/api/documents/patients/${otherBranchPatientId}/agreement-versions`)
        .set("Authorization", "Bearer reception");
      expect(crossBranchVersions.status).toBe(404);
      expect(crossBranchVersions.body.error).toMatchObject({ code: "PATIENT_NOT_FOUND" });
    });

    it("closes quarantine lookup-before-category-authorization oracle without writes", async () => {
      const attachment = await service().upload(
        context(),
        patientId,
        metadata("document-endpoint-audit-fixture-0017"),
        png,
      );
      const app = uploadApp();
      const missingAttachmentId = randomUUID();
      const rowBefore = await db("patient_attachments").where({ id: attachment.id }).first();
      const auditBefore = await db("audit_logs").count<{ count: string }>("* as count").first();

      for (const targetAttachmentId of [attachment.id, missingAttachmentId]) {
        const response = await request(app)
          .post(`/api/documents/attachments/${targetAttachmentId}/quarantine`)
          .set("Authorization", "Bearer revokedQuarantine")
          .send({ reason: "Synthetic revoked permission attempt" });
        expect(response.status).toBe(403);
        expect(response.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
      }

      expect(await db("patient_attachments").where({ id: attachment.id }).first()).toEqual(rowBefore);
      expect(await db("audit_logs").count<{ count: string }>("* as count").first()).toEqual(auditBefore);
    });

    it("closes print-snapshot patient lookup-before-authorization oracle without audit writes", async () => {
      const app = uploadApp();
      const missingPatientId = randomUUID();
      const auditBefore = await db("audit_logs").count<{ count: string }>("* as count").first();
      for (const token of ["finance", "noUpload"]) {
        for (const targetPatientId of [patientId, missingPatientId]) {
          const response = await request(app)
            .post(`/api/documents/patients/${targetPatientId}/print-snapshots`)
            .set("Authorization", `Bearer ${token}`)
            .send({ type: "ACCOUNT_STATEMENT" });
          expect(response.status).toBe(403);
          expect(response.body.error).toMatchObject({ code: "AUTH_FORBIDDEN" });
        }
      }
      expect(await db("audit_logs").count<{ count: string }>("* as count").first()).toEqual(auditBefore);
    });

    it("hides existing attachment metadata outside category and branch scope while preserving authorized download", async () => {
      const branchAAttachment = await service().upload(
        context(),
        patientId,
        metadata("document-download-matrix-branch-a-0018"),
        png,
      );
      const otherBranchOwner = context(ownerId, [
        "patient_documents.list",
        "patient_documents.upload_administrative",
        "patient_documents.download_administrative",
        "patient_documents.quarantine",
      ], [otherBranchId]);
      const branchBAttachment = await service().upload(
        otherBranchOwner,
        otherBranchPatientId,
        metadata("document-download-matrix-branch-b-0019", { branchId: otherBranchId }),
        png,
      );
      const app = uploadApp();

      await request(app)
        .get(`/api/documents/attachments/${branchAAttachment.id}/content`)
        .set("Authorization", "Bearer reception")
        .expect(200);

      for (const [token, attachmentId] of [
        ["clinicalOnly", branchAAttachment.id],
        ["revokedBranch", branchAAttachment.id],
        ["reception", branchBAttachment.id],
      ]) {
        const response = await request(app)
          .get(`/api/documents/attachments/${attachmentId}/content`)
          .set("Authorization", `Bearer ${token}`);
        expect(response.status).toBe(404);
        expect(response.body.error).toMatchObject({ code: "DOCUMENT_NOT_FOUND" });
        expect(JSON.stringify(response.body)).not.toMatch(/synthetic\.png|PATIENT_DOCUMENT/i);
      }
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
        otherBranchPatientId,
        metadata("document-cross-branch-0011", { branchId: otherBranchId }),
        png,
      );
      const auditBefore = await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_QUARANTINED",
        entity_id: protectedDocument.id,
      }).count<{ count: string }>("* as count").first();

      await expect(service().download(branchAOwner, protectedDocument.id)).rejects.toMatchObject({ statusCode: 404, code: "DOCUMENT_NOT_FOUND" });
      await expect(service().quarantine(branchAOwner, protectedDocument.id, "Synthetic unauthorized attempt")).rejects.toMatchObject({ statusCode: 404, code: "DOCUMENT_NOT_FOUND" });
      await expect(service().quarantine(branchAOwner, protectedDocument.id, "Synthetic repeated unauthorized attempt")).rejects.toMatchObject({ statusCode: 404, code: "DOCUMENT_NOT_FOUND" });
      expect(await db("patient_attachments").where({ id: protectedDocument.id }).first()).toMatchObject({ availability_status: "AVAILABLE", quarantined_by: null, quarantined_at: null, quarantine_reason: null });
      expect(await db("audit_logs").where({ action: "PATIENT_ATTACHMENT_QUARANTINED", entity_id: protectedDocument.id }).count<{ count: string }>("* as count").first()).toEqual(auditBefore);

      await expect(service().upload(
        branchAOwner,
        otherBranchPatientId,
        metadata("document-cross-branch-replacement-0012", {
          supersedesAttachmentId: protectedDocument.id,
          supersessionReason: "Synthetic forbidden cross-branch replacement",
        }),
        png,
      )).rejects.toMatchObject({ statusCode: 404, code: "PATIENT_NOT_FOUND" });
      expect(await db("patient_attachments").where({ idempotency_key: "document-cross-branch-replacement-0012" }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });

      for (const [supersedesAttachmentId, idempotencyKey] of [
        [protectedDocument.id, "document-hidden-replacement-existing-0020"],
        [randomUUID(), "document-hidden-replacement-missing-0021"],
      ]) {
        await expect(service().upload(
          branchAOwner,
          patientId,
          metadata(idempotencyKey, {
            supersedesAttachmentId,
            supersessionReason: "Synthetic hidden replacement target",
          }),
          png,
        )).rejects.toMatchObject({ statusCode: 400, code: "DOCUMENT_INVALID_INPUT" });
        expect(await db("patient_attachments").where({ idempotency_key: idempotencyKey }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
      }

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
      const mismatchAudits = await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_QUARANTINED",
        entity_id: mismatch.id,
      });
      expect(mismatchAudits).toHaveLength(1);
      expect(mismatchAudits[0].metadata).toMatchObject({
        patientId,
        reason: "VALIDATION_FAILED",
        trigger: "UPLOAD_VALIDATION",
      });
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
      const unsupported = await db("patient_attachments")
        .where({
          clinic_id: clinicId,
          idempotency_key: "document-unsupported-0004",
        })
        .first();
      expect(await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_QUARANTINED",
        entity_id: unsupported.id,
      }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    });

    it("atomically audits malware-triggered quarantine and denies download", async () => {
      const infectedScanner = {
        configured: true,
        scan: async () => ({ status: "INFECTED" as const, signature: "Synthetic.Test.Signature" }),
      } satisfies MalwareScanner;
      const guarded = new DocumentService(
        new DocumentRepository(db),
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
        20 * 1024 * 1024,
        () => new Date("2026-11-15T10:00:00Z"),
        false,
        infectedScanner,
      );
      const key = "document-malware-quarantine-audit-0017";

      await expect(guarded.upload(context(), patientId, metadata(key), png)).rejects.toMatchObject({
        statusCode: 422,
        code: "DOCUMENT_MALWARE_DETECTED",
      });
      const attachment = await db("patient_attachments").where({ idempotency_key: key }).first();
      expect(attachment).toMatchObject({ availability_status: "QUARANTINED", malware_scan_status: "FAILED" });
      const audits = await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_QUARANTINED",
        entity_id: attachment.id,
      });
      expect(audits).toHaveLength(1);
      expect(audits[0].metadata).toMatchObject({
        patientId,
        reason: "MALWARE_DETECTED",
        trigger: "AUTOMATED_MALWARE_SCAN",
      });
      expect(JSON.stringify(audits[0].metadata)).not.toContain("Synthetic.Test.Signature");
      await expect(guarded.download(context(), attachment.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_AVAILABLE" });
    });

    it.each([
      {
        label: "validation",
        key: "document-validation-audit-rollback-0018",
        filename: "synthetic.pdf",
        scanner: cleanScanner,
        expectedStatus: "UPLOADING",
        expectedScan: "PENDING",
      },
      {
        label: "malware",
        key: "document-malware-audit-rollback-0019",
        filename: "synthetic.png",
        scanner: {
          configured: true,
          scan: async () => ({ status: "INFECTED" as const, signature: "Synthetic.Test.Signature" }),
        } satisfies MalwareScanner,
        expectedStatus: "VALIDATING",
        expectedScan: "PENDING",
      },
    ])("rolls back $label quarantine when its mandatory audit insert fails", async ({ key, filename, scanner, expectedStatus, expectedScan }) => {
      const repository = new DocumentRepository(db);
      repository.transaction = ((work: (scoped: DocumentRepository) => Promise<unknown>) => db.transaction(async (trx) => {
        const scoped = new DocumentRepository(trx);
        scoped.audit = async () => { throw new Error("synthetic mandatory quarantine audit failure"); };
        return work(scoped);
      })) as typeof repository.transaction;
      const guarded = new DocumentService(
        repository,
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
        20 * 1024 * 1024,
        () => new Date("2026-11-15T10:00:00Z"),
        false,
        scanner,
      );

      await expect(guarded.upload(context(), patientId, metadata(key, { originalFilename: filename }), png)).rejects.toMatchObject({
        statusCode: 503,
        code: "DOCUMENT_QUARANTINE_AUDIT_FAILED",
      });
      const attachment = await db("patient_attachments").where({ idempotency_key: key }).first();
      expect(attachment).toMatchObject({ availability_status: expectedStatus, malware_scan_status: expectedScan });
      expect(await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_QUARANTINED",
        entity_id: attachment.id,
      }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
      expect(await new LocalPrivateObjectStorage(root).exists(attachment.storage_key)).toBe(false);
      await expect(guarded.download(context(), attachment.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_AVAILABLE" });
    });

    it("does not duplicate the mandatory audit when a quarantined upload is retried", async () => {
      const key = "document-duplicate-quarantine-audit-0020";
      await expect(service().upload(
        context(),
        patientId,
        metadata(key, { originalFilename: "synthetic.pdf" }),
        png,
      )).rejects.toMatchObject({ code: "DOCUMENT_TYPE_MISMATCH" });
      await expect(service().upload(
        context(),
        patientId,
        metadata(key, { originalFilename: "synthetic.pdf" }),
        png,
      )).rejects.toMatchObject({ code: "DOCUMENT_UPLOAD_NOT_RETRYABLE" });
      const attachment = await db("patient_attachments").where({ idempotency_key: key }).first();
      expect(await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_QUARANTINED",
        entity_id: attachment.id,
      }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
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
        20 * 1024 * 1024,
        () => new Date(),
        false,
        cleanScanner,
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
      const finalize = repository.finalizeAttachmentAvailable.bind(repository);
      let failFinalization = true;
      repository.finalizeAttachmentAvailable = async (clinic, id, storageKey, checksum, fields) => {
        if (failFinalization) {
          failFinalization = false;
          throw new Error("synthetic metadata commit failure");
        }
        return finalize(clinic, id, storageKey, checksum, fields);
      };
      const unstable = new DocumentService(
        repository,
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
        20 * 1024 * 1024,
        () => new Date(),
        false,
        cleanScanner,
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

    it("never lets stale upload finalization publish an attachment after quarantine commits", async () => {
      const repository = new DocumentRepository(db);
      const durableStorage = new LocalPrivateObjectStorage(root);
      let releaseCommit!: () => void;
      let reportCommitStarted!: () => void;
      const commitStarted = new Promise<void>((resolve) => { reportCommitStarted = resolve; });
      const commitMayReturn = new Promise<void>((resolve) => { releaseCommit = resolve; });
      const storage = {
        stage: durableStorage.stage.bind(durableStorage),
        read: durableStorage.read.bind(durableStorage),
        exists: durableStorage.exists.bind(durableStorage),
        discardStage: durableStorage.discardStage.bind(durableStorage),
        commit: async (stageId: string, storageKey: string, checksum: string) => {
          await durableStorage.commit(stageId, storageKey, checksum);
          reportCommitStarted();
          await commitMayReturn;
        },
      };
      const racing = new DocumentService(
        repository,
        storage,
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
        20 * 1024 * 1024,
        () => new Date("2026-11-15T10:00:00Z"),
        false,
        cleanScanner,
      );
      const key = "document-quarantine-race-0011";
      const upload = racing.upload(context(), patientId, metadata(key), png);
      await commitStarted;
      const pending = await db("patient_attachments").where({ idempotency_key: key }).first();
      await new DocumentRepository(db).transaction(async (scoped) => {
        const quarantined = await scoped.quarantineCurrentUploadOperation(
          clinicId,
          pending.id,
          pending.storage_key,
          "VALIDATING",
          "PASSED",
          pending.sha256_checksum,
          {
            availability_status: "QUARANTINED",
            malware_scan_status: "FAILED",
            failure_code: "DOCUMENT_VALIDATION_FAILED",
            quarantined_by: ownerId,
            quarantined_at: new Date("2026-11-15T10:00:01Z"),
            quarantine_reason: "VALIDATION_FAILED",
          },
        );
        expect(quarantined).toBeTruthy();
        await scoped.audit(clinicId, ownerId, "PATIENT_ATTACHMENT_QUARANTINED", "PATIENT_ATTACHMENT", pending.id, {
          patientId,
          reason: "VALIDATION_FAILED",
          trigger: "UPLOAD_VALIDATION",
        });
      });
      releaseCommit();

      await expect(upload).rejects.toMatchObject({ statusCode: 409, code: "DOCUMENT_UPLOAD_STALE_FINALIZATION" });
      await expect(db("patient_attachments").where({ id: pending.id }).first()).resolves.toMatchObject({
        availability_status: "QUARANTINED",
        quarantine_reason: "VALIDATION_FAILED",
      });
      expect(await db("audit_logs").where({ action: "PATIENT_ATTACHMENT_UPLOADED", entity_id: pending.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
      expect(await db("audit_logs").where({ action: "PATIENT_ATTACHMENT_QUARANTINED", entity_id: pending.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
      await expect(racing.download(context(ownerId, ["patient_documents.download_administrative"]), pending.id)).rejects.toMatchObject({ code: "DOCUMENT_NOT_AVAILABLE" });
    });

    it("lets an authorized quarantine waiting on finalization win the final secure state", async () => {
      const uploaded = await service().upload(
        context(),
        patientId,
        metadata("document-finalize-before-quarantine-0012"),
        png,
      );
      const existing = await db("patient_attachments").where({ id: uploaded.id }).first();
      await db("patient_attachments").where({ id: uploaded.id }).update({
        availability_status: "VALIDATING",
        malware_scan_status: "PASSED",
        quarantined_by: null,
        quarantined_at: null,
        quarantine_reason: null,
      });

      let releaseFinalizer!: () => void;
      let reportFinalizerLocked!: () => void;
      const finalizerLocked = new Promise<void>((resolve) => { reportFinalizerLocked = resolve; });
      const finalizerMayCommit = new Promise<void>((resolve) => { releaseFinalizer = resolve; });
      const finalization = db.transaction(async (trx) => {
        const scoped = new DocumentRepository(trx);
        const finalized = await scoped.finalizeAttachmentAvailable(
          clinicId,
          uploaded.id,
          existing.storage_key,
          existing.sha256_checksum,
          { availability_status: "AVAILABLE", available_at: new Date("2026-11-15T10:10:00Z") },
        );
        expect(finalized).toBeTruthy();
        reportFinalizerLocked();
        await finalizerMayCommit;
        await scoped.audit(clinicId, receptionId, "PATIENT_ATTACHMENT_UPLOADED", "PATIENT_ATTACHMENT", uploaded.id, { syntheticConcurrencyProof: true });
      });

      await finalizerLocked;
      const quarantine = service().quarantine(
        context(ownerId, ["patient_documents.quarantine", "patient_documents.download_administrative"]),
        uploaded.id,
        "Synthetic quarantine queued behind finalization",
      );
      releaseFinalizer();
      await finalization;
      await expect(quarantine).resolves.toMatchObject({ status: "QUARANTINED" });
      await expect(db("patient_attachments").where({ id: uploaded.id }).first()).resolves.toMatchObject({
        availability_status: "QUARANTINED",
        quarantine_reason: "Synthetic quarantine queued behind finalization",
      });
    });

    it("allows exactly one of two concurrent finalizers to publish the current operation", async () => {
      const uploaded = await service().upload(
        context(),
        patientId,
        metadata("document-two-finalizers-0013"),
        png,
      );
      const existing = await db("patient_attachments").where({ id: uploaded.id }).first();
      await db("patient_attachments").where({ id: uploaded.id }).update({
        availability_status: "VALIDATING",
        malware_scan_status: "PASSED",
      });
      const auditsBefore = Number((await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_UPLOADED",
        entity_id: uploaded.id,
      }).count<{ count: string }>("* as count").first())?.count ?? 0);

      const attempt = () => new DocumentRepository(db).transaction(async (scoped) => {
        const finalized = await scoped.finalizeAttachmentAvailable(
          clinicId,
          uploaded.id,
          existing.storage_key,
          existing.sha256_checksum,
          { availability_status: "AVAILABLE", available_at: new Date("2026-11-15T10:20:00Z") },
        );
        if (!finalized) return false;
        await scoped.audit(clinicId, receptionId, "PATIENT_ATTACHMENT_UPLOADED", "PATIENT_ATTACHMENT", uploaded.id, { syntheticConcurrentFinalizer: true });
        return true;
      });
      const outcomes = await Promise.all([attempt(), attempt()]);

      expect(outcomes.sort()).toEqual([false, true]);
      expect(await db("patient_attachments").where({ id: uploaded.id }).first()).toMatchObject({ availability_status: "AVAILABLE" });
      const auditsAfter = Number((await db("audit_logs").where({
        action: "PATIENT_ATTACHMENT_UPLOADED",
        entity_id: uploaded.id,
      }).count<{ count: string }>("* as count").first())?.count ?? 0);
      expect(auditsAfter - auditsBefore).toBe(1);
    });

    it("rejects an old clean result when the current object checksum is different", async () => {
      const uploaded = await service().upload(
        context(),
        patientId,
        metadata("document-stale-scan-generation-0014"),
        png,
      );
      const existing = await db("patient_attachments").where({ id: uploaded.id }).first();
      const newerChecksum = "f".repeat(64);
      await db("patient_attachments").where({ id: uploaded.id }).update({
        availability_status: "VALIDATING",
        malware_scan_status: "PENDING",
        sha256_checksum: newerChecksum,
      });

      const repository = new DocumentRepository(db);
      await expect(repository.quarantineCurrentUploadOperation(
        clinicId,
        uploaded.id,
        "wrong/storage-key",
        "VALIDATING",
        "PENDING",
        newerChecksum,
        { availability_status: "QUARANTINED" },
      )).resolves.toBeUndefined();
      await expect(repository.quarantineCurrentUploadOperation(
        clinicId,
        uploaded.id,
        existing.storage_key,
        "VALIDATING",
        "PENDING",
        existing.sha256_checksum,
        { availability_status: "QUARANTINED" },
      )).resolves.toBeUndefined();
      await db("patient_attachments").where({ id: uploaded.id }).update({ malware_scan_status: "PASSED" });

      await expect(repository.finalizeAttachmentAvailable(
        clinicId,
        uploaded.id,
        existing.storage_key,
        existing.sha256_checksum,
        { availability_status: "AVAILABLE", available_at: new Date("2026-11-15T10:30:00Z") },
      )).resolves.toBeUndefined();
      await expect(db("patient_attachments").where({ id: uploaded.id }).first()).resolves.toMatchObject({
        availability_status: "VALIDATING",
        malware_scan_status: "PASSED",
        sha256_checksum: newerChecksum,
      });
    });

    it("fails closed when the configured malware scanner is unreachable", async () => {
      const unreachableScanner = {
        configured: true,
        scan: async () => { throw new Error("synthetic scanner timeout"); },
      } satisfies MalwareScanner;
      const guarded = new DocumentService(
        new DocumentRepository(db),
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
        20 * 1024 * 1024,
        () => new Date(),
        false,
        unreachableScanner,
      );
      const key = "document-scanner-unreachable-0015";

      await expect(guarded.upload(context(), patientId, metadata(key), png)).rejects.toMatchObject({
        statusCode: 503,
        code: "DOCUMENT_MALWARE_SCAN_FAILED",
      });
      const failed = await db("patient_attachments").where({ idempotency_key: key }).first();
      expect(failed).toMatchObject({ availability_status: "FAILED", malware_scan_status: "FAILED" });
      expect(await new LocalPrivateObjectStorage(root).exists(failed.storage_key)).toBe(false);
      expect(await db("audit_logs").where({ action: "PATIENT_ATTACHMENT_UPLOADED", entity_id: failed.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
    });

    it("rolls back availability when the mandatory upload audit fails", async () => {
      const repository = new DocumentRepository(db);
      repository.transaction = ((work: (scoped: DocumentRepository) => Promise<unknown>) => db.transaction(async (trx) => {
        const scoped = new DocumentRepository(trx);
        scoped.audit = async () => { throw new Error("synthetic mandatory audit failure"); };
        return work(scoped);
      })) as typeof repository.transaction;
      const guarded = new DocumentService(
        repository,
        new LocalPrivateObjectStorage(root),
        dependencies[0],
        dependencies[1],
        dependencies[2],
        dependencies[3],
        20 * 1024 * 1024,
        () => new Date(),
        false,
        cleanScanner,
      );
      const key = "document-audit-rollback-0016";

      await expect(guarded.upload(context(), patientId, metadata(key), png)).rejects.toMatchObject({
        statusCode: 503,
        code: "DOCUMENT_METADATA_COMMIT_FAILED",
      });
      const pending = await db("patient_attachments").where({ idempotency_key: key }).first();
      expect(pending).toMatchObject({ availability_status: "VALIDATING", malware_scan_status: "PASSED" });
      expect(await new LocalPrivateObjectStorage(root).exists(pending.storage_key)).toBe(true);
      expect(await db("audit_logs").where({ action: "PATIENT_ATTACHMENT_UPLOADED", entity_id: pending.id }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "0" });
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
