# Clean release and verified staff provisioning

This procedure prepares an isolated candidate. It does not authorize deployment, a source commit, push, merge, a Staff UAT change, or restoring Staff UAT data into the launch database. The approved baseline is `c3371b83978c008a8836cd89b227b12eaa50dfa6` (tree `4ef93c67959d2c5e65f731b5c4095f13b9006243`), with 87 historical migrations. The candidate adds `202611180001_temporary_staff_credentials.js` as migration 88; compare the first 87 files byte-for-byte against the baseline.

## Plan and disaster review

1. Create an empty, separately named PostgreSQL database on an isolated cluster. Apply only the migration chain.
2. Verify every public base table; allow only explicitly listed reference, identity and security metadata tables. New business tables fail closed when nonempty.
3. Initialize a verified clinic/branch manifest and the canonical role/permission definitions in one transaction. Create no staff, prices, schedules, balances, services or transactions implicitly.
4. Bootstrap the first verified Owner through an encrypted operator handoff. Finish that Owner's mandatory password change, then use Owner-managed staff operations for the remaining verified roster.
5. Repeat zero-business-data verification; run role/privacy/onboarding QA in a separate synthetic database. Preserve the clean candidate independently.

A wrong database target, inherited `.env`, demo seed, accidental UAT restore, duplicate initialization, partial account creation, guessed branch assignment or leaked credential would invalidate the release. The scripts require explicit test environment guards, check the connected database name, do not load `.env`, never reset or delete existing records, reject nonempty initialization, lock tables during initialization/bootstrap and write audit records in the same transaction. Business table checks are not a replacement for confirming the cluster identity. Keep application/background workers stopped during preparation.

The first-Owner envelope and PostgreSQL cannot form a single cross-system transaction. The encrypted output is created exclusively and synced before database commit; caught commit failures remove it and roll back account rows. A process crash can leave an unusable encrypted envelope before commit. A lost commit acknowledgement is ambiguous: do not rerun blindly, delete the Owner, or alter password state by SQL. Inspect count/audit metadata without credentials and resolve through reviewed recovery. Reconcile the command result before handing an envelope to its recipient.

## Current roster and unresolved inputs

The user has confirmed **one branch**. Its approved identity is `MAIN` / `فيصل`: historical migration `202610130005_class_dent_faisal_branch.js` explicitly scopes that name to clinic code `CLASS_DENT`, and its bytes match the approved baseline. The clinic display name `Class Dent` comes from the user's product brief and the repository README; `Africa/Cairo` is the existing canonical schema timezone. The development seed agrees, but is not the authority for importing identities, schedules or transactions. New database UUIDs are generated, never copied from UAT.

The isolated clean candidate has now been initialized with exactly that clinic/branch and canonical roles/permissions, **zero accounts and zero business data**. No service/pricing configuration or doctor hours were inferred. All eight real identities remain pending verified emails; Employee A/B additionally need confirmed real names.

| Person | Approved role / responsibility | Still required before provisioning |
| --- | --- | --- |
| Mahmoud Moursy | OWNER, independent identity | Verified full email, verified account identifier, approved branch scope |
| Shorouk | OWNER, independent identity | Verified full email, verified account identifier, approved branch scope |
| Dr Karim Mostafa | DOCTOR; reported Thursday | Verified full email, account identifier, branch scope; actual hours/effective schedule date |
| Dr Salma Ali | DOCTOR; reported Saturday and Monday | Verified full email, account identifier, branch scope; actual hours/effective schedule date |
| Dr Bilal Sayed | DOCTOR; reported Sunday, Tuesday and Wednesday | Verified full email, account identifier, branch scope; actual hours/effective schedule date |
| Fatma | CALL_CENTER, orthodontics | Verified full email, account identifier, branch/specialization assignment |
| Employee A | Alternating RECEPTION and prosthodontics/crowns CALL_CENTER | Actual confirmed name, full email, account identifier, branch/specialization and approved role-change workflow |
| Employee B | Alternating RECEPTION and prosthodontics/crowns CALL_CENTER | Actual confirmed name, full email, account identifier, branch/specialization and approved role-change workflow |

Employee A/B are planning placeholders and must never become active account names. All eight email addresses remain unconfirmed. Do not infer an email domain, mailbox, exact working hours, opening balance or catalog price. The historic disabled `dr.belal` identity must not be copied or reactivated; Dr Bilal Sayed receives a fresh verified identity. Do not import former staff or create a FINANCE_VIEWER partner. A FINANCE_VIEWER **role definition** is reference data and does not create a partner account.

The existing policy permits combined roles except FINANCE_VIEWER, which is exclusive. No combined role is selected or provisioned by default in this release. For alternating duties, use one currently assigned RECEPTION or CALL_CENTER role and have an Owner change that assignment through the existing audited account controls. Live authorization changes take effect centrally; specialization is not a substitute for role authorization. This operational procedure does not introduce a new role or change the existing role-combination business policy. The days above are roster information only. No schedule version or weekly interval is created until hours and effective dates are confirmed.

## Empty database and initialization

Use explicit `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `TEST_DATABASE_NAME`, `NODE_ENV=test`, `RUN_DB_INTEGRATION=true`, `ALLOW_TEST_DB_RESET=true` supplied through the isolated harness or a secret manager. `DB_NAME` must equal `TEST_DATABASE_NAME`, end in `_test`, and not be production/development-like. The scripts' guards deliberately prevent production execution. A production adaptation requires its own reviewed target/approval gate; do not bypass these guards by renaming a live database.

From `backend`, with the isolated environment already installed:

```sh
npm ci
npm run db:migrate
node scripts/initialize-clean-release.js --verify
node scripts/initialize-clean-release.js --initialize /absolute/private/verified-clinic.json
node scripts/initialize-clean-release.js --verify
```

The migration command uses the repository Knex configuration, which can load `.env`; therefore install **every** database variable explicitly in the child process before invoking it. Never run `db:seed`, `knex seed:run`, UAT seed/repair/prepare scripts, or the existing `verify-fresh-database.js` against this candidate: those procedures intentionally create demonstration accounts/data. `initialize-clean-release.js` imports the canonical seed's reference-only export; it never calls its seed function.

The clinic manifest accepts exactly:

- `verified: true` and a non-personal opaque `approvalReference`.
- `clinic: { name, code, timezone }`, all independently confirmed.
- `branches: [{ name, code }]`, with at least one verified branch and unique codes.

It refuses unsupported fields (including staff, prices and balances), invalid timezone and duplicate normalized branch codes. Keep manifests containing identity or clinic information outside Git with owner-only permissions. The initializer imports no settings from UAT. Approved catalog/service/pricing configuration remains a separate reviewed prerequisite and must be entered through existing authorized application workflows after verification; it is not guessed by this script.

If verified branch configuration is missing, keep the candidate at **schema only**. A migrated database with zero users/clinics/roles is an honest preparation state, not a functioning clinic. Do not create a fictional branch or Owner merely to make dashboards work.

## First Owner bootstrap

The operator confirms the intended first Owner from the roster, mailbox ownership, branch access, and an Owner-controlled RSA public key of at least 3072 bits. Confirm its SHA-256 fingerprint over the SPKI DER bytes over a separate trusted channel. The private key stays with the recipient and is never supplied to the bootstrap command. Do not generate an identity key on behalf of an unverified recipient.

A verified manifest accepts exactly these fields:

- `verified`, `emailVerified`, `publicKeyOwnershipVerified`: all `true`.
- `approvalReference`: opaque approval/ticket reference, not a name or email.
- `clinicId`: the actual configured clinic ID; `branchIds`: unique actual IDs belonging to that clinic.
- `name`, `username`, `email`: verified first Owner identity.
- `publicKeyFingerprint`: 64 lowercase hex characters containing the independently verified SHA-256 fingerprint.

Select IDs from the candidate, not from UAT, using a protected operator session. The bootstrap checks the branch allowlist and requires exactly one configured active clinic, the canonical active OWNER role, zero existing identities/sessions and zero business data. It does not support importing a historic Owner or rerunning to reset an account.

```sh
node scripts/bootstrap-first-owner.js /absolute/private/verified-first-owner.json /absolute/private/recipient-public.pem /absolute/private/handoff/owner.encrypted.json
```

The output directory must already exist, be outside the source checkout, be owned by the operator and have mode `0700`; the output must not exist. The command writes only a `0600` encrypted envelope and non-secret success flags to stdout. It generates an independent random 24-character temporary credential, hashes with the canonical application's password hasher, sets `must_change_password=true` and a 48-hour expiry, creates the linked employee and branch mappings, and records `FIRST_OWNER_BOOTSTRAPPED` transactionally. The audit actor is null because no authenticated application Owner existed; the target identifies the newly created Owner and the approval reference identifies the operator authorization evidence. No identity, plaintext password, hash or token is printed.

The envelope uses RSA-OAEP with SHA-256 for the random AES-256 key and AES-256-GCM for the credential payload. Its version, purpose, algorithms and recipient fingerprint are authenticated as additional data. Deliver it only through the verified protected recipient channel. It contains no plaintext credential, but remains a sensitive handoff artifact: keep it outside Git, ordinary email attachments, QA reports and application deployment bundles.

### Supported offline recipient handoff

Use the audited local utility shipped alongside the operator scripts:

- `backend/scripts/first-owner-recipient.html`
- `backend/scripts/first-owner-recipient.js`
- `backend/scripts/first-owner-recipient-ui.js`

Keep all three files together. Obtain them from the reviewed candidate and verify their SHA-256 checksums against the trusted release inventory before use; a checksum supplied alongside an untrusted copy is not independent verification. These files are separate administrative tooling, not public frontend/backend deployment assets.

1. On the intended recipient's private workstation, use a current browser with WebCrypto, close developer tools/recording, disconnect the network, and open the HTML using `file://`. The utility refuses HTTP(S) use. Its CSP denies network connections, forms, workers and external content; it performs no fetches, telemetry, console logging or browser persistence.
2. Enter the SHA-256 SPKI fingerprint independently confirmed with the operator. Select the recipient's own **PKCS8 private PEM** and the encrypted JSON envelope. Never send the private key to the operator/server, paste it into a terminal, or put it in a URL. RSA must be at least 3072 bits. An encrypted private-key PEM is not supported by this minimal browser utility; obtain a local PKCS8 export using the recipient's approved key-management process, kept owner-only on that workstation.
3. Select **Open locally**. The tool derives the public fingerprint from the private key, checks it against the pinned fingerprint and envelope header, authenticates/decrypts with WebCrypto, and rejects wrong keys, tampering and expired credentials. Check the displayed account/login identity. The temporary password stays masked until **Reveal password** is explicitly selected.
4. Enter the credential into the verified Class Dent login page, then complete the mandatory password-change screen. The viewer has no automatic login link, clipboard integration, plaintext download or credential retrieval endpoint. A user may manually copy the selected password using their approved local credential-handling process; the tool never copies automatically. Clear any manually used clipboard through the workstation's normal process.
5. Select **Clear all sensitive data** and close the utility. It also clears when hidden/navigated away or after two minutes. Switching to the login tab therefore clears the viewer; intentionally transfer the credential before switching. JavaScript cannot guarantee physical erasure of strings from browser/device memory: use the approved private workstation and close the short-lived page after use.

The encrypted envelope can be opened repeatedly by its key holder; it is not a single-use file. The credential's 48-hour expiry and backend password replacement bound its use. After password change, the previous password and sessions must fail, and forced-change business-API restrictions must clear only through the canonical backend flow. Complete the first Owner promptly, then provision and complete the second independent Owner.

### Lost or expired first-Owner credential recovery

Recovery is available only for the **same original first Owner**, still active and never having changed their password. It requires the original `FIRST_OWNER_BOOTSTRAPPED` audit event and its recipient fingerprint, the original recipient's private-key signature, an active clinic/employee/OWNER role, and no other active completed Owner. A disabled/inactive account, completed first Owner, or later forced-change/reissue state is rejected. No account, role or branch mapping is created or changed. Once another Owner has completed onboarding, use the normal authenticated Owner workflow.

The commands retain the existing isolated-database environment guards and explicit connection identity checks. They do not load `.env`; no production enablement is introduced. Run from `backend` in the explicitly approved isolated target with a protected owner-only (`0700`) output directory outside the checkout. Every output filename must be unused; artifacts are written with mode `0600`.

1. The privileged operator obtains the original account ID from the existing audited bootstrap, uses the **original public key**, and creates a challenge:

   ```sh
   node scripts/recover-first-owner.js challenge ORIGINAL_ACCOUNT_ID /absolute/private/recipient-public.pem /absolute/private/handoff/recovery-challenge.json
   ```

2. Deliver that challenge to the intended recipient through the verified channel. In the offline utility, enter the independently confirmed fingerprint, select their private key and challenge, and select **Review challenge**. Confirm the displayed account, clinic and original bootstrap IDs with the operator. Check the explicit recovery authorization box, then select **Sign and download recovery request**. Only the challenge and RSA-PSS/SHA-256 signature are downloaded; no private key or password is exported. The challenge expires after 15 minutes. Return that signed request to the operator through the protected channel.
3. The operator supplies the signed request, original public key, exclusive encrypted output path and an opaque non-personal approval reference:

   ```sh
   node scripts/recover-first-owner.js recover /absolute/private/signed-recovery-request.json /absolute/private/recipient-public.pem /absolute/private/handoff/reissued-owner.encrypted.json APPROVAL_REFERENCE
   ```

4. Deliver the new encrypted envelope using the same offline viewer. It holds a newly generated 24-character credential valid for 48 hours. Recovery never retrieves the previous plaintext. The transaction replaces its hash, revokes all sessions and outstanding invitation/reset tokens, preserves mandatory password change and manual delivery intent, and appends `FIRST_OWNER_CREDENTIAL_RECOVERED`. Complete onboarding using the new credential.

The challenge is bound to the original audited account/fingerprint, current issuance generation, nonce, expiry and an internal snapshot of the current credential and login identity. Recipient proof is verified with the original public key; operator attestation alone is insufficient. Serial database locks make concurrent recovery attempts exclusive; a consumed or stale proof fails. Audit and credential changes roll back together on errors, and an encrypted file created by a failed commit is removed. A process crash after an encrypted-file write but before confirmed database commit may leave an unusable orphan; treat any unconfirmed output as unusable and issue a new challenge/exclusive output rather than delivering it. No ordinary output includes identity, plaintext, hash or token values.

If the **original private key itself is lost**, this workflow cannot prove the intended recipient and fails closed. Do not replace the original fingerprint, delete audit/identity rows, clear flags or rerun bootstrap. That exceptional ownership-recovery decision requires a separate approved design; it is outside lost/expired-credential recovery.

## Remaining staff and handoff

1. Verify the real name, unique email, role, branch access and, where applicable, call-center specialization. Do not provision placeholders.
2. Use the current Owner-managed account creation flow and then its temporary-credential issuance operation. If invitation creation attempts SMTP, confirm domain/mailbox/transport first; never automatically send to guessed addresses.
3. Explicitly confirm protected handoff and mailbox verification when issuing/reissuing. Share the one-time temporary credential only with that recipient through the approved protected channel, without screenshots, terminal logs, ordinary CSV/Excel or analytics. Close the reveal after the handoff.
4. Record only issued/received/onboarding-completed status and audit metadata. Never ask for or reveal an employee's final chosen password. Lost initial credentials require a new issuance.
5. Verify login, forced-change restriction, expiry, session rotation, role and branch boundaries in a synthetic QA environment. Confirm actual roster onboarding completion with the account status view without recording secret values.

User-chosen passwords follow the backend policy: at least 15 Unicode characters, long passphrases/spaces/symbols allowed, no arbitrary composition/rotation, common/context/compromised blocklist rejection, no reuse of the temporary credential, and current-password verification for normal changes. Administrative reissue is a distinct Owner-authorized action and revokes prior credentials/sessions. Disabled accounts remain unable to authenticate; last-active-Owner protections still apply.

## Verification queries and evidence

The supported count-only verification command checks all public base tables, the exact migration-name manifest, and the explicit clean-data allowlist. It emits counts only, including a staff account count. It rejects nonempty business tables, including future unlisted tables, and reports no patient or credential values.

Representative independent read-only SQL:

```sql
BEGIN READ ONLY;
SELECT count(*) AS migrations FROM knex_migrations;
SELECT count(*) AS staff_accounts FROM users;
SELECT status, must_change_password, count(*) AS accounts
FROM users GROUP BY status, must_change_password;
SELECT r.code, count(*) AS identities
FROM user_roles ur JOIN roles r ON r.id = ur.role_id GROUP BY r.code;
SELECT count(*) AS missing_owner_grants
FROM roles r CROSS JOIN permissions p
LEFT JOIN role_permissions rp ON rp.role_id = r.id AND rp.permission_id = p.id
WHERE r.code = 'OWNER' AND r.is_active AND p.is_active
  AND p.code <> 'finance.viewer.read' AND rp.role_id IS NULL;
SELECT 'patients' AS table_name, count(*) FROM patients
UNION ALL SELECT 'crm_leads', count(*) FROM crm_leads
UNION ALL SELECT 'appointments', count(*) FROM appointments
UNION ALL SELECT 'visits', count(*) FROM visits
UNION ALL SELECT 'charges', count(*) FROM charges
UNION ALL SELECT 'payments', count(*) FROM payments
UNION ALL SELECT 'payment_allocations', count(*) FROM payment_allocations
UNION ALL SELECT 'refunds', count(*) FROM refunds
UNION ALL SELECT 'cash_movements', count(*) FROM cash_movements
UNION ALL SELECT 'supplier_payments', count(*) FROM supplier_payments
UNION ALL SELECT 'patient_attachments', count(*) FROM patient_attachments
UNION ALL SELECT 'orthodontic_cases', count(*) FROM orthodontic_cases;
ROLLBACK;
```

Do not select `password_hash`, reset/invitation tokens, sessions, patient rows or raw audit payloads into reports. The sample SQL is illustrative coverage; the script's enumeration of every base table is the complete business-data check. Audit counts are allowed only for essential provisioning/security events, never as permission to import old history.

Run script tests separately from existing Vitest tests:

```sh
node --test scripts/clean-release.test.js
node --test scripts/bootstrap-first-owner.test.js
```

Those commands skip the real database cases unless `RUN_CLEAN_RELEASE_INTEGRATION=true` or `RUN_BOOTSTRAP_INTEGRATION=true` respectively. For full verification, give each suite a fresh separately migrated synthetic `_test` database; neither integration suite is rerunnable on an already initialized fixture. Never run these synthetic cases on the clean launch candidate. Record PASS/FAIL/SKIP counts honestly and keep initial failing runs distinct from final passing evidence.

## Deployment prerequisites and rollback

Deployment remains blocked pending verified staff identities, account branch assignments to the confirmed single branch, approved operational/service/pricing configuration, approved handoff workstation, independent QA and commit authorization. A purchased Hostinger VPS alone proves none of the following:

- Confirmed operating system/architecture, supported Node/npm and PostgreSQL versions, memory for the configured scrypt concurrency, disk capacity, process manager and restart policy. Build with `npm ci` / `npm run build` in backend and frontend and run the emitted backend entry point; do not deploy a dev server.
- Verified DNS/domain, HTTPS certificate and reverse proxy. Set the app origin and cookies correctly; trust only the actual proxy. Restrict API/database ingress, clinic access gateway/IP policy, SSH and operational access. Keep PostgreSQL off public ingress.
- Unique production JWT and finance evidence secrets stored outside Git; no development bypasses or default credentials. Verify environment validation and auth rate limits. No patient data is required to exercise a legitimate empty-state screen.
- Confirmed SMTP/domain/mailbox ownership before sending any invitation/reset. Test with a synthetic capture service in QA only.
- Private persistent document storage outside the web root, malware scanner/configuration, storage permissions and backup coverage. Outbound/payment-provider integrations remain fail-closed until approved.
- Encrypted scheduled backups for PostgreSQL plus private files/config, separately controlled keys, monitoring and an actually tested restore. Never modify existing Staff UAT backups during this release preparation.

Capture the candidate migration/file manifest, source identity and configuration version, then take an encrypted pre-upgrade backup of the eventual target. Rehearse the 87→88 upgrade and restore on separate isolated databases. Migration 88 is forward-only: recovery is verified backup restore plus the matching prior application, not an in-place down migration. For a brand-new clean environment, keep the old environment untouched and cut back routing only under the deployment plan; no routing change is authorized by this document. Preserve any newly created legitimate records before recovery; do not silently discard business history.

### Rehearsal evidence (2026-11-18)

The dedicated local PostgreSQL cluster on port 55448 was used throughout; Staff UAT and its backups were not accessed. Evidence is stored outside Git under `/Users/ahmedfathi/.codex/recovery-rehearsals/staff-onboarding-20261118`:

- `historical-migrations-sha256.json`: all 87 baseline migration files match their approved SHA-256 values; the candidate has 88 migration files.
- `migration87-88-backup-restore.json`: **11 checks PASS, 0 FAIL, 0 SKIP**. A fresh 87-migration synthetic fixture with one synthetic Owner/employee was backed up encrypted, upgraded to 88, restored into a separate database at 87 and upgraded again to 88. All 137 non-Knex base tables preserved their existing row content. The legacy bcrypt password hash stayed unchanged and the new password adapter successfully verified it; the existing account correctly defaulted to `must_change_password=false` / no temporary expiry. Restored schema and all pre-upgrade data matched. No plaintext dump was written to disk.
- `clean-database-before-foundation.json` and `clean-database-after-foundation.json`: 88 migrations and 139 base tables; final reference state is one clinic, one branch, six role definitions, 130 registered permissions, 223 role grants, zero users, zero employees, zero schedules, zero services/pricing defaults and zero business records. Two setup audit events document initialization and reference-grant completion.
- `clean-foundation-grants-correction.json`: review detected 20 active permissions registered by migrations but absent from the seed's static declaration list. The initializer now derives OWNER access from every registered active permission except `finance.viewer.read`, matching the canonical Owner policy. A guarded transaction completed those reference grants in the still-empty candidate and recorded the correction. Remaining Owner grant gaps: **0**. Other roles and all business data were unchanged.
- `clean-release-tests.log` and `bootstrap-first-owner-tests.log`: **12 tests PASS, 0 FAIL, 0 SKIP** with separate fresh synthetic databases. The Owner-grant regression first failed with 20 missing grants, then passed after the fix. These are distinct from the 11 rehearsal checks and from the broader application suites.

The synthetic backup and key are separate owner-only local files for this rehearsal; production backup key custody still requires a separately controlled secret store. Do not attach either file to QA reports. A cryptographic snapshot commitment verifies preservation without printing account rows, patient data or credential values.

Independent QA must cover first-Owner bootstrap/ambiguity handling; two separate Owners; all staff roles; direct API/URL bypasses; expiry/reissue/reset; stale/refresh sessions; disabled/last-Owner guards; branch and doctor privacy; finance regressions; empty-state screens per role; no secret output; all-zero clean database; and deployment environment validation. Passing historic journey tests does not validate new authentication behavior.


## Hostinger compatibility check (2026-11-18)

The current [Hostinger VPS specification](https://www.hostinger.com/vps-hosting) lists KVM 1 with 1 vCPU and 4 GB RAM; [Hostinger supports Ubuntu VPS](https://www.hostinger.com/vps/ubuntu-hosting). This repository uses a conventional Node/Express + PostgreSQL backend and static Vite frontend, with no hosting-specific runtime dependency. This candidate was actually built/tested on macOS with Node 24.13.0, npm 11.10.0 and PostgreSQL 18; a Linux/KVM smoke and capacity test remains required. Install dependencies from the lockfiles on the target Linux architecture; never copy macOS node_modules.

KVM 1 is a candidate for a small controlled staging smoke, not a verified production-capacity claim. The new versioned scrypt settings consume approximately 128 MiB per concurrent derivation; four default libuv workers can therefore allocate approximately 512 MiB for password work alone. Measure login latency and peak memory together with PostgreSQL, uploads/scanning and backups on the actual VPS. KVM 2 (2 vCPU / 8 GB RAM in the same published table) offers more headroom if all services including scanning share the machine. This is a sizing recommendation, not a benchmark or purchase approval. Build release assets separately where possible and keep document uploads fail-closed until scanner/private-storage readiness is independently verified.

The clean-init and first-Owner CLI tools currently accept only guarded isolated `_test` targets. Do not remove guards ad hoc on the server. A reviewed production provisioning command/target configuration, recipient-side private handoff tool, verified identities, TLS/domain, secrets, SMTP if email flows are used, backups and restore validation remain deployment prerequisites.
