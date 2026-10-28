import { createHash } from "node:crypto";

export type ContactConsentCommandFingerprintInput = {
  operation: "SUPPRESSED" | "RESTORED";
  clinicId: string;
  branchId: string;
  subjectId: string;
  identityKey: string;
  leadId: string;
  patientId: string | null;
  actorUserId: string;
  channel: "ALL" | "CALL" | "WHATSAPP";
  reason: string;
  consentProviderName: string | null;
  providerRelationship: string | null;
  contactPurpose: string | null;
  verificationMethod: string | null;
};

const canonicalText = (value: string | null): string | null => value === null
  ? null
  : value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("ar-EG");

export function contactConsentCommandFingerprint(input: ContactConsentCommandFingerprintInput): string {
  const canonicalIntent = [
    input.operation,
    input.clinicId,
    input.branchId,
    input.subjectId,
    input.identityKey,
    input.leadId,
    input.patientId,
    input.actorUserId,
    input.channel,
    canonicalText(input.reason),
    canonicalText(input.consentProviderName),
    canonicalText(input.providerRelationship),
    canonicalText(input.contactPurpose),
    canonicalText(input.verificationMethod),
  ];
  return createHash("sha256").update(JSON.stringify(canonicalIntent), "utf8").digest("hex");
}
