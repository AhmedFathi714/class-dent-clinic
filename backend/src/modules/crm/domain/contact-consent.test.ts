import { describe, expect, it } from "vitest";
import { contactConsentCommandFingerprint } from "./contact-consent";

const base = {
  operation: "RESTORED" as const,
  clinicId: "00000000-0000-4000-8000-000000000001",
  branchId: "00000000-0000-4000-8000-000000000002",
  subjectId: "00000000-0000-4000-8000-000000000003",
  identityKey: "a".repeat(64),
  leadId: "00000000-0000-4000-8000-000000000004",
  patientId: null,
  actorUserId: "00000000-0000-4000-8000-000000000005",
  channel: "CALL" as const,
  reason: "موافقة موثقة",
  consentProviderName: "منى أحمد",
  providerRelationship: "نفس الشخص",
  contactPurpose: "متابعة الحجز",
  verificationMethod: "اتصال وارد موثق",
};

describe("CRM contact consent command fingerprint", () => {
  it("canonicalizes equivalent consent evidence without storing raw evidence in the fingerprint", () => {
    const first = contactConsentCommandFingerprint(base);
    const equivalent = contactConsentCommandFingerprint({
      ...base,
      reason: "  موافقة   موثقة  ",
      consentProviderName: "منى أحمد",
      contactPurpose: "متابعة  الحجز",
    });

    expect(equivalent).toBe(first);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain(base.reason);
  });

  it("changes for a different subject, association, scope, channel, purpose, evidence, or actor", () => {
    const original = contactConsentCommandFingerprint(base);
    const changed = [
      { ...base, subjectId: "00000000-0000-4000-8000-000000000006" },
      { ...base, identityKey: "b".repeat(64) },
      { ...base, patientId: "00000000-0000-4000-8000-000000000007" },
      { ...base, branchId: "00000000-0000-4000-8000-000000000008" },
      { ...base, channel: "WHATSAPP" as const },
      { ...base, contactPurpose: "متابعة علاج" },
      { ...base, verificationMethod: "مراجعة داخل الفرع" },
      { ...base, actorUserId: "00000000-0000-4000-8000-000000000009" },
    ].map(contactConsentCommandFingerprint);

    expect(new Set(changed).size).toBe(changed.length);
    expect(changed).not.toContain(original);
  });
});
