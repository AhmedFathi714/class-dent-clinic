export class AuthIdentityConflictError extends Error {
  constructor() {
    super("User identity already exists");
    this.name = "AuthIdentityConflictError";
  }
}
