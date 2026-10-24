import { describe, expect, it } from "vitest";
import { DisabledPaymentGateway } from "./infrastructure/disabled-payment-gateway";

describe("disabled payment gateway", () => {
  const gateway = new DisabledPaymentGateway();

  it("fails closed and never behaves like a production provider", async () => {
    expect(gateway).toMatchObject({ enabled: false, providerName: null, supportsRefunds: false });
    await expect(gateway.createHostedPaymentRequest({ internalRequestId: "synthetic-request", amountMinor: 10000, currency: "EGP", returnUrl: "https://invalid.example/return", metadata: { clinicId: "synthetic-clinic", patientId: "synthetic-patient", purpose: "CHARGES" } })).rejects.toMatchObject({ statusCode: 503, code: "PAYMENT_GATEWAY_NOT_CONFIGURED" });
    await expect(gateway.retrieveVerifiedStatus("synthetic-provider-payment")).rejects.toMatchObject({ statusCode: 503, code: "PAYMENT_GATEWAY_NOT_CONFIGURED" });
    await expect(gateway.verifyWebhook({}, Buffer.from("synthetic"))).rejects.toMatchObject({ statusCode: 503, code: "PAYMENT_GATEWAY_NOT_CONFIGURED" });
  });
});
