import { describe, expect, it } from "vitest";
import {
  assertAllowedAuthorizationScope,
  assertAllowedRoleCombination,
} from "./role-combination-policy";

describe("role combination policy", () => {
  it("allows established operational multi-role combinations", () => {
    expect(() => assertAllowedRoleCombination(["RECEPTION", "CALL_CENTER"])).not.toThrow();
  });

  it("keeps FINANCE_VIEWER exclusive from every other role", () => {
    expect(() => assertAllowedRoleCombination(["FINANCE_VIEWER"])).not.toThrow();
    expect(() => assertAllowedRoleCombination(["FINANCE_VIEWER", "RECEPTION"]))
      .toThrowError(expect.objectContaining({ code: "AUTH_FINANCE_VIEWER_ROLE_EXCLUSIVE" }));
    expect(() => assertAllowedRoleCombination(["OWNER", "FINANCE_VIEWER"]))
      .toThrowError(expect.objectContaining({ code: "AUTH_FINANCE_VIEWER_ROLE_EXCLUSIVE" }));
  });

  it("keeps finance.viewer.read exclusive to the FINANCE_VIEWER role", () => {
    expect(() => assertAllowedAuthorizationScope(["FINANCE_VIEWER"], ["finance.viewer.read"]))
      .not.toThrow();
    expect(() => assertAllowedAuthorizationScope(["OWNER"], ["finance.viewer.read"]))
      .toThrowError(expect.objectContaining({ code: "AUTH_FINANCE_VIEWER_PERMISSION_SCOPE_INVALID" }));
    expect(() => assertAllowedAuthorizationScope(["RECEPTION"], ["patients.view", "finance.viewer.read"]))
      .toThrowError(expect.objectContaining({ code: "AUTH_FINANCE_VIEWER_PERMISSION_SCOPE_INVALID" }));
  });
});
