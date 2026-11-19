import { Router, type Request } from "express";
import { requireAuth, requirePermission } from "../../shared/middleware/auth.middleware";
import { AccountAdminController } from "./account-admin.controller";
import type { AccountAdminService } from "./application/account-admin.service";
import type { AuthService } from "./application/auth.service";
import { AuthController } from "./auth.controller";
import { createAuthModule } from "./auth.factory";
import type { RateLimiter } from "./contracts/rate-limiter";
import { authRateLimit } from "./middleware/auth-rate-limit.middleware";

export interface AuthRouterDependencies {
  authService: AuthService;
  accountAdminService: AccountAdminService;
  rateLimiter: RateLimiter;
}

const minutes = (value: number) => value * 60_000;
const requestIp = (request: Request) => request.ip ?? "unknown";

export function createAuthRouter(dependencies: AuthRouterDependencies): Router {
  const { authService, accountAdminService, rateLimiter } = dependencies;
  const auth = new AuthController(authService);
  const accounts = new AccountAdminController(accountAdminService);
  const router = Router();
  const authenticated = requireAuth(authService);
  const restrictedAuth = requireAuth(authService, { allowPasswordChangeRequired: true });
  const manageUsers = requirePermission("users.manage");

  router.post("/login", authRateLimit(rateLimiter, {
    action: "LOGIN",
    limit: 10,
    windowMs: minutes(15),
    key: (request) => `${requestIp(request)}:${String(request.body?.identifier ?? "").trim().toLowerCase()}`,
  }), auth.login);
  router.post("/refresh", authRateLimit(rateLimiter, { action: "REFRESH", limit: 60, windowMs: minutes(15) }), auth.refresh);
  router.post("/logout", restrictedAuth, auth.logout);
  router.get("/me", restrictedAuth, auth.me);
  router.get("/status", auth.status);

  router.post("/invitations/accept", authRateLimit(rateLimiter, { action: "ACCEPT_INVITATION", limit: 5, windowMs: minutes(15) }), auth.acceptInvitation);
  router.post("/forgot-password", authRateLimit(rateLimiter, { action: "FORGOT_PASSWORD", limit: 5, windowMs: minutes(60) }), auth.requestForgotPassword);
  router.post("/reset-password", authRateLimit(rateLimiter, { action: "RESET_PASSWORD", limit: 5, windowMs: minutes(15) }), auth.completePasswordReset);
  router.post("/change-password", restrictedAuth, authRateLimit(rateLimiter, { action: "CHANGE_PASSWORD", limit: 5, windowMs: minutes(15) }), auth.changeOwnPassword);

  router.post("/users/:userId/temporary-credential", authenticated, manageUsers, authRateLimit(rateLimiter, { action: "ISSUE_TEMPORARY_CREDENTIAL", limit: 10, windowMs: minutes(15) }), auth.issueTemporaryCredential);

  router.get("/users", authenticated, manageUsers, accounts.listUsers);
  router.get("/users/:userId/sessions", authenticated, manageUsers, accounts.listActiveSessions);
  router.delete("/users/:userId/sessions/:sessionId", authenticated, manageUsers, accounts.terminateSession);
  router.get("/account-reference-data", authenticated, manageUsers, accounts.referenceData);
  router.post("/users/:userId/invitation", authenticated, manageUsers, accounts.resendInvitation);
  router.patch("/users/:userId/invited-identity", authenticated, manageUsers, accounts.correctInvitedIdentity);
  router.post("/users/:userId/password-reset", authenticated, manageUsers, accounts.adminRequestPasswordReset);
  router.patch("/users/:userId/status", authenticated, manageUsers, accounts.setAccountStatus);
  router.put("/users/:userId/roles", authenticated, manageUsers, accounts.setRoles);
  router.put("/users/:userId/branches", authenticated, manageUsers, accounts.setBranches);

  return router;
}

export const authModule = createAuthModule();
const authRouter = createAuthRouter(authModule);

export default authRouter;
