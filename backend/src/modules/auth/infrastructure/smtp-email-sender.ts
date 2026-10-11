import nodemailer, { type Transporter } from "nodemailer";
import type { EmailSender } from "../contracts/email-sender";

export class SmtpEmailSender implements EmailSender {
  private readonly transporter: Transporter;
  private readonly from: string;
  private readonly appUrl: string;

  constructor() {
    this.from = process.env.SMTP_FROM ?? "";
    this.appUrl = (process.env.AUTH_APP_URL ?? "http://127.0.0.1:5173").replace(/\/$/, "");
    this.transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === "true",
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
        : undefined,
    });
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
    if (!process.env.SMTP_HOST || !this.from) throw new Error("SMTP is not configured");
    await this.transporter.sendMail({ from: this.from, ...message });
  }
}
