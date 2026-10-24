const permissions = [
  "patient_documents.list",
  "patient_documents.upload_administrative",
  "patient_documents.upload_clinical",
  "patient_documents.download_administrative",
  "patient_documents.download_clinical",
  "patient_documents.quarantine",
  "patient_documents.print_financial",
  "patient_documents.print_clinical",
];

const rolePermissions = {
  OWNER: [
    "patient_documents.list",
    "patient_documents.upload_administrative",
    "patient_documents.download_administrative",
    "patient_documents.quarantine",
    "patient_documents.print_financial",
  ],
  RECEPTION: [
    "patient_documents.list",
    "patient_documents.upload_administrative",
    "patient_documents.download_administrative",
    "patient_documents.print_financial",
  ],
  DOCTOR: [
    "patient_documents.list",
    "patient_documents.upload_clinical",
    "patient_documents.download_clinical",
    "patient_documents.quarantine",
    "patient_documents.print_clinical",
  ],
  CALL_CENTER: [],
};

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE patient_attachments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      visit_id uuid,
      orthodontic_case_id uuid,
      agreement_id uuid,
      agreement_version_id uuid,
      category varchar(40) NOT NULL,
      title varchar(180) NOT NULL,
      original_filename varchar(180) NOT NULL,
      storage_key varchar(240) NOT NULL,
      detected_mime_type varchar(80),
      byte_size bigint,
      sha256_checksum char(64),
      document_date date,
      availability_status varchar(20) NOT NULL DEFAULT 'UPLOADING',
      malware_scan_status varchar(24) NOT NULL DEFAULT 'NOT_CONFIGURED',
      failure_code varchar(80),
      idempotency_key varchar(120) NOT NULL,
      supersedes_attachment_id uuid,
      supersession_reason varchar(1000),
      uploaded_by uuid NOT NULL,
      uploaded_at timestamptz NOT NULL DEFAULT now(),
      available_at timestamptz,
      quarantined_by uuid,
      quarantined_at timestamptz,
      quarantine_reason varchar(1000),
      CONSTRAINT patient_attachments_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_case_fk FOREIGN KEY (clinic_id, orthodontic_case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_agreement_fk FOREIGN KEY (clinic_id, agreement_id) REFERENCES orthodontic_financial_agreements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_agreement_version_fk FOREIGN KEY (clinic_id, agreement_version_id) REFERENCES orthodontic_agreement_versions(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_uploader_fk FOREIGN KEY (clinic_id, uploaded_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_quarantiner_fk FOREIGN KEY (clinic_id, quarantined_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_attachments_identity_unique UNIQUE (clinic_id, id),
      CONSTRAINT patient_attachments_storage_key_unique UNIQUE (storage_key),
      CONSTRAINT patient_attachments_retry_unique UNIQUE (clinic_id, uploaded_by, idempotency_key),
      CONSTRAINT patient_attachments_category_check CHECK (category IN ('RADIOGRAPH','PRESCRIPTION','CLINICAL_PHOTO','PATIENT_DOCUMENT','SIGNED_AGREEMENT','ADMINISTRATIVE_OTHER')),
      CONSTRAINT patient_attachments_status_check CHECK (availability_status IN ('UPLOADING','VALIDATING','AVAILABLE','QUARANTINED','FAILED')),
      CONSTRAINT patient_attachments_scan_check CHECK (malware_scan_status IN ('NOT_CONFIGURED','PENDING','PASSED','FAILED')),
      CONSTRAINT patient_attachments_size_check CHECK (byte_size IS NULL OR byte_size > 0),
      CONSTRAINT patient_attachments_checksum_check CHECK (sha256_checksum IS NULL OR sha256_checksum ~ '^[0-9a-f]{64}$'),
      CONSTRAINT patient_attachments_title_check CHECK (length(btrim(title)) > 0),
      CONSTRAINT patient_attachments_signed_version_check CHECK (category <> 'SIGNED_AGREEMENT' OR (agreement_id IS NOT NULL AND agreement_version_id IS NOT NULL)),
      CONSTRAINT patient_attachments_supersession_reason_check CHECK ((supersedes_attachment_id IS NULL AND supersession_reason IS NULL) OR (supersedes_attachment_id IS NOT NULL AND length(btrim(supersession_reason)) > 0)),
      CONSTRAINT patient_attachments_availability_shape_check CHECK (
        (availability_status = 'AVAILABLE' AND detected_mime_type IS NOT NULL AND byte_size IS NOT NULL AND sha256_checksum IS NOT NULL AND available_at IS NOT NULL)
        OR availability_status <> 'AVAILABLE'
      ),
      CONSTRAINT patient_attachments_quarantine_shape_check CHECK (
        (availability_status = 'QUARANTINED' AND quarantined_by IS NOT NULL AND quarantined_at IS NOT NULL AND quarantine_reason IS NOT NULL)
        OR availability_status <> 'QUARANTINED'
      )
    );
    ALTER TABLE patient_attachments ADD CONSTRAINT patient_attachments_supersedes_fk FOREIGN KEY (clinic_id, supersedes_attachment_id) REFERENCES patient_attachments(clinic_id, id) ON DELETE RESTRICT;
    CREATE INDEX patient_attachments_patient_history_idx ON patient_attachments (clinic_id, patient_id, uploaded_at DESC);
    CREATE INDEX patient_attachments_context_idx ON patient_attachments (clinic_id, patient_id, category, availability_status);
    CREATE INDEX patient_attachments_agreement_version_idx ON patient_attachments (clinic_id, agreement_version_id) WHERE agreement_version_id IS NOT NULL;
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  }
  const [roles, permissionRows] = await Promise.all([
    knex("roles").select("id", "clinic_id", "code").whereIn("code", Object.keys(rolePermissions)),
    knex("permissions").select("id", "code").whereIn("code", permissions),
  ]);
  const permissionIds = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) => (rolePermissions[role.code] ?? []).map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionIds[code] })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const row = await knex("patient_attachments").count({ count: "*" }).first();
  if (Number(row?.count ?? 0) > 0) throw new Error("Cannot roll back patient documents after attachments exist");
  await knex.schema.dropTable("patient_attachments");
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) {
    await knex("role_permissions").whereIn("permission_id", ids).delete();
    await knex("permissions").whereIn("id", ids).delete();
  }
};
