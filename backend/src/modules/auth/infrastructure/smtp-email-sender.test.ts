import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { describe, expect, it, vi } from "vitest";
import { EmailDeliveryError } from "../contracts/email-sender";
import { SmtpEmailSender, resolveSmtpConfiguration } from "./smtp-email-sender";

const productionEnvironment = () => ({
  NODE_ENV: "production",
  AUTH_EMAIL_DELIVERY_MODE: "SMTP",
  AUTH_APP_URL: "https://clinic.example.invalid",
  SMTP_HOST: "smtp.example.invalid",
  SMTP_PORT: "587",
  SMTP_SECURE: "false",
  SMTP_REQUIRE_TLS: "true",
  SMTP_TLS_REJECT_UNAUTHORIZED: "true",
  SMTP_CONNECTION_TIMEOUT_MS: "7000",
  SMTP_GREETING_TIMEOUT_MS: "8000",
  SMTP_SOCKET_TIMEOUT_MS: "19000",
  SMTP_USER: "transactional-user",
  SMTP_PASSWORD: "test-only-secret",
  SMTP_FROM: "Class Dent <noreply@example.invalid>",
  SMTP_REPLY_TO: "support@example.invalid",
});

describe("SmtpEmailSender production transport safety", () => {
  it("starts in explicit MANUAL_ONLY mode without SMTP and rejects ambiguous SMTP settings", async () => {
    const manual = resolveSmtpConfiguration({
      NODE_ENV: "production",
      AUTH_EMAIL_DELIVERY_MODE: "MANUAL_ONLY",
      AUTH_APP_URL: "https://clinic.example.invalid",
    });

    expect(manual).toMatchObject({ deliveryMode: "MANUAL_ONLY" });
    expect(manual.transport).toBeUndefined();
    const sender = new SmtpEmailSender({
      NODE_ENV: "production",
      AUTH_EMAIL_DELIVERY_MODE: "MANUAL_ONLY",
      AUTH_APP_URL: "https://clinic.example.invalid",
    });
    expect(sender.deliveryMode).toBe("MANUAL_ONLY");
    await expect(sender.sendInvitation({
      email: "synthetic-recipient@example.invalid",
      name: "Synthetic Employee",
      token: "synthetic-token",
    })).rejects.toMatchObject({ failureClass: "CONFIGURATION", retryable: false });

    expect(() => resolveSmtpConfiguration({
      NODE_ENV: "production",
      AUTH_EMAIL_DELIVERY_MODE: "MANUAL_ONLY",
      AUTH_APP_URL: "https://clinic.example.invalid",
      SMTP_HOST: "smtp.example.invalid",
      SMTP_FROM: "noreply@example.invalid",
    })).toThrowError("SMTP settings are not allowed in MANUAL_ONLY mode");
  });

  it("requires an explicit production email delivery mode", () => {
    const environment = productionEnvironment();
    delete (environment as Partial<typeof environment>).AUTH_EMAIL_DELIVERY_MODE;
    expect(() => resolveSmtpConfiguration(environment)).toThrowError("AUTH_EMAIL_DELIVERY_MODE is required in production");
  });

  it("rejects production plaintext fallback and disabled certificate verification", () => {
    expect(() => resolveSmtpConfiguration({
      ...productionEnvironment(),
      SMTP_REQUIRE_TLS: "false",
    })).toThrowError("SMTP transport must require TLS in production");

    expect(() => resolveSmtpConfiguration({
      ...productionEnvironment(),
      SMTP_TLS_REJECT_UNAUTHORIZED: "false",
    })).toThrowError("SMTP certificate verification is required in production");
  });

  it("configures bounded timeouts, required STARTTLS, certificate verification and Reply-To", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const factory: NonNullable<ConstructorParameters<typeof SmtpEmailSender>[1]> = vi.fn((options) => ({
      sendMail: async (message: { from: string; replyTo?: string; to: string; subject: string; text: string }) => {
        sent.push(message as unknown as Record<string, unknown>);
      },
      options,
    }));
    const sender = new SmtpEmailSender(productionEnvironment(), factory);

    await sender.sendInvitation({
      email: "synthetic-recipient@example.invalid",
      name: "Synthetic Employee",
      token: "synthetic-token",
    });

    expect(factory).toHaveBeenCalledWith(expect.objectContaining({
      host: "smtp.example.invalid",
      port: 587,
      secure: false,
      requireTLS: true,
      connectionTimeout: 7000,
      greetingTimeout: 8000,
      socketTimeout: 19000,
      tls: { rejectUnauthorized: true },
    }));
    expect(sent[0]).toMatchObject({
      from: "Class Dent <noreply@example.invalid>",
      replyTo: "support@example.invalid",
      to: "synthetic-recipient@example.invalid",
    });
  });

  it("maps raw provider failures to bounded privacy-safe delivery errors", async () => {
    const factory = () => ({
      sendMail: async () => { throw Object.assign(new Error("provider included sensitive diagnostic text"), { code: "ETIMEDOUT" }); },
    });
    const sender = new SmtpEmailSender(productionEnvironment(), factory);

    const failure = await sender.sendPasswordReset({
      email: "synthetic-recipient@example.invalid",
      name: "Synthetic Employee",
      token: "synthetic-token",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(EmailDeliveryError);
    expect(failure).toMatchObject({ failureClass: "TIMEOUT", retryable: true });
    expect(String(failure)).not.toContain("sensitive diagnostic text");
    expect(String(failure)).not.toContain("synthetic-recipient@example.invalid");
  });

  it("classifies an ESOCKET certificate-verification failure as non-retryable TLS", async () => {
    const certificateFailure = Object.assign(new Error("self-signed certificate"), {
      code: "ESOCKET",
      cause: Object.assign(new Error("certificate detail"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }),
    });
    const sender = new SmtpEmailSender(productionEnvironment(), () => ({
      sendMail: async () => { throw certificateFailure; },
    }));

    const failure = await sender.sendInvitation({
      email: "synthetic-recipient@example.invalid",
      name: "Synthetic Employee",
      token: "synthetic-token",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(EmailDeliveryError);
    expect(failure).toMatchObject({ failureClass: "TLS", retryable: false });
    expect(String(failure)).not.toContain("certificate detail");
  });

  it("classifies a real rejected self-signed SMTP certificate as non-retryable TLS", async () => {
    const directory = await mkdtemp(join(tmpdir(), "class-dent-smtp-cert-"));
    const keyPath = join(directory, "key.pem");
    const certificatePath = join(directory, "certificate.pem");
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyPath,
      "-out", certificatePath,
      "-subj", "/CN=localhost",
      "-days", "1",
    ], { stdio: "ignore" });
    const server = tls.createServer({
      key: await readFile(keyPath),
      cert: await readFile(certificatePath),
    });
    server.on("tlsClientError", () => undefined);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("TLS test server address is unavailable");
      const sender = new SmtpEmailSender({
        ...productionEnvironment(),
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: String(address.port),
        SMTP_SECURE: "true",
      });
      const failure = await sender.sendInvitation({
        email: "synthetic-recipient@example.invalid",
        name: "Synthetic Employee",
        token: "synthetic-token",
      }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(EmailDeliveryError);
      expect(failure).toMatchObject({ failureClass: "TLS", retryable: false });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps an ordinary ESOCKET transport interruption retryable", async () => {
    const sender = new SmtpEmailSender(productionEnvironment(), () => ({
      sendMail: async () => { throw Object.assign(new Error("socket closed"), { code: "ESOCKET" }); },
    }));

    const failure = await sender.sendInvitation({
      email: "synthetic-recipient@example.invalid",
      name: "Synthetic Employee",
      token: "synthetic-token",
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ failureClass: "CONNECTION", retryable: true });
  });
});
