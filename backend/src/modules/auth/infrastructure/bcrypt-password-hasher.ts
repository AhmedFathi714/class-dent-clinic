import bcrypt from "bcrypt";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { PasswordHasher } from "../contracts/password-hasher";

// OWASP Password Storage Cheat Sheet: scrypt N=2^17, r=8, p=1 (128 MiB).
// Parameters are fixed and versioned: stored input cannot choose arbitrary costs.
const HASH_PREFIX = "$scrypt$v=1$N=131072,r=8,p=1$";
const SCRYPT_OPTIONS = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const SALT_BYTES = 16;
const KEY_BYTES = 64;

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFC"), salt, KEY_BYTES, SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

// Keep the existing adapter name and constructor for callers. The legacy cost
// argument cannot lower the work factor used for newly written credentials.
export class BcryptPasswordHasher implements PasswordHasher {
  constructor(_legacySaltRounds?: number) {}

  async hash(password: string): Promise<string> {
    if (/[\uD800-\uDFFF]/u.test(password)) throw new Error("Password must contain valid Unicode characters.");
    const salt = randomBytes(SALT_BYTES);
    const key = await deriveKey(password, salt);
    return `${HASH_PREFIX}${salt.toString("hex")}$${key.toString("hex")}`;
  }

  async compare(password: string, passwordHash: string): Promise<boolean> {
    if (/^\$2[ab]\$(0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/.test(passwordHash)) {
      // Never normalize existing bcrypt input: doing so would lock out passwords
      // stored before NFC support. Upgrade naturally on the next password change.
      return bcrypt.compare(password, passwordHash);
    }
    if (!passwordHash.startsWith(HASH_PREFIX)) return false;
    if (/[\uD800-\uDFFF]/u.test(password)) return false;
    const payload = passwordHash.slice(HASH_PREFIX.length);
    const match = /^([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(payload);
    if (!match) return false;
    const salt = Buffer.from(match[1]!, "hex");
    const expected = Buffer.from(match[2]!, "hex");
    const actual = await deriveKey(password, salt);
    return timingSafeEqual(actual, expected);
  }
}
