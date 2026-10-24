exports.up = async function(knex) {
  await knex.raw(`
    CREATE TABLE inventory_supply_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL,
      requested_date date NOT NULL, note text, destination text,
      status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','PARTIALLY_ISSUED','ISSUED')),
      requested_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), idempotency_key text NOT NULL,
      UNIQUE(clinic_id,id), UNIQUE(clinic_id,idempotency_key),
      FOREIGN KEY(clinic_id,branch_id) REFERENCES branches(clinic_id,id),
      FOREIGN KEY(clinic_id,requested_by) REFERENCES users(clinic_id,id)
    );
    CREATE TABLE inventory_supply_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, request_id uuid NOT NULL, item_id uuid NOT NULL,
      requested_quantity numeric(14,3) NOT NULL CHECK(requested_quantity>0),
      issued_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK(issued_quantity>=0 AND issued_quantity<=requested_quantity),
      returned_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK(returned_quantity>=0 AND returned_quantity<=issued_quantity),
      unit_snapshot text NOT NULL, UNIQUE(clinic_id,id), UNIQUE(request_id,item_id),
      FOREIGN KEY(clinic_id,request_id) REFERENCES inventory_supply_requests(clinic_id,id),
      FOREIGN KEY(clinic_id,item_id) REFERENCES inventory_items(clinic_id,id)
    );
    CREATE TABLE inventory_supply_operations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, request_id uuid NOT NULL,
      operation_type text NOT NULL CHECK(operation_type IN ('ISSUE','RETURN')),
      idempotency_key text NOT NULL, payload jsonb NOT NULL, actor_user_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(clinic_id,id), UNIQUE(clinic_id,idempotency_key),
      FOREIGN KEY(clinic_id,request_id) REFERENCES inventory_supply_requests(clinic_id,id),
      FOREIGN KEY(clinic_id,actor_user_id) REFERENCES users(clinic_id,id)
    );
    CREATE TABLE inventory_supply_movements (
      clinic_id uuid NOT NULL, operation_id uuid NOT NULL, line_id uuid NOT NULL, movement_id uuid NOT NULL,
      PRIMARY KEY(operation_id,line_id), UNIQUE(movement_id),
      FOREIGN KEY(clinic_id,operation_id) REFERENCES inventory_supply_operations(clinic_id,id),
      FOREIGN KEY(clinic_id,line_id) REFERENCES inventory_supply_lines(clinic_id,id),
      FOREIGN KEY(clinic_id,movement_id) REFERENCES stock_movements(clinic_id,id)
    );
    CREATE INDEX inventory_supply_queue_idx ON inventory_supply_requests(clinic_id,branch_id,requested_date);
  `);
  const [permission] = await knex('permissions').insert({code:'inventory.request',description:'Request daily supplies without issuing stock',is_active:true}).onConflict('code').merge().returning('id');
  const roles=await knex('roles').whereIn('code',['OWNER','RECEPTION']);
  for(const role of roles)await knex('role_permissions').insert({clinic_id:role.clinic_id,role_id:role.id,permission_id:permission.id}).onConflict(['role_id','permission_id']).ignore();
};
exports.down=async()=>{throw new Error('Supply issue history requires a reviewed forward migration.');};
