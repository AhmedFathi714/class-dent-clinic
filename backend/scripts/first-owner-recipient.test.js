const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { encryptCredential } = require('./bootstrap-first-owner');
const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
const fingerprint = crypto.createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
const payload = () => ({ email: 'synthetic.owner@example.invalid', temporaryPassword: crypto.randomBytes(18).toString('base64url'), expiresAt: new Date(Date.now() + 3600000).toISOString() });

test('recipient opens authenticated envelope locally with original key and independently pinned fingerprint', async () => {
  const recipient = require('./first-owner-recipient');
  const expected = payload();
  assert.equal(JSON.stringify(await recipient.openEnvelope(encryptCredential(expected, publicPem, fingerprint), pem, fingerprint)) === JSON.stringify(expected), true);
});
test('recipient refuses wrong keys, mismatched fingerprint, modified header/ciphertext and expired credential', async () => {
  const recipient = require('./first-owner-recipient');
  const envelope = encryptCredential(payload(), publicPem, fingerprint);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  await assert.rejects(() => recipient.openEnvelope(envelope, other, fingerprint));
  await assert.rejects(() => recipient.openEnvelope(envelope, pem, '0'.repeat(64)));
  await assert.rejects(() => recipient.openEnvelope({ ...envelope, header: { ...envelope.header, purpose: 'other' } }, pem, fingerprint));
  await assert.rejects(() => recipient.openEnvelope({ ...envelope, ciphertext: Buffer.from('tampered').toString('base64') }, pem, fingerprint));
  await assert.rejects(() => recipient.openEnvelope(encryptCredential({ ...payload(), expiresAt: new Date(0).toISOString() }, publicPem, fingerprint), pem, fingerprint), /expired/);
});
test('offline signature proves original recipient key ownership and binds every challenge field', async () => {
  const recipient = require('./first-owner-recipient');
  const challenge = { version: 1, purpose: 'class-dent-first-owner-recovery', challengeId: crypto.randomUUID(), userId: crypto.randomUUID(), clinicId: crypto.randomUUID(), bootstrapEventId: crypto.randomUUID(), recipientFingerprint: fingerprint, credentialGeneration: crypto.randomUUID(), nonce: crypto.randomBytes(32).toString('hex'), expiresAt: new Date(Date.now() + 60000).toISOString() };
  const request = await recipient.signRecovery(challenge, pem, fingerprint);
  assert.ok(crypto.verify('sha256', Buffer.from(recipient.challengeMessage(challenge)), { key: pair.publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(request.signature, 'base64')));
  assert.equal(crypto.verify('sha256', Buffer.from(recipient.challengeMessage({ ...challenge, nonce: '0'.repeat(64) })), { key: pair.publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(request.signature, 'base64')), false);
  await assert.rejects(() => recipient.signRecovery({ ...challenge, expiresAt: new Date(0).toISOString() }, pem, fingerprint), /expired/);
  await assert.rejects(() => recipient.signRecovery(challenge, pem, '0'.repeat(64)));
});
