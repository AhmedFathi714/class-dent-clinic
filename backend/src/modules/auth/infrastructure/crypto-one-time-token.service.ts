import { createHash, randomBytes } from "node:crypto";
import type { OneTimeToken, OneTimeTokenService } from "../contracts/one-time-token-service";

export class CryptoOneTimeTokenService implements OneTimeTokenService {
  create(): OneTimeToken {
    const value = randomBytes(32).toString("base64url");
    return { value, hash: this.hash(value) };
  }

  hash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }
}
