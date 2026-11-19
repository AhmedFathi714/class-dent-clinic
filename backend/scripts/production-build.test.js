const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { before, test } = require('node:test');

const backend = path.resolve(__dirname, '..');
const frontend = path.resolve(backend, '../frontend');
const dist = path.join(backend, 'dist');
const forbiddenPath = /(?:\.(?:test|spec)\.[^/]+$|(?:^|\/)(?:__tests__|__fixtures__|fixtures?|test-utils|test-helpers|coverage|playwright-report|test-results|qa-artifacts)(?:\/|$)|(?:^|\/)test-message-sink\.[^/]+$|\.(?:sql|dump|bak|pem|key)$|(?:^|\/)\.env(?:\.|$))/i;

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(directory, entry.name);
    assert.equal(entry.isSymbolicLink(), false, 'Artifact/source scan refuses symbolic links');
    return entry.isDirectory() ? files(name) : [name];
  });
}

// Extract likely synthetic credentials from test literals in memory. Never report
// the values, even on failure. The deployed bytes, not source exclusions, are tested.
function syntheticCredentials() {
  const values = new Set();
  for (const root of [path.join(backend, 'src'), path.join(frontend, 'src'), path.join(frontend, 'e2e'), path.join(backend, 'scripts')]) {
    for (const name of files(root).filter((file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file))) {
      for (const line of fs.readFileSync(name, 'utf8').split('\n')) {
        if (!/password|secret|token/i.test(line)) continue;
        for (const match of line.matchAll(/(['"])([^'"\r\n]+)\1/g)) {
          const value = match[2];
          if (value.length >= 10 && !/\s|:\/\//.test(value)
            && /[a-z]/i.test(value) && /\d/.test(value) && /[^a-z0-9]/i.test(value)) values.add(value);
        }
      }
    }
  }
  assert.ok(values.size > 0, 'Synthetic credential scan must have real test literals to check');
  return [...values];
}

function scan(directory, credentials) {
  const artifactFiles = files(directory);
  const report = { files: artifactFiles.length, forbiddenPaths: 0, credentialFiles: 0, privateKeyFiles: 0, databaseDumpFiles: 0 };
  for (const file of artifactFiles) {
    if (forbiddenPath.test(path.relative(directory, file))) report.forbiddenPaths += 1;
    const content = fs.readFileSync(file).toString('utf8');
    if (credentials.some((credential) => content.includes(credential))) report.credentialFiles += 1;
    if (/-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----/.test(content)) report.privateKeyFiles += 1;
    if (/PostgreSQL database dump|^COPY public\./m.test(content)) report.databaseDumpFiles += 1;
  }
  return report;
}

function build(directory) {
  const result = spawnSync('npm', ['run', 'build'], { cwd: directory, encoding: 'utf8', timeout: 120_000 });
  // Compiler diagnostics may contain source credential literals, so only expose status.
  assert.equal(result.status, 0, `${path.basename(directory)} production build failed (output withheld)`);
}

let credentials;
before(() => {
  if (fs.existsSync(dist)) assert.equal(fs.lstatSync(dist).isSymbolicLink(), false);
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'obsolete-build-output.txt'), 'stale build sentinel');
  credentials = syntheticCredentials();
  build(backend);
  build(frontend);
});

test('backend deployable output excludes tests, fixtures, test utilities and known synthetic credentials', (t) => {
  const report = scan(dist, credentials);
  t.diagnostic(JSON.stringify({ backend: report, syntheticCredentialCandidates: credentials.length }));
  assert.ok(fs.existsSync(path.join(dist, 'src/server.js')));
  assert.ok(report.files > 0);
  assert.equal(report.forbiddenPaths, 0);
  assert.equal(report.credentialFiles, 0);
  assert.equal(report.privateKeyFiles, 0);
  assert.equal(report.databaseDumpFiles, 0);
});

test('production rebuild removes stale output from earlier compilation', () => {
  assert.equal(fs.existsSync(path.join(dist, 'obsolete-build-output.txt')), false);
});

test('compiled application imports all route dependencies and serves health without database access', () => {
  const program = `
    const assert = require('node:assert/strict');
    const app = require('./dist/src/app').default;
    const { db } = require('./dist/src/shared/database/knex');
    const request = require('supertest');
    request(app).get('/api/health').then((response) => {
      assert.equal(response.status, 200);
      assert.equal(response.body.status, 'ok');
    }).finally(() => db.destroy()).catch(() => { process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['-e', program], {
    cwd: backend, encoding: 'utf8', timeout: 30_000,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'test', DB_NAME: 'production_artifact_smoke_test',
      DB_HOST: '127.0.0.1', DB_PORT: '1', DB_USER: 'artifact_smoke', DB_PASSWORD: randomBytes(32).toString('hex'),
      DB_POOL_MIN: '0', DB_POOL_MAX: '1', DOTENV_CONFIG_PATH: path.join(os.tmpdir(), `absent-artifact-env-${randomBytes(16).toString('hex')}`),
      JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
    },
  });
  assert.equal(result.status, 0, 'Compiled app health smoke failed (output withheld)');
});

test('frontend deployable output excludes tests, fixtures and known synthetic credentials', (t) => {
  const report = scan(path.join(frontend, 'dist'), credentials);
  t.diagnostic(JSON.stringify({ frontend: report }));
  assert.ok(fs.existsSync(path.join(frontend, 'dist/index.html')));
  assert.ok(report.files > 0);
  assert.equal(report.forbiddenPaths, 0);
  assert.equal(report.credentialFiles, 0);
  assert.equal(report.privateKeyFiles, 0);
  assert.equal(report.databaseDumpFiles, 0);
});

test('build refuses a symlinked output directory and preserves the external target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'class-dent-build-safety-'));
  try {
    const project = path.join(root, 'backend');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(path.join(project, 'scripts'), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'preserve.txt'), 'protected outside output');
    fs.copyFileSync(path.join(__dirname, 'build-production.js'), path.join(project, 'scripts/build-production.js'));
    fs.symlinkSync(outside, path.join(project, 'dist'), 'dir');
    const result = spawnSync(process.execPath, ['scripts/build-production.js'], { cwd: project, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing.*dist/);
    assert.equal(fs.readFileSync(path.join(outside, 'preserve.txt'), 'utf8'), 'protected outside output');
    assert.ok(fs.lstatSync(path.join(project, 'dist')).isSymbolicLink());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
