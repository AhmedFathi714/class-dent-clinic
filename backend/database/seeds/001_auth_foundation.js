const bcrypt = require("bcrypt");
const { randomUUID } = require("node:crypto");
const { normalizeUsername } = require("../../src/shared/identity/username-policy");

const permissions = [
  "patients.view",
  "patients.search",
  "patients.create",
  "patients.update",
  "patients.deactivate",
  "patients.reactivate",
  "patients.view_clinical",
  "appointments.view",
  "appointments.create",
  "appointments.reschedule",
  "appointments.cancel",
  "appointments.outcome.correct",
  "appointments.check_in",
  "finance.payment.create",
  "finance.expense.create",
  "finance.today.view",
  "finance.history.view",
  "finance.transaction.void",
  "clinical.visit.view",
  "clinical.visit.create",
  "clinical.visit.edit",
  "treatment_plan.manage",
  "followups.manage",
  "followup.request",
  "inventory.view",
  "inventory.manage",
  "inventory.receive",
  "inventory.adjust",
  "inventory.count",
  "inventory.request",
  "suppliers.view",
  "suppliers.manage",
  "supplier_invoices.create",
  "supplier_payments.create",
  "appointments.communication.view",
  "appointments.communication.manage",
  "cash_day.open",
  "cash_day.reopen",
  "compensation.view",
  "compensation.manage",
  "goods_receipts.view",
  "goods_receipts.create",
  "reports.view",
  "users.manage",
  "settings.manage",
  "employees.view",
  "employees.create",
  "employees.update",
  "employees.deactivate",
  "employees.reactivate",
  "doctors.view",
  "doctors.manage",
  "services.view",
  "services.manage",
  "doctor_schedules.view",
  "doctor_schedules.view_own",
  "doctor_schedules.manage",
  "doctor_schedule_exceptions.manage",
  "appointments.mark_waiting",
  "appointments.mark_no_show",
  "visits.view",
  "visits.start",
  "visits.edit",
  "visits.complete",
  "checkout.complete",
  "payments.view",
  "payments.create",
  "payments.reverse",
  "patient_credits.create",
  "patient_credits.apply",
  "expenses.view",
  "expenses.create",
  "expenses.reverse",
  "cash_movements.view",
  "cash_movements.create",
  "cash_movements.reverse",
  "cash_day.view",
  "cash_day.close",
  "treatment_plans.view",
  "treatment_plans.manage",
  "treatment_billing.activate",
  "treatment_terms.recognize",
  "followups.view",
  "contact_attempts.create",
  "expense_categories.view",
  "expense_categories.manage",
  "finance_requests.view",
  "finance_requests.create",
  "finance_requests.review",
  "finance_requests.execute",
  "notifications.view",
  "announcements.send",
  "patient_documents.list",
  "patient_documents.upload_administrative",
  "patient_documents.upload_clinical",
  "patient_documents.download_administrative",
  "patient_documents.download_clinical",
  "patient_documents.quarantine",
  "patient_documents.print_financial",
  "patient_documents.print_clinical",
  "payments.external_reference.correct",
  "audit.view",
  "leads.view",
  "leads.create",
  "leads.update",
  "leads.communicate",
  "leads.close",
  "leads.reopen",
  "leads.convert",
  "finance.viewer.read",
];

const receptionPermissions = [
  "inventory.request",
  "patients.view",
  "patients.search",
  "patients.create",
  "patients.update",
  "appointments.view",
  "appointments.create",
  "appointments.reschedule",
  "appointments.cancel",
  "appointments.outcome.correct",
  "appointments.check_in",
  "finance.payment.create",
  "finance.expense.create",
  "finance.today.view",
  "doctors.view",
  "services.view",
  "doctor_schedules.view",
  "appointments.mark_waiting",
  "appointments.mark_no_show",
  "visits.view",
  "checkout.complete",
  "payments.view",
  "payments.create",
  "patient_credits.create",
  "patient_credits.apply",
  "expenses.view",
  "expenses.create",
  "cash_movements.view",
  "cash_movements.create",
  "cash_day.view",
  "cash_day.open",
  "cash_day.close",
  "expense_categories.view",
  "finance_requests.view",
  "finance_requests.create",
  "notifications.view",
  "patient_documents.list",
  "patient_documents.upload_administrative",
  "patient_documents.download_administrative",
  "patient_documents.print_financial",
  "treatment_billing.activate",
];

const doctorPermissions = [
  "patients.view",
  "patients.view_clinical",
  "clinical.visit.view",
  "clinical.visit.create",
  "clinical.visit.edit",
  "treatment_plan.manage",
  "treatment_plans.view",
  "treatment_plans.manage",
  "followup.request",
  "doctors.view",
  "services.view",
  "doctor_schedules.view_own",
  "visits.view",
  "visits.start",
  "visits.edit",
  "visits.complete",
  "notifications.view",
  "patient_documents.list",
  "patient_documents.upload_clinical",
  "patient_documents.download_clinical",
  "patient_documents.quarantine",
  "patient_documents.print_clinical",
];
const callCenterPermissions = [
  "patients.search",
  "patients.view",
  "patients.create",
  "appointments.view",
  "appointments.create",
  "appointments.reschedule",
  "appointments.cancel",
  "appointments.mark_no_show",
  "appointments.communication.view",
  "appointments.communication.manage",
  "followups.view",
  "followups.manage",
  "contact_attempts.create",
  "doctors.view",
  "services.view",
  "doctor_schedules.view",
  "notifications.view",
  "leads.view",
  "leads.create",
  "leads.update",
  "leads.communicate",
  "leads.close",
  "leads.reopen",
  "leads.convert",
];
const confirmationAgentPermissions = [
  "appointments.view",
  "appointments.cancel",
  "appointments.communication.view",
  "appointments.communication.manage",
  "contact_attempts.create",
  "notifications.view",
];

const roleDefinitions = [
  { code: "OWNER", name: "المالك / الإدارة" },
  { code: "RECEPTION", name: "الاستقبال" },
  { code: "DOCTOR", name: "طبيب" },
  { code: "CALL_CENTER", name: "خدمة العملاء" },
  { code: "CONFIRMATION_AGENT", name: "مسؤول تأكيد المواعيد" },
  { code: "FINANCE_VIEWER", name: "مراجع مالي" },
];

// Reference-only export for clean release initialization. Importing this module
// never invokes the development seed or creates any demonstration identities.
exports.authorizationCatalog = {
  permissions,
  roles: roleDefinitions,
  // Owner uses all registered active permissions, including those added by migrations.
  ownerPermissionExclusions: ["finance.viewer.read"],
  grants: {
    RECEPTION: receptionPermissions,
    DOCTOR: doctorPermissions,
    CALL_CENTER: callCenterPermissions,
    CONFIRMATION_AGENT: confirmationAgentPermissions,
    FINANCE_VIEWER: ["finance.viewer.read"],
  },
};

/** @param {import('knex').Knex} knex */
exports.seed = async function seed(knex) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Development auth seed must not run in production");
  }

  const saltRounds = Number(process.env.BCRYPT_SALT_ROUNDS || 12);

  await knex("clinics")
    .insert({
      id: randomUUID(),
      name: "Class Dent",
      code: "CLASS_DENT",
      timezone: "Africa/Cairo",
      is_active: true,
    })
    .onConflict("code")
    .merge({ name: "Class Dent", timezone: "Africa/Cairo", is_active: true });
  const clinic = await knex("clinics")
    .select("id")
    .where({ code: "CLASS_DENT" })
    .first();

  await knex("branches")
    .insert({
      id: randomUUID(),
      clinic_id: clinic.id,
      name: "فيصل",
      code: "MAIN",
      is_active: true,
    })
    .onConflict(["clinic_id", "code"])
    .merge({ name: "فيصل", is_active: true });
  const branch = await knex("branches")
    .select("id")
    .where({ clinic_id: clinic.id, code: "MAIN" })
    .first();

  const credentialUsers = await knex("users")
    .select("username", "password_hash")
    .where({ clinic_id: clinic.id })
    .whereIn("username", ["owner", "reception", "doctor"]);
  const existingHash = Object.fromEntries(
    credentialUsers.map((user) => [user.username, user.password_hash]),
  );
  const resolveHash = async (environmentName, fallbackUsername) => {
    if (process.env[environmentName])
      return bcrypt.hash(process.env[environmentName], saltRounds);
    if (existingHash[fallbackUsername]) return existingHash[fallbackUsername];
    throw new Error(
      `Development seed credential is required: ${environmentName}`,
    );
  };
  const [ownerPasswordHash, receptionPasswordHash, teamPasswordHash] =
    await Promise.all([
      resolveHash("DEV_OWNER_PASSWORD", "owner"),
      resolveHash("DEV_RECEPTION_PASSWORD", "reception"),
      resolveHash("DEV_TEAM_PASSWORD", "doctor"),
    ]);

  for (const code of permissions) {
    await knex("permissions")
      .insert({ id: randomUUID(), code, description: code, is_active: true })
      .onConflict("code")
      .merge({ description: code, is_active: true });
  }
  for (const role of roleDefinitions) {
    await knex("roles")
      .insert({
        id: randomUUID(),
        clinic_id: clinic.id,
        ...role,
        is_active: true,
      })
      .onConflict(["clinic_id", "code"])
      .merge({ name: role.name, is_active: true });
  }

  const users = [
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "owner",
      email: "owner@classdent.local",
      display_name: "مدير Class Dent",
      password_hash: ownerPasswordHash,
      status: "ACTIVE",
    },
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "reception",
      email: "reception@classdent.local",
      display_name: "سارة محمد",
      password_hash: receptionPasswordHash,
      status: "ACTIVE",
    },
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "doctor",
      email: "doctor@classdent.local",
      display_name: "د. أحمد سالم",
      password_hash: teamPasswordHash,
      status: "ACTIVE",
    },
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "callcenter",
      email: "callcenter@classdent.local",
      display_name: "منى عادل",
      password_hash: teamPasswordHash,
      status: "ACTIVE",
    },
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "confirmation",
      email: "confirmation@classdent.local",
      display_name: "وكيل تأكيد تجريبي",
      password_hash: teamPasswordHash,
      status: "ACTIVE",
    },
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "invited",
      email: "invited@classdent.local",
      display_name: "موظف مدعو",
      password_hash: null,
      status: "INVITED",
    },
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "disabled",
      email: "disabled@classdent.local",
      display_name: "موظف معطل",
      password_hash: teamPasswordHash,
      status: "DISABLED",
    },
    {
      id: randomUUID(),
      clinic_id: clinic.id,
      username: "locked",
      email: "locked@classdent.local",
      display_name: "موظف مقفل",
      password_hash: teamPasswordHash,
      status: "LOCKED",
    },
    ...[
      ["dr.salma", "dr.salma@classdent.local", "د. سلمى علي"],
      ["dr.belal", "dr.belal@classdent.local", "د. بلال سيد"],
      ["dr.safi", "dr.safi@classdent.local", "د. صافي الشوربجي"],
    ].map(([username, email, display_name]) => ({
      id: randomUUID(),
      clinic_id: clinic.id,
      username,
      email,
      display_name,
      password_hash: teamPasswordHash,
      status: "ACTIVE",
    })),
  ];
  for (const user of users) {
    const normalizedUser = {
      ...user,
      username: normalizeUsername(user.username),
    };
    await knex("users")
      .insert(normalizedUser)
      .onConflict(knex.raw("(lower(username))"))
      .merge({
        email: normalizedUser.email,
        display_name: normalizedUser.display_name,
      });
  }
  const [roleRows, permissionRows, userRows] = await Promise.all([
    knex("roles").select("id", "code").where({ clinic_id: clinic.id }),
    knex("permissions").select("id", "code"),
    knex("users")
      .select("id", "username")
      .where({ clinic_id: clinic.id })
      .whereIn(
        "username",
        users.map((user) => user.username),
      ),
  ]);
  const roleId = Object.fromEntries(
    roleRows.map((role) => [role.code, role.id]),
  );
  const permissionId = Object.fromEntries(
    permissionRows.map((permission) => [permission.code, permission.id]),
  );
  const userId = Object.fromEntries(
    userRows.map((user) => [user.username, user.id]),
  );
  const userRole = {
    owner: "OWNER",
    reception: "RECEPTION",
    doctor: "DOCTOR",
    callcenter: "CALL_CENTER",
    confirmation: "CONFIRMATION_AGENT",
    invited: "RECEPTION",
    disabled: "RECEPTION",
    locked: "RECEPTION",
    "dr.salma": "DOCTOR",
    "dr.belal": "DOCTOR",
    "dr.safi": "DOCTOR",
  };

  await knex("user_branches")
    .insert(
      Object.values(userId).map((id) => ({
        clinic_id: clinic.id,
        user_id: id,
        branch_id: branch.id,
      })),
    )
    .onConflict(["user_id", "branch_id"])
    .ignore();
  await knex("user_roles")
    .insert(
      Object.entries(userRole).map(([username, role]) => ({
        clinic_id: clinic.id,
        user_id: userId[username],
        role_id: roleId[role],
      })),
    )
    .onConflict(["user_id", "role_id"])
    .ignore();

  for (const user of users) {
    const existing = await knex("employees")
      .select("id")
      .where({ user_id: userId[user.username] })
      .first();
    if (!existing) {
      await knex("employees").insert({
        id: randomUUID(),
        clinic_id: clinic.id,
        user_id: userId[user.username],
        full_name: user.display_name,
        phone: user.phone ?? null,
        employment_status: "ACTIVE",
      });
    }
  }
  await knex("employees")
    .where({ clinic_id: clinic.id, user_id: userId.callcenter })
    .update({ full_name: "منى عادل", job_title: "Call Center" });
  await knex("employees")
    .where({ clinic_id: clinic.id, user_id: userId.confirmation })
    .update({
      full_name: "وكيل تأكيد تجريبي",
      job_title: "Confirmation Agent",
    });
  for (const username of ["dr.salma", "dr.belal", "dr.safi"]) {
    const source = users.find((user) => user.username === username);
    await knex("employees")
      .where({ clinic_id: clinic.id, user_id: userId[username] })
      .update({ full_name: source.display_name });
  }
  const employeeRows = await knex("employees")
    .select("id", "user_id")
    .where({ clinic_id: clinic.id })
    .whereIn("user_id", Object.values(userId));
  await knex("employee_branches")
    .insert(
      employeeRows.map((employee) => ({
        clinic_id: clinic.id,
        employee_id: employee.id,
        branch_id: branch.id,
      })),
    )
    .onConflict(["employee_id", "branch_id"])
    .ignore();

  const doctorUserIds = ["doctor", "dr.salma", "dr.belal", "dr.safi"].map(
    (username) => userId[username],
  );
  const doctorEmployees = await knex("employees")
    .select("id")
    .whereIn("user_id", doctorUserIds);
  for (const employee of doctorEmployees) {
    const exists = await knex("doctor_profiles")
      .where({ employee_id: employee.id })
      .first();
    if (!exists)
      await knex("doctor_profiles").insert({
        id: randomUUID(),
        clinic_id: clinic.id,
        employee_id: employee.id,
        specialty: null,
        status: "ACTIVE",
      });
  }

  await knex.transaction(async (trx) => {
    const bookingWindow = await trx("clinic_booking_window_versions")
      .where({ clinic_id: clinic.id })
      .first();
    if (!bookingWindow) {
      await trx("clinic_booking_window_versions").insert({
        id: randomUUID(),
        clinic_id: clinic.id,
        effective_from: "2026-10-11",
        revision: 1,
        start_minute: 720,
        end_minute: 1320,
        created_by: userId.owner,
      });
    }

    const seededSchedules = {
      "dr.salma": [6, 3],
      "dr.belal": [7, 2],
      "dr.safi": [1, 4],
    };
    const profiles = await trx("doctor_profiles")
      .select("doctor_profiles.id", "employees.user_id")
      .join("employees", function joinEmployee() {
        this.on("employees.id", "=", "doctor_profiles.employee_id").andOn(
          "employees.clinic_id",
          "=",
          "doctor_profiles.clinic_id",
        );
      })
      .where({ "doctor_profiles.clinic_id": clinic.id })
      .whereIn("employees.user_id", doctorUserIds);
    const profileByUserId = Object.fromEntries(
      profiles.map((profile) => [profile.user_id, profile.id]),
    );
    for (const [username, weekdays] of Object.entries(seededSchedules)) {
      const doctorId = profileByUserId[userId[username]];
      if (!doctorId)
        throw new Error(`Missing seeded Doctor profile: ${username}`);
      const existingSchedule = await trx("doctor_schedule_versions")
        .where({ clinic_id: clinic.id, doctor_id: doctorId })
        .first();
      if (existingSchedule) continue;
      const versionId = randomUUID();
      await trx("doctor_schedule_versions").insert({
        id: versionId,
        clinic_id: clinic.id,
        doctor_id: doctorId,
        effective_from: "2026-10-11",
        revision: 1,
        created_by: userId.owner,
      });
      await trx("doctor_weekly_intervals").insert(
        weekdays.map((weekdayIso) => ({
          id: randomUUID(),
          clinic_id: clinic.id,
          schedule_version_id: versionId,
          branch_id: branch.id,
          weekday_iso: weekdayIso,
          start_minute: 960,
          end_minute: 1320,
        })),
      );
    }
  });

  await require('../fixtures/retire-legacy-doctor').retireLegacyDoctor(knex, clinic.id, userId.owner);
  await require('../fixtures/retire-legacy-doctor').retireDepartedDoctor(knex, clinic.id, userId.owner);

  const initialServices = [
    "كشف",
    "استشارة",
    "حشو",
    "علاج عصب",
    "تنظيف",
    "خلع",
    "خلع جراحي",
    "تركيبات",
    "تركيب مؤقت",
    "تركيب دائم",
    "تقويم",
    "زراعة",
    "تبييض",
  ];
  for (const name of initialServices) {
    const exists = await knex("services")
      .where({ clinic_id: clinic.id })
      .whereRaw("lower(name) = lower(?)", [name])
      .first();
    if (!exists)
      await knex("services").insert({
        id: randomUUID(),
        clinic_id: clinic.id,
        name,
        reference_price: "200.00",
        status: "ACTIVE",
      });
  }

  const expenseCategories = [
    "مستلزمات طبية",
    "كهرباء",
    "مياه",
    "إيجار",
    "رواتب",
    "شراء مستلزمات",
    "أخرى",
  ];
  for (const name of expenseCategories) {
    await knex("expense_categories")
      .insert({
        id: randomUUID(),
        clinic_id: clinic.id,
        name,
        status: "ACTIVE",
      })
      .onConflict(["clinic_id", "name"])
      .ignore();
  }

  await knex("role_permissions")
    .whereIn("role_id", Object.values(roleId))
    .delete();
  await knex("role_permissions").insert([
    ...permissionRows.filter((permission) => permission.code !== "finance.viewer.read").map((permission) => ({
      clinic_id: clinic.id,
      role_id: roleId.OWNER,
      permission_id: permission.id,
    })),
    ...receptionPermissions.map((code) => ({
      clinic_id: clinic.id,
      role_id: roleId.RECEPTION,
      permission_id: permissionId[code],
    })),
    ...doctorPermissions.map((code) => ({
      clinic_id: clinic.id,
      role_id: roleId.DOCTOR,
      permission_id: permissionId[code],
    })),
    ...callCenterPermissions.map((code) => ({
      clinic_id: clinic.id,
      role_id: roleId.CALL_CENTER,
      permission_id: permissionId[code],
    })),
    ...confirmationAgentPermissions.map((code) => ({
      clinic_id: clinic.id,
      role_id: roleId.CONFIRMATION_AGENT,
      permission_id: permissionId[code],
    })),
    {
      clinic_id: clinic.id,
      role_id: roleId.FINANCE_VIEWER,
      permission_id: permissionId["finance.viewer.read"],
    },
  ]);
};
