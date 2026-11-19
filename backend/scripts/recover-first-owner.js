const fs = require('node:fs');
const crypto = require('node:crypto');
const { assertReleaseDatabase } = require('./initialize-clean-release');
const { verifiedPublicKey, protectedOutputPath, encryptCredential } = require('./bootstrap-first-owner');
const { challengeMessage } = require('./first-owner-recipient');

const CHALLENGE_ACTION = 'FIRST_OWNER_RECOVERY_CHALLENGE';
const RECOVERY_ACTION = 'FIRST_OWNER_CREDENTIAL_RECOVERED';
function credentialSnapshot(user) {
  // Internal only: never export the hash or this snapshot to the recipient challenge.
  return crypto.createHash('sha256').update(JSON.stringify([user.password_hash, user.temporary_password_expires_at, user.username, user.email])).digest('hex');
}
async function pendingOriginalOwner(trx, userId, publicKeyPem) {
  // Offline administration is rare. Serialize status, identity and role changes as well as recovery.
  await trx.raw('LOCK TABLE users, user_roles, roles, employees, clinics IN SHARE ROW EXCLUSIVE MODE');
  const user = await trx('users').where({ id: userId }).forUpdate().first();
  if (!user || user.status !== 'ACTIVE' || user.must_change_password !== true || !user.password_hash || user.password_changed_at || !user.temporary_password_expires_at) throw new Error('Only the original pending active first Owner can recover');
  const events = await trx('security_audit_events').where({ target_user_id: user.id, clinic_id: user.clinic_id, action: 'FIRST_OWNER_BOOTSTRAPPED' });
  if (events.length !== 1 || events[0].actor_user_id !== null) throw new Error('Original bootstrap audit is required');
  const original = events[0];
  const fingerprint = original.metadata.recipient_fingerprint;
  const publicKey = verifiedPublicKey(publicKeyPem, fingerprint);
  const clinic = await trx('clinics').where({ id: user.clinic_id, is_active: true }).first('id');
  const employee = await trx('employees').where({ user_id: user.id, clinic_id: user.clinic_id, employment_status: 'ACTIVE' }).first('id');
  const inactive = await trx('employees').where({ user_id: user.id }).whereNot({ employment_status: 'ACTIVE' }).first('id');
  const owner = await trx('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').where({ 'ur.user_id': user.id, 'ur.clinic_id': user.clinic_id, 'r.clinic_id': user.clinic_id, 'r.code': 'OWNER', 'r.is_active': true }).first('ur.user_id');
  if (!clinic || !employee || inactive || !owner) throw new Error('Original Owner is not active and eligible');
  const completedOwner = await trx('users as u').join('user_roles as ur', 'ur.user_id', 'u.id').join('roles as r', 'r.id', 'ur.role_id')
    .where({ 'u.clinic_id': user.clinic_id, 'ur.clinic_id': user.clinic_id, 'r.clinic_id': user.clinic_id, 'u.status': 'ACTIVE', 'u.must_change_password': false, 'r.code': 'OWNER', 'r.is_active': true })
    .whereNotNull('u.password_hash').whereNot('u.id', user.id).first('u.id');
  if (completedOwner) throw new Error('Use the existing completed Owner authorization workflow');
  const latestRecovery = await trx('security_audit_events').where({ action: RECOVERY_ACTION, target_user_id: user.id, clinic_id: user.clinic_id }).orderBy('created_at', 'desc').first('id');
  return { user, original, fingerprint, publicKey, credentialGeneration: latestRecovery ? latestRecovery.id : original.id };
}
async function protectedTransaction(db, outputPath, environment, operation) {
  assertReleaseDatabase(environment);
  const destination = protectedOutputPath(outputPath);
  const target = await db.raw('SELECT current_database() AS name');
  if (target.rows[0].name !== environment.DB_NAME) throw new Error('Connected database does not match approved target');
  let created = false;
  try {
    return await db.transaction(async trx => {
      const { artifact, result } = await operation(trx);
      const fd = fs.openSync(destination, 'wx', 0o600);
      created = true;
      try { fs.writeFileSync(fd, JSON.stringify(artifact)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return result;
    });
  } catch (error) {
    if (created) fs.unlinkSync(destination);
    throw error;
  }
}
async function createRecoveryChallenge(db, userId, publicKeyPem, outputPath, environment = process.env) {
  if (typeof userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(userId)) throw new Error('Original account identifier required');
  return protectedTransaction(db, outputPath, environment, async trx => {
    const { user, original, fingerprint, credentialGeneration } = await pendingOriginalOwner(trx, userId, publicKeyPem);
    const challenge = {
      version: 1, purpose: 'class-dent-first-owner-recovery', challengeId: crypto.randomUUID(),
      userId: user.id, clinicId: user.clinic_id, bootstrapEventId: original.id, recipientFingerprint: fingerprint,
      credentialGeneration, nonce: crypto.randomBytes(32).toString('hex'),
      expiresAt: new Date(Date.now() + 15 * 60000).toISOString(),
    };
    await trx('security_audit_events').insert({ id: challenge.challengeId, clinic_id: user.clinic_id, actor_user_id: null, target_user_id: user.id, action: CHALLENGE_ACTION, metadata: { challenge, credential_snapshot: credentialSnapshot(user) } });
    return { artifact: challenge, result: { recoveryChallengeCreated: true } };
  });
}
async function recoverFirstOwner(db, request, publicKeyPem, outputPath, approvalReference, environment = process.env) {
  if (!request || Object.keys(request).length !== 2 || !request.challenge || typeof request.signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(request.signature) || request.signature.length > 4096) throw new Error('Recipient-signed recovery request required');
  const message = challengeMessage(request.challenge);
  if (typeof approvalReference !== 'string' || !/^[A-Za-z0-9_./-]{1,120}$/.test(approvalReference)) throw new Error('Opaque approval reference required');
  return protectedTransaction(db, outputPath, environment, async trx => {
    const { user, original, fingerprint, publicKey, credentialGeneration } = await pendingOriginalOwner(trx, request.challenge.userId, publicKeyPem);
    const stored = await trx('security_audit_events').where({ id: request.challenge.challengeId, action: CHALLENGE_ACTION, target_user_id: user.id, clinic_id: user.clinic_id }).first();
    if (!stored || challengeMessage(stored.metadata.challenge) !== message || request.challenge.bootstrapEventId !== original.id || request.challenge.clinicId !== user.clinic_id || request.challenge.recipientFingerprint !== fingerprint) throw new Error('Recovery challenge does not match original bootstrap');
    if (Date.parse(request.challenge.expiresAt) <= Date.now() || Date.parse(request.challenge.expiresAt) > Date.now() + 15 * 60000) throw new Error('Recovery challenge expired');
    if (request.challenge.credentialGeneration !== credentialGeneration || stored.metadata.credential_snapshot !== credentialSnapshot(user)) throw new Error('Credential generation changed');
    const used = await trx('security_audit_events').where({ action: RECOVERY_ACTION, target_user_id: user.id }).whereRaw("metadata->>'challenge_id' = ?", [request.challenge.challengeId]).first('id');
    if (used) throw new Error('Recovery proof already consumed');
    if (!crypto.verify('sha256', Buffer.from(message), { key: publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(request.signature, 'base64'))) throw new Error('Original recipient key proof required');
    require('tsx/cjs');
    const { BcryptPasswordHasher } = require('../src/modules/auth/infrastructure/bcrypt-password-hasher.ts');
    const temporaryPassword = crypto.randomBytes(18).toString('base64url');
    const passwordHash = await new BcryptPasswordHasher().hash(temporaryPassword);
    const now = new Date(), expiresAt = new Date(now.getTime() + 48 * 3600000);
    const artifact = encryptCredential({ userId: user.id, username: user.username, email: user.email, temporaryPassword, expiresAt: expiresAt.toISOString() }, publicKeyPem, fingerprint);
    // Keep password_changed_at null: this is still the original never-completed onboarding.
    await trx('users').where({ id: user.id }).update({ password_hash: passwordHash, temporary_password_expires_at: expiresAt, failed_login_attempts: 0, locked_at: null, updated_at: now });
    await trx('auth_sessions').where({ user_id: user.id }).whereNull('revoked_at').update({ revoked_at: now, revoked_reason: 'FIRST_OWNER_CREDENTIAL_RECOVERED' });
    for (const table of ['auth_invitations', 'password_reset_tokens']) await trx(table).where({ user_id: user.id }).whereNull('used_at').update({ used_at: now });
    await trx('security_audit_events').insert({ clinic_id: user.clinic_id, actor_user_id: user.id, target_user_id: user.id, action: RECOVERY_ACTION, metadata: { approval_reference: approvalReference, bootstrap_event_id: original.id, challenge_id: request.challenge.challengeId, credential_generation: request.challenge.credentialGeneration, recipient_fingerprint: fingerprint, authorization: 'ORIGINAL_RECIPIENT_RSA_PSS_SHA256_PROOF', delivery: 'ENCRYPTED_OPERATOR_HANDOFF', temporary_credential_expires_at: expiresAt.toISOString() } });
    return { artifact, result: { credentialReissued: true, mustChangePassword: true, priorSessionsRevoked: true, encryptedHandoffCreated: true } };
  });
}
async function main() {
  assertReleaseDatabase();
  const [mode, input, publicPath, output, approval, extra] = process.argv.slice(2);
  if (!['challenge', 'recover'].includes(mode) || !input || !publicPath || !output || extra || (mode === 'challenge' && approval) || (mode === 'recover' && !approval)) throw new Error('Expected challenge account/public-key/output or recover request/public-key/output/approval');
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER']) if (!process.env[key]) throw new Error('Explicit database environment required');
  const db = require('knex')({ client: 'pg', connection: { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }, pool: { min: 0, max: 1 } });
  try {
    const publicPem = fs.readFileSync(publicPath, 'utf8');
    const result = mode === 'challenge' ? await createRecoveryChallenge(db, input, publicPem, output) : await recoverFirstOwner(db, JSON.parse(fs.readFileSync(input, 'utf8')), publicPem, output, approval);
    console.log(JSON.stringify(result));
  } finally { await db.destroy(); }
}
if (require.main === module) main().catch(() => {
  console.error('First Owner recovery failed. Check the approved isolated target, original pending account, original recipient proof, expiry and protected output. No identity or credential values are printed.');
  process.exitCode = 1;
});
module.exports = { createRecoveryChallenge, recoverFirstOwner };
