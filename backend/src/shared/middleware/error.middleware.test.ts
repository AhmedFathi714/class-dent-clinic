import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { errorMiddleware } from "./error.middleware";

describe("errorMiddleware", () => {
  it("returns a safe 413 response for body-parser payload limits", async () => {
    const json = vi.fn();
    const status = vi.fn(() => ({ json })) as unknown as Response["status"];
    const response = { status, locals: {} } as unknown as Response;

    errorMiddleware(
      { type: "entity.too.large", status: 413 },
      { method: "POST", path: "/upload" } as Request,
      response,
      vi.fn() as NextFunction,
    );

    expect(status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: "REQUEST_PAYLOAD_TOO_LARGE",
        message: "Request payload exceeds the configured limit",
        category: "HUMAN_INPUT_ERROR",
      },
    });
  });
});
