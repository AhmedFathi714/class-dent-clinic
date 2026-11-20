import nodemailer from "nodemailer";
import {
  EmailDeliveryError,
  type EmailDeliveryFailureClass,
  type EmailDeliveryMode,
  type EmailSender,
} from "../contracts/email-sender";

interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  tls: { rejectUnauthorized: boolean };
  auth?: { user: string; pass: string };
}

interface MailMessage {
  from: string;
  replyTo?: string;
  to: string;
  subject: string;
  text: string;
}

interface SmtpTransport {
  sendMail(message: MailMessage): Promise<unknown>;
}

type SmtpTransportFactory = (options: SmtpTransportOptions) => SmtpTransport;

export interface SmtpConfiguration {
  deliveryMode: EmailDeliveryMode;
  appUrl: string;
  from: string;
  replyTo?: string;
  transport?: SmtpTransportOptions;
}

export function resolveSmtpConfiguration(environment: Record<string, string | undefined>): SmtpConfiguration {
  const production = environment.NODE_ENV === "production";
  const requestedMode = environment.AUTH_EMAIL_DELIVERY_MODE?.trim();
  if (production && !requestedMode) throw new Error("AUTH_EMAIL_DELIVERY_MODE is required in production");
  if (requestedMode && requestedMode !== "MANUAL_ONLY" && requestedMode !== "SMTP") {
    throw new Error("AUTH_EMAIL_DELIVERY_MODE must be MANUAL_ONLY or SMTP");
  }
  const host = environment.SMTP_HOST?.trim() ?? "";
  const from = environment.SMTP_FROM?.trim() ?? "";
  const deliveryMode: EmailDeliveryMode = requestedMode as EmailDeliveryMode
    || (host || from ? "SMTP" : "MANUAL_ONLY");
  const appUrl = (environment.AUTH_APP_URL?.trim() || "http://127.0.0.1:5173").replace(/\/$/, "");
  const secure = booleanValue(environment.SMTP_SECURE, false, "SMTP_SECURE");
  const requireTLS = booleanValue(environment.SMTP_REQUIRE_TLS, production, "SMTP_REQUIRE_TLS");
  const rejectUnauthorized = booleanValue(environment.SMTP_TLS_REJECT_UNAUTHORIZED, true, "SMTP_TLS_REJECT_UNAUTHORIZED");
  const user = environment.SMTP_USER?.trim() ?? "";
  const password = environment.SMTP_PASSWORD ?? "";

  if (deliveryMode === "MANUAL_ONLY") {
    const smtpSettingPresent = Object.entries(environment).some(([key, value]) => key.startsWith("SMTP_") && Boolean(value?.trim()));
    if (smtpSettingPresent) throw new Error("SMTP settings are not allowed in MANUAL_ONLY mode");
  }

  if (production && deliveryMode === "SMTP") {
    if (!host || !from) throw new Error("SMTP host and sender are required in production");
    if (!appUrl.startsWith("https://")) throw new Error("AUTH_APP_URL must use HTTPS in production");
    if (!secure && !requireTLS) throw new Error("SMTP transport must require TLS in production");
    if (!rejectUnauthorized) throw new Error("SMTP certificate verification is required in production");
    if (Boolean(user) !== Boolean(password)) throw new Error("SMTP credentials must be configured as a complete pair");
  }

  return {
    deliveryMode,
    appUrl,
    from: deliveryMode === "SMTP" ? from : "",
    ...(environment.SMTP_REPLY_TO?.trim() ? { replyTo: environment.SMTP_REPLY_TO.trim() } : {}),
    ...(deliveryMode === "SMTP" && host && from ? {
      transport: {
        host,
        port: positiveInteger(environment.SMTP_PORT, 587, "SMTP_PORT"),
        secure,
        requireTLS,
        connectionTimeout: positiveInteger(environment.SMTP_CONNECTION_TIMEOUT_MS, 10_000, "SMTP_CONNECTION_TIMEOUT_MS"),
        greetingTimeout: positiveInteger(environment.SMTP_GREETING_TIMEOUT_MS, 10_000, "SMTP_GREETING_TIMEOUT_MS"),
        socketTimeout: positiveInteger(environment.SMTP_SOCKET_TIMEOUT_MS, 20_000, "SMTP_SOCKET_TIMEOUT_MS"),
        tls: { rejectUnauthorized },
        ...(user ? { auth: { user, pass: password } } : {}),
      },
    } : {}),
  };
}

export class SmtpEmailSender implements EmailSender {
  readonly deliveryMode: EmailDeliveryMode;
  private readonly transporter?: SmtpTransport;
  private readonly from: string;
  private readonly appUrl: string;
  private readonly replyTo?: string;

  constructor(
    environment: Record<string, string | undefined> = process.env,
    createTransport: SmtpTransportFactory = (options) => nodemailer.createTransport(options),
  ) {
    const configuration = resolveSmtpConfiguration(environment);
    this.deliveryMode = configuration.deliveryMode;
    this.from = configuration.from;
    this.appUrl = configuration.appUrl;
    this.replyTo = configuration.replyTo;
    this.transporter = configuration.transport ? createTransport(configuration.transport) : undefined;
  }

  sendInvitation(input: { email: string; name: string; token: string }): Promise<void> {
    return this.send({
      to: input.email,
      subject: "دعوتك للانضمام إلى Class Dent",
      text: `مرحبًا ${input.name}، لتفعيل حسابك واختيار كلمة المرور افتح الرابط: ${this.appUrl}/accept-invitation?token=${encodeURIComponent(input.token)}`,
    });
  }

  sendPasswordReset(input: { email: string; name: string; token: string }): Promise<void> {
    return this.send({
      to: input.email,
      subject: "إعادة تعيين كلمة مرور Class Dent",
      text: `مرحبًا ${input.name}، لإعادة تعيين كلمة المرور افتح الرابط: ${this.appUrl}/reset-password?token=${encodeURIComponent(input.token)}`,
    });
  }

  sendPasswordChanged(input: { email: string; name: string }): Promise<void> {
    return this.send({
      to: input.email,
      subject: "تم تغيير كلمة مرور Class Dent",
      text: `مرحبًا ${input.name}، تم تغيير كلمة مرور حسابك وإلغاء الجلسات السابقة. تواصل مع الإدارة فورًا إذا لم تقم بهذا الإجراء.`,
    });
  }

  private async send(message: { to: string; subject: string; text: string }): Promise<void> {
    if (!this.transporter || !this.from) throw new EmailDeliveryError("CONFIGURATION", false);
    try {
      await this.transporter.sendMail({
        from: this.from,
        ...(this.replyTo ? { replyTo: this.replyTo } : {}),
        ...message,
      });
    } catch (error) {
      throw classifyProviderFailure(error);
    }
  }
}

function booleanValue(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value === "") return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false`);
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function classifyProviderFailure(error: unknown): EmailDeliveryError {
  const codes = structuredProviderCodes(error);
  const code = codes[0] ?? "";
  const certificateFailure = codes.some((candidate) => [
    "ETLS",
    "ECERT",
    "CERT_HAS_EXPIRED",
    "CERT_NOT_YET_VALID",
    "CERT_REVOKED",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  ].includes(candidate));
  const failureClass: EmailDeliveryFailureClass =
    certificateFailure ? "TLS"
      : ["ETIMEDOUT", "ETIMEOUT"].includes(code) ? "TIMEOUT"
      : ["ECONNECTION", "ECONNREFUSED", "ECONNRESET", "ENETUNREACH", "EHOSTUNREACH", "ESOCKET"].includes(code) ? "CONNECTION"
        : ["EAUTH"].includes(code) ? "AUTHENTICATION"
          : ["EENVELOPE", "EMESSAGE"].includes(code) ? "PROVIDER_REJECTION"
            : "UNKNOWN";
  return new EmailDeliveryError(failureClass, failureClass === "TIMEOUT" || failureClass === "CONNECTION");
}

function structuredProviderCodes(error: unknown): string[] {
  const codes: string[] = [];
  const visited = new Set<object>();
  let current = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null && !visited.has(current); depth += 1) {
    visited.add(current);
    for (const field of ["code", "originalCode", "errno"] as const) {
      if (field in current) {
        const value = (current as Record<string, unknown>)[field];
        if (typeof value === "string" && value.length <= 80) codes.push(value.toUpperCase());
      }
    }
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return [...new Set(codes)];
}
