import { AppError } from "../../../shared/errors/appError";
import type { HostedPaymentRequestInput, PaymentGateway } from "../contracts/payment-gateway";

export class DisabledPaymentGateway implements PaymentGateway {
  readonly providerName = null;
  readonly enabled = false;
  readonly supportsRefunds = false;
  private unavailable(): never { throw new AppError("Payment gateway is not configured", 503, "PAYMENT_GATEWAY_NOT_CONFIGURED"); }
  async createHostedPaymentRequest(_input: HostedPaymentRequestInput): Promise<never> { return this.unavailable(); }
  async retrieveVerifiedStatus(_providerPaymentId: string): Promise<never> { return this.unavailable(); }
  async verifyWebhook(_headers: Record<string, string | string[] | undefined>, _rawBody: Buffer): Promise<never> { return this.unavailable(); }
}
