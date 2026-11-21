# Class Dent — controlled Hostinger deployment

This directory is a reviewed template, not an executable deployment. Replace placeholders offline and validate the resulting files before the first production change.

## Runtime and identities

- Use Node.js **22.22.1** and the lockfiles from the reviewed release. Reject a different major/minor runtime during release verification.
- Create a locked, non-login `classdent` Unix service user. Nginx runs as `www-data`; PostgreSQL runs as its own user.
- `www-data` **must not** read the backend release, environment file, operator keys, private documents, backups, or database files.
- Keep Node on `127.0.0.1:3003` and PostgreSQL on loopback/Unix socket. Only SSH (restricted), HTTP redirect, and HTTPS are exposed by the firewall.
- The Nginx template assumes a direct VPS connection. If a CDN or another proxy is later added, stop and define an explicit trusted-real-IP policy before enabling it.
- `CLINIC_NETWORK_ACCESS_MODE` defaults to `RESTRICTED`. Public authenticated access is a separate reviewed change; follow `docs/runbooks/public-authenticated-access.md` and retain a valid allowlist for immediate rollback.

## Filesystem boundary

Apply and verify these ownership/mode outcomes without recursively changing unrelated server paths:

| Path | Owner/mode | Purpose |
| --- | --- | --- |
| `/opt/class-dent` | `root:classdent 0750` | Backend release roots; not readable by `www-data` |
| `/opt/class-dent/releases/<sha>/backend` | `root:classdent`, directories `0750`, files `0640` | Immutable compiled backend and production dependencies |
| `/etc/class-dent` | `root:classdent 0750` | Protected configuration directory |
| `/etc/class-dent/backend.env` | `root:classdent 0640` | Runtime secrets; never copied under a web root |
| `/var/lib/class-dent/private` | `classdent:classdent 0700` | Private durable documents only |
| `/var/www/class-dent/releases/<sha>` | `root:www-data 0750` | Compiled frontend public assets only |

Point `/opt/class-dent/releases/current` and `/var/www/class-dent/current` to the separately verified release directories. Before reload, verify `sudo -u www-data test ! -r /etc/class-dent/backend.env` and `sudo -u www-data test ! -r /opt/class-dent/releases/current/backend/dist/src/server.js`.

## New database sequence

Use a local operator shell as the `classdent` service identity. Load database credentials from a protected operator environment, not command-line arguments. Every mutation uses a one-shot `CLASS_DENT_OPERATOR_ACTION` and requires `CLASS_DENT_PRODUCTION_DATABASE` plus `CLASS_DENT_PRODUCTION_DATABASE_USER` to match the live connection.

1. Create an empty database and least-privilege application role through the PostgreSQL administrator. Do not reuse staging/UAT roles or names.
2. Back up the empty database and record its checksum.
3. Run `npm run operator:production -- migrate` with action `MIGRATE`. It refuses any pre-existing public table.
4. Run `npm run operator:production -- initialize /absolute/verified-clinic-config.json` with action `INITIALIZE`. It inserts approved clinic/branch/RBAC reference configuration only and rejects business data or reruns.
5. Run `npm run operator:production -- verify` with action `VERIFY`.
6. Generate an owner-controlled RSA 3072+ public/private key pair offline. Keep the private key outside the server.
7. Run `npm run operator:production -- bootstrap-owner /absolute/owner-manifest.json /absolute/owner-public.pem /absolute/protected-output/handoff.json` with action `BOOTSTRAP_OWNER`. Use a synthetic rehearsal first; do not enter Mahmoud's real identity until the production change is separately approved.
8. Transfer the encrypted handoff through the approved private channel. Decrypt offline, hand the temporary password to the Owner, require immediate first-login change, then destroy the plaintext copy.

Recovery uses `recovery-challenge` followed by an offline recipient signature and `recover-owner`; it cannot recover a completed Owner or bypass recipient-key proof.

## Release and rollback gate

1. Verify archive/manifest, Node 22.22.1, backend/frontend builds, migration count, and secret scan before copying files.
2. Install backend production dependencies from the lockfile with scripts disabled except explicitly reviewed native dependency requirements. Build outside the live path.
3. Validate Nginx (`nginx -t`) and systemd (`systemd-analyze verify`) before switching `current` links.
4. Take an encrypted off-site PostgreSQL backup immediately before schema/application change and restore it into an isolated verification database.
5. Switch immutable release links, restart the backend, then run HTTPS health, login, forced-password-change, role/branch isolation, and audit smoke checks.
6. Roll back application links only when the schema remains compatible. Otherwise stop writes and follow the reviewed database restore/roll-forward runbook; never rewrite financial or clinical history manually.

SMTP variables are deliberately absent from the manual-only environment template. Enabling email later requires setting `AUTH_EMAIL_DELIVERY_MODE=SMTP` and the complete TLS-verified SMTP configuration in one reviewed change; there is no automatic fallback.
