const permissions = ["suppliers.view", "suppliers.manage", "supplier_invoices.create", "supplier_payments.create"];
/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE suppliers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, name varchar(180) NOT NULL,
      phone varchar(50), contact_name varchar(180), notes text, status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT suppliers_clinic_fk FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT suppliers_clinic_id_unique UNIQUE (clinic_id, id), CONSTRAINT suppliers_name_unique UNIQUE (clinic_id, name),
      CONSTRAINT suppliers_status_check CHECK (status IN ('ACTIVE','INACTIVE'))
    );
    CREATE INDEX suppliers_status_name_idx ON suppliers (clinic_id, status, name);
    CREATE TRIGGER suppliers_set_updated_at BEFORE UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE supplier_invoices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, supplier_id uuid NOT NULL,
      invoice_number varchar(120) NOT NULL, invoice_date date NOT NULL, amount numeric(14,2) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'POSTED', idempotency_key varchar(120) NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT supplier_invoices_supplier_fk FOREIGN KEY (clinic_id, supplier_id) REFERENCES suppliers(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_invoices_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_invoices_amount_check CHECK (amount > 0), CONSTRAINT supplier_invoices_status_check CHECK (status IN ('POSTED')),
      CONSTRAINT supplier_invoices_reference_unique UNIQUE (clinic_id, supplier_id, invoice_number),
      CONSTRAINT supplier_invoices_idempotency_unique UNIQUE (clinic_id, idempotency_key)
    );
    CREATE INDEX supplier_invoices_supplier_date_idx ON supplier_invoices (clinic_id, supplier_id, invoice_date DESC);

    CREATE TABLE supplier_payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, supplier_id uuid NOT NULL,
      amount numeric(14,2) NOT NULL, method varchar(30) NOT NULL, reference varchar(180), occurred_at timestamptz NOT NULL DEFAULT now(),
      idempotency_key varchar(120) NOT NULL, created_by uuid NOT NULL,
      CONSTRAINT supplier_payments_supplier_fk FOREIGN KEY (clinic_id, supplier_id) REFERENCES suppliers(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payments_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payments_amount_check CHECK (amount > 0), CONSTRAINT supplier_payments_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER')),
      CONSTRAINT supplier_payments_idempotency_unique UNIQUE (clinic_id, idempotency_key)
    );
    CREATE INDEX supplier_payments_supplier_time_idx ON supplier_payments (clinic_id, supplier_id, occurred_at DESC);
  `);
  for (const code of permissions) await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  const [owners, rows] = await Promise.all([knex("roles").select("id", "clinic_id").where({ code: "OWNER" }), knex("permissions").select("id", "code").whereIn("code", permissions)]); const ids = Object.fromEntries(rows.map((row) => [row.code, row.id])); const assignments = owners.flatMap((role) => permissions.map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] }))); if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};
/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) { const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id); if (ids.length) { await knex("role_permissions").whereIn("permission_id", ids).delete(); await knex("permissions").whereIn("id", ids).delete(); } for (const table of ["supplier_payments", "supplier_invoices", "suppliers"]) await knex.schema.dropTable(table); };

