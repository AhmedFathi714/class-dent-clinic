import { describe, expect, it } from "vitest";
import { assertPasswordPolicy } from "./password-policy";

describe("new user-chosen password policy", () => {
  it("rejects fewer than 15 Unicode code points even when UTF-16 length is longer", () => {
    expect(() => assertPasswordPolicy("🌳🌴🌵🌲🌻🌼🌷🌹🌺🍀🍁🍂🍃🌾"))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_WEAK", statusCode: 400 }));
  });

  it("counts canonical Unicode characters after NFC normalization", () => {
    expect(() => assertPasswordPolicy("e\u0301".repeat(14)))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_WEAK" }));
  });

  it("rejects ill-formed Unicode that UTF-8 would silently replace", () => {
    expect(() => assertPasswordPolicy("orchard mist and \ud800"))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_WEAK" }));
  });

  it("accepts 15 Unicode code points without requiring character mixtures", () => {
    expect(() => assertPasswordPolicy("🌳🌴🌵🌲🌻🌼🌷🌹🌺🍀🍁🍂🍃🌾🌿")).not.toThrow();
    expect(() => assertPasswordPolicy("orchardmistfir")).toThrow(); // 14 code points
    expect(() => assertPasswordPolicy("orchardmistfern")).not.toThrow();
  });

  it("accepts spaces, symbols and long passphrases through 128 code points", () => {
    expect(() => assertPasswordPolicy("  silver meadow / amber horizon  ")).not.toThrow();
    expect(() => assertPasswordPolicy("🌳🌴🌵🌲".repeat(32))).not.toThrow();
  });

  it("rejects over 128 code points with bounded safe feedback", () => {
    expect(() => assertPasswordPolicy("🌳🌴🌵🌲".repeat(32) + "🌿"))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_WEAK", details: undefined }));
  });

  it.each([
    ["repeated common word", "passwordpassword"],
    ["common numeric sequence", "123456789012345"],
    ["case variation", "PASSWORDPASSWORD"],
    ["predictable service derivative", "Class-Dent2026!!!!"],
    ["common word with padding", "Password20261118!"],
    ["repeated spaces", " ".repeat(15)],
  ])("rejects blocklisted %s", (_label, password) => {
    expect(() => assertPasswordPolicy(password))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_BLOCKED", statusCode: 400 }));
  });

  it.each([
    ["ASCII leading and trailing spaces", "   qwerty12345   "],
    ["Unicode surrounding spaces", "\u00a0\u2003\u00a0QWERTY12345\u2003\u00a0\u2003"],
    ["trailing spaces only", "qwerty12345     "],
  ])("rejects short compromised passwords padded to minimum length with %s", (_label, password) => {
    expect(() => assertPasswordPolicy(password))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_BLOCKED", statusCode: 400 }));
  });

  it("rejects whole-password derivatives of the account name and email local part", () => {
    expect(() => assertPasswordPolicy("Example-Staff2026!", ["Example Staff"]))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_BLOCKED" }));
    expect(() => assertPasswordPolicy("example.staff2026!", ["example.staff@example.test"]))
      .toThrow(expect.objectContaining({ code: "AUTH_PASSWORD_BLOCKED" }));
  });

  it("does not reject passphrases merely containing a context or dictionary word", () => {
    expect(() => assertPasswordPolicy("an orchard beside example staff meadow", ["Example Staff"]))
      .not.toThrow();
    expect(() => assertPasswordPolicy("a password carried by silver clouds")).not.toThrow();
  });
});
