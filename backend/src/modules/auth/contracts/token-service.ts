export interface AccessTokenPayload {
  userId: string;
  sessionId: string;
}

export interface RefreshTokenPayload extends AccessTokenPayload {
  sessionId: string;
}

export interface CreatedRefreshToken {
  token: string;
  sessionId: string;
  expiresAt: Date;
}

export interface TokenService {
  createAccessToken(userId: string, sessionId: string): string;
  createRefreshToken(userId: string): CreatedRefreshToken;
  verifyAccessToken(token: string): AccessTokenPayload;
  verifyRefreshToken(token: string): RefreshTokenPayload;
}
