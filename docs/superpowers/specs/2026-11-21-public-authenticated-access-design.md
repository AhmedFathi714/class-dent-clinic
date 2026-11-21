# Secure Public Authenticated Access — Design

## Intent

Allow the isolated Class Dent demo portal to be reached from changing public networks without weakening authentication, Backend authorization, branch isolation, patient privacy, rate limiting, or audit attribution. Clinical production activation remains a separate operational decision.

## Scope

- Add an explicit `CLINIC_NETWORK_ACCESS_MODE` with exactly `RESTRICTED` and `PUBLIC_AUTHENTICATED`.
- Missing mode remains `RESTRICTED`, so existing deployments do not silently become public. Invalid values fail startup/configuration.
- `RESTRICTED` keeps the current exact-IP allowlist. `PUBLIC_AUTHENTICATED` bypasses only the network allowlist; every API keeps its existing auth and permission middleware.
- Network mode is selected explicitly and is not inferred from `NODE_ENV`. Production enforcement is selected by `CLASS_DENT_ENVIRONMENT=production`; non-production can opt into the gate with `CLINIC_ACCESS_ENFORCEMENT=true`.
- Keep Node and PostgreSQL loopback-only, keep HTTPS and secure cookies, and keep internal metrics token-protected and unavailable through the public Nginx route.
- Preserve the configured allowlist in public mode so rollback to `RESTRICTED` is one environment change.

## Trusted client identity

Nginx remains the only public HTTP peer. It replaces, never appends, `X-Forwarded-For` with `$remote_addr`. Express trusts only hop zero when that socket peer is loopback; any additional forwarded addresses are untrusted. Auth rate limits and session audit attribution continue to use `req.ip`. IPv4-mapped IPv6 and equivalent IPv6 spellings are normalized for restricted allowlist matching.

## Deployment preparation

The checked-in environment template stays safely restricted by default. The runbook documents a QA-gated demo-only switch to `PUBLIC_AUTHENTICATED`, external-IP verification, authenticated Owner smoke checks, and an immediate rollback to `RESTRICTED`. No server, DNS, database, Owner account, or firewall is changed during implementation.

## Non-goals

No authentication redesign, RBAC change, finance change, migration, VPN/CDN/external identity service, anonymous business API, public Backend/PostgreSQL port, or clinical-production approval.

## Disaster review

- **Mode typo or omission:** invalid values reject startup; omission remains restricted and still requires a valid allowlist in production.
- **Header spoofing:** Nginx overwrites caller XFF and Express trusts only one loopback proxy hop; spoofed earlier addresses never become `req.ip`.
- **Rate-limit collapse or bypass:** distinct sanitized client IPs produce distinct rate keys; repeated requests from one client cannot rotate a forged XFF to evade the limiter.
- **Anonymous data exposure:** only the network gate changes; protected routers retain `requireAuth` and permission checks, and targeted unauthorized/cross-scope regressions are rerun.
- **Internal endpoint exposure:** Nginx blocks `/api/internal/`; the Backend metrics token remains required as defense in depth.
- **Rollback failure:** the old allowlist remains configured and validated so switching one mode value restores restricted behavior.
- **Environment confusion:** the mode is independent per environment and does not declare clinical production readiness.

## Verification boundary

Use synthetic requests and disposable `_test` databases only. Run focused config/middleware/auth tests, proxy/IP behavior, affected authorization/privacy regressions, browser auth/session tests, build/typecheck/artifact checks, and static deployment-template validation. If an Nginx binary is unavailable, record runtime `nginx -t` as a deployment prerequisite rather than claiming it ran.
