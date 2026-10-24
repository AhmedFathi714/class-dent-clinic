exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE services ALTER COLUMN reference_price DROP NOT NULL;
    ALTER TABLE services DROP CONSTRAINT IF EXISTS services_reference_price_check;
    ALTER TABLE services ADD CONSTRAINT services_reference_price_check CHECK (reference_price IS NULL OR reference_price >= 0);
    ALTER TABLE services
      ADD COLUMN business_code varchar(100),
      ADD COLUMN source_version varchar(50),
      ADD COLUMN source_key varchar(120),
      ADD COLUMN source_price_note varchar(160);
    CREATE UNIQUE INDEX services_clinic_business_code_unique
      ON services (clinic_id, business_code) WHERE business_code IS NOT NULL;
    CREATE UNIQUE INDEX services_clinic_source_identity_unique
      ON services (clinic_id, source_version, source_key)
      WHERE source_version IS NOT NULL AND source_key IS NOT NULL;
  `);

  await knex.raw("ALTER TABLE visit_service_lines ALTER COLUMN reference_price DROP NOT NULL");

  await knex.schema.createTable("restoration_material_rate_versions", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable();
    table.string("material_code", 80).notNullable();
    table.string("material_name", 160).notNullable();
    table.integer("revision").notNullable();
    table.decimal("unit_price", 12, 2).notNullable();
    table.specificType("supported_modes", "text[]").notNullable();
    table.string("source_version", 50).notNullable();
    table.string("source_key", 120).notNullable();
    table.uuid("created_by");
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.foreign(["clinic_id"]).references(["id"]).inTable("clinics").onDelete("RESTRICT");
    table.foreign(["clinic_id", "created_by"]).references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.unique(["clinic_id", "material_code", "revision"], { indexName: "restoration_rate_revision_unique" });
  });
  await knex.raw(`
    ALTER TABLE restoration_material_rate_versions
      ADD CONSTRAINT restoration_rate_price_check CHECK (unit_price >= 0),
      ADD CONSTRAINT restoration_rate_revision_check CHECK (revision > 0),
      ADD CONSTRAINT restoration_rate_modes_check CHECK (
        cardinality(supported_modes) > 0
        AND supported_modes <@ ARRAY['SINGLE_CROWN','BRIDGE']::text[]
      );
    CREATE INDEX restoration_rate_current_lookup_idx
      ON restoration_material_rate_versions (clinic_id, material_code, revision DESC);
  `);

  await knex.schema.createTable("service_restoration_configs", (table) => {
    table.uuid("clinic_id").notNullable();
    table.uuid("service_id").notNullable();
    table.string("material_code", 80).notNullable();
    table.string("restoration_mode", 30).notNullable();
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.primary(["clinic_id", "service_id"]);
    table.foreign(["clinic_id", "service_id"]).references(["clinic_id", "id"]).inTable("services").onDelete("RESTRICT");
  });
  await knex.raw(`
    ALTER TABLE service_restoration_configs
      ADD CONSTRAINT service_restoration_mode_check CHECK (restoration_mode IN ('SINGLE_CROWN','BRIDGE'));
    CREATE INDEX service_restoration_material_idx
      ON service_restoration_configs (clinic_id, material_code, restoration_mode);
  `);

  await knex.schema.createTable("clinic_pricing_defaults", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable();
    table.string("default_code", 100).notNullable();
    table.decimal("amount", 12, 2).notNullable();
    table.string("source_version", 50).notNullable();
    table.string("source_key", 120).notNullable();
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.foreign(["clinic_id"]).references(["id"]).inTable("clinics").onDelete("RESTRICT");
    table.unique(["clinic_id", "default_code"], { indexName: "clinic_pricing_defaults_code_unique" });
    table.unique(["clinic_id", "source_version", "source_key"], { indexName: "clinic_pricing_defaults_source_unique" });
  });
  await knex.raw("ALTER TABLE clinic_pricing_defaults ADD CONSTRAINT clinic_pricing_defaults_amount_check CHECK (amount >= 0)");

  await knex.schema.createTable("catalog_import_items", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable();
    table.string("source_version", 50).notNullable();
    table.string("source_key", 120).notNullable();
    table.string("target_kind", 40).notNullable();
    table.uuid("target_id").notNullable();
    table.jsonb("imported_snapshot").notNullable();
    table.timestamp("imported_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.foreign(["clinic_id"]).references(["id"]).inTable("clinics").onDelete("RESTRICT");
    table.unique(["clinic_id", "source_version", "source_key"], { indexName: "catalog_import_items_source_unique" });
  });

  await knex.raw(`
    ALTER TABLE visit_service_lines
      ADD COLUMN restoration_mode varchar(30),
      ADD COLUMN restoration_material_code varchar(80),
      ADD COLUMN catalog_price_version_id uuid,
      ADD COLUMN prosthetic_unit_count integer,
      ADD COLUMN reference_unit_price numeric(12,2),
      ADD COLUMN authorized_unit_price numeric(12,2),
      ADD COLUMN pricing_acceptance_context jsonb;
    ALTER TABLE visit_service_lines
      ADD CONSTRAINT visit_service_lines_catalog_price_version_fk
        FOREIGN KEY (catalog_price_version_id) REFERENCES restoration_material_rate_versions(id) ON DELETE RESTRICT,
      ADD CONSTRAINT visit_service_lines_restoration_snapshot_check CHECK (
        (restoration_mode IS NULL AND restoration_material_code IS NULL AND catalog_price_version_id IS NULL
          AND prosthetic_unit_count IS NULL AND reference_unit_price IS NULL AND authorized_unit_price IS NULL
          AND pricing_acceptance_context IS NULL)
        OR
        (restoration_mode IN ('SINGLE_CROWN','BRIDGE') AND restoration_material_code IS NOT NULL
          AND catalog_price_version_id IS NOT NULL AND reference_unit_price >= 0 AND authorized_unit_price >= 0
          AND pricing_acceptance_context IS NOT NULL
          AND ((restoration_mode = 'SINGLE_CROWN' AND prosthetic_unit_count = 1)
            OR (restoration_mode = 'BRIDGE' AND prosthetic_unit_count > 1))
          AND actual_charge = authorized_unit_price * prosthetic_unit_count)
      );
  `);

};

exports.down = async function down(knex) {
  await knex.raw(`
    ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_restoration_snapshot_check;
    ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_catalog_price_version_fk;
    ALTER TABLE visit_service_lines
      DROP COLUMN IF EXISTS pricing_acceptance_context,
      DROP COLUMN IF EXISTS authorized_unit_price,
      DROP COLUMN IF EXISTS reference_unit_price,
      DROP COLUMN IF EXISTS prosthetic_unit_count,
      DROP COLUMN IF EXISTS catalog_price_version_id,
      DROP COLUMN IF EXISTS restoration_material_code,
      DROP COLUMN IF EXISTS restoration_mode;
    UPDATE visit_service_lines SET reference_price = actual_charge WHERE reference_price IS NULL;
    ALTER TABLE visit_service_lines ALTER COLUMN reference_price SET NOT NULL;
  `);
  await knex.schema.dropTableIfExists("catalog_import_items");
  await knex.schema.dropTableIfExists("clinic_pricing_defaults");
  await knex.schema.dropTableIfExists("service_restoration_configs");
  await knex.schema.dropTableIfExists("restoration_material_rate_versions");
  await knex.raw(`
    DROP INDEX IF EXISTS services_clinic_source_identity_unique;
    DROP INDEX IF EXISTS services_clinic_business_code_unique;
    ALTER TABLE services DROP COLUMN IF EXISTS source_price_note;
    ALTER TABLE services DROP COLUMN IF EXISTS source_key;
    ALTER TABLE services DROP COLUMN IF EXISTS source_version;
    ALTER TABLE services DROP COLUMN IF EXISTS business_code;
    UPDATE services SET reference_price = 0 WHERE reference_price IS NULL;
    ALTER TABLE services ALTER COLUMN reference_price SET NOT NULL;
  `);
};
