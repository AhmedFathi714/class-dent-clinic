const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Resolve from this script, never a caller-supplied output path or working directory.
const backend = fs.realpathSync(path.join(__dirname, '..'));
const output = path.join(backend, 'dist');
try {
  const existing = fs.lstatSync(output, { throwIfNoEntry: false });
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
    throw new Error('Refusing to clean dist: output must be a real directory');
  }
  fs.rmSync(output, { recursive: true, force: true });
  const result = spawnSync(path.join(backend, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.build.json'], {
    cwd: backend,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Production build failed');
  process.exitCode = 1;
}
