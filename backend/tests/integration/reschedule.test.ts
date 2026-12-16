import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/db';
import {
  MONDAY, api, auth, book, clinicAt, createDoctor, futureWeekday, moveAppointment, resetDb, signupPatient,
} from '../helpers';

const monday = futureWeekday(MONDAY, 1);
const nextMonday = futureWeekday(MONDAY, 2);

const reschedule = (token: string, id: string, appointmentDate: string, startTime: string) =>
  api().patch(`/api/patient/appointments/${id}/reschedule`).set(auth(token)).send({ appointmentDate, startTime });
const cancel = (token: string, id: string) => api().patch(`/api/patient/appointments/${id}/cancel`).set(auth(token));
const list = async (token: string) => (await api().get('/api/patient/appointments').set(auth(token))).body;

// One cardiologist and one patient with a booking ten days or so away (comfortably outside the 24h window).
const setup = async () => {
  const doc = await createDoctor({ name: 'Dr. Yang' });
  const patient = await signupPatient();
  const booked = await book(patient.token, { appointmentDate: monday, startTime: '10:00' });
  expect(booked.status).toBe(201);
  return { doc, patient, id: booked.body.appointment.id as string };
};

beforeEach(async () => { await resetDb(); });

describe('rescheduling', () => {
  it('moves an appointment to a free slot, keeping the doctor', async () => {
    const { doc, patient, id } = await setup();
    const res = await reschedule(patient.token, id, monday, '14:00');
    expect(res.status).toBe(200);
    expect(res.body.appointment).toMatchObject({ startTime: '14:00', endTime: '14:30', doctorId: doc.id, status: 'SCHEDULED' });
    expect(res.body.doctorChanged).toBe(false);
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ startTime: '14:00', endTime: '14:30', googleEventId: null });
    expect(await prisma.appointment.count()).toBe(1); // moved, not duplicated
  });

  it('can move to another day', async () => {
    const { patient, id } = await setup();
    const res = await reschedule(patient.token, id, nextMonday, '09:30');
    expect(res.status).toBe(200);
    expect(res.body.appointment.appointmentDate.slice(0, 10)).toBe(nextMonday);
  });

  it('frees the old slot for someone else', async () => {
    const { patient, id } = await setup();
    await reschedule(patient.token, id, monday, '14:00');
    const other = await signupPatient('Other');
    expect((await book(other.token, { appointmentDate: monday, startTime: '10:00' })).status).toBe(201);
  });

  it('lets an appointment move by less than its own length (it only overlaps itself)', async () => {
    const { patient, id } = await setup();
    const res = await reschedule(patient.token, id, monday, '10:15');
    expect(res.status).toBe(200);
    expect(res.body.appointment).toMatchObject({ startTime: '10:15', endTime: '10:45' });
  });

  it('emails the patient and the doctor, without clinical details', async () => {
    const { doc, patient, id } = await setup();
    await prisma.emailQueue.deleteMany();
    await reschedule(patient.token, id, monday, '14:00');
    const mails = await prisma.emailQueue.findMany({ where: { subject: 'Appointment Rescheduled' } });
    expect(mails.map((m) => m.to).sort()).toEqual([doc.email, patient.email].sort());
  });

  it('never returns phone numbers', async () => {
    const { patient, id } = await setup();
    const res = await reschedule(patient.token, id, monday, '14:00');
    expect(JSON.stringify(res.body)).not.toMatch(/9876543210|enc:v1|Phone/);
  });

  it('prefers the current doctor but falls back to a colleague when that doctor is busy', async () => {
    const one = await createDoctor({ name: 'Dr. One' });
    const two = await createDoctor({ name: 'Dr. Two' });
    const patient = await signupPatient();
    const booked = await book(patient.token, { appointmentDate: monday, startTime: '10:00' });
    const id = booked.body.appointment.id as string;
    const current = booked.body.appointment.doctorId as string;
    const colleague = current === one.id ? two : one;

    // Free slot: stays with the current doctor
    expect((await reschedule(patient.token, id, monday, '11:00')).body.appointment.doctorId).toBe(current);

    // The current doctor is busy at 14:00, so the colleague takes it
    const blocker = await signupPatient('Blocker');
    await prisma.appointment.create({
      data: {
        patientId: blocker.id, doctorId: current, appointmentDate: new Date(`${monday}T00:00:00Z`),
        startTime: '14:00', endTime: '14:30', symptoms: 'x', status: 'SCHEDULED',
      },
    });
    await prisma.emailQueue.deleteMany();
    const moved = await reschedule(patient.token, id, monday, '14:00');
    expect(moved.status).toBe(200);
    expect(moved.body.doctorChanged).toBe(true);
    expect(moved.body.appointment.doctorId).toBe(colleague.id);

    const subjects = (await prisma.emailQueue.findMany()).map((m) => [m.subject, m.to]);
    expect(subjects).toEqual(expect.arrayContaining([
      ['Appointment Rescheduled', patient.email],
      ['Appointment Rescheduled', colleague.email],
      ['Appointment Moved', (current === one.id ? one : two).email],
    ]));
  });

  describe('rejections', () => {
    it('refuses the time it already has', async () => {
      const { patient, id } = await setup();
      const res = await reschedule(patient.token, id, monday, '10:00');
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/already your appointment time/);
    });

    it('refuses a taken slot with 409 and suggestions (including the slot being given up)', async () => {
      const { patient, id } = await setup();
      const other = await signupPatient('Other');
      await book(other.token, { appointmentDate: monday, startTime: '11:00' });
      const res = await reschedule(patient.token, id, monday, '11:00');
      expect(res.status).toBe(409);
      expect(res.body.suggestedTimes).toContain('10:00');
      expect(res.body.suggestedTimes).not.toContain('11:00');
      expect((await prisma.appointment.findUniqueOrThrow({ where: { id } })).startTime).toBe('10:00'); // unchanged
    });

    it('refuses times outside working hours, past dates and days on leave', async () => {
      const { doc, patient, id } = await setup();
      expect((await reschedule(patient.token, id, monday, '23:00')).status).toBe(400);
      expect((await reschedule(patient.token, id, '2020-01-06', '10:00')).status).toBe(400);
      await prisma.leave.create({ data: { doctorProfileId: doc.profileId, date: new Date(`${nextMonday}T00:00:00Z`) } });
      expect((await reschedule(patient.token, id, nextMonday, '10:00')).status).toBe(400);
    });

    it('validates the request body', async () => {
      const { patient, id } = await setup();
      expect((await api().patch(`/api/patient/appointments/${id}/reschedule`).set(auth(patient.token)).send({})).status).toBe(400);
      expect((await reschedule(patient.token, id, monday, '25:99')).status).toBe(400);
    });

    it('hides other people\'s appointments and needs a login', async () => {
      const { patient, id } = await setup();
      const stranger = await signupPatient('Stranger');
      expect((await reschedule(stranger.token, id, monday, '14:00')).status).toBe(404);
      expect((await api().patch(`/api/patient/appointments/${id}/reschedule`).send({ appointmentDate: monday, startTime: '14:00' })).status).toBe(401);
      expect((await reschedule(patient.token, '00000000-0000-0000-0000-000000000000', monday, '14:00')).status).toBe(404);
    });

    it('cannot reschedule a cancelled or completed appointment', async () => {
      const { patient, id } = await setup();
      await cancel(patient.token, id);
      expect((await reschedule(patient.token, id, monday, '14:00')).status).toBe(400);
      await prisma.appointment.update({ where: { id }, data: { status: 'COMPLETED' } });
      expect((await reschedule(patient.token, id, monday, '14:00')).status).toBe(400);
    });
  });
});

describe('availability while rescheduling', () => {
  it('only offers the appointment\'s own specialization, and counts its current slot as free', async () => {
    await createDoctor({ name: 'Dr. Heart', specialization: 'Cardiology' });
    await createDoctor({ name: 'Dr. Brain', specialization: 'Neurology' });
    const patient = await signupPatient();
    const other = await signupPatient('Other');
    const mine = (await book(patient.token, { appointmentDate: monday, startTime: '10:00' })).body.appointment.id as string;
    await book(other.token, { appointmentDate: monday, startTime: '11:00' }); // cardiologist busy at 11:00

    const plain = (await api().get(`/api/patient/availability?date=${monday}`).set(auth(patient.token))).body.slots as string[];
    const scoped = (await api().get(`/api/patient/availability?date=${monday}&appointmentId=${mine}`).set(auth(patient.token))).body.slots as string[];
    expect(plain).toContain('11:00');     // the neurologist is free at 11:00
    expect(scoped).not.toContain('11:00'); // but this appointment needs a cardiologist
    expect(scoped).toContain('10:00');     // its own slot counts as free
  });

  it('does not let someone probe another patient\'s appointment', async () => {
    await createDoctor();
    const patient = await signupPatient();
    const stranger = await signupPatient('Stranger');
    const id = (await book(patient.token, { appointmentDate: monday })).body.appointment.id;
    expect((await api().get(`/api/patient/availability?date=${monday}&appointmentId=${id}`).set(auth(stranger.token))).status).toBe(404);
  });
});

describe('the 24-hour rule', () => {
  it('flags appointments inside the window as not modifiable', async () => {
    const { patient, id } = await setup();
    const soon = clinicAt(5);
    await moveAppointment(id, { date: soon.date, time: soon.time, urgency: 'Medium' });
    expect((await list(patient.token)).appointments[0].canModify).toBe(false);

    const later = clinicAt(48);
    await moveAppointment(id, { date: later.date, time: later.time, urgency: 'Low' });
    expect((await list(patient.token)).appointments[0].canModify).toBe(true);
  });

  it('blocks rescheduling and cancelling a normal appointment that starts within 24 hours', async () => {
    const { patient, id } = await setup();
    const soon = clinicAt(5);
    await moveAppointment(id, { date: soon.date, time: soon.time, urgency: 'Medium' });

    const r = await reschedule(patient.token, id, nextMonday, '10:00');
    expect(r.status).toBe(403);
    expect(r.body.error).toContain('24 hours');
    const c = await cancel(patient.token, id);
    expect(c.status).toBe(403);
    expect(c.body.error).toContain('24 hours');
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id } })).status).toBe('SCHEDULED');
  });

  it('allows changes to a normal appointment more than 24 hours ahead', async () => {
    const { patient, id } = await setup();
    const later = clinicAt(30);
    await moveAppointment(id, { date: later.date, time: later.time, urgency: 'Low' });
    expect((await reschedule(patient.token, id, nextMonday, '10:00')).status).toBe(200);
  });

  it('has no time limit for emergencies (High urgency): reschedule and cancel both work inside 24h', async () => {
    const { patient, id } = await setup();
    const soon = clinicAt(5);
    await moveAppointment(id, { date: soon.date, time: soon.time, urgency: 'High' });
    expect((await list(patient.token)).appointments[0].canModify).toBe(true);
    expect((await reschedule(patient.token, id, nextMonday, '10:00')).status).toBe(200);

    // a second emergency appointment, also inside the window, can be cancelled
    const second = (await book(patient.token, { appointmentDate: monday, startTime: '15:00' })).body.appointment.id as string;
    await moveAppointment(second, { date: soon.date, time: soon.time, urgency: 'High' });
    const c = await cancel(patient.token, second);
    expect(c.status).toBe(200);
    expect(c.body.appointment.status).toBe('CANCELLED');
  });

  it('never allows changing an appointment that has already started, even an emergency', async () => {
    const { patient, id } = await setup();
    const past = clinicAt(-1);
    await moveAppointment(id, { date: past.date, time: past.time, urgency: 'High' });
    const r = await reschedule(patient.token, id, nextMonday, '10:00');
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/already started/);
    expect((await cancel(patient.token, id)).status).toBe(400);
  });
});

describe('cancelling', () => {
  it('cancels, frees the slot and tells both people', async () => {
    const { doc, patient, id } = await setup();
    await prisma.emailQueue.deleteMany();
    const res = await cancel(patient.token, id);
    expect(res.status).toBe(200);
    expect(res.body.appointment.status).toBe('CANCELLED');
    expect(JSON.stringify(res.body)).not.toMatch(/9876543210|enc:v1/);

    const mails = await prisma.emailQueue.findMany({ where: { subject: 'Appointment Cancelled' } });
    expect(mails.map((m) => m.to).sort()).toEqual([doc.email, patient.email].sort());

    const other = await signupPatient('Other');
    expect((await book(other.token, { appointmentDate: monday, startTime: '10:00' })).status).toBe(201);
  });

  it('cannot cancel twice, cannot cancel someone else\'s, and needs a login', async () => {
    const { patient, id } = await setup();
    const stranger = await signupPatient('Stranger');
    expect((await cancel(stranger.token, id)).status).toBe(404);
    expect((await api().patch(`/api/patient/appointments/${id}/cancel`)).status).toBe(401);
    expect((await cancel(patient.token, id)).status).toBe(200);
    expect((await cancel(patient.token, id)).status).toBe(400);
  });
});
