const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const knex = require('knex');
const { migratePristineProductionDatabase } = require('./production-release-operator');
const { initializeCleanRelease, inspectCleanRelease } = require('./initialize-clean-release');
const { bootstrapFirstOwner } = require('./bootstrap-first-owner');
const { createRecoveryChallenge, recoverFirstOwner } = require('./recover-first-owner');
const { openEnvelope, signRecovery } = require('./first-owner-recipient');
const { assertProductionDatabaseTarget } = require('./production-database-guard');

function requiredEnvironment(environment = process.env) {
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD']) {
    if (typeof environment[key] !== 'string') throw new Error(`Missing local PostgreSQL operator prerequisite: ${key}`);
  }
  if (environment.ALLOW_DISPOSABLE_DB_VERIFICATION !== 'true') {
    throw new Error('Explicit ALLOW_DISPOSABLE_DB_VERIFICATION=true is required');
  }
  return environment;
}

function productionEnvironment(base, database, action) {
  const clean = {
    NODE_ENV: 'production',
    CLASS_DENT_ENVIRONMENT: 'production',
    CLASS_DENT_OPERATOR_ACTION: action,
    DB_HOST: base.DB_HOST,
    DB_PORT: base.DB_PORT,
    DB_USER: base.DB_USER,
    DB_PASSWORD: base.DB_PASSWORD,
    DB_NAME: database,
    CLASS_DENT_PRODUCTION_DATABASE: database,
    CLASS_DENT_PRODUCTION_DATABASE_USER: base.DB_USER,
  };
  return clean;
}

function connection(environment, database) {
  return {
    host: environment.DB_HOST,
    port: Number(environment.DB_PORT),
    user: environment.DB_USER,
    password: environment.DB_PASSWORD,
    database,
  };
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function verifyCompiledManualProductionRuntime(base, database, privateRoot, db, verification) {
  const serverPath = path.join(__dirname, '../dist/src/server.js');
  if (!fs.existsSync(serverPath)) throw new Error('Compiled backend artifact is required before the production runtime gate');
  const port = await availablePort();
  const child = spawn(process.execPath, [serverPath], {
    cwd: path.join(__dirname, '..'),
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production', CLASS_DENT_ENVIRONMENT: 'production', APP_VERSION: 'synthetic-production-rehearsal',
      HOST: '127.0.0.1', PORT: String(port), TRUST_PROXY: 'true', AUTH_APP_URL: 'https://clinic.example.invalid',
      AUTH_EMAIL_DELIVERY_MODE: 'MANUAL_ONLY', CLINIC_ACCESS_ALLOWED_IPS: '127.0.0.1', PRIVATE_STORAGE_ROOT: privateRoot,
      PAYMENT_GATEWAY_ENABLED: 'false', ALLOW_UNSCANNED_DOCUMENT_UPLOADS: 'false',
      DB_HOST: base.DB_HOST, DB_PORT: base.DB_PORT, DB_NAME: database, DB_USER: base.DB_USER, DB_PASSWORD: base.DB_PASSWORD,
      DB_POOL_MIN: '0', DB_POOL_MAX: '2', JWT_ACCESS_SECRET: crypto.randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'), FINANCE_EVIDENCE_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
    },
  });
  try {
    let response;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (child.exitCode !== null) break;
      try { response = await fetch(`http://127.0.0.1:${port}/api/health`); if (response.ok) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(child.exitCode, null, 'Compiled production server exited before health verification');
    assert.equal(response?.status, 200);

    const jsonRequest = async (pathname, body, accessToken) => {
      const result = await fetch(`http://127.0.0.1:${port}${pathname}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify(body),
      });
      const payload = result.status === 204 ? null : await result.json();
      return { result, payload };
    };
    const initialLogin = await jsonRequest('/api/auth/login', {
      identifier: 'mixed.owner',
      password: verification.temporaryPassword,
    });
    assert.equal(initialLogin.result.status, 200);
    assert.equal(initialLogin.payload.data.user.username, 'mixed.owner');
    assert.equal(initialLogin.payload.data.user.mustChangePassword, true);

    const changed = await jsonRequest('/api/auth/change-password', {
      currentPassword: verification.temporaryPassword,
      newPassword: verification.finalPassword,
    }, initialLogin.payload.data.accessToken);
    assert.equal(changed.result.status, 204);

    const completedLogin = await jsonRequest('/api/auth/login', {
      identifier: 'mixed.owner',
      password: verification.finalPassword,
    });
    assert.equal(completedLogin.result.status, 200);
    assert.equal(completedLogin.payload.data.user.mustChangePassword, false);

    const countRows = async () => {
      const counts = {};
      for (const table of ['users', 'employees', 'user_branches', 'employee_branches', 'auth_invitations', 'password_reset_tokens']) {
        counts[table] = Number((await db(table).count({ count: '*' }).first()).count);
      }
      return counts;
    };
    const beforeDuplicate = await countRows();
    const duplicate = await jsonRequest('/api/employees', {
      fullName: 'Synthetic Duplicate Username',
      username: 'mixed.owner',
      email: null,
      roleIds: [verification.staffRoleId],
      accessBranchIds: [verification.branchId],
      workBranchIds: [verification.branchId],
      onboardingMethod: 'TEMPORARY_PASSWORD',
    }, completedLogin.payload.data.accessToken);
    assert.equal(duplicate.result.status, 409);
    assert.equal(duplicate.payload.error.code, 'AUTH_USER_EXISTS');
    assert.deepEqual(await countRows(), beforeDuplicate);

    const ownerStillAvailable = await jsonRequest('/api/auth/login', {
      identifier: 'mixed.owner',
      password: verification.finalPassword,
    });
    assert.equal(ownerStillAvailable.result.status, 200);
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => { child.once('exit', resolve); setTimeout(resolve, 2_000); });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

async function main(environment = process.env) {
  let phase = 'prerequisites';
  const base = requiredEnvironment(environment);
  const suffix = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const database = `class_dent_production_rehearsal_${suffix}`;
  const maintenanceDatabase = base.MAINTENANCE_DB_NAME || 'postgres';
  const maintenance = knex({ client: 'pg', connection: connection(base, maintenanceDatabase), pool: { min: 0, max: 1 } });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'class-dent-production-operator-'));
  fs.chmodSync(directory, 0o700);
  let created = false;
  try {
    phase = 'create-database';
    await maintenance.raw('CREATE DATABASE ??', [database]);
    created = true;
    const db = knex({ client: 'pg', connection: connection(base, database), pool: { min: 0, max: 1 } });
    try {
      phase = 'migrate';
      const migrated = await migratePristineProductionDatabase(db, productionEnvironment(base, database, 'MIGRATE'));
      assert.equal(migrated.migrationsApplied, 90);
      await assert.rejects(
        () => migratePristineProductionDatabase(db, productionEnvironment(base, database, 'MIGRATE')),
        /brand-new empty public schema/,
      );

      phase = 'initialize';
      const initializeEnvironment = productionEnvironment(base, database, 'INITIALIZE');
      const verifyInitialize = (target) => assertProductionDatabaseTarget(target, initializeEnvironment, 'INITIALIZE');
      const initialized = await initializeCleanRelease(db, {
        verified: true,
        approvalReference: 'SYNTHETIC-PRODUCTION-REHEARSAL',
        clinic: { name: 'Synthetic Production Rehearsal Clinic', code: 'SYNTHETIC_REHEARSAL', timezone: 'Africa/Cairo' },
        branches: [{ name: 'Synthetic Rehearsal Branch', code: 'SYNTHETIC_BRANCH' }],
      }, initializeEnvironment, verifyInitialize);
      assert.equal(initialized.migrationCount, 90);
      assert.equal(initialized.zeroBusinessData, true);
      await assert.rejects(
        () => initializeCleanRelease(db, {
          verified: true,
          approvalReference: 'SYNTHETIC-DUPLICATE',
          clinic: { name: 'Duplicate Clinic', code: 'DUPLICATE_CLINIC', timezone: 'Africa/Cairo' },
          branches: [{ name: 'Duplicate Branch', code: 'DUPLICATE_BRANCH' }],
        }, initializeEnvironment, verifyInitialize),
        /Clean release rejected|duplicate|nonempty/i,
      );

      phase = 'bootstrap-owner';
      const clinic = await db('clinics').first('id');
      const branch = await db('branches').first('id');
      const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
      const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
      const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' });
      const fingerprint = crypto.createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
      const handoff = path.join(directory, 'first-owner.encrypted.json');
      const bootstrapEnvironment = productionEnvironment(base, database, 'BOOTSTRAP_OWNER');
      const verifyBootstrap = (target) => assertProductionDatabaseTarget(target, bootstrapEnvironment, 'BOOTSTRAP_OWNER');
      const bootstrapped = await bootstrapFirstOwner(db, {
        verified: true,
        identityVerified: true,
        publicKeyOwnershipVerified: true,
        approvalReference: 'SYNTHETIC-FIRST-OWNER-REHEARSAL',
        clinicId: clinic.id,
        branchIds: [branch.id],
        name: 'Synthetic First Owner',
        username: 'Mixed.Owner',
        email: null,
        publicKeyFingerprint: fingerprint,
      }, publicKey, handoff, bootstrapEnvironment, verifyBootstrap);
      assert.equal(bootstrapped.staffAccountsCreated, 1);
      assert.equal(fs.statSync(handoff).mode & 0o777, 0o600);
      const encryptedText = fs.readFileSync(handoff, 'utf8');
      assert.equal(encryptedText.includes('mixed.owner'), false);
      const firstCredential = await openEnvelope(JSON.parse(encryptedText), privateKey, fingerprint);
      assert.equal(firstCredential.email, null);
      assert.equal(firstCredential.username, 'mixed.owner');
      const owner = await db('users').first('id', 'username', 'must_change_password', 'onboarding_method', 'status', 'email');
      assert.deepEqual({ username: owner.username, mustChangePassword: owner.must_change_password, onboardingMethod: owner.onboarding_method, status: owner.status, email: owner.email }, {
        username: 'mixed.owner', mustChangePassword: true, onboardingMethod: 'TEMPORARY_PASSWORD', status: 'ACTIVE', email: null,
      });
      await assert.rejects(
        () => bootstrapFirstOwner(db, {
          verified: true,
          identityVerified: true,
          publicKeyOwnershipVerified: true,
          approvalReference: 'SYNTHETIC-DUPLICATE-OWNER',
          clinicId: clinic.id,
          branchIds: [branch.id],
          name: 'Synthetic Duplicate Owner',
          username: `synthetic.duplicate.${suffix}`,
          email: null,
          publicKeyFingerprint: fingerprint,
        }, publicKey, path.join(directory, 'duplicate.encrypted.json'), bootstrapEnvironment, verifyBootstrap),
        /existing|empty|zero/i,
      );
      assert.equal(Number((await db('users').count({ count: '*' }).first()).count), 1);

      phase = 'recovery';
      const challengePath = path.join(directory, 'recovery-challenge.json');
      const challengeEnvironment = productionEnvironment(base, database, 'RECOVERY_CHALLENGE');
      const verifyChallenge = (target) => assertProductionDatabaseTarget(target, challengeEnvironment, 'RECOVERY_CHALLENGE');
      await createRecoveryChallenge(db, owner.id, publicKey, challengePath, challengeEnvironment, verifyChallenge);
      const signed = await signRecovery(JSON.parse(fs.readFileSync(challengePath, 'utf8')), privateKey, fingerprint);
      const recoveryPath = path.join(directory, 'recovered-owner.encrypted.json');
      const recoveryEnvironment = productionEnvironment(base, database, 'RECOVER_OWNER');
      const verifyRecovery = (target) => assertProductionDatabaseTarget(target, recoveryEnvironment, 'RECOVER_OWNER');
      const recovered = await recoverFirstOwner(db, signed, publicKey, recoveryPath, 'SYNTHETIC-RECOVERY-REHEARSAL', recoveryEnvironment, verifyRecovery);
      assert.equal(recovered.credentialReissued, true);
      const recoveredCredential = await openEnvelope(JSON.parse(fs.readFileSync(recoveryPath, 'utf8')), privateKey, fingerprint);
      assert.equal(recoveredCredential.email, null);
      assert.equal(recoveredCredential.username, 'mixed.owner');
      assert.notEqual(recoveredCredential.temporaryPassword, firstCredential.temporaryPassword);
      await assert.rejects(
        () => recoverFirstOwner(db, signed, publicKey, path.join(directory, 'replay.encrypted.json'), 'SYNTHETIC-RECOVERY-REPLAY', recoveryEnvironment, verifyRecovery),
        /changed|consumed|generation/i,
      );
      phase = 'compiled-production-runtime';
      const staffRole = await db('roles').where({ clinic_id: clinic.id, code: 'RECEPTION' }).first('id');
      await verifyCompiledManualProductionRuntime(base, database, directory, db, {
        temporaryPassword: recoveredCredential.temporaryPassword,
        finalPassword: 'Synthetic final password crosses quiet mountains 2026!',
        branchId: branch.id,
        staffRoleId: staffRole.id,
      });
      assert.equal((await inspectCleanRelease(db)).migrationCount, 90);
      phase = 'final-verification';
      console.log(JSON.stringify({
        passed: true,
        migrations: migrated.migrationsApplied,
        initializedReferenceConfiguration: true,
        zeroBusinessData: true,
        firstOwnerBootstrap: true,
        duplicateBootstrapRejected: true,
        encryptedHandoff: true,
        protectedRecovery: true,
        recoveryReplayRejected: true,
        compiledManualProductionRuntime: true,
        usernameCollisionP1Closed: true,
      }));
    } finally {
      await db.destroy();
    }
  } catch (error) {
    error.operationPhase = phase;
    throw error;
  } finally {
    if (created) {
      await maintenance.raw('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ? AND pid <> pg_backend_pid()', [database]);
      await maintenance.raw('DROP DATABASE ??', [database]);
    }
    await maintenance.destroy();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Isolated production operator gate failed during ${error.operationPhase || 'unknown phase'} without printing database credentials or generated identity secrets.`);
    process.exitCode = 1;
  });
}

module.exports = { productionEnvironment, requiredEnvironment, main };
