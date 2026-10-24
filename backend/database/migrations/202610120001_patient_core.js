function filePrefix(code) {
  const parts = String(code)
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  if (parts.length > 1)
    return parts
      .map((part) => part[0])
      .join("")
      .slice(0, 5);
  return (parts[0] || "PT").slice(0, 2).padEnd(2, "P");
}

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const hasPatients = await knex.schema.hasTable("patients");

  if (!hasPatients) {
    await knex.schema.createTable("patients", (table) => {
      table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
      table
        .uuid("clinic_id")
        .notNullable()
        .references("id")
        .inTable("clinics")
        .onDelete("RESTRICT");
      table.string("file_number", 50).notNullable();
      table.string("full_name", 200).notNullable();
      table.string("phone", 50).notNullable();
      table.string("normalized_phone", 30).notNullable();
      table.string("secondary_phone", 50).nullable();
      table.string("email", 320).nullable();
      table.date("date_of_birth").nullable();
      table.string("gender", 20).nullable();
      table.text("address").nullable();
      table.string("emergency_contact_name", 200).nullable();
      table.string("emergency_contact_phone", 50).nullable();
      table.string("status", 20).notNullable().defaultTo("ACTIVE");
      table.uuid("created_by").notNullable();
      table.uuid("updated_by").nullable();
      table
        .timestamp("created_at", { useTz: true })
        .notNullable()
        .defaultTo(knex.fn.now());
      table
        .timestamp("updated_at", { useTz: true })
        .notNullable()
        .defaultTo(knex.fn.now());
      table.unique(["clinic_id", "file_number"], {
        indexName: "patients_clinic_file_number_unique",
      });
      table.unique(["clinic_id", "id"], {
        indexName: "patients_clinic_id_unique",
      });
    });
  } else {
    if (await knex.schema.hasColumn("patients", "birth_date")) {
      await knex.schema.alterTable("patients", (table) =>
        table.renameColumn("birth_date", "date_of_birth"),
      );
    }
    if (await knex.schema.hasColumn("patients", "created_by_user_id")) {
      await knex.schema.alterTable("patients", (table) =>
        table.renameColumn("created_by_user_id", "created_by"),
      );
    }

    const additions = [
      [
        "normalized_phone",
        (table) => table.string("normalized_phone", 30).nullable(),
      ],
      ["email", (table) => table.string("email", 320).nullable()],
      ["address", (table) => table.text("address").nullable()],
      [
        "emergency_contact_name",
        (table) => table.string("emergency_contact_name", 200).nullable(),
      ],
      [
        "emergency_contact_phone",
        (table) => table.string("emergency_contact_phone", 50).nullable(),
      ],
      ["status", (table) => table.string("status", 20).nullable()],
      ["updated_by", (table) => table.uuid("updated_by").nullable()],
    ];
    for (const [column, add] of additions) {
      if (!(await knex.schema.hasColumn("patients", column))) {
        await knex.schema.alterTable("patients", add);
      }
    }

    const hadIsActive = await knex.schema.hasColumn("patients", "is_active");
    await knex.raw(`
      UPDATE patients
      SET normalized_phone = CASE
        WHEN regexp_replace(phone, '[^0-9]', '', 'g') LIKE '0020%' THEN substr(regexp_replace(phone, '[^0-9]', '', 'g'), 3)
        WHEN length(regexp_replace(phone, '[^0-9]', '', 'g')) = 11 AND regexp_replace(phone, '[^0-9]', '', 'g') LIKE '0%' THEN '20' || substr(regexp_replace(phone, '[^0-9]', '', 'g'), 2)
        ELSE regexp_replace(phone, '[^0-9]', '', 'g')
      END
    `);
    if (hadIsActive) {
      await knex.raw(
        "UPDATE patients SET status = CASE WHEN COALESCE(is_active, true) THEN 'ACTIVE' ELSE 'INACTIVE' END",
      );
    } else {
      await knex.raw("UPDATE patients SET status = COALESCE(status, 'ACTIVE')");
    }
    await knex.raw(
      "ALTER TABLE patients ALTER COLUMN normalized_phone SET NOT NULL",
    );
    await knex.raw("ALTER TABLE patients ALTER COLUMN status SET NOT NULL");
    await knex.raw(
      "ALTER TABLE patients ALTER COLUMN status SET DEFAULT 'ACTIVE'",
    );
    await knex.raw("ALTER TABLE patients ALTER COLUMN created_by SET NOT NULL");

    if (hadIsActive) {
      await knex.schema.alterTable("patients", (table) =>
        table.dropColumn("is_active"),
      );
    }
  }

  await knex.raw(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patients_status_check') THEN
        ALTER TABLE patients ADD CONSTRAINT patients_status_check CHECK (status IN ('ACTIVE', 'INACTIVE'));
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patients_gender_check') THEN
        ALTER TABLE patients ADD CONSTRAINT patients_gender_check CHECK (gender IS NULL OR gender IN ('male', 'female'));
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patients_created_by_fk') THEN
        ALTER TABLE patients ADD CONSTRAINT patients_created_by_fk
          FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'patients_updated_by_fk') THEN
        ALTER TABLE patients ADD CONSTRAINT patients_updated_by_fk
          FOREIGN KEY (clinic_id, updated_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT;
      END IF;
    END $$;
  `);

  await knex.schema.createTable("patient_file_counters", (table) => {
    table
      .uuid("clinic_id")
      .primary()
      .references("id")
      .inTable("clinics")
      .onDelete("CASCADE");
    table.string("prefix", 5).notNullable();
    table.bigInteger("last_value").notNullable().defaultTo(0);
    table
      .timestamp("updated_at", { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
  });
  const existingCounters = await knex("patients as p")
    .join("clinics as c", "c.id", "p.clinic_id")
    .select("p.clinic_id", "c.code")
    .max({
      last_value: knex.raw(
        "NULLIF(substring(p.file_number from '([0-9]+)$'), '')::bigint",
      ),
    })
    .groupBy("p.clinic_id", "c.code");
  for (const counter of existingCounters) {
    await knex("patient_file_counters")
      .insert({
        clinic_id: counter.clinic_id,
        prefix: filePrefix(counter.code),
        last_value: counter.last_value ?? 0,
      })
      .onConflict("clinic_id")
      .merge({
        last_value: knex.raw(
          "GREATEST(patient_file_counters.last_value, EXCLUDED.last_value)",
        ),
      });
  }

  await knex.raw(
    "CREATE INDEX patients_clinic_status_idx ON patients (clinic_id, status)",
  );
  await knex.raw(
    "CREATE INDEX patients_clinic_normalized_phone_idx ON patients (clinic_id, normalized_phone)",
  );
  await knex.raw(
    "CREATE INDEX patients_clinic_lower_name_idx ON patients (clinic_id, lower(full_name))",
  );

  await knex.raw(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'set_updated_at')
        AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'patients_set_updated_at') THEN
        CREATE TRIGGER patients_set_updated_at BEFORE UPDATE ON patients
        FOR EACH ROW EXECUTE FUNCTION set_updated_at();
      END IF;
    END $$;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw("DROP INDEX IF EXISTS patients_clinic_lower_name_idx");
  await knex.raw("DROP INDEX IF EXISTS patients_clinic_normalized_phone_idx");
  await knex.raw("DROP INDEX IF EXISTS patients_clinic_status_idx");
  await knex.schema.dropTableIfExists("patient_file_counters");
  // The patient table predates this migration in deployed databases. Keep its
  // columns and integrity constraints on rollback rather than destructively
  // guessing which ones existed before the migration.
};
