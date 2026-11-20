/* Audited offline recipient utility. No network, storage, analytics or console output. */
(function (root) {
  'use strict';
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const subtle = globalThis.crypto.subtle;
  const bytes = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
  const base64 = value => btoa(String.fromCharCode(...new Uint8Array(value)));
  const hex = value => Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('');
  const challengeFields = ['version', 'purpose', 'challengeId', 'userId', 'clinicId', 'bootstrapEventId', 'recipientFingerprint', 'credentialGeneration', 'nonce', 'expiresAt'];

  function challengeMessage(challenge) {
    if (!challenge || Object.keys(challenge).length !== challengeFields.length || challengeFields.some(field => !Object.hasOwn(challenge, field))) throw new Error('Invalid recovery challenge');
    if (challenge.version !== 1 || challenge.purpose !== 'class-dent-first-owner-recovery') throw new Error('Invalid recovery purpose');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (['challengeId', 'userId', 'clinicId', 'bootstrapEventId', 'credentialGeneration'].some(field => typeof challenge[field] !== 'string' || !uuid.test(challenge[field]))) throw new Error('Invalid recovery identity');
    if (!/^[a-f0-9]{64}$/.test(challenge.recipientFingerprint) || !/^[a-f0-9]{64}$/.test(challenge.nonce) || !Number.isFinite(Date.parse(challenge.expiresAt))) throw new Error('Invalid recovery binding');
    return JSON.stringify(Object.fromEntries(challengeFields.map(field => [field, challenge[field]])));
  }
  async function recipientKey(pem, fingerprint, algorithm, usages) {
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('Independently verified fingerprint required');
    if (typeof pem !== 'string' || !/^\s*-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----\s*$/.test(pem)) throw new Error('Select a PKCS8 private PEM key');
    const der = bytes(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, ''));
    let imported;
    try { imported = await subtle.importKey('pkcs8', der, { name: algorithm, hash: 'SHA-256' }, true, usages); }
    finally { der.fill(0); }
    if (imported.algorithm.modulusLength < 3072) throw new Error('Recipient requires RSA 3072 bits or greater');
    // WebCrypto exposes the public RSA components through JWK; SPKI canonicalizes fingerprinting.
    const jwk = await subtle.exportKey('jwk', imported);
    const publicKey = await subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, ext: true }, { name: algorithm, hash: 'SHA-256' }, true, algorithm === 'RSA-OAEP' ? ['encrypt'] : ['verify']);
    if (hex(await subtle.digest('SHA-256', await subtle.exportKey('spki', publicKey))) !== fingerprint) throw new Error('Recipient key fingerprint mismatch');
    return imported;
  }
  async function openEnvelope(envelope, pem, fingerprint) {
    const header = envelope && envelope.header;
    if (!header || Object.keys(header).length !== 4 || header.version !== 1 || header.purpose !== 'class-dent-first-owner-handoff' || header.algorithm !== 'RSA-OAEP-SHA256+A256GCM' || header.recipientFingerprint !== fingerprint) throw new Error('Unsupported envelope or recipient mismatch');
    const key = await recipientKey(pem, fingerprint, 'RSA-OAEP', ['decrypt']);
    let contentKey, plaintext;
    try {
      contentKey = new Uint8Array(await subtle.decrypt({ name: 'RSA-OAEP' }, key, bytes(envelope.wrappedKey)));
      if (contentKey.byteLength !== 32 || bytes(envelope.iv).length !== 12 || bytes(envelope.tag).length !== 16) throw new Error('Invalid envelope');
      const aes = await subtle.importKey('raw', contentKey, 'AES-GCM', false, ['decrypt']);
      const ciphertext = bytes(envelope.ciphertext), tag = bytes(envelope.tag);
      const authenticated = new Uint8Array(ciphertext.length + tag.length);
      authenticated.set(ciphertext); authenticated.set(tag, ciphertext.length);
      plaintext = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: bytes(envelope.iv), additionalData: encoder.encode(JSON.stringify(header)), tagLength: 128 }, aes, authenticated));
      const credential = JSON.parse(decoder.decode(plaintext));
      if (!Number.isFinite(Date.parse(credential.expiresAt)) || Date.parse(credential.expiresAt) <= Date.now()) throw new Error('Credential expired; request recovery');
      if ((credential.email !== null && typeof credential.email !== 'string') || typeof credential.temporaryPassword !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(credential.temporaryPassword)) throw new Error('Invalid credential');
      return credential;
    } finally { if (contentKey) contentKey.fill(0); if (plaintext) plaintext.fill(0); }
  }
  async function signRecovery(challenge, pem, fingerprint) {
    const message = challengeMessage(challenge);
    if (challenge.recipientFingerprint !== fingerprint) throw new Error('Recovery recipient mismatch');
    if (Date.parse(challenge.expiresAt) <= Date.now() || Date.parse(challenge.expiresAt) > Date.now() + 15 * 60000) throw new Error('Recovery challenge expired or invalid');
    const key = await recipientKey(pem, fingerprint, 'RSA-PSS', ['sign']);
    return { challenge, signature: base64(await subtle.sign({ name: 'RSA-PSS', saltLength: 32 }, key, encoder.encode(message))) };
  }
  const api = { openEnvelope, signRecovery, challengeMessage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FirstOwnerRecipient = api;
})(globalThis);
