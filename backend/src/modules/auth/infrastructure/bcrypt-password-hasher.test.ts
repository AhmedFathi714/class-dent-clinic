import bcrypt from "bcrypt";
import { describe, expect, it } from "vitest";
import { BcryptPasswordHasher } from "./bcrypt-password-hasher";
const { hashPassword: hashOperatorPassword } = require("../../../../scripts/credential-hasher") as { hashPassword: (password: string) => Promise<string> };

describe("versioned password hashing with legacy bcrypt verification", () => {
  const hasher = new BcryptPasswordHasher();

  it("stores new credentials as salted versioned scrypt hashes at the approved work factor", async () => {
    const first = await hasher.hash("a silver orchard above the clouds");
    const second = await hasher.hash("a silver orchard above the clouds");
    expect(first.startsWith("$scrypt$v=1$N=131072,r=8,p=1$")).toBe(true);
    expect(first === second).toBe(false);
    expect(await hasher.compare("a silver orchard above the clouds", first)).toBe(true);
    expect(await hasher.compare("a different orchard above the clouds", first)).toBe(false);
  });

  it("verifies hashes created by the production operator without TypeScript runtime dependencies", async () => {
    const password = "synthetic operator credential across quiet fields";
    const hash = await hashOperatorPassword(password);
    expect(await hasher.compare(password, hash)).toBe(true);
    expect(await hasher.compare("wrong operator credential", hash)).toBe(false);
  });

  it("distinguishes long Unicode passwords after byte 72", async () => {
    const prefix = "🌳🌴🌵🌲".repeat(8);
    const hash = await hasher.hash(prefix + "meadow");
    expect(await hasher.compare(prefix + "meadow", hash)).toBe(true);
    expect(await hasher.compare(prefix + "horizon", hash)).toBe(false);
  });

  it("normalizes canonical equivalents for new hashes only", async () => {
    const hash = await hasher.hash("cafe\u0301 across the quiet meadow");
    expect(await hasher.compare("café across the quiet meadow", hash)).toBe(true);
  });

  it("rejects ill-formed Unicode instead of silently equating it with a replacement character", async () => {
    await expect(hasher.hash("orchard mist and \ud800")).rejects.toThrow("valid Unicode");
    const hash = await hasher.hash("orchard mist and \ufffd");
    expect(await hasher.compare("orchard mist and \ud800", hash)).toBe(false);
  });

  it("preserves spaces and embedded nulls in new passwords", async () => {
    const hash = await hasher.hash("  orchard\u0000mist beyond meadow  ");
    expect(await hasher.compare("orchard\u0000mist beyond meadow", hash)).toBe(false);
    expect(await hasher.compare("  orchard\u0000mist beyond horizon  ", hash)).toBe(false);
    expect(await hasher.compare("  orchard\u0000mist beyond meadow  ", hash)).toBe(true);
  });

  it("continues verifying unmodified legacy bcrypt credentials", async () => {
    const original = "cafe\u0301 across the quiet meadow";
    const hash = await bcrypt.hash(original, 4);
    expect(await hasher.compare(original, hash)).toBe(true);
    expect(await hasher.compare("café across the quiet meadow", hash)).toBe(false);
    expect(await hasher.compare("wrong", hash)).toBe(false);
  });

  it.each([
    "not-a-hash",
    "$scrypt$v=2$N=131072,r=8,p=1$invalid$invalid",
    "$scrypt$v=1$N=1073741824,r=8,p=1$invalid$invalid",
    "$scrypt$v=1$N=131072,r=8,p=1$invalid$invalid",
    "$2b$99$" + "a".repeat(53),
  ])("fails closed on malformed hashes and unapproved parameters (case %#)", async (hash) => {
    expect(await hasher.compare("an arbitrary candidate password", hash)).toBe(false);
  });
});
