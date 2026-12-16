import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/db';
import {
  MONDAY, api, auth, book, clinicToday, createAdmin, createDoctor, futureWeekday, hours, loginToken, resetDb, signupPatient,
} from '../helpers';

const monday = futureWeekday(MONDAY, 1);
const tuesday = futureWeekday(2, 1);

const setupAdmin = async () => {
  const admin = await createAdmin();
  return { admin, token: await loginToken(admin.email) };
};
const addLeave = (token: string, profileId: string, body: Record<string, unknown>) =>
  api().post(`/api/admin/doctors/${profileId}/leaves`).set(auth(token)).send(body);

beforeEach(async () => { await resetDb(); });

describe('admin access control', () => {
  it('rejects anonymous callers, patients and doctors on every admin route', async () => {
    const doc = await createDoctor();
    const patient = await signupPatient();
    const docToken = await loginToken(doc.email);
    const routes: Array<[string, string]> = [
      ['get', '/api/admin/doctors'],
      ['post', `/api/admin/doctors/${doc.id}/profile`],
      ['post', `/api/admin/doctors/${doc.profileId}/leaves`],
      ['get', '/api/admin/emails'],
      ['post', '/api/admin/emails/x/retry'],
      ['get', '/api/admin/access-logs'],
    ];
    for (const [method, url] of routes) {
      expect((await (api() as any)[method](url)).status).toBe(401);
      expect((await (api() as any)[method](url).set(auth(patient.token))).status).toBe(403);
      expect((await (api() as any)[method](url).set(auth(docToken))).status).toBe(403);
    }
  });
});

describe('doctor profiles', () => {
  it('lists doctors with their profile and leave', async () => {
    await createDoctor({ name: 'Dr. B' });
    await createDoctor({ name: 'Dr. A', specialization: 'Neurology' });
    const { token } = await setupAdmin();
    const res = await api().get('/api/admin/doctors').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.doctors.map((d: any) => d.name)).toEqual(['Dr. A', 'Dr. B']); // sorted by name
    expect(res.body.doctors[0].doctorProfile).toMatchObject({ specialization: 'Neurology', slotDuration: 30, leaves: [] });
    expect(JSON.stringify(res.body)).not.toMatch(/password|\$2[aby]\$/);
  });

  it('creates and updates a profile', async () => {
    const user = await prisma.user.create({ data: { email: 'new.doc@test.local', password: 'x', role: 'DOCTOR', name: 'Dr. New' } });
    const { token } = await setupAdmin();
    const body = { specialization: '  Cardiology ', slotDuration: 20, workingHours: hours('08:00-12:00') };

    const created = await api().post(`/api/admin/doctors/${user.id}/profile`).set(auth(token)).send(body);
    expect(created.status).toBe(200);
    expect(created.body.profile).toMatchObject({ specialization: 'Cardiology', slotDuration: 20 });

    const updated = await api().post(`/api/admin/doctors/${user.id}/profile`).set(auth(token)).send({ ...body, slotDuration: 45 });
    expect(updated.body.profile.slotDuration).toBe(45);
    expect(await prisma.doctorProfile.count({ where: { userId: user.id } })).toBe(1); // upsert, not a second profile
  });

  it('validates the profile', async () => {
    const doc = await createDoctor();
    const { token } = await setupAdmin();
    const post = (body: Record<string, unknown>) => api().post(`/api/admin/doctors/${doc.id}/profile`).set(auth(token)).send(body);
    const ok = { specialization: 'Cardiology', slotDuration: 30, workingHours: hours() };

    expect((await post({ ...ok, specialization: '  ' })).status).toBe(400);
    expect((await post({ ...ok, slotDuration: 4 })).status).toBe(400);
    expect((await post({ ...ok, slotDuration: 241 })).status).toBe(400);
    expect((await post({ ...ok, slotDuration: 30.5 })).status).toBe(400);
    expect((await post({ ...ok, slotDuration: '30' })).status).toBe(400);
    expect((await post({ ...ok, workingHours: { funday: ['09:00-17:00'] } })).status).toBe(400);
    expect((await post({ ...ok, workingHours: { monday: ['17:00-09:00'] } })).status).toBe(400);
    expect((await post({ ...ok, workingHours: null })).status).toBe(400);
    expect((await post(ok)).status).toBe(200);
  });

  it('only accepts real doctor accounts', async () => {
    const patient = await signupPatient();
    const { token } = await setupAdmin();
    const body = { specialization: 'Cardiology', slotDuration: 30, workingHours: hours() };
    expect((await api().post(`/api/admin/doctors/${patient.id}/profile`).set(auth(token)).send(body)).status).toBe(404);
    expect((await api().post('/api/admin/doctors/00000000-0000-0000-0000-000000000000/profile').set(auth(token)).send(body)).status).toBe(404);
  });
});

describe('doctor leave', () => {
  it('records a leave day', async () => {
    const doc = await createDoctor();
    const { token } = await setupAdmin();
    const res = await addLeave(token, doc.profileId, { date: monday, reason: 'Conference' });
    expect(res.status).toBe(201);
    expect(res.body.cancelledAppointmentsCount).toBe(0);
    expect(await prisma.leave.count()).toBe(1);
  });

  it('cancels that day\'s scheduled appointments, frees the patients by email, and leaves other days alone', async () => {
    const doc = await createDoctor({ name: 'Dr. Yang' });
    const onLeave = await signupPatient('On Leave Day');
    const otherDay = await signupPatient('Other Day');
    const done = await signupPatient('Completed');
    const a = (await book(onLeave.token, { appointmentDate: monday, startTime: '10:00' })).body.appointment.id;
    const b = (await book(otherDay.token, { appointmentDate: tuesday, startTime: '10:00' })).body.appointment.id;
    const c = (await book(done.token, { appointmentDate: monday, startTime: '11:00' })).body.appointment.id;
    await prisma.appointment.update({ where: { id: c }, data: { status: 'COMPLETED' } });
    await prisma.emailQueue.deleteMany();

    const { token } = await setupAdmin();
    const res = await addLeave(token, doc.profileId, { date: monday, reason: 'Emergency' });
    expect(res.status).toBe(201);
    expect(res.body.cancelledAppointmentsCount).toBe(1);

    const status = async (id: string) => (await prisma.appointment.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(a)).toBe('CANCELLED');
    expect(await status(b)).toBe('SCHEDULED');
    expect(await status(c)).toBe('COMPLETED');

    const mails = await prisma.emailQueue.findMany({ where: { subject: 'Appointment Cancelled - Doctor on Leave' } });
    expect(mails.map((m) => m.to)).toEqual([onLeave.email]);
  });

  it('then keeps that day closed for booking', async () => {
    const doc = await createDoctor();
    const { token } = await setupAdmin();
    await addLeave(token, doc.profileId, { date: monday });
    const patient = await signupPatient();
    const res = await book(patient.token, { appointmentDate: monday });
    expect(res.status).toBe(400);
  });

  it('validates the date, the doctor and duplicates', async () => {
    const doc = await createDoctor();
    const { token } = await setupAdmin();
    expect((await addLeave(token, doc.profileId, { date: 'soon' })).status).toBe(400);
    expect((await addLeave(token, doc.profileId, {})).status).toBe(400);
    expect((await addLeave(token, doc.profileId, { date: '2020-01-06' })).status).toBe(400); // in the past
    expect((await addLeave(token, '00000000-0000-0000-0000-000000000000', { date: monday })).status).toBe(404);
    expect((await addLeave(token, doc.profileId, { date: clinicToday() })).status).toBe(201); // today is allowed
    expect((await addLeave(token, doc.profileId, { date: monday })).status).toBe(201);
    expect((await addLeave(token, doc.profileId, { date: monday })).status).toBe(409);
  });
});

describe('email delivery dashboard', () => {
  const mail = (over: Record<string, unknown>) =>
    prisma.emailQueue.create({ data: { to: 'x@test.local', subject: 'S', text: 'T', status: 'PENDING', ...over } as any });

  it('counts emails by status and lists the ones that had problems', async () => {
    await mail({ status: 'SENT' }); await mail({ status: 'SENT' });
    await mail({ status: 'PENDING', retries: 0 });
    await mail({ status: 'PENDING', retries: 2, lastError: 'timeout' });
    await mail({ status: 'FAILED', retries: 5, lastError: 'API key is invalid' });
    const { token } = await setupAdmin();
    const res = await api().get('/api/admin/emails').set(auth(token));
    expect(res.body.counts).toEqual({ PENDING: 2, SENT: 2, FAILED: 1 });
    expect(res.body.problems.map((p: any) => p.lastError).sort()).toEqual(['API key is invalid', 'timeout']);
  });

  it('re-queues a failed email for another try', async () => {
    const failed = await mail({ status: 'FAILED', retries: 5, lastError: 'API key is invalid' });
    const { token } = await setupAdmin();
    const res = await api().post(`/api/admin/emails/${failed.id}/retry`).set(auth(token));
    expect(res.status).toBe(200);
    const row = await prisma.emailQueue.findUniqueOrThrow({ where: { id: failed.id } });
    expect(row.retries).toBe(0);
    expect(row.lastError).toBeNull();
    expect(['PENDING', 'SENT']).toContain(row.status); // delivery starts straight away (console mock in tests)
  });

  it('only retries failed emails, and knows when an email does not exist', async () => {
    const sent = await mail({ status: 'SENT' });
    const { token } = await setupAdmin();
    expect((await api().post(`/api/admin/emails/${sent.id}/retry`).set(auth(token))).status).toBe(400);
    expect((await api().post('/api/admin/emails/00000000-0000-0000-0000-000000000000/retry').set(auth(token))).status).toBe(404);
  });
});
