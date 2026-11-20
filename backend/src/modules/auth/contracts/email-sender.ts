export type EmailDeliveryMode = "MANUAL_ONLY" | "SMTP";

export interface EmailSender {
  readonly deliveryMode?: EmailDeliveryMode;
  sendInvitation(input: { email: string; name: string; token: string }): Promise<void>;
  sendPasswordReset(input: { email: string; name: string; token: string }): Promise<void>;
  sendPasswordChanged(input: { email: string; name: string }): Promise<void>;
}

export type EmailDeliveryFailureClass =
  | "CONFIGURATION"
  | "TIMEOUT"
  | "TLS"
  | "AUTHENTICATION"
  | "CONNECTION"
  | "PROVIDER_REJECTION"
  | "UNKNOWN";

export class EmailDeliveryError extends Error {
  constructor(
    public readonly failureClass: EmailDeliveryFailureClass,
    public readonly retryable: boolean,
  ) {
    super("Email delivery failed");
    this.name = "EmailDeliveryError";
  }
}

export function safeEmailDeliveryFailure(error: unknown): {
  failureClass: EmailDeliveryFailureClass;
  retryable: boolean;
} {
  return error instanceof EmailDeliveryError
    ? { failureClass: error.failureClass, retryable: error.retryable }
    : { failureClass: "UNKNOWN", retryable: false };
}
