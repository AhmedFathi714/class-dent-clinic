import { describe, expect, it } from "vitest";
import type { AuthContext } from "../auth/auth.types";
import { DocumentService } from "./document.service";

describe("DocumentService production upload safety", () => {
  it("fails closed before persistence when unscanned uploads are disabled", async () => {
    const dependency = {} as never;
    const service = new DocumentService(dependency, dependency, dependency, dependency, dependency, dependency, 1024, () => new Date("2026-10-20T00:00:00Z"), false);
    const context = { user: { id: "synthetic" }, clinic: { id: "synthetic", name: "Synthetic" }, branches: [], roles: [], permissions: [] } as unknown as AuthContext;

    await expect(service.upload(context, "not-a-patient-id", {} as never, Buffer.from("synthetic"))).rejects.toMatchObject({ statusCode: 503, code: "DOCUMENT_UPLOAD_NOT_CONFIGURED" });
  });
});
