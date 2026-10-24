exports.up = async function up(knex) {
  await knex.schema.alterTable("expenses", (table) => {
    table.string("paid_to", 160);
  });
  await knex("expenses").whereNull("paid_to").update({ paid_to: "غير محدد" });
  await knex.raw("ALTER TABLE expenses ALTER COLUMN paid_to SET NOT NULL");
};

exports.down = async function down(knex) {
  await knex.schema.alterTable("expenses", (table) => {
    table.dropColumn("paid_to");
  });
};
