import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db';
import { generatePreVisitSummary } from '../../src/services/ai';
import {
  MONDAY, SATURDAY, api, auth, book, bookingBody, clinicMinutesNow, clinicToday, createDoctor, futureWeekday, resetDb, signupPatient,
} from '../helpers';

const triage = vi.mocked(generatePreVisitSummary);
const monday = futureWeekday(MONDAY, 1);

beforeEach(async () => {
  await resetDb();
  triage.mockClear();
});

describe('GET /api/patient/availability', () => {
  it('requires a login', async () => {
    expect((await api().get(`/api/patient/availability?date=${monday}`)).status).toBe(401);
  });

  it('offers every slot of a working day (30-minute slots, 09:00 to 16:30)', async () => {
    await createDoctor();
    const { token } = await signupPatient();
    const res = await api().get(`/api/patient/availability?date=${monday}`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.slots).toHaveLength(16);
    expect(res.body.slots[0]).toBe('09:00');
    expect(res.body.slots.at(-1)).toBe('16:30');
  });

  it('offers nothing on days nobody works, in the past, or when everyone is on leave', async () => {
    const doc = await createDoctor();
    const { token } = await signupPatient();
    const slots = async (date: string) => (await api().get(`/api/patient/availability?date=${date}`).set(auth(token))).body.slots;

    expect(await slots(futureWeekday(SATURDAY))).toEqual([]);
    expect(await slots('2020-01-06')).toEqual([]);

    await prisma.leave.create({ data: { doctorProfileId: doc.profileId, date: new Date(`${monday}T00:00:00Z`) } });
    expect(await slots(monday)).toEqual([]);
  });

  it('removes a slot once the only doctor is booked, and keeps it while another doctor is free', async () => {
    await createDoctor({ name: 'Dr. One' });
    const { token } = await signupPatient();
    const other = await signupPatient('Other');
    await book(token, { startTime: '10:00' });
    const slots = async () => (await api().get(`/api/patient/availability?date=${monday}`).set(auth(other.token))).body.slots as string[];
    expect(await slots()).not.toContain('10:00');

    await createDoctor({ name: 'Dr. Two' });
    expect(await slots()).toContain('10:00');
  });

  it('respects each doctor\'s own working hours and slot length', async () => {
    await createDoctor({ workingHours: { monday: ['09:00-11:00', '14:00-15:00'] }, slotDuration: 60 });
    const { token } = await signupPatient();
    const res = await api().get(`/api/patient/availability?date=${monday}`).set(auth(token));
    expect(res.body.slots).toEqual(['09:00', '10:00', '14:00']);
  });

  it('rejects a bad date', async () => {
    const { token } = await signupPatient();
    expect((await api().get('/api/patient/availability?date=nope').set(auth(token))).status).toBe(400);
    expect((await api().get('/api/patient/availability').set(auth(token))).status).toBe(400);
  });
});

describe('POST /api/patient/appointments', () => {
  it('books a free slot with a matching doctor and works out the end time', async () => {
    const doc = await createDoctor({ name: 'Dr. Yang' });
    const { id: patientId, token } = await signupPatient();
    const res = await book(token);
    expect(res.status).toBe(201);
    expect(res.body.specialization).toBe('Cardiology');
    expect(res.body.appointment).toMatchObject({ startTime: '10:00', endTime: '10:30', status: 'SCHEDULED', doctorId: doc.id, patientId });
    expect(res.body.appointment.doctor.name).toBe('Dr. Yang');
    expect(res.body.appointment.urgencyLevel).toBe('Medium');
    expect(res.body.notifications).toEqual({ patientEmailQueued: true, doctorEmailQueued: true });
  });

  it('uses the doctor\'s slot length for the end time', async () => {
    await createDoctor({ slotDuration: 45 });
    const { token } = await signupPatient();
    expect((await book(token)).body.appointment.endTime).toBe('10:45');
  });

  it('sends the AI only the symptoms and age', async () => {
    await createDoctor();
    const { token } = await signupPatient();
    await book(token, { symptoms: 'Sharp chest pain', patientAge: '41', patientName: 'Secret Name', patientPhone: '9111111111' });
    expect(triage).toHaveBeenCalledTimes(1);
    expect(triage.mock.calls[0]).toEqual(['Sharp chest pain', 41]);
    expect(JSON.stringify(triage.mock.calls)).not.toMatch(/Secret Name|9111111111/);
  });

  it('picks the doctor for the specialization the AI chooses', async () => {
    const cardio = await createDoctor({ name: 'Dr. Heart', specialization: 'Cardiology' });
    const neuro = await createDoctor({ name: 'Dr. Brain', specialization: 'Neurology' });
    const { token } = await signupPatient();
    triage.mockResolvedValueOnce({ urgencyLevel: 'Low', chiefComplaint: 'Migraine', suggestedQuestions: [], recommendedSpecialization: 'Neurology' });
    const res = await book(token);
    expect(res.body.appointment.doctorId).toBe(neuro.id);
    expect(res.body.appointment.doctorId).not.toBe(cardio.id);
  });

  it('queues a confirmation email for the patient and a notification for the doctor', async () => {
    const doc = await createDoctor();
    const { token, email } = await signupPatient();
    await book(token);
    const mails = await prisma.emailQueue.findMany({ orderBy: { subject: 'asc' } });
    expect(mails.map((m) => [m.subject, m.to])).toEqual([['Appointment Confirmed', email], ['New Appointment Booked', doc.email]]);
  });

  describe('double-booking protection', () => {
    it('refuses a taken slot with 409 and suggests the nearest free times', async () => {
      await createDoctor();
      const first = await signupPatient('First');
      const second = await signupPatient('Second');
      expect((await book(first.token)).status).toBe(201);

      const res = await book(second.token);
      expect(res.status).toBe(409);
      expect(res.body.suggestedTimes).toEqual(expect.arrayContaining(['10:30']));
      expect(res.body.suggestedTimes).not.toContain('10:00');
      expect(res.body.suggestedTimes.length).toBeLessThanOrEqual(4);
      expect(res.body.error).toMatch(/Free Cardiology times that day: .*10:30/);
    });

    it('treats overlapping times as taken, not just identical ones', async () => {
      await createDoctor({ slotDuration: 60 });
      const first = await signupPatient('First');
      const second = await signupPatient('Second');
      expect((await book(first.token, { startTime: '10:00' })).status).toBe(201);
      expect((await book(second.token, { startTime: '10:30' })).status).toBe(409); // 10:30-11:30 overlaps 10:00-11:00
      expect((await book(second.token, { startTime: '11:00' })).status).toBe(201);  // back-to-back is fine
    });

    it('moves on to another doctor of the same specialization when the first is busy', async () => {
      const one = await createDoctor({ name: 'Dr. One' });
      const two = await createDoctor({ name: 'Dr. Two' });
      const tokens = [await signupPatient('A'), await signupPatient('B'), await signupPatient('C')];
      const a = await book(tokens[0].token);
      const b = await book(tokens[1].token);
      const c = await book(tokens[2].token);
      expect([a.status, b.status, c.status]).toEqual([201, 201, 409]);
      expect(new Set([a.body.appointment.doctorId, b.body.appointment.doctorId])).toEqual(new Set([one.id, two.id]));
    });

    it('lets exactly one of two simultaneous requests win the last slot', async () => {
      await createDoctor();
      const a = await signupPatient('A');
      const b = await signupPatient('B');
      const results = await Promise.all([book(a.token), book(b.token)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await prisma.appointment.count({ where: { status: 'SCHEDULED' } })).toBe(1);
    });

    it('stops one patient holding two overlapping appointments', async () => {
      await createDoctor({ name: 'Dr. One' });
      await createDoctor({ name: 'Dr. Two' });
      const { token } = await signupPatient();
      expect((await book(token, { startTime: '10:00' })).status).toBe(201);
      const res = await book(token, { startTime: '10:00' });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/already have an appointment/i);
    });

    it('does not count cancelled appointments as taken', async () => {
      await createDoctor();
      const first = await signupPatient('First');
      const second = await signupPatient('Second');
      const booked = await book(first.token);
      await prisma.appointment.update({ where: { id: booked.body.appointment.id }, data: { status: 'CANCELLED' } });
      expect((await book(second.token)).status).toBe(201);
    });
  });

  describe('working hours, leave and dates', () => {
    it('rejects times outside working hours, with the hours in the message', async () => {
      await createDoctor();
      const { token } = await signupPatient();
      for (const startTime of ['08:00', '16:45', '23:00']) {
        const res = await book(token, { startTime });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/not working at/);
      }
    });

    it('rejects days when the doctor does not work', async () => {
      await createDoctor();
      const { token } = await signupPatient();
      expect((await book(token, { appointmentDate: futureWeekday(SATURDAY) })).status).toBe(400);
    });

    it('does not fit a slot into a lunch break', async () => {
      await createDoctor({ workingHours: { monday: ['09:00-12:00', '14:00-17:00'] } });
      const { token } = await signupPatient();
      expect((await book(token, { startTime: '12:30' })).status).toBe(400);
      expect((await book(token, { startTime: '11:30' })).status).toBe(201); // ends exactly at 12:00
    });

    it('refuses a doctor on leave, and picks a colleague who is not', async () => {
      const away = await createDoctor({ name: 'Dr. Away' });
      const { token } = await signupPatient();
      await prisma.leave.create({ data: { doctorProfileId: away.profileId, date: new Date(`${monday}T00:00:00Z`) } });
      const res = await book(token);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/on leave/i);

      const here = await createDoctor({ name: 'Dr. Here' });
      expect((await book(token)).body.appointment.doctorId).toBe(here.id);
    });

    it('reports when no doctor exists for the AI-chosen specialization', async () => {
      await createDoctor({ specialization: 'Dermatology' });
      const { token } = await signupPatient();
      const res = await book(token);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/No doctors found/);
    });

    it('rejects past dates, impossible dates and bad times', async () => {
      await createDoctor();
      const { token } = await signupPatient();
      expect((await book(token, { appointmentDate: '2020-01-06' })).status).toBe(400);
      expect((await book(token, { appointmentDate: '2030-02-31' })).status).toBe(400);
      expect((await book(token, { appointmentDate: 'tomorrow' })).status).toBe(400);
      expect((await book(token, { startTime: '25:00' })).status).toBe(400);
      expect((await book(token, { startTime: '9am' })).status).toBe(400);
    });

    it.skipIf(clinicMinutesNow() < 5)('rejects a time that has already passed today', async () => {
      await createDoctor();
      const { token } = await signupPatient();
      const res = await book(token, { appointmentDate: clinicToday(), startTime: '00:00' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/already passed/);
    });
  });

  describe('intake fields', () => {
    beforeEach(async () => { await createDoctor(); });

    it('requires allergies and previous history: an answer, or N/A', async () => {
      const { token } = await signupPatient();
      const noNotes = bookingBody() as Record<string, unknown>;
      delete noNotes.allergies;
      delete noNotes.medicalHistory;
      const missing = await api().post('/api/patient/appointments').set(auth(token)).send(noNotes);
      expect(missing.status).toBe(400);
      expect(missing.body.error).toMatch(/N\/A/);

      const blankAllergies = await book(token, { allergies: '   ' });
      expect(blankAllergies.status).toBe(400);
      expect(blankAllergies.body.error).toMatch(/allergies/i);

      const blankHistory = await book(token, { medicalHistory: '' });
      expect(blankHistory.status).toBe(400);
      expect(blankHistory.body.error).toMatch(/medical history/i);
    });

    it('stores answers trimmed, and normalises "n/a" to "N/A"', async () => {
      const { token } = await signupPatient();
      const res = await book(token, { allergies: '  Penicillin ', medicalHistory: 'n/a', currentMedications: ' Metformin 500mg ' });
      expect(res.status).toBe(201);
      expect(res.body.appointment).toMatchObject({ allergies: 'Penicillin', medicalHistory: 'N/A', currentMedications: 'Metformin 500mg' });
    });

    it('limits free-text fields to 500 characters', async () => {
      const { token } = await signupPatient();
      expect((await book(token, { allergies: 'x'.repeat(501) })).status).toBe(400);
      expect((await book(token, { medicalHistory: 'x'.repeat(501) })).status).toBe(400);
      expect((await book(token, { currentMedications: 'x'.repeat(501) })).status).toBe(400);
      expect((await book(token, { symptoms: 'x'.repeat(2001) })).status).toBe(400);
    });

    it('requires symptoms, and a sensible age', async () => {
      const { token } = await signupPatient();
      expect((await book(token, { symptoms: '  ' })).status).toBe(400);
      expect((await book(token, { patientAge: '200' })).status).toBe(400);
      expect((await book(token, { patientAge: '-1' })).status).toBe(400);
      expect((await book(token, { patientAge: 'abc' })).status).toBe(400);
    });

    it('requires an emergency contact: both a name and a phone number', async () => {
      const { token } = await signupPatient();
      const without = (...keys: string[]) => {
        const body = bookingBody() as Record<string, unknown>;
        for (const key of keys) delete body[key];
        return api().post('/api/patient/appointments').set(auth(token)).send(body);
      };

      const neither = await without('emergencyContactName', 'emergencyContactPhone');
      expect(neither.status).toBe(400);
      expect(neither.body.error).toMatch(/emergency contact name is required/i);

      const noPhone = await without('emergencyContactPhone');
      expect(noPhone.status).toBe(400);
      expect(noPhone.body.error).toMatch(/emergency contact phone is required/i);

      const noName = await without('emergencyContactName');
      expect(noName.status).toBe(400);
      expect(noName.body.error).toMatch(/emergency contact name is required/i);

      expect(await prisma.appointment.count()).toBe(0); // nothing was booked
    });

    it('rejects blank, malformed and over-long emergency contacts', async () => {
      const { token } = await signupPatient();
      expect((await book(token, { emergencyContactName: '   ' })).status).toBe(400);
      expect((await book(token, { emergencyContactPhone: '' })).status).toBe(400);
      expect((await book(token, { emergencyContactPhone: '12345' })).status).toBe(400);
      expect((await book(token, { emergencyContactPhone: '99887766ab' })).status).toBe(400);
      expect((await book(token, { emergencyContactName: 'x'.repeat(101) })).status).toBe(400);
    });

    it('stores the emergency contact (name in the clear, phone encrypted)', async () => {
      const { token } = await signupPatient();
      const res = await book(token, { emergencyContactName: '  Asha Verma ', emergencyContactPhone: '9988776655' });
      expect(res.status).toBe(201);
      const row = await prisma.appointment.findFirstOrThrow();
      expect(row.emergencyContactName).toBe('Asha Verma');
      expect(row.emergencyContactPhone).toMatch(/^enc:v1:/);
    });

    it('requires phone numbers to be exactly 10 digits', async () => {
      const { token } = await signupPatient();
      for (const patientPhone of ['123', '98765432101', 'abcdefghij', '98765 4321']) {
        expect((await book(token, { patientPhone })).status).toBe(400);
      }
    });
  });

  describe('failure handling', () => {
    it('answers 503 and books nothing when the AI is unavailable', async () => {
      await createDoctor();
      const { token } = await signupPatient();
      triage.mockRejectedValueOnce(new Error('AI Triage Failed: down'));
      const res = await book(token);
      expect(res.status).toBe(503);
      expect(await prisma.appointment.count()).toBe(0);
    });

    it('answers 503 when the AI returns no specialization', async () => {
      await createDoctor();
      const { token } = await signupPatient();
      triage.mockResolvedValueOnce({ urgencyLevel: 'Low', chiefComplaint: '', suggestedQuestions: [], recommendedSpecialization: '  ' });
      expect((await book(token)).status).toBe(503);
    });

    it('requires a patient login', async () => {
      expect((await api().post('/api/patient/appointments').send(bookingBody())).status).toBe(401);
    });
  });

  describe('phone numbers at rest', () => {
    it('stores both phone numbers encrypted, and never returns them to the patient', async () => {
      await createDoctor();
      const { token } = await signupPatient();
      const res = await book(token, { patientPhone: '9876543210', emergencyContactName: 'Asha', emergencyContactPhone: '9988776655' });
      expect(res.status).toBe(201);

      const row = await prisma.appointment.findFirstOrThrow();
      expect(row.patientPhone).toMatch(/^enc:v1:/);
      expect(row.emergencyContactPhone).toMatch(/^enc:v1:/);
      expect(JSON.stringify(row)).not.toMatch(/9876543210|9988776655/);

      expect(JSON.stringify(res.body)).not.toMatch(/9876543210|9988776655|enc:v1/);
      const list = await api().get('/api/patient/appointments').set(auth(token));
      expect(JSON.stringify(list.body)).not.toMatch(/9876543210|9988776655|enc:v1/);
    });
  });
});

describe('GET /api/patient/appointments', () => {
  it('shows only the patient\'s own appointments, and whether each can still be changed', async () => {
    await createDoctor();
    const me = await signupPatient('Me');
    const other = await signupPatient('Other');
    await book(me.token, { startTime: '10:00' });
    await book(other.token, { startTime: '11:00' });
    const res = await api().get('/api/patient/appointments').set(auth(me.token));
    expect(res.status).toBe(200);
    expect(res.body.appointments).toHaveLength(1);
    expect(res.body.appointments[0]).toMatchObject({ startTime: '10:00', canModify: true });
    expect(res.body.changeCutoffHours).toBe(24);
  });
});

describe('GET /api/patient/doctors', () => {
  it('lists doctors by specialization without exposing their email addresses', async () => {
    const doc = await createDoctor({ name: 'Dr. Yang', specialization: 'Cardiology' });
    await createDoctor({ name: 'Dr. Brain', specialization: 'Neurology' });
    const { token } = await signupPatient();
    const res = await api().get('/api/patient/doctors?specialization=cardio').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.doctors).toHaveLength(1);
    expect(res.body.doctors[0].user).toEqual({ id: doc.id, name: 'Dr. Yang' });
    expect(JSON.stringify(res.body)).not.toContain('@');
  });
});

