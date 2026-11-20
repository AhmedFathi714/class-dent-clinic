# Production Launch Blocker Closure — Design

## Scope

This change closes only the launch blockers identified after infrastructure QA:

1. Explicit manual internal staff onboarding without SMTP.
2. Guarded local-only initialization and first-Owner bootstrap for a new production database.
3. Loopback-only application binding, trusted-proxy validation, and deployment templates that keep frontend serving separate from backend secrets.
4. Reproducible production packaging and Node.js 22.22.1 verification.

It does not create real staff accounts, migrate a production database, change business policy, deploy, or modify Staff/Manual UAT.

## Internal employee identity and email delivery

Production must select exactly one explicit delivery mode through `AUTH_EMAIL_DELIVERY_MODE`:

- `SMTP`: existing invitation, recovery, and notification email behavior remains mandatory and startup fails when the secure SMTP configuration is incomplete.
- `MANUAL_ONLY`: SMTP configuration is rejected instead of being ignored. Invitation/resend-by-email operations fail before token or audit mutation. Authorized Owners may create an internal login identity without an email inbox and issue/reissue a one-time temporary password through the existing audited manual handoff flow.

Manual onboarding preserves the existing protections: unique login identity, server-side password policy, mandatory first-login password change, encrypted password storage, session revocation on reissue/disable, authorized Owner-only execution, reason and handoff confirmation, and auditable account state changes. If an employee later forgets the final password, manual mode permits the same Owner-only identity-verified handoff to replace it with a new expiring temporary credential; SMTP mode continues to require its email reset path. It never fabricates an email address or silently falls back from SMTP.

The frontend reads the server delivery mode. In manual mode it exposes only manual credential handoff and does not render a misleading invitation action. Email is required only for invitation mode.

## New-production database operator boundary

Existing test initialization commands and their `_test` guard remain unchanged. Production uses separate local operator entrypoints with a stricter production guard. Before any mutation the guard requires:

- `NODE_ENV=production` and `CLASS_DENT_ENVIRONMENT=production`.
- an explicit `CLASS_DENT_PRODUCTION_DATABASE` equal to the configured database name.
- an explicit one-shot operator action matching the invoked command.
- a loopback or Unix-socket PostgreSQL host.
- live verification of connected database, database user, and server address.
- rejection of known UAT/development names and test/bypass flags.

Initialization acquires the existing application lock, requires an exact migration ledger, and rejects any existing business data or prior initialization. It inserts approved reference configuration only. First-Owner bootstrap requires an empty owner set, a unique internal login identity, authenticated local operator intent, and encrypted credential output to an operator-supplied public key. It never creates a real clinic account during verification.

The password hasher used by local operator tooling is production-runtime JavaScript and is compatibility-tested against the application hasher, avoiding a production dependency on `tsx` or TypeScript source files.

## Deployment security

Production startup fails closed unless:

- the backend binds to a loopback address;
- `TRUST_PROXY=true` is set to the expected single reverse proxy;
- the public authentication URL is HTTPS;
- clinic source-IP allowlisting is configured and valid;
- secure cookies and the existing production storage checks remain enabled;
- email delivery mode is explicit.

The Nginx template serves compiled frontend assets from a dedicated public directory. It proxies `/api` only to the loopback backend and replaces, rather than appends, `X-Forwarded-For` with the direct client address. `www-data` receives no read access to the backend release, environment file, private documents, or operator keys. The backend runs under a separate service account. PostgreSQL and Node are not opened publicly.

## Disaster review

- **Wrong database selected:** pre-mutation environment, name, connection, and live-identity checks reject the operation.
- **Existing production data:** initialization and first-owner bootstrap fail before writes; no reset/truncate path is provided.
- **Interrupted initialization:** existing transaction and advisory lock semantics roll back partial work and prevent concurrent initialization.
- **Duplicate bootstrap/retry:** owner existence and idempotency guards reject repeated execution.
- **Lost or forgotten employee credential:** in manual mode, Owner-authorized reissue revokes existing sessions and produces a new one-time temporary secret; final employee passwords remain unknowable to Owners. SMTP mode keeps its tokenized email reset.
- **Manual mode accidentally configured with SMTP:** startup rejects the ambiguous configuration.
- **Spoofed client IP:** loopback backend plus Nginx header replacement and one trusted proxy prevent direct/header-spoofed access.
- **Frontend web user reads secrets:** public assets and backend/runtime secrets use separate roots and Unix identities.
- **Node runtime drift:** build and smoke tests run under Node 22.22.1 before QA handoff.

## Verification boundary

All database and browser tests use disposable synthetic `_test` databases and synthetic identities. No persistent UAT database, real employee identity, VPS, DNS, production database, commit, or push is in scope.
