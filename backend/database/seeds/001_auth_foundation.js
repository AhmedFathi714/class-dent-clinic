const bcrypt = require("bcrypt");
const { randomUUID } = require("node:crypto");

const permissions = [
  "patients.view", "patients.search", "patients.create", "patients.view_clinical",
  "appointments.view", "appointments.create", "appointments.reschedule", "appointments.cancel", "appointments.check_in",
  "finance.payment.create", "finance.expense.create", "finance.today.view", "finance.history.view", "finance.transaction.void",
  "clinical.visit.view", "clinical.visit.create", "clinical.visit.edit", "treatment_plan.manage",
  "followups.manage", "followup.request", "inventory.view", "inventory.adjust",
  "reports.view", "users.manage", "settings.manage",
];

const receptionPermissions = [
  "patients.view", "patients.search", "appointments.view", "appointments.create",
  "appointments.reschedule", "appointments.check_in", "finance.payment.create",
  "finance.expense.create", "finance.today.view",
];

const doctorPermissions = ["patients.view_clinical", "clinical.visit.view", "clinical.visit.create", "clinical.visit.edit", "treatment_plan.manage", "followup.request"];
const callCenterPermissions = ["patients.search", "patients.create", "appointments.view", "appointments.create", "appointments.reschedule", "followups.manage"];

const roleDefinitions = [
  { code: "OWNER", name: "المالك / الإدارة" },
  { code: "RECEPTION", name: "الاستقبال" },
  { code: "DOCTOR", name: "طبيب" },
  { code: "CALL_CENTER", name: "خدمة العملاء" },
];

/** @param {import('knex').Knex} knex */
exports.seed = async function seed(knex) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Development auth seed must not run in production");
  }

  const requiredSeedCredentials = ["DEV_OWNER_PASSWORD", "DEV_RECEPTION_PASSWORD", "DEV_TEAM_PASSWORD"];
  const missingCredentials = requiredSeedCredentials.filter((name) => !process.env[name]);
  if (missingCredentials.length > 0) {
    throw new Error(`Development seed credentials are required: ${missingCredentials.join(", ")}`);
  }

  const ownerPassword = process.env.DEV_OWNER_PASSWORD;
  const receptionPassword = process.env.DEV_RECEPTION_PASSWORD;
  const teamPassword = process.env.DEV_TEAM_PASSWORD;
  const saltRounds = Number(process.env.BCRYPT_SALT_ROUNDS || 12);

  await knex("clinics").insert({
    id: randomUUID(), name: "Class Dent", code: "CLASS_DENT", timezone: "Africa/Cairo", is_active: true,
  }).onConflict("code").merge({ name: "Class Dent", timezone: "Africa/Cairo", is_active: true });
  const clinic = await knex("clinics").select("id").where({ code: "CLASS_DENT" }).first();

  await knex("branches").insert({
    id: randomUUID(), clinic_id: clinic.id, name: "الشيخ زايد", code: "MAIN", is_active: true,
  }).onConflict(["clinic_id", "code"]).merge({ name: "الشيخ زايد", is_active: true });
  const branch = await knex("branches").select("id").where({ clinic_id: clinic.id, code: "MAIN" }).first();

  for (const code of permissions) {
    await knex("permissions").insert({ id: randomUUID(), code, description: code, is_active: true })
      .onConflict("code").merge({ description: code, is_active: true });
  }
  for (const role of roleDefinitions) {
    await knex("roles").insert({ id: randomUUID(), clinic_id: clinic.id, ...role, is_active: true })
      .onConflict(["clinic_id", "code"]).merge({ name: role.name, is_active: true });
  }

  const users = [
    {
      id: randomUUID(), clinic_id: clinic.id, username: "owner", email: "owner@classdent.local",
      display_name: "مدير Class Dent", password_hash: await bcrypt.hash(ownerPassword, saltRounds), status: "ACTIVE",
    },
    {
      id: randomUUID(), clinic_id: clinic.id, username: "reception", email: "reception@classdent.local",
      display_name: "سارة محمد", password_hash: await bcrypt.hash(receptionPassword, saltRounds), status: "ACTIVE",
    },
    {
      id: randomUUID(), clinic_id: clinic.id, username: "doctor", email: "doctor@classdent.local",
      display_name: "د. أحمد سالم", password_hash: await bcrypt.hash(teamPassword, saltRounds), status: "ACTIVE",
    },
    {
      id: randomUUID(), clinic_id: clinic.id, username: "callcenter", email: "callcenter@classdent.local",
      display_name: "فريق خدمة العملاء", password_hash: await bcrypt.hash(teamPassword, saltRounds), status: "ACTIVE",
    },
    {
      id: randomUUID(), clinic_id: clinic.id, username: "invited", email: "invited@classdent.local",
      display_name: "موظف مدعو", password_hash: null, status: "INVITED",
    },
    {
      id: randomUUID(), clinic_id: clinic.id, username: "disabled", email: "disabled@classdent.local",
      display_name: "موظف معطل", password_hash: await bcrypt.hash(teamPassword, saltRounds), status: "DISABLED",
    },
    {
      id: randomUUID(), clinic_id: clinic.id, username: "locked", email: "locked@classdent.local",
      display_name: "موظف مقفل", password_hash: await bcrypt.hash(teamPassword, saltRounds), status: "LOCKED",
    },
  ];
  for (const user of users) {
    await knex("users").insert(user).onConflict(["clinic_id", "username"]).merge({
      email: user.email,
      display_name: user.display_name,
      password_hash: user.password_hash,
      status: user.status,
    });
  }

  const [roleRows, permissionRows, userRows] = await Promise.all([
    knex("roles").select("id", "code").where({ clinic_id: clinic.id }),
    knex("permissions").select("id", "code"),
    knex("users").select("id", "username").where({ clinic_id: clinic.id }).whereIn("username", users.map((user) => user.username)),
  ]);
  const roleId = Object.fromEntries(roleRows.map((role) => [role.code, role.id]));
  const permissionId = Object.fromEntries(permissionRows.map((permission) => [permission.code, permission.id]));
  const userId = Object.fromEntries(userRows.map((user) => [user.username, user.id]));
  const userRole = { owner: "OWNER", reception: "RECEPTION", doctor: "DOCTOR", callcenter: "CALL_CENTER", invited: "RECEPTION", disabled: "RECEPTION", locked: "RECEPTION" };

  await knex("user_branches").insert(Object.values(userId).map((id) => ({ clinic_id: clinic.id, user_id: id, branch_id: branch.id }))).onConflict(["user_id", "branch_id"]).ignore();
  await knex("user_roles").insert(Object.entries(userRole).map(([username, role]) => ({ clinic_id: clinic.id, user_id: userId[username], role_id: roleId[role] }))).onConflict(["user_id", "role_id"]).ignore();

  await knex("role_permissions").whereIn("role_id", Object.values(roleId)).delete();
  await knex("role_permissions").insert([
    ...permissions.map((code) => ({ clinic_id: clinic.id, role_id: roleId.OWNER, permission_id: permissionId[code] })),
    ...receptionPermissions.map((code) => ({ clinic_id: clinic.id, role_id: roleId.RECEPTION, permission_id: permissionId[code] })),
    ...doctorPermissions.map((code) => ({ clinic_id: clinic.id, role_id: roleId.DOCTOR, permission_id: permissionId[code] })),
    ...callCenterPermissions.map((code) => ({ clinic_id: clinic.id, role_id: roleId.CALL_CENTER, permission_id: permissionId[code] })),
  ]);
};
