export interface OneTimeToken {
  value: string;
  hash: string;
}

export interface OneTimeTokenService {
  create(): OneTimeToken;
  hash(value: string): string;
}
