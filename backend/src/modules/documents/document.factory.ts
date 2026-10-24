import path from "node:path";
import { createPatientModule } from "../patients/patient.factory";
import { createJourneyModule } from "../journey/journey.factory";
import { createAgreementModule, createFinanceModule } from "../finance/finance.factory";
import { DocumentRepository } from "./document.repository";
import { DocumentService } from "./document.service";
import { LocalPrivateObjectStorage } from "./infrastructure/local-private-object-storage";

export function createDocumentModule() {
  const configuredRoot = process.env.PRIVATE_STORAGE_ROOT ?? ".private-storage";
  const root = path.resolve(process.cwd(), configuredRoot);
  const maxBytes = Number(process.env.PRIVATE_UPLOAD_MAX_BYTES ?? 20 * 1024 * 1024);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("PRIVATE_UPLOAD_MAX_BYTES must be a positive integer");
  const unscannedUploadsAllowed = process.env.NODE_ENV !== "production";
  return new DocumentService(new DocumentRepository(), new LocalPrivateObjectStorage(root), createPatientModule(), createJourneyModule(), createFinanceModule(), createAgreementModule(), maxBytes, () => new Date(), unscannedUploadsAllowed);
}
