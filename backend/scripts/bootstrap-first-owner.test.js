const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { encryptCredential, validateBootstrapInput, bootstrapFirstOwner } = require('./bootstrap-first-owner');
const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' });
const fingerprint = crypto.createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
const input = () => ({ verified: true, identityVerified: true, publicKeyOwnershipVerified: true, approvalReference: 'SYNTHETIC-BOOTSTRAP-ONLY', clinicId: '11111111-1111-4111-8111-111111111111', branchIds: ['22222222-2222-4222-8222-222222222222'], name: 'Synthetic Owner', username: 'synthetic.owner', email: null, publicKeyFingerprint: fingerprint });
function decrypt(envelope, key = pair.privateKey) {
  const contentKey = crypto.privateDecrypt({ key, oaepHash: 'sha256', padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, Buffer.from(envelope.wrappedKey, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', contentKey, Buffer.from(envelope.iv, 'base64'));
  decipher.setAAD(Buffer.from(JSON.stringify(envelope.header)));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
}
test('encrypts credential only for verified RSA recipient and authenticates header', () => {
  const payload = { temporaryPassword: 'synthetic-secret-for-test', email: 'fixture@example.invalid' };
  const envelope = encryptCredential(payload, publicKey, fingerprint);
  assert.deepEqual(decrypt(envelope), payload);
  assert.equal(JSON.stringify(envelope).includes(payload.temporaryPassword), false);
  assert.equal(JSON.stringify(envelope).includes(payload.email), false);
  assert.throws(() => decrypt({ ...envelope, header: { ...envelope.header, version: 2 } }));
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => decrypt(envelope, other.privateKey));
});
test('rejects mismatched fingerprint, private keys, undersized keys and missing ownership attestation', () => {
  assert.throws(() => encryptCredential({}, publicKey, '0'.repeat(64)), /fingerprint/);
  assert.throws(() => encryptCredential({}, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), fingerprint), /public/i);
  const weak = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => encryptCredential({}, weak.publicKey.export({ type: 'spki', format: 'pem' }), fingerprint), /3072/);
  assert.throws(() => validateBootstrapInput({ ...input(), publicKeyOwnershipVerified: false }), /verified/i);
});
test('rejects malformed or duplicate branch inputs, unverified identity and additional roles', () => {
  assert.throws(() => validateBootstrapInput({ ...input(), branchIds: [input().branchIds[0], input().branchIds[0]] }), /branch/i);
  assert.throws(() => validateBootstrapInput({ ...input(), identityVerified: false }), /verified/i);
  assert.throws(() => validateBootstrapInput({ ...input(), email: 'missing-domain' }), /email/i);
  assert.throws(() => validateBootstrapInput({ ...input(), roles: ['OWNER', 'DOCTOR'] }), /unsupported/i);
});
test('canonicalizes a mixed-case first Owner username before persistence or credential handoff', () => {
  const validated = validateBootstrapInput({ ...input(), username: 'Mixed.Owner' });
  assert.equal(validated.username, 'mixed.owner');
});
test('bootstrap rejects dirty data and output collisions, rolls back failed commit, then creates forced-change Owner once', { skip: process.env.RUN_BOOTSTRAP_INTEGRATION !== 'true' }, async () => {
  const knex = require('knex');
  const { initializeCleanRelease } = require('./initialize-clean-release');
  const db = knex({ client: 'pg', connection: { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME } });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-bootstrap-'));
  const output = path.join(directory, 'handoff.encrypted.json');
  try {
    await initializeCleanRelease(db, { verified: true, approvalReference: 'SYNTHETIC-ONLY', clinic: { name: 'Synthetic Bootstrap Clinic', code: 'SYNTHETIC_BOOTSTRAP', timezone: 'Africa/Cairo' }, branches: [{ name: 'Synthetic Branch', code: 'SYNTHETIC' }] });
    const clinic = await db('clinics').first('id');
    const branch = await db('branches').first('id');
    const verified = { ...input(), clinicId: clinic.id, branchIds: [branch.id], username: 'Mixed.Owner' };
    await assert.rejects(() => bootstrapFirstOwner(db, { ...verified, branchIds: input().branchIds }, publicKey, output), /branch/i);
    fs.writeFileSync(output, 'existing');
    await assert.rejects(() => bootstrapFirstOwner(db, verified, publicKey, output), /exist/i);
    assert.equal(fs.readFileSync(output, 'utf8'), 'existing');
    fs.unlinkSync(output);
    await db.schema.createTable('future_business_test_only', table => table.integer('id'));
    await db('future_business_test_only').insert({ id: 1 });
    await assert.rejects(() => bootstrapFirstOwner(db, verified, publicKey, output), /nonempty/i);
    await db.schema.dropTable('future_business_test_only');
    await db.raw("CREATE FUNCTION reject_bootstrap_test_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$; CREATE CONSTRAINT TRIGGER reject_bootstrap_test_commit AFTER INSERT ON users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_bootstrap_test_commit()");
    await assert.rejects(() => bootstrapFirstOwner(db, verified, publicKey, output));
    assert.equal(fs.existsSync(output), false);
    assert.equal(Number((await db('users').count({ count: '*' }).first()).count), 0);
    await db.raw('DROP TRIGGER reject_bootstrap_test_commit ON users; DROP FUNCTION reject_bootstrap_test_commit()');
    const result = await bootstrapFirstOwner(db, verified, publicKey, output);
    assert.equal(result.staffAccountsCreated, 1);
    const envelope = JSON.parse(fs.readFileSync(output, 'utf8'));
    const credential = decrypt(envelope);
    assert.equal(credential.email, null);
    assert.match(credential.temporaryPassword, /^[A-Za-z0-9_-]{24}$/);
    assert.equal(fs.statSync(output).mode & 0o777, 0o600);
    const user = await db('users').first();
    assert.equal(user.must_change_password, true);
    assert.equal(user.onboarding_method, 'TEMPORARY_PASSWORD');
    assert.equal(credential.userId, user.id);
    assert.equal(credential.username, 'mixed.owner');
    assert.equal(user.username, 'mixed.owner');
    assert.equal(user.status, 'ACTIVE');
    assert.equal(new Date(user.temporary_password_expires_at).toISOString(), credential.expiresAt);
    const { comparePassword } = require('./credential-hasher');
    assert.ok(await comparePassword(credential.temporaryPassword, user.password_hash));
    const audit = await db('security_audit_events').first();
    assert.equal(audit.action, 'FIRST_OWNER_BOOTSTRAPPED');
    assert.equal(audit.actor_user_id, null);
    assert.equal(audit.target_user_id, user.id);
    assert.equal(JSON.stringify(audit).includes(credential.temporaryPassword), false);
    assert.equal(Number((await db('employees').count({ count: '*' }).first()).count), 1);
    await assert.rejects(() => bootstrapFirstOwner(db, verified, publicKey, path.join(directory, 'second.encrypted.json')), /existing|empty|zero/i);
    assert.equal(fs.existsSync(path.join(directory, 'second.encrypted.json')), false);
  } finally { await db.destroy(); fs.rmSync(directory, { recursive: true, force: true }); }
});
