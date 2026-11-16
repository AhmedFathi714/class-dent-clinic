import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../app';
import { db } from '../../shared/database/knex';

if (process.env.RUN_DB_INTEGRATION === 'true') require('../../../scripts/test-database-guard').assertSafeTestDatabase();

describe.skipIf(process.env.RUN_DB_INTEGRATION !== 'true')('Synthetic Doctor retirement', () => {
  afterAll(async () => { await db.destroy(); });
  it('excludes the retired fixture operationally while retaining its authorized history identity', async () => {
    const login = await request(app).post('/api/auth/login').send({ identifier: 'owner', password: process.env.DEV_OWNER_PASSWORD });
    expect(login.status).toBe(200);
    const auth = `Bearer ${login.body.data.accessToken}`;
    const identity = await db('users as u').join('employees as e', 'e.user_id', 'u.id').join('doctor_profiles as d', 'd.employee_id', 'e.id').where('u.username','doctor').select('d.id','d.status','e.employment_status','u.status as user_status').first();
    expect(identity).toMatchObject({ status: 'INACTIVE', employment_status: 'INACTIVE', user_status: 'DISABLED' });
    const active = await request(app).get('/api/doctors?activeOnly=true').set('Authorization',auth);
    expect(active.status).toBe(200);
    expect(active.body.data.some((row: {id: string}) => row.id === identity.id)).toBe(false);
    expect((await request(app).get(`/api/doctors/${identity.id}`).set('Authorization',auth)).status).toBe(200);
    const branchId = login.body.data.branches[0].id;
    const availability = await request(app).get(`/api/appointments/availability?doctorId=${identity.id}&branchId=${branchId}&date=2026-10-25&purpose=DENTAL_EXAM`).set('Authorization',auth);
    expect(availability.status).toBe(409);
    const patient = await request(app).post('/api/patients').set('Authorization',auth).send({ fullName: 'Synthetic retired doctor booking test', phone: '01008886655', registrationBranchId: branchId });
    expect(patient.status, JSON.stringify(patient.body)).toBe(201);
    const booking = await request(app).post('/api/appointments').set('Authorization',auth).send({ patientId: patient.body.data.patient.id, doctorId: identity.id, branchId, purpose: 'DENTAL_EXAM', source: 'RECEPTION', startsLocal: '2026-10-25T16:00', patientAgreed: true, idempotencyKey: 'retired-doctor-booking-test' });
    expect(booking.status).toBe(409);
    expect(booking.body.error.code).toBe('DOCTOR_INACTIVE');
    const belal = await db('doctor_profiles as d').join('employees as e','e.id','d.employee_id').join('users as u','u.id','e.user_id').where('u.username','dr.belal').select('d.id').first();
    const version = await db('doctor_schedule_versions').select('*',db.raw('effective_from::text AS effective_date')).where({doctor_id:belal.id}).orderBy('revision').first();
    const intervals = await db('doctor_weekly_intervals').where({schedule_version_id:version.id}).orderBy('weekday_iso');
    expect(version.effective_date).toBe('2026-10-11');
    expect(intervals.map(i=>[i.weekday_iso,i.start_minute,i.end_minute])).toEqual([[2,960,1320],[7,960,1320]]);

    const departed = await db('users as u')
      .join('employees as e', 'e.user_id', 'u.id')
      .join('doctor_profiles as d', 'd.employee_id', 'e.id')
      .where('u.username', 'dr.safi')
      .select('d.id', 'd.status', 'e.employment_status', 'u.status as user_status')
      .first();
    expect(departed).toMatchObject({ status: 'INACTIVE', employment_status: 'INACTIVE', user_status: 'DISABLED' });
    expect(active.body.data.some((row: {id: string}) => row.id === departed.id)).toBe(false);
  });
});
