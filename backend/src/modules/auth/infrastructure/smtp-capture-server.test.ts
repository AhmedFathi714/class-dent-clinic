import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { afterEach, describe, expect, it } from "vitest";

const { createSmtpCaptureServer, decodeSmtpData } = require("../../../../scripts/smtp-capture-server") as {
  createSmtpCaptureServer: (options: { messageDirectory: string }) => {
    listen: (port?: number, host?: string) => Promise<{ port: number }>;
    close: () => Promise<void>;
    messages: Array<{ path: string; content: string }>;
  };
  decodeSmtpData: (data: Buffer) => string;
};

describe("isolated SMTP capture server", () => {
  const directories: string[] = [];
  const servers: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    await Promise.allSettled(servers.splice(0).map((server) => server.close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  });

  it("removes exactly one SMTP transparency dot and preserves ordinary invitation content", () => {
    const invitationLink = "http://127.0.0.1:5198/activate?token=synthetic-token";
    const decoded = decodeSmtpData(Buffer.from([
      "Subject: Synthetic invitation",
      "",
      "..dot-prefixed clinical-safe text",
      invitationLink,
      "...two-leading-dots",
      "ordinary text",
      "",
    ].join("\r\n"), "utf8"));

    expect(decoded).toContain("\r\n.dot-prefixed clinical-safe text\r\n");
    expect(decoded).toContain("\r\n..two-leading-dots\r\n");
    expect(decoded).toContain(invitationLink);
  });

  it("captures a real Nodemailer DATA exchange without retaining the SMTP terminator", async () => {
    const directory = await mkdtemp(join(tmpdir(), "class-dent-smtp-capture-"));
    directories.push(directory);
    const capture = createSmtpCaptureServer({ messageDirectory: directory });
    servers.push(capture);
    const address = await capture.listen();
    const transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port: address.port,
      secure: false,
      ignoreTLS: true,
    });

    await transport.sendMail({
      from: "synthetic-sender@example.invalid",
      to: "synthetic-recipient@example.invalid",
      subject: "Synthetic invitation",
      text: ".dot-prefixed line\nhttp://127.0.0.1:5198/activate?token=synthetic-token",
    });

    expect(capture.messages).toHaveLength(1);
    const stored = await readFile(capture.messages[0].path, "utf8");
    expect(stored).toContain("\r\n.dot-prefixed line\r\n");
    expect(stored).toContain("/activate?token=synthetic-token");
    expect(stored).not.toContain("\r\n..dot-prefixed line\r\n");
    expect(stored.endsWith("\r\n.\r\n")).toBe(false);
  });
});
