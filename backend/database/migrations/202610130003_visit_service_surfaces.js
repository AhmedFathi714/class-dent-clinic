exports.up = async function up(knex) {
  await knex.schema.alterTable("visit_service_lines", (table) => {
    table.specificType("surfaces", "text[]").notNullable().defaultTo("{}");
  });
  await knex.raw(`ALTER TABLE visit_service_lines ADD CONSTRAINT visit_service_lines_surfaces_check CHECK (surfaces <@ ARRAY['MESIAL','DISTAL','OCCLUSAL','BUCCAL','LINGUAL']::text[])`);
};

exports.down = async function down(knex) {
  await knex.raw("ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_surfaces_check");
  await knex.schema.alterTable("visit_service_lines", (table) => table.dropColumn("surfaces"));
};
