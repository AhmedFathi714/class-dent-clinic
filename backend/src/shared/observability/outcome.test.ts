import { describe, expect, it } from "vitest";
import { AppError } from "../errors/appError";
import { outcomeForStatus } from "./outcome";

describe("event outcome classification", () => {
  it.each([
    [200, "SUCCESS"],
    [400, "HUMAN_INPUT_ERROR"],
    [413, "HUMAN_INPUT_ERROR"],
    [403, "BUSINESS_REJECTION"],
    [409, "BUSINESS_REJECTION"],
    [503, "TECHNICAL_FAILURE"],
  ] as const)("maps HTTP %s to %s", (status, outcome) => {
    expect(outcomeForStatus(status)).toBe(outcome);
  });

  it("allows a use case to make an explicit safe distinction", () => {
    const error = new AppError("Rule rejected", 422, "RULE_REJECTED", undefined, "BUSINESS_REJECTION");
    expect(error.outcome).toBe("BUSINESS_REJECTION");
  });
});
