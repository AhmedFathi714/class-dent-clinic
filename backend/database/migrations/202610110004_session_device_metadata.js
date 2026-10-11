/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.alterTable('auth_sessions', (table) => {
    table.text('user_agent').nullable()
    table.string('ip_address', 64).nullable()
    table.timestamp('last_active_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
    table.index(['user_id', 'revoked_at', 'last_active_at'], 'auth_sessions_active_user_idx')
  })
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable('auth_sessions', (table) => {
    table.dropIndex(['user_id', 'revoked_at', 'last_active_at'], 'auth_sessions_active_user_idx')
    table.dropColumn('last_active_at')
    table.dropColumn('ip_address')
    table.dropColumn('user_agent')
  })
}
