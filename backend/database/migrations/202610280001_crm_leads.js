const LEAD_PERMISSIONS = [
  "leads.view",
  "leads.create",
  "leads.update",
  "leads.communicate",
  "leads.close",
  "leads.reopen",
  "leads.convert",
];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable("crm_leads", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable();
    table.uuid("branch_id").notNullable();
    table.string("full_name", 200).notNullable();
    table.string("phone", 50).notNullable();
    table.string("normalized_phone", 50).notNullable();
    table.string("secondary_phone", 50).nullable();
    table.string("email", 320).nullable();
    table.string("acquisition_source", 120).notNullable();
    table.text("acquisition_note").nullable();
    table.string("status", 20).notNullable().defaultTo("NEW");
    table.uuid("assigned_employee_id").nullable();
    table.uuid("patient_id").nullable();
    table.timestamp("converted_at", { useTz: true }).nullable();
    table.uuid("converted_by").nullable();
    table.text("closed_reason").nullable();
    table.timestamp("closed_at", { useTz: true }).nullable();
    table.uuid("closed_by").nullable();
    table.boolean("do_not_contact").notNullable().defaultTo(false);
    table.text("do_not_contact_reason").nullable();
    table.timestamp("do_not_contact_at", { useTz: true }).nullable();
    table.uuid("do_not_contact_by").nullable();
    table.timestamp("next_follow_up_at", { useTz: true }).nullable();
    table.text("follow_up_reason").nullable();
    table.integer("version").notNullable().defaultTo(1);
    table.string("idempotency_key", 120).notNullable();
    table.uuid("created_by").notNullable();
    table.uuid("updated_by").notNullable();
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.foreign("clinic_id", "crm_leads_clinic_fk").references("clinics.id").onDelete("RESTRICT");
    table.foreign(["clinic_id", "branch_id"], "crm_leads_branch_fk").references(["clinic_id", "id"]).inTable("branches").onDelete("RESTRICT");
    table.foreign(["clinic_id", "assigned_employee_id"], "crm_leads_assignee_fk").references(["clinic_id", "id"]).inTable("employees").onDelete("RESTRICT");
    table.foreign(["clinic_id", "patient_id"], "crm_leads_patient_fk").references(["clinic_id", "id"]).inTable("patients").onDelete("RESTRICT");
    table.foreign(["clinic_id", "converted_by"], "crm_leads_converter_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.foreign(["clinic_id", "closed_by"], "crm_leads_closer_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.foreign(["clinic_id", "do_not_contact_by"], "crm_leads_dnc_actor_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.foreign(["clinic_id", "created_by"], "crm_leads_creator_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.foreign(["clinic_id", "updated_by"], "crm_leads_updater_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.unique(["clinic_id", "id"], { indexName: "crm_leads_clinic_id_unique" });
    table.unique(["clinic_id", "idempotency_key"], { indexName: "crm_leads_idempotency_unique" });
    table.index(["clinic_id", "branch_id", "status", "created_at"], "crm_leads_branch_status_idx");
    table.index(["clinic_id", "branch_id", "normalized_phone"], "crm_leads_branch_phone_idx");
    table.index(["clinic_id", "branch_id", "next_follow_up_at"], "crm_leads_follow_up_idx");
  });

  await knex.raw(`
    ALTER TABLE crm_leads
      ADD CONSTRAINT crm_leads_status_check
        CHECK (status IN ('NEW', 'ACTIVE', 'CONVERTED', 'CLOSED')),
      ADD CONSTRAINT crm_leads_version_check CHECK (version > 0),
      ADD CONSTRAINT crm_leads_state_data_check CHECK (
        (status = 'CONVERTED' AND patient_id IS NOT NULL AND converted_at IS NOT NULL AND converted_by IS NOT NULL AND closed_at IS NULL AND closed_by IS NULL AND closed_reason IS NULL)
        OR (status = 'CLOSED' AND patient_id IS NULL AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND length(trim(closed_reason)) > 0)
        OR (status IN ('NEW', 'ACTIVE') AND patient_id IS NULL AND converted_at IS NULL AND converted_by IS NULL AND closed_at IS NULL AND closed_by IS NULL AND closed_reason IS NULL)
      ),
      ADD CONSTRAINT crm_leads_dnc_check CHECK (
        (do_not_contact = false AND do_not_contact_reason IS NULL AND do_not_contact_at IS NULL AND do_not_contact_by IS NULL)
        OR (do_not_contact = true AND length(trim(do_not_contact_reason)) > 0 AND do_not_contact_at IS NOT NULL AND do_not_contact_by IS NOT NULL)
      ),
      ADD CONSTRAINT crm_leads_follow_up_check CHECK (
        next_follow_up_at IS NULL OR (status = 'ACTIVE' AND do_not_contact = false AND length(trim(follow_up_reason)) > 0)
      )
  `);

  await knex.schema.createTable("crm_lead_communications", (table) => {
    table.uuid("id").primary();
    table.uuid("clinic_id").notNullable();
    table.uuid("branch_id").notNullable();
    table.uuid("lead_id").notNullable();
    table.uuid("actor_user_id").notNullable();
    table.uuid("actor_employee_id").nullable();
    table.string("channel", 20).notNullable();
    table.string("outcome", 30).notNullable();
    table.text("reason").nullable();
    table.text("note").nullable();
    table.timestamp("next_follow_up_at", { useTz: true }).nullable();
    table.uuid("appointment_id").nullable();
    table.string("idempotency_key", 120).notNullable();
    table.timestamp("occurred_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.foreign("clinic_id", "crm_lead_communications_clinic_fk").references("clinics.id").onDelete("RESTRICT");
    table.foreign(["clinic_id", "branch_id"], "crm_lead_communications_branch_fk").references(["clinic_id", "id"]).inTable("branches").onDelete("RESTRICT");
    table.foreign(["clinic_id", "lead_id"], "crm_lead_communications_lead_fk").references(["clinic_id", "id"]).inTable("crm_leads").onDelete("RESTRICT");
    table.foreign(["clinic_id", "actor_user_id"], "crm_lead_communications_actor_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.foreign(["clinic_id", "actor_employee_id"], "crm_lead_communications_employee_fk").references(["clinic_id", "id"]).inTable("employees").onDelete("RESTRICT");
    table.foreign(["clinic_id", "appointment_id"], "crm_lead_communications_appointment_fk").references(["clinic_id", "id"]).inTable("appointments").onDelete("RESTRICT");
    table.unique(["clinic_id", "id"], { indexName: "crm_lead_communications_clinic_id_unique" });
    table.unique(["clinic_id", "idempotency_key"], { indexName: "crm_lead_communications_idempotency_unique" });
    table.index(["clinic_id", "lead_id", "occurred_at"], "crm_lead_communications_lead_idx");
  });

  await knex.raw(`
    ALTER TABLE crm_lead_communications
      ADD CONSTRAINT crm_lead_communications_channel_check CHECK (channel IN ('CALL', 'WHATSAPP')),
      ADD CONSTRAINT crm_lead_communications_outcome_check CHECK (outcome IN ('BOOKED', 'NO_ANSWER', 'NO_BOOKING', 'FOLLOW_UP_REQUIRED', 'DO_NOT_CONTACT')),
      ADD CONSTRAINT crm_lead_communications_follow_up_check CHECK (
        (outcome = 'FOLLOW_UP_REQUIRED' AND next_follow_up_at IS NOT NULL)
        OR (outcome <> 'FOLLOW_UP_REQUIRED' AND next_follow_up_at IS NULL)
      ),
      ADD CONSTRAINT crm_lead_communications_booking_check CHECK (
        (outcome = 'BOOKED' AND appointment_id IS NOT NULL)
        OR (outcome <> 'BOOKED' AND appointment_id IS NULL)
      ),
      ADD CONSTRAINT crm_lead_communications_dnc_check CHECK (
        outcome <> 'DO_NOT_CONTACT' OR length(trim(reason)) > 0
      )
  `);

  for (const code of LEAD_PERMISSIONS) {
    await knex("permissions")
      .insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true })
      .onConflict("code")
      .merge({ is_active: true });
  }
  const [roles, permissions] = await Promise.all([
    knex("roles").select("id", "clinic_id").whereIn("code", ["OWNER", "CALL_CENTER"]),
    knex("permissions").select("id", "code").whereIn("code", LEAD_PERMISSIONS),
  ]);
  const permissionIds = Object.fromEntries(permissions.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) => LEAD_PERMISSIONS.map((code) => ({
    clinic_id: role.clinic_id,
    role_id: role.id,
    permission_id: permissionIds[code],
  })));
  if (assignments.length > 0) {
    await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
  }
};

exports.down = async function down() {
  throw new Error("CRM Lead history is forward-only and cannot be rolled back safely");
};
