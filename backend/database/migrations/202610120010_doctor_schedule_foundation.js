const permissions = [
  "doctor_schedules.view",
  "doctor_schedules.view_own",
  "doctor_schedules.manage",
  "doctor_schedule_exceptions.manage",
];

const roleMappings = {
  OWNER: ["doctor_schedules.view", "doctor_schedules.manage", "doctor_schedule_exceptions.manage"],
  RECEPTION: ["doctor_schedules.view"],
  CALL_CENTER: ["doctor_schedules.view"],
  DOCTOR: ["doctor_schedules.view_own"],
};

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE clinic_booking_window_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      effective_from date NOT NULL,
      revision integer NOT NULL,
      start_minute smallint NOT NULL,
      end_minute smallint NOT NULL,
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      cancelled_by uuid,
      cancelled_at timestamptz,
      CONSTRAINT clinic_booking_windows_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT clinic_booking_windows_created_by_fk
        FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinic_booking_windows_cancelled_by_fk
        FOREIGN KEY (clinic_id, cancelled_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinic_booking_windows_revision_unique UNIQUE (clinic_id, revision),
      CONSTRAINT clinic_booking_windows_revision_check CHECK (revision > 0),
      CONSTRAINT clinic_booking_windows_minutes_check
        CHECK (start_minute >= 0 AND start_minute < end_minute AND end_minute <= 1440),
      CONSTRAINT clinic_booking_windows_cancellation_check
        CHECK ((cancelled_at IS NULL AND cancelled_by IS NULL) OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL))
    );
    CREATE UNIQUE INDEX clinic_booking_windows_effective_active_unique
      ON clinic_booking_window_versions (clinic_id, effective_from)
      WHERE cancelled_at IS NULL;
    CREATE INDEX clinic_booking_windows_effective_lookup_idx
      ON clinic_booking_window_versions (clinic_id, effective_from DESC)
      WHERE cancelled_at IS NULL;

    CREATE TABLE doctor_schedule_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      doctor_id uuid NOT NULL,
      effective_from date NOT NULL,
      revision integer NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      cancelled_by uuid,
      cancelled_at timestamptz,
      CONSTRAINT doctor_schedule_versions_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_versions_doctor_fk
        FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_versions_created_by_fk
        FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_versions_cancelled_by_fk
        FOREIGN KEY (clinic_id, cancelled_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_versions_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT doctor_schedule_versions_revision_unique UNIQUE (doctor_id, revision),
      CONSTRAINT doctor_schedule_versions_revision_check CHECK (revision > 0),
      CONSTRAINT doctor_schedule_versions_cancellation_check
        CHECK ((cancelled_at IS NULL AND cancelled_by IS NULL) OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL))
    );
    CREATE UNIQUE INDEX doctor_schedule_versions_effective_active_unique
      ON doctor_schedule_versions (doctor_id, effective_from)
      WHERE cancelled_at IS NULL;
    CREATE INDEX doctor_schedule_versions_effective_lookup_idx
      ON doctor_schedule_versions (clinic_id, doctor_id, effective_from DESC)
      WHERE cancelled_at IS NULL;

    CREATE TABLE doctor_weekly_intervals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      schedule_version_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      weekday_iso smallint NOT NULL,
      start_minute smallint NOT NULL,
      end_minute smallint NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT doctor_weekly_intervals_version_fk
        FOREIGN KEY (clinic_id, schedule_version_id) REFERENCES doctor_schedule_versions(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_weekly_intervals_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_weekly_intervals_weekday_check CHECK (weekday_iso BETWEEN 1 AND 7),
      CONSTRAINT doctor_weekly_intervals_minutes_check
        CHECK (start_minute >= 0 AND start_minute < end_minute AND end_minute <= 1440),
      CONSTRAINT doctor_weekly_intervals_exact_unique
        UNIQUE (schedule_version_id, branch_id, weekday_iso, start_minute, end_minute)
    );
    CREATE INDEX doctor_weekly_intervals_version_day_idx
      ON doctor_weekly_intervals (schedule_version_id, weekday_iso, start_minute);
    CREATE INDEX doctor_weekly_intervals_branch_idx ON doctor_weekly_intervals (branch_id);

    CREATE TABLE doctor_schedule_exceptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      doctor_id uuid NOT NULL,
      branch_id uuid,
      exception_type varchar(30) NOT NULL,
      starts_at timestamptz NOT NULL,
      ends_at timestamptz NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      version integer NOT NULL DEFAULT 1,
      reason text,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      cancelled_by uuid,
      cancelled_at timestamptz,
      CONSTRAINT doctor_schedule_exceptions_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_exceptions_doctor_fk
        FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_exceptions_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_exceptions_created_by_fk
        FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_exceptions_cancelled_by_fk
        FOREIGN KEY (clinic_id, cancelled_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_schedule_exceptions_type_check
        CHECK (exception_type IN ('UNAVAILABLE', 'AVAILABLE_OVERRIDE')),
      CONSTRAINT doctor_schedule_exceptions_status_check CHECK (status IN ('ACTIVE', 'CANCELLED')),
      CONSTRAINT doctor_schedule_exceptions_range_check CHECK (starts_at < ends_at),
      CONSTRAINT doctor_schedule_exceptions_version_check CHECK (version > 0),
      CONSTRAINT doctor_schedule_exceptions_override_branch_check
        CHECK (exception_type <> 'AVAILABLE_OVERRIDE' OR branch_id IS NOT NULL),
      CONSTRAINT doctor_schedule_exceptions_cancellation_check
        CHECK ((status = 'ACTIVE' AND cancelled_at IS NULL AND cancelled_by IS NULL)
          OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL))
    );
    CREATE INDEX doctor_schedule_exceptions_lookup_idx
      ON doctor_schedule_exceptions (clinic_id, doctor_id, starts_at, ends_at)
      WHERE status = 'ACTIVE';
    CREATE INDEX doctor_schedule_exceptions_branch_idx ON doctor_schedule_exceptions (branch_id);
    CREATE TRIGGER doctor_schedule_exceptions_set_updated_at
      BEFORE UPDATE ON doctor_schedule_exceptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true })
      .onConflict("code").merge({ description: code, is_active: true });
  }
  const [roles, permissionRows] = await Promise.all([
    knex("roles").select("id", "clinic_id", "code").whereIn("code", Object.keys(roleMappings)),
    knex("permissions").select("id", "code").whereIn("code", permissions),
  ]);
  const permissionId = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) => roleMappings[role.code].map((code) => ({
    clinic_id: role.clinic_id,
    role_id: role.id,
    permission_id: permissionId[code],
  })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) {
    await knex("role_permissions").whereIn("permission_id", ids).delete();
    await knex("permissions").whereIn("id", ids).delete();
  }
  await knex.schema.dropTable("doctor_schedule_exceptions");
  await knex.schema.dropTable("doctor_weekly_intervals");
  await knex.schema.dropTable("doctor_schedule_versions");
  await knex.schema.dropTable("clinic_booking_window_versions");
};
