import { AccountAdminService } from "./application/account-admin.service";
import { AuthService } from "./application/auth.service";
import { BcryptPasswordHasher } from "./infrastructure/bcrypt-password-hasher";
import { CryptoOneTimeTokenService } from "./infrastructure/crypto-one-time-token.service";
import { JwtTokenService } from "./infrastructure/jwt-token.service";
import { KnexAuthRepository } from "./infrastructure/knex-auth.repository";
import { PostgresRateLimiter } from "./infrastructure/postgres-rate-limiter";
import { PostgresSecurityAuditWriter } from "./infrastructure/postgres-security-audit-writer";
import { SmtpEmailSender } from "./infrastructure/smtp-email-sender";

export function createAuthModule() {
  const repository = new KnexAuthRepository();
  const oneTimeTokens = new CryptoOneTimeTokenService();
  const emailSender = new SmtpEmailSender();
  const audit = new PostgresSecurityAuditWriter();

  return {
    authService: new AuthService(
      repository,
      new BcryptPasswordHasher(),
      new JwtTokenService(),
      oneTimeTokens,
      emailSender,
      audit,
    ),
    accountAdminService: new AccountAdminService(repository, oneTimeTokens, emailSender, audit),
    rateLimiter: new PostgresRateLimiter(),
  };
}
