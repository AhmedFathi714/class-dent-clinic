exports.retireLegacyDoctor = async function retireLegacyDoctor(knex, clinicId, actorId) {
  if (process.env.NODE_ENV === 'production') throw new Error('Synthetic fixture retirement is forbidden in production');
  return knex.transaction(async trx => {
    const user = await trx('users').where({ clinic_id: clinicId, username: 'doctor', email: 'doctor@classdent.local' }).forUpdate().first();
    if (!user) return;
    if (user.display_name !== 'د. أحمد سالم') throw new Error('Legacy synthetic identity changed; manual review required');
    const employee = await trx('employees').where({ clinic_id: clinicId, user_id: user.id }).forUpdate().first();
    if (!employee || employee.full_name !== 'د. أحمد سالم') throw new Error('Legacy synthetic employee identity changed');
    const doctor = await trx('doctor_profiles').where({ clinic_id: clinicId, employee_id: employee.id }).forUpdate().first();
    if (!doctor) throw new Error('Legacy synthetic doctor profile is missing');
    if (user.status === 'DISABLED' && employee.employment_status === 'INACTIVE' && doctor.status === 'INACTIVE') return;
    await trx('users').where({ id: user.id, clinic_id: clinicId }).update({ status: 'DISABLED', updated_at: trx.fn.now() });
    await trx('employees').where({ id: employee.id, clinic_id: clinicId }).update({ employment_status: 'INACTIVE', updated_at: trx.fn.now() });
    await trx('doctor_profiles').where({ id: doctor.id, clinic_id: clinicId }).update({ status: 'INACTIVE', updated_at: trx.fn.now() });
    await trx('auth_sessions').where({ user_id: user.id }).whereNull('revoked_at').update({ revoked_at: trx.fn.now(), revoked_reason: 'ACCOUNT_DISABLED' });
    await trx('audit_logs').insert({ clinic_id: clinicId, actor_user_id: actorId, action: 'SYNTHETIC_DOCTOR_RETIRED', entity_type: 'DOCTOR', entity_id: doctor.id, metadata: JSON.stringify({ employeeId: employee.id, userId: user.id, historyPreserved: true }) });
  });
};

exports.retireDepartedDoctor = async function retireDepartedDoctor(knex, clinicId, actorId) {
  if (process.env.NODE_ENV === 'production') throw new Error('Departed fixture retirement is forbidden in production');
  return knex.transaction(async trx => {
    const user = await trx('users').where({ clinic_id: clinicId, username: 'dr.safi', email: 'dr.safi@classdent.local' }).forUpdate().first();
    if (!user) return;
    if (user.display_name !== 'د. صافي الشوربجي') throw new Error('Departed doctor identity changed; manual review required');
    const employee = await trx('employees').where({ clinic_id: clinicId, user_id: user.id }).forUpdate().first();
    if (!employee || employee.full_name !== 'د. صافي الشوربجي') throw new Error('Departed doctor employee identity changed');
    const doctor = await trx('doctor_profiles').where({ clinic_id: clinicId, employee_id: employee.id }).forUpdate().first();
    if (!doctor) throw new Error('Departed doctor profile is missing');
    if (user.status === 'DISABLED' && employee.employment_status === 'INACTIVE' && doctor.status === 'INACTIVE') return;
    await trx('users').where({ id: user.id, clinic_id: clinicId }).update({ status: 'DISABLED', updated_at: trx.fn.now() });
    await trx('employees').where({ id: employee.id, clinic_id: clinicId }).update({ employment_status: 'INACTIVE', updated_at: trx.fn.now() });
    await trx('doctor_profiles').where({ id: doctor.id, clinic_id: clinicId }).update({ status: 'INACTIVE', updated_at: trx.fn.now() });
    await trx('auth_sessions').where({ user_id: user.id }).whereNull('revoked_at').update({ revoked_at: trx.fn.now(), revoked_reason: 'ACCOUNT_DISABLED' });
    await trx('audit_logs').insert({ clinic_id: clinicId, actor_user_id: actorId, action: 'DEPARTED_DOCTOR_ARCHIVED', entity_type: 'DOCTOR', entity_id: doctor.id, metadata: JSON.stringify({ employeeId: employee.id, userId: user.id, historyPreserved: true }) });
  });
};
