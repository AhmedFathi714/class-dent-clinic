import bcrypt from "bcrypt";
import type { PasswordHasher } from "../contracts/password-hasher";

export class BcryptPasswordHasher implements PasswordHasher {
  constructor(private readonly saltRounds = Number(process.env.BCRYPT_SALT_ROUNDS ?? 12)) {}

  hash(password: string): Promise<string> {
    return bcrypt.hash(password, this.saltRounds);
  }

  compare(password: string, passwordHash: string): Promise<boolean> {
    return bcrypt.compare(password, passwordHash);
  }
}
