require('dotenv').config()

const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')

const migration73 = '202610290001_supplier_payments_daily_cash.js'
const migration74 = '202610290002_supplier_payment_safety.js'
const quoteIdentifier = (value) => `"${value.replaceAll('"', '""')}"`

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Supplier upgrade rehearsal cannot run in production')
  if (process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Set ALLOW_TEST_DB_RESET=true')
  const databaseName = `class_dent_supplier_upgrade_${Date.now()}_${randomBytes(4).toString('hex')}_test`
  const environment = {
    ...process.env,
    NODE_ENV: 'test',
    RUN_DB_INTEGRATION: 'true',
    ALLOW_TEST_DB_RESET: 'true',
    DB_NAME: databaseName,
    TEST_DATABASE_NAME: databaseName,
    DEV_OWNER_PASSWORD: 'SyntheticOwnerPassword1!',
    DEV_RECEPTION_PASSWORD: 'SyntheticReceptionPassword1!',
    DEV_TEAM_PASSWORD: 'SyntheticTeamPassword1!',
  }
  assertSafeTestDatabase(environment)
  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' })
  let database
  let created = false
  try {
    await admin.connect()
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`)
    created = true
    database = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database: databaseName }, pool: { min: 0, max: 4 } })
    const migrationNames = fs.readdirSync(path.resolve(__dirname, '../database/migrations')).filter((name) => name.endsWith('.js')).sort()
    if (migrationNames.at(-2) !== migration73 || migrationNames.at(-1) !== migration74 || migrationNames.length !== 74) throw new Error('Expected supplier migrations 73 and 74 at the end of the migration chain')
    for (const migrationName of migrationNames.slice(0, -2)) await database.migrate.up({ name: migrationName })
    Object.assign(process.env, environment)
    await database.seed.run()
    const clinic = await database('clinics').where({ code: 'CLASS_DENT' }).first()
    const branch = await database('branches').where({ clinic_id: clinic.id, code: 'MAIN' }).first()
    const owner = await database('users').where({ clinic_id: clinic.id, username: 'owner' }).first()
    const [supplier] = await database('suppliers').insert({ clinic_id: clinic.id, name: 'Legacy supplier upgrade fixture' }).returning('*')
    const [invoice] = await database('supplier_invoices').insert({ clinic_id: clinic.id, supplier_id: supplier.id, invoice_number: 'LEGACY-INV-1', invoice_date: '2026-10-01', amount: '200.00', idempotency_key: 'legacy-invoice-upgrade', created_by: owner.id }).returning('*')
    const [payment] = await database('supplier_payments').insert({ clinic_id: clinic.id, supplier_id: supplier.id, amount: '150.00', method: 'CASH', reference: 'legacy payment', idempotency_key: 'legacy-payment-upgrade', created_by: owner.id }).returning('*')
    await database.migrate.up({ name: migration73 })
    const [upgradedInvoice, upgradedPayment, history] = await Promise.all([
      database('supplier_invoices').where({ id: invoice.id }).first(),
      database('supplier_payments').where({ id: payment.id }).first(),
      database('knex_migrations').select('name').orderBy('id'),
    ])
    if (history.length !== 73 || history.at(-1)?.name !== migration73) throw new Error('Upgrade did not reach migration 73')
    for (const row of [upgradedInvoice, upgradedPayment]) {
      if (!row || row.record_origin !== 'LEGACY_UNRECONCILED' || row.branch_id !== null || row.internal_reference !== null) throw new Error('Legacy supplier history was not preserved safely')
    }
    const [erpPayment] = await database('supplier_payments').insert({
      clinic_id: clinic.id,
      supplier_id: supplier.id,
      branch_id: branch.id,
      amount: '25.00',
      method: 'BANK_TRANSFER',
      payment_date: '2026-10-29',
      business_date: '2026-10-29',
      internal_reference: `SPY-${randomBytes(4).toString('hex')}`,
      external_reference: 'UPGRADE-EVIDENCE-001',
      idempotency_key: 'upgrade-erp-payment-evidence',
      created_by: owner.id,
      record_origin: 'ERP_V1',
    }).returning('*')
    await database.migrate.up({ name: migration74 })
    const evidenceClaim = await database('supplier_payment_evidence_claims').where({ supplier_payment_id: erpPayment.id }).first()
    if (!evidenceClaim || evidenceClaim.normalized_reference !== 'UPGRADE-EVIDENCE-001') throw new Error('Migration 74 did not preserve and claim existing ERP payment evidence')
    await database.migrate.latest()
    const finalHistory = await database('knex_migrations').count({ count: '*' }).first()
    if (Number(finalHistory.count) !== 74) throw new Error('Supplier migrations were not idempotent through Knex history')
    console.log(JSON.stringify({ fromMigration: 72, throughMigration: 73, toMigration: 74, legacyInvoicePreserved: true, legacyPaymentPreserved: true, evidenceClaimBackfilled: true, legacyRowsExcludedFromCanonicalCash: true, persistentDatabaseChanged: false }, null, 2))
  } finally {
    if (database) await database.destroy()
    if (created) {
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName])
      await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`)
    }
    await admin.end().catch(() => undefined)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Supplier upgrade rehearsal failed')
  process.exitCode = 1
})
