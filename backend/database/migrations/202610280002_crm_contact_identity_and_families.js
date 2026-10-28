const { createHash, randomUUID } = require("node:crypto");

const normalizedName = (value) => value
  .normalize("NFKC")
  .replace(/[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
  .replace(/[أإآٱ]/g, "ا")
  .replace(/[ىی]/g, "ي")
  .replace(/ک/g, "ك")
  .replace(/[\p{P}\p{S}]+/gu, " ")
  .trim()
  .replace(/\s+/g, " ")
  .toLocaleLowerCase("ar-EG");
const identityKey = (name, phone) => createHash("sha256").update(`${normalizedName(name)}\u0000${phone}`, "utf8").digest("hex");
const canonicalText = (value) => value === null ? null : value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("ar-EG");
const consentFingerprint = (input) => createHash("sha256").update(JSON.stringify([
  input.operation,
  input.clinicId,
  input.branchId,
  input.subjectId,
  input.identityKey,
  input.leadId,
  input.patientId,
  input.actorUserId,
  input.channel,
  canonicalText(input.reason),
  canonicalText(input.consentProviderName),
  canonicalText(input.providerRelationship),
  canonicalText(input.contactPurpose),
  canonicalText(input.verificationMethod),
]), "utf8").digest("hex");

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable("crm_contact_subjects", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable();
    table.uuid("lead_id").nullable();
    table.uuid("patient_id").nullable();
    table.string("normalized_name", 200).notNullable();
    table.string("normalized_phone", 50).notNullable();
    table.string("identity_key", 64).notNullable();
    table.timestamp("identity_verified_at", { useTz: true }).nullable();
    table.uuid("identity_verified_by").nullable();
    table.uuid("created_by").notNullable();
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.foreign("clinic_id", "crm_contact_subjects_clinic_fk").references("clinics.id").onDelete("RESTRICT");
    table.foreign(["clinic_id", "lead_id"], "crm_contact_subjects_lead_fk").references(["clinic_id", "id"]).inTable("crm_leads").onDelete("RESTRICT");
    table.foreign(["clinic_id", "patient_id"], "crm_contact_subjects_patient_fk").references(["clinic_id", "id"]).inTable("patients").onDelete("RESTRICT");
    table.foreign(["clinic_id", "identity_verified_by"], "crm_contact_subjects_verifier_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.foreign(["clinic_id", "created_by"], "crm_contact_subjects_creator_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.unique(["clinic_id", "id"], { indexName: "crm_contact_subjects_clinic_id_unique" });
    table.index(["clinic_id", "identity_key"], "crm_contact_subjects_identity_idx");
    table.index(["clinic_id", "normalized_phone", "normalized_name"], "crm_contact_subjects_phone_name_idx");
  });
  await knex.raw(`
    ALTER TABLE crm_contact_subjects
      ADD CONSTRAINT crm_contact_subjects_identity_check CHECK (lead_id IS NOT NULL OR patient_id IS NOT NULL),
      ADD CONSTRAINT crm_contact_subjects_key_check CHECK (identity_key ~ '^[0-9a-f]{64}$'),
      ADD CONSTRAINT crm_contact_subjects_verification_check CHECK (
        (identity_verified_at IS NULL AND identity_verified_by IS NULL)
        OR (identity_verified_at IS NOT NULL AND identity_verified_by IS NOT NULL)
      );
    CREATE UNIQUE INDEX crm_contact_subjects_lead_unique
      ON crm_contact_subjects (clinic_id, lead_id) WHERE lead_id IS NOT NULL;
    CREATE UNIQUE INDEX crm_contact_subjects_patient_unique
      ON crm_contact_subjects (clinic_id, patient_id) WHERE patient_id IS NOT NULL;
  `);

  await knex.schema.createTable("crm_contact_consent_events", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable();
    table.uuid("subject_id").notNullable();
    table.string("identity_key", 64).notNullable();
    table.uuid("branch_id").notNullable();
    table.uuid("lead_id").notNullable();
    table.uuid("patient_id").nullable();
    table.string("event_type", 20).notNullable();
    table.string("channel", 20).notNullable();
    table.text("reason").notNullable();
    table.string("consent_provider_name", 200).nullable();
    table.string("provider_relationship", 120).nullable();
    table.string("contact_purpose", 240).nullable();
    table.string("verification_method", 240).nullable();
    table.uuid("approved_by").notNullable();
    table.string("idempotency_key", 120).notNullable();
    table.string("request_fingerprint", 64).notNullable();
    table.timestamp("occurred_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.foreign("clinic_id", "crm_contact_consent_events_clinic_fk").references("clinics.id").onDelete("RESTRICT");
    table.foreign(["clinic_id", "subject_id"], "crm_contact_consent_events_subject_fk").references(["clinic_id", "id"]).inTable("crm_contact_subjects").onDelete("RESTRICT");
    table.foreign(["clinic_id", "branch_id"], "crm_contact_consent_events_branch_fk").references(["clinic_id", "id"]).inTable("branches").onDelete("RESTRICT");
    table.foreign(["clinic_id", "lead_id"], "crm_contact_consent_events_lead_fk").references(["clinic_id", "id"]).inTable("crm_leads").onDelete("RESTRICT");
    table.foreign(["clinic_id", "patient_id"], "crm_contact_consent_events_patient_fk").references(["clinic_id", "id"]).inTable("patients").onDelete("RESTRICT");
    table.foreign(["clinic_id", "approved_by"], "crm_contact_consent_events_approver_fk").references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.unique(["clinic_id", "idempotency_key"], { indexName: "crm_contact_consent_events_idempotency_unique" });
    table.index(["clinic_id", "subject_id", "identity_key", "occurred_at"], "crm_contact_consent_events_subject_idx");
  });
  await knex.raw(`
    ALTER TABLE crm_contact_consent_events
      ADD CONSTRAINT crm_contact_consent_events_type_check CHECK (event_type IN ('SUPPRESSED', 'RESTORED')),
      ADD CONSTRAINT crm_contact_consent_events_channel_check CHECK (channel IN ('ALL', 'CALL', 'WHATSAPP')),
      ADD CONSTRAINT crm_contact_consent_events_identity_key_check CHECK (identity_key ~ '^[0-9a-f]{64}$'),
      ADD CONSTRAINT crm_contact_consent_events_fingerprint_check CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
      ADD CONSTRAINT crm_contact_consent_events_details_check CHECK (
        event_type = 'SUPPRESSED'
        OR (
          length(trim(consent_provider_name)) > 0
          AND length(trim(provider_relationship)) > 0
          AND length(trim(contact_purpose)) > 0
          AND length(trim(verification_method)) > 0
        )
      );
  `);

  await knex.schema.createTable("crm_contact_consent_states", (table) => {
    table.uuid("clinic_id").notNullable();
    table.string("identity_key", 64).notNullable();
    table.boolean("call_allowed").notNullable().defaultTo(true);
    table.boolean("whatsapp_allowed").notNullable().defaultTo(true);
    table.integer("version").notNullable().defaultTo(1);
    table.uuid("last_event_id").nullable();
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.primary(["clinic_id", "identity_key"], { constraintName: "crm_contact_consent_states_pk" });
    table.foreign("clinic_id", "crm_contact_consent_states_clinic_fk").references("clinics.id").onDelete("RESTRICT");
    table.foreign("last_event_id", "crm_contact_consent_states_event_fk").references("crm_contact_consent_events.id").onDelete("RESTRICT");
  });
  await knex.raw(`
    ALTER TABLE crm_contact_consent_states
      ADD CONSTRAINT crm_contact_consent_states_key_check CHECK (identity_key ~ '^[0-9a-f]{64}$'),
      ADD CONSTRAINT crm_contact_consent_states_version_check CHECK (version > 0)
  `);

  await knex.schema.alterTable("crm_lead_communications", (table) => {
    table.string("direction", 20).notNullable().defaultTo("OUTBOUND");
  });
  await knex.raw("ALTER TABLE crm_lead_communications ADD CONSTRAINT crm_lead_communications_direction_check CHECK (direction IN ('INBOUND', 'OUTBOUND'))");

  const leads = await knex("crm_leads").select("*");
  const namesByPhone = new Map();
  for (const lead of leads) {
    const key = `${lead.clinic_id}:${lead.normalized_phone}`;
    const names = namesByPhone.get(key) ?? new Set();
    names.add(normalizedName(lead.full_name));
    namesByPhone.set(key, names);
  }
  const subjects = leads.map((lead) => {
    const ambiguous = namesByPhone.get(`${lead.clinic_id}:${lead.normalized_phone}`).size > 1;
    return {
      id: randomUUID(),
      clinic_id: lead.clinic_id,
      lead_id: lead.id,
      patient_id: lead.patient_id,
      normalized_name: normalizedName(lead.full_name),
      normalized_phone: lead.normalized_phone,
      identity_key: identityKey(lead.full_name, lead.normalized_phone),
      identity_verified_at: ambiguous ? null : lead.created_at,
      identity_verified_by: ambiguous ? null : lead.created_by,
      created_by: lead.created_by,
      created_at: lead.created_at,
      updated_at: lead.updated_at,
    };
  });
  if (subjects.length > 0) await knex("crm_contact_subjects").insert(subjects);
  const consentStates = [...new Map(subjects.map((subject) => [`${subject.clinic_id}:${subject.identity_key}`, {
    clinic_id: subject.clinic_id,
    identity_key: subject.identity_key,
  }])).values()];
  if (consentStates.length > 0) await knex("crm_contact_consent_states").insert(consentStates);
  const subjectByLead = new Map(subjects.map((subject) => [subject.lead_id, subject.id]));
  const legacySuppressions = leads.filter((lead) => lead.do_not_contact).map((lead) => {
    const subjectId = subjectByLead.get(lead.id);
    return {
      id: randomUUID(),
      clinic_id: lead.clinic_id,
      subject_id: subjectId,
      identity_key: identityKey(lead.full_name, lead.normalized_phone),
      branch_id: lead.branch_id,
      lead_id: lead.id,
      patient_id: lead.patient_id,
      event_type: "SUPPRESSED",
      channel: "ALL",
      reason: lead.do_not_contact_reason,
      approved_by: lead.do_not_contact_by,
      idempotency_key: `legacy-dnc-${lead.id}`,
      request_fingerprint: consentFingerprint({
        operation: "SUPPRESSED",
        clinicId: lead.clinic_id,
        branchId: lead.branch_id,
        subjectId,
        identityKey: identityKey(lead.full_name, lead.normalized_phone),
        leadId: lead.id,
        patientId: lead.patient_id,
        actorUserId: lead.do_not_contact_by,
        channel: "ALL",
        reason: lead.do_not_contact_reason,
        consentProviderName: null,
        providerRelationship: null,
        contactPurpose: null,
        verificationMethod: null,
      }),
      occurred_at: lead.do_not_contact_at,
    };
  });
  if (legacySuppressions.length > 0) {
    await knex("crm_contact_consent_events").insert(legacySuppressions);
    for (const event of legacySuppressions) {
      const subject = subjects.find((candidate) => candidate.id === event.subject_id);
      await knex("crm_contact_consent_states")
        .where({ clinic_id: event.clinic_id, identity_key: subject.identity_key })
        .update({ call_allowed: false, whatsapp_allowed: false, last_event_id: event.id, version: knex.raw("version + 1"), updated_at: event.occurred_at });
    }
  }
};

exports.down = async function down() {
  throw new Error("CRM contact identity and consent history is forward-only and cannot be rolled back safely");
};
