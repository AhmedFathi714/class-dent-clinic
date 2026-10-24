# Class Dent V1 — deployment decision sheet

## Local UAT

- Build: `cd backend && npm ci && npm run typecheck`; `cd frontend && npm ci && npm run build`.
- Database: PostgreSQL with the tracked Knex migrations. Run `npm run db:migrate` only after verifying the target and taking a fresh backup.
- Start: Backend `npm run dev` for local UAT; frontend `npm run dev`. Health: `/api/health`; readiness including PostgreSQL: `/api/health/ready`.
- Synthetic seed accounts require explicit `DEV_*_PASSWORD` values. Production startup does not run seeds.

## Controlled staging

- Serve the built frontend and proxy same-origin `/api` to the Backend over HTTPS. Set `TRUST_PROXY=true` only behind the controlled reverse proxy.
- Use a dedicated PostgreSQL database and credentials, persistent encrypted storage for `PRIVATE_STORAGE_ROOT`, and a tested backup/restore destination.
- Before migration: identify the target, list pending migrations, back up PostgreSQL and private document storage, then apply `knex migrate:latest`. Verify readiness and the migration table after deployment.
- Keep `PAYMENT_GATEWAY_ENABLED=false`. No provider adapter or provider sandbox is approved/configured.
- Never set `ALLOW_TEST_DB_RESET`, `RUN_DB_INTEGRATION`, or `ALLOW_DISPOSABLE_DB_VERIFICATION` in staging/production.

## Production decision

Production is not authorized by this document. Required decisions/inputs:

- hosting, domain, TLS termination, proxy and restart supervision;
- durable PostgreSQL plus tested backup/restore and retention;
- durable private document storage outside public web roots, malware scanner, access monitoring and restore test;
- approved payment provider, sandbox credentials and finance reconciliation policy before any live activation;
- approved patient-signable agreement wording and signing policy;
- log collection/alerting with the existing sensitive-field redaction preserved.

On restore, restore PostgreSQL and the matching private-file snapshot together, verify attachment checksums, then run readiness and read-only smoke checks. Do not auto-seed, reset, or run destructive fixtures during startup.
