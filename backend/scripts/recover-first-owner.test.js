const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bootstrapFirstOwner } = require('./bootstrap-first-owner');
const { signRecovery, openEnvelope } = require('./first-owner-recipient');

test('protected recovery requires key proof and preserves original pending Owner transactionally', { skip: process.env.RUN_BOOTSTRAP_INTEGRATION !== 'true' }, async t => {
  const { createRecoveryChallenge, recoverFirstOwner } = require('./recover-first-owner');
  const { initializeCleanRelease } = require('./initialize-clean-release');
  const db = require('knex')({ client: 'pg', connection: { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }, pool: { min: 0, max: 5 } });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-recovery-'));
  const output = name => path.join(directory, `${name}.json`);
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
  const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
  const fingerprint = crypto.createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
  try {
    await initializeCleanRelease(db, { verified: true, approvalReference: 'SYNTHETIC-RECOVERY', clinic: { name: 'Synthetic Recovery Clinic', code: 'SYNTHETIC_RECOVERY', timezone: 'Africa/Cairo' }, branches: [{ name: 'Synthetic Recovery Branch', code: 'RECOVERY' }] });
    const clinic = await db('clinics').first(), branch = await db('branches').first();
    await bootstrapFirstOwner(db, { verified: true, emailVerified: true, publicKeyOwnershipVerified: true, approvalReference: 'SYNTHETIC-RECOVERY', clinicId: clinic.id, branchIds: [branch.id], name: 'Synthetic Recovery Owner', username: 'synthetic.recovery', email: 'recovery@example.invalid', publicKeyFingerprint: fingerprint }, publicPem, output('original'));
    const original = await db('users').first();
    const credential = await openEnvelope(JSON.parse(fs.readFileSync(output('original'))), pem, fingerprint);
    require('tsx/cjs');
    const { BcryptPasswordHasher } = require('../src/modules/auth/infrastructure/bcrypt-password-hasher.ts');
    const hasher = new BcryptPasswordHasher();
    const request = async name => {
      await createRecoveryChallenge(db, original.id, publicPem, output(name));
      return signRecovery(JSON.parse(fs.readFileSync(output(name))), pem, fingerprint);
    };
    const stable = async () => ({ users: await db('users').select('id', 'clinic_id', 'username', 'email', 'status', 'must_change_password', 'temporary_password_expires_at', 'password_changed_at', 'updated_at').orderBy('id'), employee: await db('employees').select('*').orderBy('id'), roles: await db('user_roles').select('*').orderBy('role_id'), branches: await db('user_branches').select('*').orderBy('branch_id') });
    await t.test('rejects wrong recipient key and unsigned operator attestation without mutation', async () => {
      const before = await stable();
      const other = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
      await assert.rejects(() => createRecoveryChallenge(db, original.id, other.publicKey.export({ type: 'spki', format: 'pem' }), output('wrong')));
      await assert.rejects(() => recoverFirstOwner(db, { userId: original.id, verified: true }, publicPem, output('unsigned'), 'SYNTHETIC'));
      assert.deepEqual(await stable(), before);
    });
    const signed = await request('challenge');
    const staleGenerationRequest = await request('stale-generation-challenge');
    await t.test('output collision preserves credential and existing artifact', async () => {
      fs.writeFileSync(output('collision'), 'existing', { mode: 0o600 });
      await assert.rejects(() => recoverFirstOwner(db, signed, publicPem, output('collision'), 'SYNTHETIC'));
      assert.equal(fs.readFileSync(output('collision'), 'utf8'), 'existing');
      assert.equal((await db('users').where({ id: original.id }).first()).password_hash === original.password_hash, true);
    });
    await t.test('rejects signature tampering and challenge field tampering', async () => {
      const before = await stable();
      await assert.rejects(() => recoverFirstOwner(db, { ...signed, signature: crypto.randomBytes(384).toString('base64') }, publicPem, output('wrong-signature'), 'SYNTHETIC'));
      await assert.rejects(() => recoverFirstOwner(db, { ...signed, challenge: { ...signed.challenge, userId: crypto.randomUUID() } }, publicPem, output('tampered'), 'SYNTHETIC'));
      assert.deepEqual(await stable(), before);
    });
    await t.test('expired stored challenge is rejected even with valid proof', async () => {
      const expired = await request('expired-challenge');
      await db('security_audit_events').where({ id: expired.challenge.challengeId }).update({ metadata: db.raw("jsonb_set(metadata, '{challenge,expiresAt}', ?::jsonb)", [JSON.stringify(new Date(0).toISOString())]) });
      const expiredChallenge = { ...expired.challenge, expiresAt: new Date(0).toISOString() };
      const expiredSignature = crypto.sign('sha256', Buffer.from(require('./first-owner-recipient').challengeMessage(expiredChallenge)), { key: pair.privateKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }).toString('base64');
      await assert.rejects(() => recoverFirstOwner(db, { challenge: expiredChallenge, signature: expiredSignature }, publicPem, output('expired'), 'SYNTHETIC'), /expired/);
      assert.equal((await db('users').where({ id: original.id }).first()).password_hash === original.password_hash, true);
    });
    await t.test('rejects disabled and inactive original accounts', async () => {
      await db('users').where({ id: original.id }).update({ status: 'DISABLED' });
      await assert.rejects(() => recoverFirstOwner(db, signed, publicPem, output('disabled'), 'SYNTHETIC'));
      await db('users').where({ id: original.id }).update({ status: 'ACTIVE' });
      await db('employees').where({ user_id: original.id }).update({ employment_status: 'INACTIVE' });
      await assert.rejects(() => recoverFirstOwner(db, signed, publicPem, output('inactive'), 'SYNTHETIC'));
      await db('employees').where({ user_id: original.id }).update({ employment_status: 'ACTIVE' });
    });
    await t.test('existing completed Owner requires normal Owner workflow', async () => {
      const otherId = crypto.randomUUID();
      await db('users').insert({ id: otherId, clinic_id: clinic.id, username: 'synthetic.completed', display_name: 'Synthetic Completed Owner', email: 'completed@example.invalid', status: 'ACTIVE', password_hash: original.password_hash, must_change_password: false });
      const role = await db('roles').where({ clinic_id: clinic.id, code: 'OWNER' }).first();
      await db('user_roles').insert({ clinic_id: clinic.id, user_id: otherId, role_id: role.id });
      await assert.rejects(() => recoverFirstOwner(db, signed, publicPem, output('other-completed'), 'SYNTHETIC'));
      await db('users').where({ id: otherId }).update({ status: 'DISABLED' });
    });
    const sessionId = crypto.randomUUID();
    await db('auth_sessions').insert({ id: sessionId, user_id: original.id, expires_at: new Date(Date.now() + 3600000) });
    for (const table of ['auth_invitations', 'password_reset_tokens']) await db(table).insert({ user_id: original.id, token_hash: crypto.randomBytes(32).toString('hex'), expires_at: new Date(Date.now() + 3600000) });
    await t.test('deferred failed commit rolls back credential, revocations, audit and encrypted output', async () => {
      const before = await stable();
      await db.raw("CREATE FUNCTION reject_recovery_test_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$; CREATE CONSTRAINT TRIGGER reject_recovery_test_commit AFTER UPDATE ON users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_recovery_test_commit()");
      try { await assert.rejects(() => recoverFirstOwner(db, signed, publicPem, output('rollback'), 'SYNTHETIC')); }
      finally { await db.raw('DROP TRIGGER reject_recovery_test_commit ON users; DROP FUNCTION reject_recovery_test_commit()'); }
      assert.deepEqual(await stable(), before);
      assert.equal((await db('users').where({ id: original.id }).first()).password_hash === original.password_hash, true);
      assert.equal(fs.existsSync(output('rollback')), false);
      assert.equal((await db('auth_sessions').where({ id: sessionId }).first()).revoked_at, null);
      for (const table of ['auth_invitations', 'password_reset_tokens']) assert.equal((await db(table).where({ user_id: original.id }).first()).used_at, null);
      assert.equal(Number((await db('security_audit_events').where({ action: 'FIRST_OWNER_CREDENTIAL_RECOVERED' }).count('* as count').first()).count), 0);
    });
    await t.test('concurrent lost-credential requests issue exactly once, revoke all tokens and keep same identities and scope', async () => {
      const before = await stable();
      const results = await Promise.allSettled([recoverFirstOwner(db, signed, publicPem, output('race-a'), 'SYNTHETIC'), recoverFirstOwner(db, signed, publicPem, output('race-b'), 'SYNTHETIC')]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(results.filter(result => result.status === 'rejected').length, 1);
      const after = await stable();
      assert.equal(after.users.length, before.users.length);
      assert.deepEqual(after.employee, before.employee); assert.deepEqual(after.roles, before.roles); assert.deepEqual(after.branches, before.branches);
      const user = await db('users').where({ id: original.id }).first();
      assert.equal(user.must_change_password, true);
      assert.equal(await hasher.compare(credential.temporaryPassword, user.password_hash), false);
      const envelopePath = fs.existsSync(output('race-a')) ? output('race-a') : output('race-b');
      const replacement = await openEnvelope(JSON.parse(fs.readFileSync(envelopePath)), pem, fingerprint);
      assert.equal(await hasher.compare(replacement.temporaryPassword, user.password_hash), true);
      assert.ok(Math.abs(Date.parse(replacement.expiresAt) - Date.now() - 48 * 3600000) < 10000);
      assert.ok((await db('auth_sessions').where({ id: sessionId }).first()).revoked_at);
      for (const table of ['auth_invitations', 'password_reset_tokens']) assert.ok((await db(table).where({ user_id: original.id }).first()).used_at);
      const audits = await db('security_audit_events').where({ action: 'FIRST_OWNER_CREDENTIAL_RECOVERED' });
      assert.equal(audits.length, 1);
      assert.equal(JSON.stringify(audits).includes(replacement.temporaryPassword), false);
      assert.equal(JSON.stringify(audits).includes(user.password_hash), false);
      await assert.rejects(() => bootstrapFirstOwner(db, {}, publicPem, output('bootstrap-again')));
    });
    await t.test('used proof cannot replay or recover a newer credential generation', async () => {
      const current = await db('users').where({ id: original.id }).first();
      await assert.rejects(() => recoverFirstOwner(db, signed, publicPem, output('replay'), 'SYNTHETIC'));
      assert.equal((await db('users').where({ id: original.id }).first()).password_hash === current.password_hash, true);
    });
    await t.test('another valid challenge from previous credential generation cannot recover again', async () => {
      const current = await db('users').where({ id: original.id }).first();
      await assert.rejects(() => recoverFirstOwner(db, staleGenerationRequest, publicPem, output('old-generation'), 'SYNTHETIC'));
      assert.equal((await db('users').where({ id: original.id }).first()).password_hash === current.password_hash, true);
    });
    await t.test('expired credential is replaced, never retrieved', async () => {
      await db('users').where({ id: original.id }).update({ temporary_password_expires_at: new Date(0) });
      const expiredRequest = await request('expired-credential-challenge');
      await recoverFirstOwner(db, expiredRequest, publicPem, output('recovered-expired'), 'SYNTHETIC');
      const user = await db('users').where({ id: original.id }).first();
      const replacement = await openEnvelope(JSON.parse(fs.readFileSync(output('recovered-expired'))), pem, fingerprint);
      assert.equal(await hasher.compare(replacement.temporaryPassword, user.password_hash), true);
      assert.ok(new Date(user.temporary_password_expires_at).getTime() > Date.now());
    });
    await t.test('completed first Owner and later forced-change state cannot enter offline recovery', async () => {
      const finalRequest = await request('final-challenge');
      await db('users').where({ id: original.id }).update({ must_change_password: false, temporary_password_expires_at: null, password_changed_at: new Date() });
      await assert.rejects(() => recoverFirstOwner(db, finalRequest, publicPem, output('completed'), 'SYNTHETIC'));
      await assert.rejects(() => createRecoveryChallenge(db, original.id, publicPem, output('completed-challenge')));
      await db('users').where({ id: original.id }).update({ must_change_password: true, temporary_password_expires_at: new Date(Date.now() + 3600000) });
      await assert.rejects(() => createRecoveryChallenge(db, original.id, publicPem, output('later-reissue')));
    });
  } finally { await db.destroy(); fs.rmSync(directory, { recursive: true, force: true }); }
});
