import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { DocumentService, UploadMetadata } from "./document.service";

export class DocumentController {
  constructor(private readonly service: DocumentService) {}
  capabilities = this.handle(() => Promise.resolve(this.service.capabilities()));
  list = this.handle((req) => this.service.list(this.context(req), String(req.params.patientId)));
  agreementVersions = this.handle((req) => this.service.agreementVersions(this.context(req), String(req.params.patientId)));
  linkOptions = this.handle((req) => this.service.linkOptions(this.context(req), String(req.params.patientId)));
  uploadPolicy = this.handle((req) => this.service.uploadPolicy(this.context(req), String(req.params.patientId)));
  upload = this.handle((req) => this.service.upload(this.context(req), String(req.params.patientId), this.metadata(req), this.bytes(req)), 201);
  printSnapshot = this.handle((req) => this.service.printSnapshot(this.context(req), String(req.params.patientId), this.body(req)));
  quarantine = this.handle((req) => this.service.quarantine(this.context(req), String(req.params.id), this.body(req).reason));
  download = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const file = await this.service.download(this.context(req), String(req.params.id));
      res.setHeader("Cache-Control", "private, no-store, max-age=0");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.setHeader("Content-Type", file.mime);
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
      res.status(200).send(file.bytes);
    } catch (error) { next(error); }
  };

  private handle(work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) { return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(status).json({ success: true, data: await work(req) }); } catch (error) { next(error); } }; }
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(req: AuthenticatedRequest) { if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || Buffer.isBuffer(req.body)) throw new AppError("Invalid request body", 400, "DOCUMENT_INVALID_INPUT"); return req.body as Record<string, unknown>; }
  private bytes(req: AuthenticatedRequest) { if (!Buffer.isBuffer(req.body)) throw new AppError("File bytes are required", 400, "DOCUMENT_INVALID_INPUT", { field: "file" }); return req.body; }
  private metadata(req: AuthenticatedRequest): UploadMetadata {
    const encoded = req.header("x-document-metadata");
    if (!encoded || encoded.length > 12_000) throw new AppError("Document metadata is required", 400, "DOCUMENT_INVALID_INPUT", { field: "metadata" });
    try {
      const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
      return parsed as UploadMetadata;
    } catch { throw new AppError("Invalid document metadata", 400, "DOCUMENT_INVALID_INPUT", { field: "metadata" }); }
  }
}
