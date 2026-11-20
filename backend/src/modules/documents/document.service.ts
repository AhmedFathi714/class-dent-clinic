import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { AppError } from "../../shared/errors/appError";
import type { AuthContext } from "../auth/auth.types";
import type { PatientService } from "../patients/application/patient.service";
import type { JourneyService } from "../journey/application/journey.service";
import type { FinanceService } from "../finance/application/finance.service";
import type { AgreementService } from "../finance/agreements/agreement.service";
import { calculateAgreementSchedule } from "../finance/agreements/agreement-schedule";
import type { PrivateObjectStorage } from "./contracts/private-object-storage";
import type { MalwareScanner } from "./contracts/malware-scanner";
import { DocumentRepository } from "./document.repository";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CATEGORIES = ["RADIOGRAPH", "DIAGNOSTIC_IMAGE", "PRESCRIPTION", "CLINICAL_PHOTO", "PATIENT_DOCUMENT", "SIGNED_AGREEMENT", "ADMINISTRATIVE_OTHER"] as const;
const CLINICAL_CATEGORIES = new Set(["RADIOGRAPH", "DIAGNOSTIC_IMAGE", "PRESCRIPTION", "CLINICAL_PHOTO"]);
const MIME_EXTENSIONS: Record<string, string[]> = { "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"], "application/pdf": [".pdf"] };
type Category = typeof CATEGORIES[number];
type Row = Record<string, any>;

export interface UploadMetadata {
  branchId: unknown; category: unknown; title: unknown; originalFilename: unknown; documentDate?: unknown;
  visitId?: unknown; orthodonticCaseId?: unknown; agreementId?: unknown; agreementVersionId?: unknown;
  supersedesAttachmentId?: unknown; supersessionReason?: unknown; idempotencyKey: unknown;
}

export class DocumentService {
  constructor(
    private readonly repository: DocumentRepository,
    private readonly storage: PrivateObjectStorage,
    private readonly patients: PatientService,
    private readonly journey: JourneyService,
    private readonly finance: FinanceService,
    private readonly agreements: AgreementService,
    private readonly maxBytes = 20 * 1024 * 1024,
    private readonly now = () => new Date(),
    _unscannedUploadsAllowed = false,
    private readonly malwareScanner?: MalwareScanner,
  ) {}

  capabilities() {
    const malwareScanningConfigured = this.malwareScanner?.configured === true;
    return {
      uploadEnabled: malwareScanningConfigured,
      malwareScanningConfigured,
    };
  }

  async list(context: AuthContext, patientValue: string) {
    this.require(context, "patient_documents.list");
    this.requireAnyDownloadCapability(context);
    const patientId = this.uuid(patientValue, "patientId");
    if (!(await this.repository.patient(context.clinic.id, patientId))) throw this.notFound("PATIENT_NOT_FOUND");
    await this.assertPatientBranchAccess(context, patientId);
    const categories = await this.allowedCategories(context, patientId, "download");
    if (!categories.length) throw this.notFound("PATIENT_NOT_FOUND");
    return (await this.repository.listAttachments(context.clinic.id, patientId, categories, context.branches.map((branch) => branch.id))).map((row) => this.project(row));
  }

  async agreementVersions(context: AuthContext, patientValue: string) {
    this.require(context, "patient_documents.print_financial");
    const patientId = this.uuid(patientValue, "patientId");
    if (!(await this.repository.patient(context.clinic.id, patientId))) throw this.notFound("PATIENT_NOT_FOUND");
    await this.assertPatientBranchAccess(context, patientId);
    const rows = await this.repository.agreementVersionOptions(context.clinic.id, patientId);
    return rows.filter((row) => context.branches.some((branch) => branch.id === row.branch_id)).map((row) => ({ agreementId: row.agreement_id, agreementNumber: row.agreement_number, branchId: row.branch_id, versionId: row.version_id, version: Number(row.version), status: row.status, createdAt: row.created_at }));
  }

  async linkOptions(context: AuthContext, patientValue: string) {
    this.requireAnyUploadCapability(context);
    const patientId = this.uuid(patientValue, "patientId");
    if (!(await this.repository.patient(context.clinic.id, patientId))) throw this.notFound("PATIENT_NOT_FOUND");
    await this.assertPatientBranchAccess(context, patientId);
    const branchIds = context.branches.map((branch) => branch.id);
    const clinicalLinksAllowed = context.permissions.includes("patient_documents.upload_clinical")
      && context.permissions.includes("patients.view_clinical")
      && (context.roles.includes("OWNER") || await this.repository.doctorCanAccessPatient(context.clinic.id, context.user.id, patientId, branchIds));
    if (!clinicalLinksAllowed) return { visits: [], orthodonticCases: [] };
    const [visits, cases] = await Promise.all([
      this.repository.linkableVisits(context.clinic.id, patientId, branchIds),
      this.repository.linkableCases(context.clinic.id, patientId, branchIds),
    ]);
    return {
      visits: visits.map((row) => ({ id: row.id, branchId: row.branch_id, startedAt: row.started_at, status: row.status })),
      orthodonticCases: cases.map((row) => ({ id: row.id, branchId: row.origin_branch_id, clinicalStage: row.clinical_stage, status: row.status })),
    };
  }

  async uploadPolicy(context: AuthContext, patientValue: string) {
    this.requireAnyUploadCapability(context);
    const patientId = this.uuid(patientValue, "patientId");
    if (!(await this.repository.patient(context.clinic.id, patientId))) throw this.notFound("PATIENT_NOT_FOUND");
    await this.assertPatientBranchAccess(context, patientId);
    const categories = await this.allowedCategories(context, patientId, "upload");
    if (!categories.length) throw this.notFound("PATIENT_NOT_FOUND");
    return { categories };
  }

  async upload(context: AuthContext, patientValue: string, metadataInput: UploadMetadata, bytes: Buffer) {
    this.requireAnyUploadCapability(context);
    const category = this.oneOf(metadataInput.category, CATEGORIES, "category");
    this.requireCategoryUploadCapability(context, category);
    if (!this.malwareScanner?.configured) throw new AppError("Document upload is unavailable until malware scanning is configured", 503, "DOCUMENT_UPLOAD_NOT_CONFIGURED");
    const patientId = this.uuid(patientValue, "patientId");
    if (!(await this.repository.patient(context.clinic.id, patientId))) throw this.notFound("PATIENT_NOT_FOUND");
    if (!(await this.repository.patientHasBranchRelationship(
      context.clinic.id,
      patientId,
      context.branches.map((branch) => branch.id),
    ))) throw this.notFound("PATIENT_NOT_FOUND");
    await this.assertCategoryAccess(context, patientId, category, "upload");
    const branchId = this.branch(context, metadataInput.branchId);
    const title = this.text(metadataInput.title, "title", 180);
    const originalFilename = this.filename(metadataInput.originalFilename);
    const documentDate = metadataInput.documentDate == null || metadataInput.documentDate === "" ? null : this.date(metadataInput.documentDate, "documentDate");
    const idempotencyKey = this.text(metadataInput.idempotencyKey, "idempotencyKey", 120, 8);
    const links = await this.links(context, patientId, branchId, category, metadataInput);
    let row = await this.repository.attachmentByRetry(context.clinic.id, context.user.id, idempotencyKey);
    if (row) {
      this.assertBranch(context, row.branch_id);
      if (row.patient_id !== patientId || row.category !== category || row.original_filename !== originalFilename) throw this.conflict("DOCUMENT_UPLOAD_IDEMPOTENCY_CONFLICT");
      if (row.branch_id !== branchId) throw this.conflict("DOCUMENT_UPLOAD_IDEMPOTENCY_CONFLICT");
      if (row.availability_status === "AVAILABLE") return this.project(row);
      if (["FAILED", "QUARANTINED"].includes(row.availability_status)) throw this.conflict("DOCUMENT_UPLOAD_NOT_RETRYABLE");
    } else {
      const id = randomUUID();
      row = await this.repository.createAttachment({ id, clinic_id: context.clinic.id, branch_id: branchId, patient_id: patientId, ...links, category, title, original_filename: originalFilename, storage_key: `${id.slice(0, 2)}/${id}`, document_date: documentDate, availability_status: "UPLOADING", malware_scan_status: this.malwareScanner?.configured ? "PENDING" : "NOT_CONFIGURED", idempotency_key: idempotencyKey, uploaded_by: context.user.id });
    }

    let detected: { mime: string; checksum: string };
    try {
      detected = this.validateFile(bytes, originalFilename);
    } catch (error) {
      const appError = error instanceof AppError ? error : this.invalid("file");
      if (appError.code === "DOCUMENT_FILE_TOO_LARGE") {
        await this.repository.updateAttachment(context.clinic.id, row.id, { availability_status: "FAILED", failure_code: appError.code });
      } else {
        await this.quarantineUploadOperation(context, row, {
          expectedStatus: "UPLOADING",
          expectedScanStatus: "PENDING",
          expectedChecksum: null,
          reason: "VALIDATION_FAILED",
          trigger: "UPLOAD_VALIDATION",
          failureCode: appError.code,
        });
      }
      throw appError;
    }

    const validating = await this.repository.beginAttachmentValidation(context.clinic.id, row.id, { availability_status: "VALIDATING", malware_scan_status: "PENDING", detected_mime_type: detected.mime, byte_size: bytes.length, sha256_checksum: detected.checksum });
    if (!validating) throw this.conflict("DOCUMENT_UPLOAD_STALE_FINALIZATION");
    try {
      const result = await this.malwareScanner.scan(bytes);
      if (result.status === "INFECTED") {
        await this.quarantineUploadOperation(context, row, {
          expectedStatus: "VALIDATING",
          expectedScanStatus: "PENDING",
          expectedChecksum: detected.checksum,
          reason: "MALWARE_DETECTED",
          trigger: "AUTOMATED_MALWARE_SCAN",
          failureCode: "DOCUMENT_MALWARE_DETECTED",
        });
        throw new AppError("The uploaded file did not pass malware scanning", 422, "DOCUMENT_MALWARE_DETECTED");
      }
      if (result.status !== "CLEAN") throw new AppError("Malware scanner returned an invalid result", 503, "DOCUMENT_MALWARE_SCAN_FAILED");
      const scanned = await this.repository.updateCurrentAttachmentOperation(context.clinic.id, row.id, detected.checksum, "PENDING", { malware_scan_status: "PASSED", failure_code: null });
      if (!scanned) throw this.conflict("DOCUMENT_UPLOAD_STALE_FINALIZATION");
    } catch (error) {
      if (error instanceof AppError && ["DOCUMENT_MALWARE_DETECTED", "DOCUMENT_UPLOAD_STALE_FINALIZATION", "DOCUMENT_QUARANTINE_AUDIT_FAILED"].includes(error.code)) throw error;
      await this.repository.updateCurrentAttachmentOperation(context.clinic.id, row.id, detected.checksum, "PENDING", { availability_status: "FAILED", malware_scan_status: "FAILED", failure_code: "DOCUMENT_MALWARE_SCAN_FAILED" });
      throw new AppError("Malware scanning failed; the document was not stored", 503, "DOCUMENT_MALWARE_SCAN_FAILED");
    }

    try {
      if (await this.storage.exists(row.storage_key)) {
        const stored = await this.storage.read(row.storage_key);
        if (createHash("sha256").update(stored).digest("hex") !== detected.checksum) throw this.conflict("DOCUMENT_UPLOAD_IDEMPOTENCY_CONFLICT");
      } else {
        await this.storage.discardStage(row.id);
        await this.storage.stage(row.id, bytes);
        await this.storage.commit(row.id, row.storage_key, detected.checksum);
      }
      const available = await this.repository.transaction(async (repo) => {
        const updated = await repo.finalizeAttachmentAvailable(context.clinic.id, row.id, row.storage_key, detected.checksum, { availability_status: "AVAILABLE", detected_mime_type: detected.mime, byte_size: bytes.length, available_at: this.now(), failure_code: null });
        if (!updated) throw this.conflict("DOCUMENT_UPLOAD_STALE_FINALIZATION");
        await repo.audit(context.clinic.id, context.user.id, "PATIENT_ATTACHMENT_UPLOADED", "PATIENT_ATTACHMENT", row.id, { patientId, category, byteSize: bytes.length, checksum: detected.checksum, scanStatus: "PASSED", agreementVersionId: links.agreement_version_id ?? null, supersedesAttachmentId: links.supersedes_attachment_id ?? null });
        if (links.supersedes_attachment_id) await repo.audit(context.clinic.id, context.user.id, "PATIENT_ATTACHMENT_SUPERSEDED", "PATIENT_ATTACHMENT", links.supersedes_attachment_id, { patientId, replacementAttachmentId: row.id, reason: links.supersession_reason });
        return updated;
      });
      return this.project(available);
    } catch (error) {
      const durableObjectExists = await this.storage.exists(row.storage_key);
      if (!durableObjectExists) {
        await this.repository.updateAttachment(context.clinic.id, row.id, { availability_status: "FAILED", failure_code: "DOCUMENT_STORAGE_WRITE_FAILED" }).catch(() => undefined);
        throw error instanceof AppError ? error : new AppError("Private file storage failed", 503, "DOCUMENT_STORAGE_FAILED");
      }
      throw error instanceof AppError ? error : new AppError("Private file metadata finalization failed", 503, "DOCUMENT_METADATA_COMMIT_FAILED");
    } finally {
      await this.storage.discardStage(row.id).catch(() => undefined);
    }
  }

  async download(context: AuthContext, attachmentValue: string) {
    this.requireAnyDownloadCapability(context);
    const id = this.uuid(attachmentValue, "attachmentId");
    const row = await this.repository.attachment(context.clinic.id, id);
    if (!row) throw this.notFound("DOCUMENT_NOT_FOUND");
    await this.assertAttachmentReadAccess(context, row);
    if (row.availability_status !== "AVAILABLE") throw this.conflict("DOCUMENT_NOT_AVAILABLE");
    let bytes: Buffer;
    try { bytes = await this.storage.read(row.storage_key); } catch { throw new AppError("Private file is unavailable", 503, "DOCUMENT_OBJECT_MISSING"); }
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== row.sha256_checksum) throw new AppError("Private file integrity check failed", 503, "DOCUMENT_OBJECT_INTEGRITY_FAILED");
    await this.repository.audit(context.clinic.id, context.user.id, "PATIENT_ATTACHMENT_DOWNLOADED", "PATIENT_ATTACHMENT", id, { patientId: row.patient_id, category: row.category, checksum });
    return { bytes, mime: row.detected_mime_type, filename: row.original_filename, title: row.title, category: row.category };
  }

  async quarantine(context: AuthContext, attachmentValue: string, reasonValue: unknown) {
    this.require(context, "patient_documents.quarantine");
    this.requireAnyDownloadCapability(context);
    const id = this.uuid(attachmentValue, "attachmentId"), reason = this.text(reasonValue, "reason", 1000);
    const updated = await this.repository.transaction(async (repo) => {
      const row = await repo.lockAttachment(context.clinic.id, id);
      if (!row) throw this.notFound("DOCUMENT_NOT_FOUND");
      await this.assertAttachmentReadAccess(context, row, repo);
      if (row.availability_status === "QUARANTINED") return row;
      if (row.availability_status !== "AVAILABLE") throw this.conflict("DOCUMENT_NOT_AVAILABLE");
      const changed = await repo.updateAttachment(context.clinic.id, id, { availability_status: "QUARANTINED", quarantined_by: context.user.id, quarantined_at: this.now(), quarantine_reason: reason });
      await repo.audit(context.clinic.id, context.user.id, "PATIENT_ATTACHMENT_QUARANTINED", "PATIENT_ATTACHMENT", id, { patientId: row.patient_id, category: row.category, reason });
      return changed;
    });
    return this.project(updated);
  }

  async printSnapshot(context: AuthContext, patientValue: string, input: Record<string, unknown>) {
    const type = this.oneOf(input.type, ["CLINICAL_FILE", "ORTHODONTIC_NOTEBOOK", "ACCOUNT_STATEMENT", "ORTHODONTIC_AGREEMENT"] as const, "type");
    this.requirePrintCapability(context, type);
    const patientId = this.uuid(patientValue, "patientId");
    const generatedAt = this.now().toISOString();
    const patient = await this.patients.get(context, patientId);
    let content: unknown;
    if (type === "CLINICAL_FILE") {
      await this.assertClinicalPrint(context, patientId);
      content = { patient, patientReportedIntakes: await this.patients.healthIntakes(context, patientId), medicalSafety: await this.patients.medicalSafety(context, patientId), dentalChart: await this.patients.dentalChart(context, patientId), journey: await this.journey.patientJourney(context, patientId), chartSnapshot: "CURRENT_AS_OF_GENERATION" };
    } else if (type === "ORTHODONTIC_NOTEBOOK") {
      await this.assertClinicalPrint(context, patientId);
      const caseId = input.caseId ? this.uuid(input.caseId, "caseId") : undefined;
      const data = await this.repository.orthodonticPrintData(context.clinic.id, patientId, caseId);
      if (!data) throw this.notFound("ORTHODONTIC_CASE_NOT_FOUND");
      if (!context.branches.some((branch) => branch.id === data.orthodonticCase.origin_branch_id)) throw this.notFound("ORTHODONTIC_CASE_NOT_FOUND");
      if (!context.roles.includes("OWNER")) {
        const doctorId = await this.repository.doctorIdForUser(context.clinic.id, context.user.id);
        if (!doctorId || doctorId !== data.orthodonticCase.responsible_doctor_id) throw this.notFound("ORTHODONTIC_CASE_NOT_FOUND");
      }
      const from = input.from ? this.date(input.from, "from") : null, to = input.to ? this.date(input.to, "to") : null, noteId = input.noteId ? this.uuid(input.noteId, "noteId") : null;
      const notes = data.notes.filter((note: Row) => (!noteId || note.id === noteId) && (!from || this.dateOnly(note.ended_at ?? note.finalized_at ?? note.created_at) >= from) && (!to || this.dateOnly(note.ended_at ?? note.finalized_at ?? note.created_at) <= to));
      content = { patient, case: data.orthodonticCase, notes, scope: noteId ? "SELECTED_NOTE" : from || to ? "DATE_RANGE" : "AVAILABLE_HISTORY", from, to };
    } else if (type === "ACCOUNT_STATEMENT") {
      this.require(context, "patient_documents.print_financial");
      content = { patient, account: await this.finance.patientAccount(context, patientId), agreements: await this.agreements.patientAgreements(context, patientId), cutoffAt: generatedAt, scope: "ALL_PATIENT_ACCOUNT" };
    } else {
      this.require(context, "patient_documents.print_financial");
      const agreementId = this.uuid(input.agreementId, "agreementId"), version = this.integer(input.version, "version");
      const data = await this.repository.agreementVersionPrintData(context.clinic.id, patientId, agreementId, version);
      if (!data) throw this.notFound("ORTHODONTIC_AGREEMENT_NOT_FOUND");
      if (!context.branches.some((branch) => branch.id === data.agreement.branch_id)) throw this.notFound("ORTHODONTIC_AGREEMENT_NOT_FOUND");
      if (data.agreement.final_due_type === "MILESTONE") throw this.conflict("ORTHODONTIC_MILESTONE_NOT_SUPPORTED");
      const schedule = data.obligations.length ? data.obligations : calculateAgreementSchedule({ pricingMethod: data.agreement.pricing_method, paymentMode: data.agreement.payment_mode, dueBasis: data.agreement.due_basis, agreedTotal: data.agreement.agreed_total, downPaymentAmount: data.agreement.down_payment_percentage == null ? data.agreement.down_payment_amount : undefined, downPaymentPercentage: data.agreement.down_payment_percentage, downPaymentDueDate: data.agreement.down_payment_due_date ? this.dateOnly(data.agreement.down_payment_due_date) : undefined, firstInstallmentDate: data.agreement.first_installment_date ? this.dateOnly(data.agreement.first_installment_date) : undefined, monthlyInstallmentCount: Number(data.agreement.monthly_installment_count), monthlyInstallmentAmount: data.agreement.monthly_installment_amount, finalPaymentAmount: data.agreement.final_payment_amount, finalDueType: data.agreement.final_due_type, finalDueDate: data.agreement.final_due_date ? this.dateOnly(data.agreement.final_due_date) : undefined }).rows;
      content = { patient, agreement: data.agreement, scope: data.scope, schedule, amendments: data.amendments, exactVersion: version, templateStatus: "FINANCIAL_TERMS_ONLY_NOT_APPROVED_FOR_SIGNING" };
    }
    const attachmentIds = input.attachmentIds === undefined ? [] : Array.isArray(input.attachmentIds) ? input.attachmentIds.map((value) => this.uuid(value, "attachmentIds")) : (() => { throw this.invalid("attachmentIds"); })();
    if (attachmentIds.length > 6) throw this.invalid("attachmentIds");
    const selectedAttachments = [];
    for (const attachmentId of attachmentIds) {
      const file = await this.download(context, attachmentId);
      selectedAttachments.push(file.mime.startsWith("image/") ? { id: attachmentId, title: file.title, mime: file.mime, previewDataUrl: `data:${file.mime};base64,${file.bytes.toString("base64")}`, previewDisclaimer: "Browser preview only - use the original file for diagnostic review" } : { id: attachmentId, title: file.title, mime: file.mime, previewDataUrl: null, previewDisclaimer: "PDF is available through authorized download only" });
    }
    if (content && typeof content === "object") Object.assign(content, { selectedAttachments });
    const snapshotId = randomUUID();
    await this.repository.audit(context.clinic.id, context.user.id, "PATIENT_DOCUMENT_PREPARED", "PATIENT", patientId, { snapshotId, documentType: type, generatedAt, agreementId: input.agreementId ?? null, version: input.version ?? null, cutoffAt: type === "ACCOUNT_STATEMENT" ? generatedAt : null });
    return { snapshotId, type, generatedAt, clinic: context.clinic, content };
  }

  private async links(context: AuthContext, patientId: string, branchId: string, category: Category, input: UploadMetadata) {
    const visitId = input.visitId ? this.uuid(input.visitId, "visitId") : null;
    const caseId = input.orthodonticCaseId ? this.uuid(input.orthodonticCaseId, "orthodonticCaseId") : null;
    const agreementId = input.agreementId ? this.uuid(input.agreementId, "agreementId") : null;
    const agreementVersionId = input.agreementVersionId ? this.uuid(input.agreementVersionId, "agreementVersionId") : null;
    const supersedes = input.supersedesAttachmentId ? this.uuid(input.supersedesAttachmentId, "supersedesAttachmentId") : null;
    const reason = supersedes ? this.text(input.supersessionReason, "supersessionReason", 1000) : null;
    const [visit, orthodonticCase, agreement, version, prior] = await Promise.all([
      visitId ? this.repository.linkedVisit(context.clinic.id, patientId, visitId) : null,
      caseId ? this.repository.linkedCase(context.clinic.id, patientId, caseId) : null,
      agreementId ? this.repository.linkedAgreement(context.clinic.id, patientId, agreementId) : null,
      agreementId && agreementVersionId ? this.repository.linkedAgreementVersion(context.clinic.id, agreementId, agreementVersionId) : null,
      supersedes ? this.repository.attachment(context.clinic.id, supersedes) : null,
    ]);
    if ((visitId && (!visit || visit.branch_id !== branchId)) || (caseId && (!orthodonticCase || orthodonticCase.origin_branch_id !== branchId)) || (agreementId && (!agreement || agreement.branch_id !== branchId)) || (agreementVersionId && !version) || (supersedes && (!prior || prior.branch_id !== branchId || prior.patient_id !== patientId || prior.category !== category))) throw this.invalid("linkedRecord");
    if (category === "SIGNED_AGREEMENT" && (!agreement || !version)) throw this.invalid("agreementVersionId");
    return { visit_id: visitId, orthodontic_case_id: caseId, agreement_id: agreementId, agreement_version_id: agreementVersionId, supersedes_attachment_id: supersedes, supersession_reason: reason };
  }

  private validateFile(bytes: Buffer, filename: string) {
    if (!bytes.length) throw this.invalid("file");
    if (bytes.length > this.maxBytes) throw new AppError("File exceeds configured limit", 413, "DOCUMENT_FILE_TOO_LARGE", { maxBytes: this.maxBytes });
    const mime = bytes.subarray(0, 5).toString("ascii") === "%PDF-" ? "application/pdf" : bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? "image/png" : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "image/jpeg" : null;
    if (!mime) throw new AppError("Unsupported file content", 415, "DOCUMENT_UNSUPPORTED_FORMAT");
    if (!MIME_EXTENSIONS[mime].includes(path.extname(filename).toLowerCase())) throw new AppError("File extension does not match content", 415, "DOCUMENT_TYPE_MISMATCH");
    return { mime, checksum: createHash("sha256").update(bytes).digest("hex") };
  }

  private async allowedCategories(context: AuthContext, patientId: string, operation: "upload" | "download", repository = this.repository) {
    const categories: string[] = [];
    if (context.permissions.includes(`patient_documents.${operation}_administrative`)) categories.push("PATIENT_DOCUMENT", "SIGNED_AGREEMENT", "ADMINISTRATIVE_OTHER");
    if (context.permissions.includes(`patient_documents.${operation}_clinical`) && context.permissions.includes("patients.view_clinical")) {
      const authorizedClinicalReader = operation === "download" && context.roles.includes("OWNER")
        ? true
        : await repository.doctorCanAccessPatient(context.clinic.id, context.user.id, patientId, context.branches.map((branch) => branch.id));
      if (authorizedClinicalReader) categories.push(...CLINICAL_CATEGORIES);
    }
    return categories;
  }
  private async assertCategoryAccess(context: AuthContext, patientId: string, category: Category, operation: "upload" | "download", repository = this.repository) { if (!(await this.allowedCategories(context, patientId, operation, repository)).includes(category)) throw this.notFound("PATIENT_NOT_FOUND"); }
  private requireAnyUploadCapability(context: AuthContext) {
    if (!context.permissions.some((permission) => permission === "patient_documents.upload_administrative" || permission === "patient_documents.upload_clinical")) throw this.forbidden();
  }
  private requireAnyDownloadCapability(context: AuthContext) {
    if (!context.permissions.some((permission) => permission === "patient_documents.download_administrative" || permission === "patient_documents.download_clinical")) throw this.forbidden();
  }
  private requireCategoryUploadCapability(context: AuthContext, category: Category) {
    if (CLINICAL_CATEGORIES.has(category)) {
      this.require(context, "patient_documents.upload_clinical");
      this.require(context, "patients.view_clinical");
      return;
    }
    this.require(context, "patient_documents.upload_administrative");
  }
  private async assertClinicalPrint(context: AuthContext, patientId: string) { this.require(context, "patient_documents.print_clinical"); this.require(context, "patients.view_clinical"); if (!context.roles.includes("OWNER") && !(await this.repository.doctorCanAccessPatient(context.clinic.id, context.user.id, patientId, context.branches.map((branch) => branch.id)))) throw this.forbidden(); }
  private requirePrintCapability(context: AuthContext, type: "CLINICAL_FILE" | "ORTHODONTIC_NOTEBOOK" | "ACCOUNT_STATEMENT" | "ORTHODONTIC_AGREEMENT") {
    if (type === "CLINICAL_FILE" || type === "ORTHODONTIC_NOTEBOOK") {
      this.require(context, "patient_documents.print_clinical");
      this.require(context, "patients.view_clinical");
      return;
    }
    this.require(context, "patient_documents.print_financial");
  }
  private async assertPatientBranchAccess(context: AuthContext, patientId: string, repository = this.repository) {
    if (!(await repository.patientHasBranchRelationship(context.clinic.id, patientId, context.branches.map((branch) => branch.id)))) throw this.notFound("PATIENT_NOT_FOUND");
  }
  private async assertAttachmentReadAccess(context: AuthContext, row: Row, repository = this.repository) {
    const categories = await this.allowedCategories(context, row.patient_id, "download", repository);
    if (!categories.includes(row.category)
      || !context.branches.some((branch) => branch.id === row.branch_id)
      || !(await repository.patientHasBranchRelationship(context.clinic.id, row.patient_id, context.branches.map((branch) => branch.id)))) {
      throw this.notFound("DOCUMENT_NOT_FOUND");
    }
  }
  private async quarantineUploadOperation(
    context: AuthContext,
    row: Row,
    operation: {
      expectedStatus: "UPLOADING" | "VALIDATING";
      expectedScanStatus: "PENDING";
      expectedChecksum: string | null;
      reason: "VALIDATION_FAILED" | "MALWARE_DETECTED";
      trigger: "UPLOAD_VALIDATION" | "AUTOMATED_MALWARE_SCAN";
      failureCode: string;
    },
  ) {
    try {
      return await this.repository.transaction(async (repo) => {
        const updated = await repo.quarantineCurrentUploadOperation(
          context.clinic.id,
          row.id,
          row.storage_key,
          operation.expectedStatus,
          operation.expectedScanStatus,
          operation.expectedChecksum,
          {
            availability_status: "QUARANTINED",
            malware_scan_status: "FAILED",
            failure_code: operation.failureCode,
            quarantined_by: context.user.id,
            quarantined_at: this.now(),
            quarantine_reason: operation.reason,
          },
        );
        if (!updated) {
          const current = await repo.attachment(context.clinic.id, row.id);
          if (current?.availability_status === "QUARANTINED" && current.storage_key === row.storage_key) return current;
          throw this.conflict("DOCUMENT_UPLOAD_STALE_FINALIZATION");
        }
        try {
          await repo.audit(
            context.clinic.id,
            context.user.id,
            "PATIENT_ATTACHMENT_QUARANTINED",
            "PATIENT_ATTACHMENT",
            row.id,
            {
              patientId: row.patient_id,
              visitId: row.visit_id ?? null,
              orthodonticCaseId: row.orthodontic_case_id ?? null,
              category: row.category,
              reason: operation.reason,
              trigger: operation.trigger,
            },
          );
        } catch {
          throw new AppError("Mandatory document quarantine audit failed", 503, "DOCUMENT_QUARANTINE_AUDIT_FAILED");
        }
        return updated;
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("Document quarantine transaction failed", 503, "DOCUMENT_QUARANTINE_FAILED");
    }
  }
  private project(row: Row) { return { id: row.id, patientId: row.patient_id, branchId: row.branch_id, visitId: row.visit_id, relatedVisitAt: row.related_visit_at ?? null, orthodonticCaseId: row.orthodontic_case_id, relatedCaseStage: row.related_case_stage ?? null, agreementId: row.agreement_id, agreementVersionId: row.agreement_version_id, relatedAgreementNumber: row.related_agreement_number ?? null, relatedAgreementVersion: row.related_agreement_version == null ? null : Number(row.related_agreement_version), category: row.category, title: row.title, originalFilename: row.original_filename, detectedMimeType: row.detected_mime_type, byteSize: row.byte_size == null ? null : Number(row.byte_size), checksum: row.sha256_checksum, documentDate: row.document_date ? this.dateOnly(row.document_date) : null, status: row.availability_status, scanStatus: row.malware_scan_status, uploadedBy: row.uploaded_by, uploadedByName: row.uploaded_by_name ?? null, uploadedAt: row.uploaded_at, availableAt: row.available_at, supersedesAttachmentId: row.supersedes_attachment_id, supersessionReason: row.supersession_reason, failureCode: row.failure_code }; }
  private filename(value: unknown) { const name = this.text(value, "originalFilename", 180); if (path.basename(name) !== name || /[\u0000-\u001f\u007f]/.test(name) || !/^[^/\\]+$/.test(name)) throw this.invalid("originalFilename"); return name; }
  private branch(context: AuthContext, value: unknown) { const id = this.uuid(value, "branchId"); this.assertBranch(context, id); return id; }
  private assertBranch(context: AuthContext, id: string) { if (!context.branches.some((branch) => branch.id === id)) throw this.forbidden(); }
  private require(context: AuthContext, permission: string) { if (!context.permissions.includes(permission)) throw this.forbidden(); }
  private uuid(value: unknown, field: string) { if (typeof value !== "string" || !UUID.test(value)) throw this.invalid(field); return value; }
  private integer(value: unknown, field: string) { const number = Number(value); if (!Number.isInteger(number) || number < 1) throw this.invalid(field); return number; }
  private text(value: unknown, field: string, max: number, min = 1) { if (typeof value !== "string" || value.trim().length < min || value.trim().length > max) throw this.invalid(field); return value.trim(); }
  private date(value: unknown, field: string) { if (typeof value !== "string" || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw this.invalid(field); return value; }
  private dateOnly(value: unknown) { return value instanceof Date ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}` : String(value).slice(0, 10); }
  private oneOf<T extends readonly string[]>(value: unknown, allowed: T, field: string) { if (typeof value !== "string" || !allowed.includes(value)) throw this.invalid(field); return value as T[number]; }
  private invalid(field: string) { return new AppError("Invalid document input", 400, "DOCUMENT_INVALID_INPUT", { field }); }
  private forbidden() { return new AppError("Forbidden", 403, "AUTH_FORBIDDEN"); }
  private notFound(code: string) {
    const message = code === "PATIENT_NOT_FOUND"
      ? "Patient is unavailable for this document action"
      : "Document is unavailable for this action";
    return new AppError(message, 404, code);
  }
  private conflict(code: string) { return new AppError("Document operation conflicts with current state", 409, code); }
}
