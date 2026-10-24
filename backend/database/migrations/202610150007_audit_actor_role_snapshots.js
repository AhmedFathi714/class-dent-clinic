/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE audit_logs ADD COLUMN actor_role_codes text[];
    ALTER TABLE security_audit_events ADD COLUMN actor_role_codes text[];

    CREATE OR REPLACE FUNCTION capture_audit_actor_role_codes()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF NEW.actor_user_id IS NULL THEN
        NEW.actor_role_codes := ARRAY['SYSTEM']::text[];
      ELSE
        SELECT COALESCE(array_agg(role.code ORDER BY role.code), ARRAY[]::text[])
          INTO NEW.actor_role_codes
        FROM user_roles assignment
        JOIN roles role
          ON role.id = assignment.role_id
         AND role.clinic_id = assignment.clinic_id
        WHERE assignment.clinic_id = NEW.clinic_id
          AND assignment.user_id = NEW.actor_user_id;
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER audit_logs_capture_actor_roles
      BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION capture_audit_actor_role_codes();

    CREATE TRIGGER security_audit_capture_actor_roles
      BEFORE INSERT ON security_audit_events
      FOR EACH ROW EXECUTE FUNCTION capture_audit_actor_role_codes();
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [business, security] = await Promise.all([
    knex('audit_logs').whereNotNull('actor_role_codes').count('* as count').first(),
    knex('security_audit_events').whereNotNull('actor_role_codes').count('* as count').first(),
  ]);
  if (Number(business?.count) || Number(security?.count)) {
    throw new Error('Cannot remove persisted audit actor-role snapshots');
  }
  await knex.raw(`
    DROP TRIGGER security_audit_capture_actor_roles ON security_audit_events;
    DROP TRIGGER audit_logs_capture_actor_roles ON audit_logs;
    DROP FUNCTION capture_audit_actor_role_codes();
    ALTER TABLE security_audit_events DROP COLUMN actor_role_codes;
    ALTER TABLE audit_logs DROP COLUMN actor_role_codes;
  `);
};
