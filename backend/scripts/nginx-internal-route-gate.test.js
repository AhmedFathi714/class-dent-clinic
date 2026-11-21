const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const os = require('node:os');

const repositoryRoot = path.resolve(__dirname, '../..');
const reviewedConfig = path.join(repositoryRoot, 'deployment/hostinger/class-dent.nginx.conf');
const nginxBinary = process.env.NGINX_BINARY || '/opt/homebrew/opt/nginx/bin/nginx';

function secondServerBlock(source) {
  const start = source.indexOf('server {', source.indexOf('server {') + 1);
  if (start < 0) throw new Error('Reviewed Nginx config must contain the HTTPS application server');
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error('Reviewed Nginx application server block is incomplete');
}

function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
}

function stopServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

function request(port, requestPath, token) {
  return new Promise((resolve, reject) => {
    const headers = token ? { 'x-internal-metrics-token': token } : {};
    const outgoing = http.request({ host: '127.0.0.1', port, path: requestPath, headers }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    outgoing.once('error', reject);
    outgoing.end();
  });
}

async function waitForNginx(port) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await request(port, '/login');
      return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for temporary Nginx');
}

test('Nginx denies every normalized case variant of the internal segment before proxying', async () => {
  assert.equal(fs.existsSync(nginxBinary), true, `Set NGINX_BINARY to a real Nginx binary; missing ${nginxBinary}`);
  const source = fs.readFileSync(reviewedConfig, 'utf8');
  assert.match(source, /location\s+~\*\s+\^\/api\/internal\(\?:\/\|\$\)\s*\{\s*return 404;\s*\}/);
  assert.doesNotMatch(source, /location\s+(?:=|\^~)\s+\/api\/internal/);
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'class-dent-nginx-route-gate-'));
  const publicRoot = path.join(temporaryRoot, 'public');
  fs.mkdirSync(publicRoot);
  fs.writeFileSync(path.join(publicRoot, 'index.html'), 'synthetic public shell');

  let upstreamRequests = 0;
  const upstream = http.createServer((incoming, response) => {
    upstreamRequests += 1;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ path: incoming.url }));
  });
  const upstreamPort = await listen(upstream);

  const portProbe = http.createServer();
  const nginxPort = await listen(portProbe);
  await stopServer(portProbe);

  const applicationServer = secondServerBlock(source)
    .replace('listen 443 ssl http2;', `listen 127.0.0.1:${nginxPort};`)
    .replace(/^\s*listen \[::\]:443 ssl http2;\s*$/m, '')
    .replace('__CLASS_DENT_DOMAIN__', 'localhost')
    .replace(/^\s*ssl_certificate(?:_key)? .*;\s*$/gm, '')
    .replace(/^\s*ssl_protocols .*;\s*$/gm, '')
    .replace(/^\s*ssl_session_tickets .*;\s*$/gm, '')
    .replace('root /var/www/class-dent/current;', `root ${publicRoot};`)
    .replace('proxy_pass http://127.0.0.1:3003;', `proxy_pass http://127.0.0.1:${upstreamPort};`);
  const testConfig = [
    'worker_processes 1;',
    `pid ${path.join(temporaryRoot, 'nginx.pid')};`,
    'error_log stderr notice;',
    'events { worker_connections 64; }',
    `http { access_log off; ${applicationServer} }`,
  ].join('\n');
  const configPath = path.join(temporaryRoot, 'nginx.conf');
  fs.writeFileSync(configPath, testConfig);

  const syntax = spawnSync(nginxBinary, ['-t', '-p', temporaryRoot, '-c', configPath], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  const nginx = spawn(nginxBinary, ['-p', temporaryRoot, '-c', configPath, '-g', 'daemon off;'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let nginxErrors = '';
  nginx.stderr.on('data', (chunk) => { nginxErrors += chunk.toString(); });

  try {
    await waitForNginx(nginxPort);
    assert.equal(await request(nginxPort, '/api/auth/login'), 200);
    assert.equal(await request(nginxPort, '/api/internality'), 200);
    const beforeInternalRequests = upstreamRequests;
    const internalTargets = [
      '/api/internal',
      '/api/internal/',
      '/api/internal/metrics',
      '/api/Internal/metrics',
      '/API/INTERNAL/metrics?format=prometheus',
      '/api/%69nternal/metrics',
      '/api/internal%2Fmetrics',
      '/api//Internal///metrics',
      '/api/public/../internal/metrics',
      '/api/public/%2e%2e/INTERNAL/metrics',
    ];
    for (const target of internalTargets) {
      assert.equal(await request(nginxPort, target), 404, target);
      assert.equal(await request(nginxPort, target, 'synthetic-valid-looking-internal-token'), 404, `${target} with token`);
    }
    assert.equal(upstreamRequests, beforeInternalRequests, 'internal requests must never reach the upstream');
  } finally {
    nginx.kill('SIGTERM');
    await new Promise((resolve) => { nginx.once('exit', resolve); setTimeout(resolve, 2_000); });
    if (nginx.exitCode === null) nginx.kill('SIGKILL');
    await stopServer(upstream);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
  assert.equal(nginxErrors.includes('[emerg]'), false, nginxErrors);
});
