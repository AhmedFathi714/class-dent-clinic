const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const deployment = path.resolve(__dirname, '../../deployment/hostinger');

test('Nginx serves only public frontend assets and overwrites forwarded client identity', () => {
  const nginx = fs.readFileSync(path.join(deployment, 'class-dent.nginx.conf'), 'utf8');
  assert.match(nginx, /root \/var\/www\/class-dent\/current;/);
  assert.match(nginx, /proxy_pass http:\/\/127\.0\.0\.1:3003;/);
  assert.match(nginx, /proxy_set_header X-Forwarded-For \$remote_addr;/);
  assert.doesNotMatch(nginx, /proxy_add_x_forwarded_for|\/opt\/class-dent|\/etc\/class-dent|\/var\/lib\/class-dent/);
  assert.match(nginx, /ssl_certificate/);
});

test('systemd isolates the backend identity, secrets and writable private storage', () => {
  const unit = fs.readFileSync(path.join(deployment, 'class-dent-backend.service'), 'utf8');
  assert.match(unit, /^User=classdent$/m);
  assert.match(unit, /^Group=classdent$/m);
  assert.match(unit, /^EnvironmentFile=\/etc\/class-dent\/backend\.env$/m);
  assert.match(unit, /^WorkingDirectory=\/opt\/class-dent\/releases\/current\/backend$/m);
  assert.match(unit, /^NoNewPrivileges=true$/m);
  assert.match(unit, /^ProtectSystem=strict$/m);
  assert.match(unit, /^ReadWritePaths=\/var\/lib\/class-dent\/private$/m);
  assert.match(unit, /^UMask=0077$/m);
});

test('operator runbook keeps www-data away from backend and secret paths', () => {
  const runbook = fs.readFileSync(path.join(deployment, 'README.md'), 'utf8');
  assert.match(runbook, /\/opt\/class-dent.*root:classdent.*0750/);
  assert.match(runbook, /\/etc\/class-dent\/backend\.env.*root:classdent.*0640/);
  assert.match(runbook, /\/var\/lib\/class-dent\/private.*classdent:classdent.*0700/);
  assert.match(runbook, /www-data.*must not/i);
  assert.match(runbook, /22\.22\.1/);
});
