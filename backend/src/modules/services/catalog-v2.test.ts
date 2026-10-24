import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const catalog = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "catalog/price-catalog-source-v2.json"), "utf8")) as {
  sourceRows: Array<{ sourceKey: string; kind: string; referencePrice: string | null; pricingMode?: string; restoration?: { mode: string; materialCode: string } }>;
};
const byKey = (key: string) => catalog.sourceRows.find((row) => row.sourceKey === key)!;

describe("Class Dent price catalog V2 source", () => {
  it("preserves all 37 source rows with unique identities", () => {
    expect(catalog.sourceRows).toHaveLength(37);
    expect(new Set(catalog.sourceRows.map((row) => row.sourceKey)).size).toBe(37);
  });

  it("keeps unresolved and variable prices explicit", () => {
    expect(byKey("REMOVABLE_PARTIAL_ARCH").referencePrice).toBeNull();
    expect(byKey("CHILD_SPACE_MAINTAINER").referencePrice).toBeNull();
    expect(byKey("EXTRACTION_SURGICAL")).toMatchObject({ referencePrice: "550.00", pricingMode: "MANUAL_REQUIRED" });
    expect(byKey("EXTRACTION_IMPACTED")).toMatchObject({ referencePrice: "800.00", pricingMode: "MANUAL_REQUIRED" });
  });

  it("separates agreement defaults and restoration rate authorities", () => {
    expect(catalog.sourceRows.filter((row) => row.kind === "AGREEMENT_DEFAULT")).toHaveLength(2);
    expect(byKey("FIXED_PORCELAIN").restoration).toEqual({ mode: "BRIDGE", materialCode: "PORCELAIN", materialName: "بورسلين", supportedModes: ["SINGLE_CROWN", "BRIDGE"] });
    expect(byKey("CROWN_PORCELAIN").restoration?.materialCode).toBe("PORCELAIN");
    expect(byKey("CROWN_EMAX").restoration?.mode).toBe("SINGLE_CROWN");
    expect(byKey("CROWN_ZIRCON_GENERIC").restoration?.materialCode).toBe("ZIRCON_GENERIC");
  });
});
