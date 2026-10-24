const permissions = ["inventory.view", "inventory.manage", "inventory.receive", "inventory.adjust", "inventory.count"];
/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE inventory_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, name varchar(180) NOT NULL,
      sku varchar(80), unit varchar(40) NOT NULL, minimum_level numeric(14,3) NOT NULL DEFAULT 0,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT inventory_items_clinic_fk FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT inventory_items_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT inventory_items_name_unique UNIQUE (clinic_id, name),
      CONSTRAINT inventory_items_minimum_check CHECK (minimum_level >= 0),
      CONSTRAINT inventory_items_status_check CHECK (status IN ('ACTIVE','INACTIVE'))
    );
    CREATE UNIQUE INDEX inventory_items_sku_unique ON inventory_items (clinic_id, sku) WHERE sku IS NOT NULL;
    CREATE INDEX inventory_items_status_name_idx ON inventory_items (clinic_id, status, name);
    CREATE TRIGGER inventory_items_set_updated_at BEFORE UPDATE ON inventory_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE inventory_balances (
      clinic_id uuid NOT NULL, branch_id uuid NOT NULL, item_id uuid NOT NULL, quantity numeric(14,3) NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (branch_id, item_id),
      CONSTRAINT inventory_balances_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT inventory_balances_item_fk FOREIGN KEY (clinic_id, item_id) REFERENCES inventory_items(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT inventory_balances_quantity_check CHECK (quantity >= 0)
    );
    CREATE INDEX inventory_balances_item_idx ON inventory_balances (clinic_id, item_id);

    CREATE TABLE stock_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL, item_id uuid NOT NULL,
      movement_type varchar(30) NOT NULL, quantity numeric(14,3) NOT NULL, quantity_delta numeric(14,3) NOT NULL,
      reference varchar(180), reason text NOT NULL, idempotency_key varchar(120) NOT NULL,
      actor_user_id uuid NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT stock_movements_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT stock_movements_item_fk FOREIGN KEY (clinic_id, item_id) REFERENCES inventory_items(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT stock_movements_actor_fk FOREIGN KEY (clinic_id, actor_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT stock_movements_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT stock_movements_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT stock_movements_type_check CHECK (movement_type IN ('PURCHASE_RECEIPT','USAGE','ADJUSTMENT_IN','ADJUSTMENT_OUT')),
      CONSTRAINT stock_movements_quantity_check CHECK (quantity > 0),
      CONSTRAINT stock_movements_delta_check CHECK ((movement_type IN ('PURCHASE_RECEIPT','ADJUSTMENT_IN') AND quantity_delta = quantity) OR (movement_type IN ('USAGE','ADJUSTMENT_OUT') AND quantity_delta = -quantity))
    );
    CREATE INDEX stock_movements_item_time_idx ON stock_movements (clinic_id, item_id, occurred_at DESC);
    CREATE INDEX stock_movements_branch_time_idx ON stock_movements (clinic_id, branch_id, occurred_at DESC);

    CREATE TABLE inventory_counts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL, item_id uuid NOT NULL,
      expected_quantity numeric(14,3) NOT NULL, counted_quantity numeric(14,3) NOT NULL, variance numeric(14,3) NOT NULL,
      adjustment_movement_id uuid, note text, idempotency_key varchar(120) NOT NULL, counted_by uuid NOT NULL, counted_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT inventory_counts_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT inventory_counts_item_fk FOREIGN KEY (clinic_id, item_id) REFERENCES inventory_items(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT inventory_counts_movement_fk FOREIGN KEY (clinic_id, adjustment_movement_id) REFERENCES stock_movements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT inventory_counts_actor_fk FOREIGN KEY (clinic_id, counted_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT inventory_counts_adjustment_unique UNIQUE (adjustment_movement_id),
      CONSTRAINT inventory_counts_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT inventory_counts_counted_check CHECK (counted_quantity >= 0)
    );
    CREATE INDEX inventory_counts_item_time_idx ON inventory_counts (clinic_id, item_id, counted_at DESC);
  `);
  for (const code of permissions) await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  const [owners, rows] = await Promise.all([knex("roles").select("id", "clinic_id").where({ code: "OWNER" }), knex("permissions").select("id", "code").whereIn("code", permissions)]);
  const ids = Object.fromEntries(rows.map((row) => [row.code, row.id]));
  const assignments = owners.flatMap((role) => permissions.map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};
/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id); if (ids.length) { await knex("role_permissions").whereIn("permission_id", ids).delete(); await knex("permissions").whereIn("id", ids).delete(); }
  for (const table of ["inventory_counts", "stock_movements", "inventory_balances", "inventory_items"]) await knex.schema.dropTable(table);
};
