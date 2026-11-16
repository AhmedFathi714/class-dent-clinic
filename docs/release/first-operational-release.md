# Class Dent — first operational release runbook

This runbook prepares a release candidate. It does not authorize Staging or Production and does not prove that hosting, durable document storage, malware scanning, monitoring or backup infrastructure exists.

## Release contents

The operational path is registration/booking → arrival → waiting → assigned Doctor digital Visit → canonical Charge/collection → Reception handoff and checkout. Patient Accounts, Daily Cash, Refunds and Supplier Finance use their existing authorized workflows.

Reception transcription of Doctor-written treatment services or prices is excluded from Core V1. Its previous WIP is preserved outside active runtime and migration discovery and must not be enabled without a new product and financial safety review.

The V1 navigation intentionally omits Inventory, daily supplies, HR and Payroll. Their code, permissions, migrations and historical entries remain intact. Supplier Finance remains available to authorized Owners and its movements continue to participate in the canonical cashbox and reports.

### Browser-test scope

The active V1 browser gate uses `frontend/playwright.v1-release.config.ts`. It runs the active mocked-browser regression without silently counting deferred, persistent-UAT, or guarded full-stack tests as skips. Active V1 keeps standalone Leads retired: the Backend containment test requires `410 CRM_LEADS_RETIRED`, while `v1-containment.spec.ts` verifies that the Leads navigation and route are absent without calling the historical CRM API. The historical CRM browser suite and deferred Payroll suite remain discoverable through their dedicated configurations, but are not active-V1 acceptance tests.

The seven persistent Manual UAT specifications remain isolated behind `frontend/playwright.uat.config.ts`; never run that configuration without separate authorization for the intended UAT environment. Guarded lifecycle, documents, Finance/Reports, Finance Viewer, Supplier and Orthodontic specifications run through their existing disposable PostgreSQL runners and dedicated Playwright configurations. They are required release evidence, not ignored functionality.

The three preserved Payroll tests are listed, but not executed or counted as passing, with:

```bash
cd frontend
npx playwright test --config=playwright.deferred-payroll.config.ts --list
```

Re-enable that suite in the release gate only after Payroll/advanced HR has an approved V1 scope, `/compensation` is deliberately restored with Backend authorization, and its financial policies receive the required independent safety review. Until then, the V1 gate proves Payroll navigation is absent, direct navigation fails safely without calling Payroll APIs, Employee management remains operational, and authorized Doctor schedule management remains available.

Run the active browser gate with:

```bash
cd frontend
npx playwright test --config=playwright.v1-release.config.ts
```

The historical CRM browser suite is retained as evidence of the deferred module, not as an active-V1 acceptance suite. Do not supply credentials or reactivate Leads merely to make that historical workflow pass.

## Environment isolation

Create separate PostgreSQL databases, users and credentials for Development, Staging and Production. Create separate access-token and refresh-token signing secrets for every environment. Never copy a `.env` file between environments. Start from [root environment template](../../.env.example) and [Backend template](../../backend/.env.example), store real values outside Git, and restrict access to the deployment operator.

Never set test-only flags in Staging or Production: `ALLOW_TEST_DB_RESET`, `RUN_DB_INTEGRATION` and `ALLOW_DISPOSABLE_DB_VERIFICATION` must be absent. Production must use `NODE_ENV=production` and `CLASS_DENT_ENVIRONMENT=production`.

## Build and start

```bash
cd backend
npm ci
npm run typecheck
npm run build

cd ../frontend
npm ci
npm run lint
npm run build
```

Serve `frontend/dist` through the HTTPS reverse proxy and proxy same-origin `/api` to the Backend. Start the Backend with the reviewed environment and a process supervisor:

```bash
cd backend
NODE_ENV=production CLASS_DENT_ENVIRONMENT=production npm start
```

Verify `GET /api/health` for liveness and `GET /api/health/ready` for PostgreSQL readiness. Do not expose the Backend directly to the public internet.

## Migration gate

Startup never migrates automatically. Before applying a migration:

1. identify the exact database name and environment;
2. confirm the database is not Development, Human UAT or Production unless that specific target has separate written authorization;
3. take a fresh PostgreSQL backup and, when enabled, a matching private-document storage snapshot;
4. restore the backup into a new isolated database whose name ends in `_test`;
5. apply the tracked migrations there and run read-only reconciliation;
6. review `knex_migrations` against the tracked migration filenames;
7. apply `npm run db:migrate` to the authorized target during the approved maintenance window;
8. verify readiness and the final migration ledger before enabling traffic.

This candidate contains 75 tracked migrations. Core V1 ends at `202611040001_finance_viewer_role.js`; no paper-transcription migration is part of the release ledger.

## Backup and restore rehearsal

Backups must be encrypted, access-controlled and stored outside the application host. A rehearsal uses synthetic data only:

1. generate a unique database name ending in `_test`;
2. restore the selected encrypted backup into that empty database;
3. point an isolated Backend process at the restored `_test` database;
4. verify migration ledger, table counts, canonical financial balances and health/readiness;
5. if document storage is enabled, restore the matching object snapshot and verify attachment checksums;
6. record the backup identifier, restore duration and verification result without patient data;
7. drop only the exact validated `_test` database.

PostgreSQL backup alone does not restore attachment bytes. Production document upload stays disabled until matched database/object backup and restore, durable private storage, malware quarantine, encryption/key management, retention and monitoring have passed a separate security gate.

## Real account onboarding

Do not seed or hard-code real credentials. An existing Owner provisions each employee through User Management, assigns the approved role and branch access, and sends an invitation. Each person accepts the invitation and chooses their own password. Create the two Owner accounts independently and verify the last-active-Owner safeguard before clinic activation. Archive departed staff; never reuse their accounts or audit identities.

Before go-live, test login, `/auth/me`, logout, role landing page and branch scope for every real account. Remove any synthetic UAT accounts from the clean Production database through the approved account lifecycle, not by deleting audit history.

## Application rollback

Keep the previous application artifact and configuration available. If failure happens before any write using the new schema, stop traffic and restore the complete pre-release database plus its matching private-file snapshot. After new-schema writes, do not run destructive down migrations. Stop affected writes, keep read access where safe, and deploy a reviewed forward fix. A full restore after clinic activity requires a reconciliation plan for all post-backup appointments, clinical records and financial entries.

## Excel import review

No workbook or real clinic data is included in this release. When the clinic supplies Excel files:

1. copy them to an access-controlled, non-Git staging location;
2. inventory sheets, headers, row counts, date formats and duplicate candidates without assuming a schema;
3. agree a column mapping with the Owner for patient identity, phone display value, normalized phone and any historical balances;
4. validate required fields and produce a dry-run report with rejected rows and duplicate candidates;
5. import only synthetic samples into an isolated `_test` database and reconcile counts;
6. obtain separate authorization before importing real data;
7. preserve source-row references and an import audit identifier.

Historical debts, advances and opening balances must be migrated as explicitly dated opening records under a reviewed finance policy. They must never be posted as new receipts, Charges or today's cash movements merely because they appear in Excel.

## Release blockers outside the application candidate

- hosting, domain, TLS, reverse proxy and process supervision;
- managed/durable PostgreSQL, encrypted automated backup and a successful restore drill;
- Production secrets storage and rotation;
- sanitized log collection, alerts and incident response;
- durable private document storage, malware scanning/quarantine and matched recovery;
- real account onboarding and opening-balance/import reconciliation.

Until these are configured and verified, the candidate can be reviewed and tested locally but is not a Production deployment approval.
