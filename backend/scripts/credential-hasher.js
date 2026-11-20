const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');

const HASH_PREFIX = '$scrypt$v=1$N=131072,r=8,p=1$';
const SCRYPT_OPTIONS = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };

function deriveKey(password, salt) {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, 64, SCRYPT_OPTIONS, (error, key) => error ? reject(error) : resolve(key));
  });
}

async function hashPassword(password) {
  if (typeof password !== 'string' || /[\uD800-\uDFFF]/u.test(password)) throw new Error('Password must contain valid Unicode characters');
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  return `${HASH_PREFIX}${salt.toString('hex')}$${key.toString('hex')}`;
}

async function comparePassword(password, passwordHash) {
  if (typeof password !== 'string' || typeof passwordHash !== 'string' || !passwordHash.startsWith(HASH_PREFIX) || /[\uD800-\uDFFF]/u.test(password)) return false;
  const match = /^([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(passwordHash.slice(HASH_PREFIX.length));
  if (!match) return false;
  const actual = await deriveKey(password, Buffer.from(match[1], 'hex'));
  return timingSafeEqual(actual, Buffer.from(match[2], 'hex'));
}

module.exports = { hashPassword, comparePassword };
