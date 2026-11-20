import { describe, expect, it } from "vitest";
import { normalizeUsername } from "./username-policy";

describe("canonical username policy", () => {
  it.each([
    ["Mixed.Owner", "mixed.owner"],
    ["  Reception_One  ", "reception_one"],
    ["CALL-CENTER.2", "call-center.2"],
  ])("normalizes %s to %s", (value, expected) => {
    expect(normalizeUsername(value)).toBe(expected);
  });

  it.each(["ab", "owner name", "مالك", "owner@example.invalid", "owner/one", "a".repeat(81)])(
    "rejects username outside the lowercase ASCII handle policy: %s",
    (value) => expect(() => normalizeUsername(value)).toThrow("Invalid username"),
  );
});
