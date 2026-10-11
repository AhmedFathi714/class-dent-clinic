import { randomUUID } from "node:crypto";
import jwt, { type JwtPayload, type SignOptions } from "jsonwebtoken";
import { AppError } from "../../../shared/errors/appError";
import type {
  AccessTokenPayload,
  CreatedRefreshToken,
  RefreshTokenPayload,
  TokenService,
} from "../contracts/token-service";

interface JwtTokenPayload extends JwtPayload {
  sub: string;
  type: "access" | "refresh";
  jti?: string;
  sid?: string;
}

export class JwtTokenService implements TokenService {
  createAccessToken(userId: string, sessionId: string): string {
    return jwt.sign({ type: "access", sid: sessionId }, this.accessSecret(), {
      subject: userId,
      expiresIn: (process.env.JWT_ACCESS_TTL ?? "15m") as SignOptions["expiresIn"],
    });
  }

  createRefreshToken(userId: string): CreatedRefreshToken {
    const sessionId = randomUUID();
    const ttlDays = Number(process.env.JWT_REFRESH_TTL_DAYS ?? 7);
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
    const token = jwt.sign({ type: "refresh" }, this.refreshSecret(), {
      subject: userId,
      jwtid: sessionId,
      expiresIn: `${ttlDays}d` as SignOptions["expiresIn"],
    });
    return { token, sessionId, expiresAt };
  }

  verifyAccessToken(token: string): AccessTokenPayload {
    const payload = this.verify(token, this.accessSecret(), "access");
    if (!payload.sid) throw this.unauthenticated();
    return { userId: payload.sub, sessionId: payload.sid };
  }

  verifyRefreshToken(token: string): RefreshTokenPayload {
    const payload = this.verify(token, this.refreshSecret(), "refresh");
    if (!payload.jti) throw this.unauthenticated();
    return { userId: payload.sub, sessionId: payload.jti };
  }

  private verify(token: string, secret: string, expectedType: JwtTokenPayload["type"]): JwtTokenPayload {
    try {
      const payload = jwt.verify(token, secret) as JwtTokenPayload;
      if (!payload.sub || payload.type !== expectedType) throw new Error("Invalid token payload");
      return payload;
    } catch {
      throw this.unauthenticated();
    }
  }

  private accessSecret(): string {
    return this.requiredSecret("JWT_ACCESS_SECRET", "ACCESS_SECRET");
  }

  private refreshSecret(): string {
    return this.requiredSecret("JWT_REFRESH_SECRET", "REFRESH_SECRET");
  }

  private requiredSecret(
    name: "JWT_ACCESS_SECRET" | "JWT_REFRESH_SECRET",
    legacyName: "ACCESS_SECRET" | "REFRESH_SECRET",
  ): string {
    const secret = process.env[name] ?? process.env[legacyName];
    if (!secret || secret.length < 32) {
      throw new Error(`${name} must be configured with at least 32 characters`);
    }
    return secret;
  }

  private unauthenticated(): AppError {
    return new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
  }
}
