const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertReleaseDatabase, inspectCleanRelease } = require('./initialize-clean-release');

function validateBootstrapInput(input) {
  const keys = ['verified', 'emailVerified', 'publicKeyOwnershipVerified', 'approvalReference', 'clinicId', 'branchIds', 'name', 'username', 'email', 'publicKeyFingerprint'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) throw new Error('Unsupported bootstrap input');
  if (input.verified !== true || input.emailVerified !== true || input.publicKeyOwnershipVerified !== true) throw new Error('Verified identity, email and recipient key ownership are required');
  if (typeof input.approvalReference !== 'string' || !/^[A-Za-z0-9_./-]{1,120}$/.test(input.approvalReference)) throw new Error('Invalid opaque approval reference');
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof input.clinicId !== 'string' || !uuid.test(input.clinicId)) throw new Error('Invalid clinic');
  if (!Array.isArray(input.branchIds) || !input.branchIds.length || input.branchIds.some(id => typeof id !== 'string' || !uuid.test(id)) || new Set(input.branchIds.map(id => id.toLowerCase())).size !== input.branchIds.length) throw new Error('Invalid or duplicate branch identifiers');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 160 || /[\u0000-\u001f\u007f]/u.test(input.name) || /^Employee\s*[AB]$/i.test(input.name.trim())) throw new Error('Invalid verified name');
  if (typeof input.username !== 'string' || !/^[a-zA-Z0-9._-]{3,80}$/.test(input.username)) throw new Error('Invalid username');
  if (typeof input.email !== 'string' || input.email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new Error('Invalid verified email');
  if (typeof input.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(input.publicKeyFingerprint)) throw new Error('Invalid recipient key fingerprint');
  return { ...input, clinicId: input.clinicId.toLowerCase(), branchIds: input.branchIds.map(id => id.toLowerCase()), name: input.name.trim(), email: input.email.toLowerCase() };
}
function verifiedPublicKey(pem, fingerprint) {
  if (typeof pem !== 'string' || /PRIVATE KEY/.test(pem)) throw new Error('Only a public recipient key is accepted');
  const key = crypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 3072) throw new Error('Recipient requires an RSA public key of at least 3072 bits');
  const actual = crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  if (actual !== fingerprint) throw new Error('Recipient key fingerprint mismatch');
  return key;
}
function encryptCredential(payload, publicKeyPem, fingerprint) {
  const recipient = verifiedPublicKey(publicKeyPem, fingerprint);
  const header = { version: 1, purpose: 'class-dent-first-owner-handoff', algorithm: 'RSA-OAEP-SHA256+A256GCM', recipientFingerprint: fingerprint };
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(header)));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    return { header, wrappedKey: crypto.publicEncrypt({ key: recipient, oaepHash: 'sha256', padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, key).toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
  } finally { key.fill(0); }
}
function protectedOutputPath(outputPath) {
  if (!path.isAbsolute(outputPath)) throw new Error('Encrypted output requires an absolute external path');
  const directory = fs.realpathSync(path.dirname(outputPath));
  const repo = fs.realpathSync(path.resolve(__dirname, '../..'));
  if (directory === repo || directory.startsWith(`${repo}${path.sep}`)) throw new Error('Encrypted handoff must be outside the source checkout');
  const stat = fs.statSync(directory);
  if ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) throw new Error('Encrypted handoff directory must be owner-only (0700)');
  const destination = path.join(directory, path.basename(outputPath));
  try { fs.lstatSync(destination); throw new Error('Encrypted output already exists'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return destination;
}
async function bootstrapFirstOwner(db, rawInput, publicKeyPem, outputPath, environment = process.env) {
  assertReleaseDatabase(environment);
  const input = validateBootstrapInput(rawInput);
  verifiedPublicKey(publicKeyPem, input.publicKeyFingerprint);
  const destination = protectedOutputPath(outputPath);
  const target = await db.raw('SELECT current_database() AS name');
  if (target.rows[0].name !== environment.DB_NAME) throw new Error('Connected database does not match approved test target');
  let createdOutput = false;
  try {
    return await db.transaction(async trx => {
      const before = await inspectCleanRelease(trx);
      const tables = Object.keys(before.counts);
      await trx.raw(`LOCK TABLE ${tables.map(() => '??').join(', ')} IN SHARE ROW EXCLUSIVE MODE`, tables.map(table => `public.${table}`));
      const locked = await inspectCleanRelease(trx);
      if (['users', 'employees', 'user_roles', 'user_branches', 'employee_branches', 'doctor_profiles', 'auth_sessions', 'auth_invitations', 'password_reset_tokens'].some(table => locked.counts[table] !== 0)) throw new Error('First Owner bootstrap requires zero existing identities and sessions');
      if (locked.counts.clinics !== 1) throw new Error('First Owner bootstrap requires exactly one verified clinic');
      const clinic = await trx('clinics').where({ id: input.clinicId, is_active: true }).first('id');
      if (!clinic) throw new Error('Verified clinic is unavailable');
      const branches = await trx('branches').where({ clinic_id: input.clinicId, is_active: true }).whereIn('id', input.branchIds).select('id');
      if (branches.length !== input.branchIds.length) throw new Error('Verified branch allowlist is invalid');
      const ownerRole = await trx('roles').where({ clinic_id: input.clinicId, code: 'OWNER', is_active: true }).first('id');
      if (!ownerRole) throw new Error('Canonical Owner role is unavailable');
      require('tsx/cjs');
      const { BcryptPasswordHasher } = require('../src/modules/auth/infrastructure/bcrypt-password-hasher.ts');
      const temporaryPassword = crypto.randomBytes(18).toString('base64url');
      const passwordHash = await new BcryptPasswordHasher().hash(temporaryPassword);
      const expiresAt = new Date(Date.now() + 48 * 3600000);
      const userId = crypto.randomUUID();
      const employeeId = crypto.randomUUID();
      const envelope = encryptCredential({ userId, username: input.username, email: input.email, temporaryPassword, expiresAt: expiresAt.toISOString() }, publicKeyPem, input.publicKeyFingerprint);
      await trx('users').insert({ id: userId, clinic_id: input.clinicId, username: input.username, display_name: input.name, email: input.email, status: 'ACTIVE', password_hash: passwordHash, onboarding_method: 'TEMPORARY_PASSWORD', must_change_password: true, temporary_password_expires_at: expiresAt });
      await trx('user_roles').insert({ clinic_id: input.clinicId, user_id: userId, role_id: ownerRole.id });
      await trx('user_branches').insert(input.branchIds.map(branchId => ({ clinic_id: input.clinicId, user_id: userId, branch_id: branchId })));
      await trx('employees').insert({ id: employeeId, clinic_id: input.clinicId, user_id: userId, full_name: input.name, employment_status: 'ACTIVE' });
      await trx('employee_branches').insert(input.branchIds.map(branchId => ({ clinic_id: input.clinicId, employee_id: employeeId, branch_id: branchId })));
      await trx('security_audit_events').insert({ clinic_id: input.clinicId, actor_user_id: null, target_user_id: userId, action: 'FIRST_OWNER_BOOTSTRAPPED', metadata: { approval_reference: input.approvalReference, recipient_fingerprint: input.publicKeyFingerprint, delivery: 'ENCRYPTED_OPERATOR_HANDOFF', temporary_credential_expires_at: expiresAt.toISOString() } });
      // Reserve the filename exclusively; a write failure rolls back all database rows.
      const fd = fs.openSync(destination, 'wx', 0o600);
      createdOutput = true;
      try { fs.writeFileSync(fd, JSON.stringify(envelope)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return { staffAccountsCreated: 1, mustChangePassword: true, encryptedHandoffCreated: true };
    });
  } catch (error) {
    // A failed commit cannot leave an issued credential artifact behind.
    if (createdOutput) fs.unlinkSync(destination);
    throw error;
  }
}
async function main() {
  assertReleaseDatabase();
  const [manifestPath, publicKeyPath, outputPath, extra] = process.argv.slice(2);
  if (!manifestPath || !publicKeyPath || !outputPath || extra) throw new Error('Expected verified manifest, recipient public key, external encrypted output paths');
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER']) if (!process.env[key]) throw new Error('Explicit database environment required');
  const knex = require('knex');
  const db = knex({ client: 'pg', connection: { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }, pool: { min: 0, max: 1 } });
  try {
    const result = await bootstrapFirstOwner(db, JSON.parse(fs.readFileSync(manifestPath, 'utf8')), fs.readFileSync(publicKeyPath, 'utf8'), outputPath);
    console.log(JSON.stringify(result));
  } finally { await db.destroy(); }
}
if (require.main === module) main().catch(() => {
  console.error('First Owner bootstrap failed. Verify the approved isolated target, empty identities, verified manifest, recipient public key and exclusive protected output path. No identity or credential values are printed.');
  process.exitCode = 1;
});
module.exports = { validateBootstrapInput, verifiedPublicKey, protectedOutputPath, encryptCredential, bootstrapFirstOwner };
