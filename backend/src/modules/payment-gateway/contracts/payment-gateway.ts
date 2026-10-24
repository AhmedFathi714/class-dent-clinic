export interface HostedPaymentRequestInput {
  internalRequestId: string;
  amountMinor: number;
  currency: "EGP";
  returnUrl: string;
  metadata: { clinicId: string; patientId: string; purpose: "CHARGES" | "PREPAYMENT" };
}

export interface PaymentGateway {
  readonly providerName: string | null;
  readonly enabled: boolean;
  createHostedPaymentRequest(input: HostedPaymentRequestInput): Promise<never>;
  retrieveVerifiedStatus(providerPaymentId: string): Promise<never>;
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): Promise<never>;
  readonly supportsRefunds: boolean;
}
