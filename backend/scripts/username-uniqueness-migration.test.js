const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, test } = require('node:test');
const knex = require('knex');

const enabled = process.env.RUN_USERNAME_UNIQUENESS_MIGRATION === 'true';
const mode = process.env.USERNAME_MIGRATION_SCENARIO;
const db = enabled ? knex({
  client: 'pg',
  connection: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  },
  pool: { min: 0, max: 2 },
}) : null;

after(async () => { if (db) await db.destroy(); });

async function clinic(code) {
  const id = randomUUID();
  await db('clinics').insert({ id, name: `Synthetic ${code}`, code });
  return id;
}

async function user(clinicId, username) {
  const id = randomUUID();
  await db('users').insert({
    id,
    clinic_id: clinicId,
    username,
    display_name: 'Synthetic Username Migration User',
    password_hash: 'synthetic-not-a-real-hash',
    status: 'ACTIVE',
  });
  return id;
}

test('Migration 90 upgrades distinct legacy identities without rewriting them and enforces global lower(username)', { skip: !enabled || mode !== 'CLEAN' }, async () => {
  const migration = require('../database/migrations/202611200001_global_username_uniqueness');
  const clinicA = await clinic(`USERNAME_A_${randomUUID().slice(0, 8)}`);
  const clinicB = await clinic(`USERNAME_B_${randomUUID().slice(0, 8)}`);
  const mixedId = await user(clinicA, 'Mixed.Owner');
  const distinctId = await user(clinicB, 'distinct.owner');

  await db.transaction((transaction) => migration.up(transaction));

  assert.deepEqual(await db('users').whereIn('id', [mixedId, distinctId]).orderBy('id').select('id', 'username'), [
    { id: [mixedId, distinctId].sort()[0], username: [mixedId, distinctId].sort()[0] === mixedId ? 'Mixed.Owner' : 'distinct.owner' },
    { id: [mixedId, distinctId].sort()[1], username: [mixedId, distinctId].sort()[1] === mixedId ? 'Mixed.Owner' : 'distinct.owner' },
  ]);
  await assert.rejects(
    () => user(clinicB, 'mixed.owner'),
    (error) => error?.code === '23505' && error?.constraint === 'users_username_global_unique_idx',
  );
});

test('Migration 90 rejects legacy case-insensitive collisions before changing constraints', { skip: !enabled || mode !== 'COLLISION' }, async () => {
  const migration = require('../database/migrations/202611200001_global_username_uniqueness');
  const clinicA = await clinic(`COLLISION_A_${randomUUID().slice(0, 8)}`);
  const clinicB = await clinic(`COLLISION_B_${randomUUID().slice(0, 8)}`);
  await user(clinicA, 'Mixed.Owner');
  await user(clinicB, 'mixed.owner');

  await assert.rejects(() => db.transaction((transaction) => migration.up(transaction)), /legacy case-insensitive username collision/i);
  const constraints = await db.raw("SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_clinic_username_unique'");
  const indexes = await db.raw("SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'users_username_global_unique_idx'");
  assert.equal(constraints.rows.length, 1);
  assert.equal(indexes.rows.length, 0);
  assert.equal(Number((await db('users').count({ count: '*' }).first()).count), 2);
});
