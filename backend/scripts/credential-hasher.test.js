const assert = require('node:assert/strict');
const { test } = require('node:test');

test('production JavaScript credential hasher writes the application scrypt format', async () => {
  const { hashPassword, comparePassword } = require('./credential-hasher');
  const password = 'Synthetic operator passphrase 2026!';
  const hash = await hashPassword(password);
  assert.match(hash, /^\$scrypt\$v=1\$N=131072,r=8,p=1\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await comparePassword(password, hash), true);
  assert.equal(await comparePassword('wrong password', hash), false);
});
