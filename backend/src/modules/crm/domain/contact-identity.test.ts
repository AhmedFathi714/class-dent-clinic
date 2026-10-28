import { describe, expect, it } from "vitest";
import {
  contactIdentityKey,
  normalizeEgyptianPhone,
  normalizePersonName,
} from "./contact-identity";

describe("CRM contact identity", () => {
  it("normalizes equivalent Egyptian mobile formats to one canonical value", () => {
    expect(normalizeEgyptianPhone("0100 123 4567")).toBe("201001234567");
    expect(normalizeEgyptianPhone("+20 100 123 4567")).toBe("201001234567");
    expect(normalizeEgyptianPhone("0020 100 123 4567")).toBe("201001234567");
  });

  it("uses name and phone together so a shared phone does not merge people", () => {
    const first = contactIdentityKey("أحمد محمد", "+20 100 123 4567");
    const equivalent = contactIdentityKey("  أحمد   محمد  ", "01001234567");
    const distinctPerson = contactIdentityKey("سارة محمد", "01001234567");

    expect(first).toBe(equivalent);
    expect(distinctPerson).not.toBe(first);
    expect(normalizePersonName("  أحمد   محمد  ")).toBe("احمد محمد");
  });

  it("treats cosmetic punctuation and safe Arabic letter variants as the same identity candidate", () => {
    expect(normalizePersonName("  منى،   أحمد علي.  ")).toBe("مني احمد علي");
    expect(normalizePersonName("مـنى أحمـد على")).toBe("مني احمد علي");
    expect(contactIdentityKey("منى أحمد علي", "+20 100 000 7761"))
      .toBe(contactIdentityKey("  منى، أحمد علي. ", "0020 100 000 7761"));
  });

  it("normalizes Egyptian Arabic-Indic digits", () => {
    expect(normalizeEgyptianPhone("٠١٠ ١٢٣٤ ٥٦٧٨")).toBe("201012345678");
    expect(normalizeEgyptianPhone("+٢٠ ١٠ ١٢٣٤ ٥٦٧٨")).toBe("201012345678");
  });
});
