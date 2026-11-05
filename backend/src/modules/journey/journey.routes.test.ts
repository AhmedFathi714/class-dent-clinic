import { describe, expect, it } from "vitest";
import type { JourneyService } from "./application/journey.service";
import { createJourneyRouter } from "./journey.routes";

function publishedPostPaths() {
  const router = createJourneyRouter({
    authenticateRequest: async () => { throw new Error("not used while inspecting route publication"); },
  }, {} as JourneyService);
  return router.stack
    .filter((layer) => layer.route?.stack.some((routeLayer) => routeLayer.method === "post"))
    .map((layer) => layer.route?.path);
}

describe("Core V1 Journey release routes", () => {
  it.each([
    ["/api/journey/appointments/00000000-0000-4000-8000-000000000003/paper-visit/start"],
    ["/api/journey/visits/00000000-0000-4000-8000-000000000004/paper-finalize"],
    ["/api/journey/visits/00000000-0000-4000-8000-000000000004/paper-corrections"],
  ])("does not publish excluded paper-transcription endpoint %s", (path) => {
    expect(publishedPostPaths()).not.toContain(path.replace("/api/journey", "").replaceAll(/00000000-0000-4000-8000-00000000000[34]/g, ":id"));
  });
});
