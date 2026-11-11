import { describe, expect, it } from "vitest";
import { protectEvidence, recoverEvidence } from "./external-refund-evidence";

const correctEnvironment = {
  FINANCE_EVIDENCE_ENCRYPTION_KEY: Buffer.alloc(32, 17).toString("base64"),
} as NodeJS.ProcessEnv;

const wrongEnvironment = {
  FINANCE_EVIDENCE_ENCRYPTION_KEY: Buffer.alloc(32, 18).toString("base64"),
} as NodeJS.ProcessEnv;

describe("external refund evidence protection", () => {
  it("recovers intact AES-GCM evidence only with the correct key and AAD", () => {
    const protectedEvidence = protectEvidence({ transferReference: "SYNTHETIC-REF-001" }, "settlement:one", correctEnvironment);
    expect(recoverEvidence(protectedEvidence, "settlement:one", correctEnvironment)).toEqual({ transferReference: "SYNTHETIC-REF-001" });
    expect(() => recoverEvidence(protectedEvidence, "settlement:two", correctEnvironment)).toThrowError(expect.objectContaining({ code: "EXTERNAL_REFUND_EVIDENCE_INVALID" }));
    expect(() => recoverEvidence(protectedEvidence, "settlement:one", wrongEnvironment)).toThrowError(expect.objectContaining({ code: "EXTERNAL_REFUND_EVIDENCE_INVALID" }));
  });

  it.each([
    ["ciphertext", (value: string) => `${value.slice(0, -4)}AAAA`],
    ["authTag", (value: string) => `${value.slice(0, -4)}AAAA`],
    ["iv", (value: string) => `${value.slice(0, -4)}AAAA`],
  ] as const)("rejects modified %s", (field, modify) => {
    const protectedEvidence = protectEvidence({ transferReference: "SYNTHETIC-REF-002" }, "settlement:two", correctEnvironment);
    expect(() => recoverEvidence({ ...protectedEvidence, [field]: modify(protectedEvidence[field]) }, "settlement:two", correctEnvironment)).toThrowError(expect.objectContaining({ code: "EXTERNAL_REFUND_EVIDENCE_INVALID" }));
  });

  it.each([
    { ciphertext: "not-base64!" },
    { ciphertext: "" },
    { iv: Buffer.alloc(11).toString("base64") },
    { authTag: Buffer.alloc(15).toString("base64") },
    { keyVersion: 2 },
  ])("rejects malformed or unsupported protected evidence %#", (change) => {
    const protectedEvidence = protectEvidence({ transferReference: "SYNTHETIC-REF-003" }, "settlement:three", correctEnvironment);
    expect(() => recoverEvidence({ ...protectedEvidence, ...change }, "settlement:three", correctEnvironment)).toThrowError(expect.objectContaining({ code: "EXTERNAL_REFUND_EVIDENCE_INVALID" }));
  });

  it.each([
    {},
    { FINANCE_EVIDENCE_ENCRYPTION_KEY: "not-base64!" },
    { FINANCE_EVIDENCE_ENCRYPTION_KEY: Buffer.alloc(31).toString("base64") },
  ] as NodeJS.ProcessEnv[])("fails closed when the encryption key is missing or invalid %#", (environment) => {
    const protectedEvidence = protectEvidence({ transferReference: "SYNTHETIC-REF-004" }, "settlement:four", correctEnvironment);
    expect(() => recoverEvidence(protectedEvidence, "settlement:four", environment)).toThrowError(expect.objectContaining({ code: "FINANCE_EVIDENCE_PROTECTION_UNAVAILABLE" }));
  });
});
