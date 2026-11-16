const { mkdir, writeFile } = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");

const DATA_TERMINATOR = Buffer.from("\r\n.\r\n", "ascii");

function decodeSmtpData(data) {
  return data.toString("utf8").replace(/(^|\r\n)\.\./g, "$1.");
}

function createSmtpCaptureServer({ messageDirectory }) {
  if (!messageDirectory) throw new Error("messageDirectory is required");
  const messages = [];
  const sockets = new Set();
  let sequence = 0;

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.setEncoding(null);
    socket.write("220 class-dent-synthetic-smtp ESMTP\r\n");
    let buffer = Buffer.alloc(0);
    let dataMode = false;
    let processing = Promise.resolve();

    const processBufferedInput = async () => {
      while (buffer.length > 0) {
        if (dataMode) {
          const terminatorIndex = buffer.indexOf(DATA_TERMINATOR);
          if (terminatorIndex < 0) return;
          const framedMessage = buffer.subarray(0, terminatorIndex + 2);
          buffer = buffer.subarray(terminatorIndex + DATA_TERMINATOR.length);
          const content = decodeSmtpData(framedMessage);
          sequence += 1;
          const messagePath = path.join(messageDirectory, `message-${String(sequence).padStart(4, "0")}.eml`);
          await writeFile(messagePath, content, { encoding: "utf8", flag: "wx" });
          messages.push({ path: messagePath, content });
          dataMode = false;
          socket.write("250 2.0.0 synthetic message captured\r\n");
          continue;
        }

        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd < 0) return;
        const line = buffer.subarray(0, lineEnd).toString("ascii");
        buffer = buffer.subarray(lineEnd + 2);
        const command = line.split(" ", 1)[0].toUpperCase();
        if (command === "EHLO" || command === "HELO") {
          socket.write("250-class-dent-synthetic-smtp\r\n250 SIZE 10485760\r\n");
        } else if (command === "MAIL" || command === "RCPT" || command === "RSET" || command === "NOOP") {
          socket.write("250 2.0.0 OK\r\n");
        } else if (command === "DATA") {
          dataMode = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (command === "QUIT") {
          socket.end("221 2.0.0 Bye\r\n");
          return;
        } else if (command === "STARTTLS") {
          socket.write("454 4.7.0 TLS is unavailable in this isolated capture server\r\n");
        } else {
          socket.write("502 5.5.2 Command not implemented\r\n");
        }
      }
    };

    socket.on("data", (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      processing = processing.then(async () => {
        buffer = Buffer.concat([buffer, bytes]);
        await processBufferedInput();
      }).catch(() => socket.destroy());
    });
  });

  return {
    messages,
    async listen(port = 0, host = "127.0.0.1") {
      await mkdir(messageDirectory, { recursive: true });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("SMTP capture server address is unavailable");
      return { port: address.port };
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      if (!server.listening) return;
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

module.exports = { createSmtpCaptureServer, decodeSmtpData };

if (require.main === module) {
  const messageDirectory = process.env.SMTP_CAPTURE_DIRECTORY;
  const port = Number(process.env.SMTP_CAPTURE_PORT || 1025);
  const host = process.env.SMTP_CAPTURE_HOST || "127.0.0.1";
  const capture = createSmtpCaptureServer({ messageDirectory });
  capture.listen(port, host).catch(() => {
    process.exitCode = 1;
  });
}
