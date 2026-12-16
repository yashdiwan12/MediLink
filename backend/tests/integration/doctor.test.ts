import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db';
import { generatePostVisitSummary } from '../../src/services/ai';
import {
  MONDAY, api, auth, book, createAdmin, createDoctor, futureWeekday, loginToken, resetDb, signupPatient,
} from '../helpers';

const summary = vi.mocked(generatePostVisitSummary);
const monday = futureWeekday(MONDAY, 1);

const withContact = { patientPhone: '9876543210', emergencyContactName: 'Asha Verma', emergencyContactPhone: '9988776655', allergies: 'Penicillin', medicalHistory: 'Type 2 diabetes', currentMedications: 'Metformin 500mg' };

const schedule = (token: string) => api().get('/api/doctor/appointments').set(auth(token));
const emergency = (token: string, id: string) => api().get(`/api/doctor/appointments/${id}/emergency-contact`).set(auth(token));
const postVisit = (token: string, id: string, clinicalNotes: unknown) =>
  api().post(`/api/doctor/appointments/${id}/post-visit`).set(auth(token)).send({ clinicalNotes });

// Dr. Yang (treating), Dr. House (unrelated), one patient with a booking that has full details.
const setup = async () => {
  const yang = await createDoctor({ name: 'Dr. Yang' });
  const house = await createDoctor({ name: 'Dr. House', specialization: 'Diagnostic Medicine' });
  const patient = await signupPatient('Pat Tester');
  const booked = await book(patient.token, { appointmentDate: monday, ...withContact });
  expect(booked.status).toBe(201);
  return { yang, house, patient, id: booked.body.appointment.id as string, yangToken: await loginToken(yang.email), houseToken: await loginToken(house.email) };
};

beforeEach(async () => {
  await resetDb();
  summary.mockClear();
});

describe('doctor schedule: need-to-know', () => {
  it('shows the clinical context for the doctor\'s own appointments', async () => {
    const { yangToken, id } = await setup();
    const res = await schedule(yangToken);
    expect(res.status).toBe(200);
    const appt = res.body.appointments.find((a: any) => a.id === id);
    expect(appt).toMatchObject({
      symptoms: expect.stringContaining('Chest pain'),
      patientAge: 34,
      patientGender: 'Male',
      allergies: 'Penicillin',
      medicalHistory: 'Type 2 diabetes',
      currentMedications: 'Metformin 500mg',
      chiefComplaint: 'Chest pain on exertion',
      urgencyLevel: 'Medium',
    });
    expect(appt.patient).toEqual({ id: expect.any(String), name: 'Pat Tester' });
  });

  it('never includes phone numbers, the emergency contact or the patient\'s email', async () => {
    const { yangToken, patient } = await setup();
    const raw = JSON.stringify((await schedule(yangToken)).body);
    expect(raw).not.toMatch(/9876543210|9988776655|Asha Verma|enc:v1/);
    expect(raw).not.toContain(patient.email);
    expect(raw).not.toMatch(/patientPhone|emergencyContact/);
  });

  it('shows a doctor only their own appointments', async () => {
    const { houseToken } = await setup();
    expect((await schedule(houseToken)).body.appointments).toEqual([]);
  });

  it('is for doctors only', async () => {
    const { patient } = await setup();
    expect((await schedule(patient.token)).status).toBe(403);
    expect((await api().get('/api/doctor/appointments')).status).toBe(401);
  });
});

describe('emergency contact lookup (audited)', () => {
  it('gives the treating doctor the decrypted contact details and writes an audit entry', async () => {
    const { yang, patient, id, yangToken } = await setup();
    const res = await emergency(yangToken, id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      patientName: 'Pat Tester',
      phone: '9876543210',
      email: patient.email,
      emergencyContact: { name: 'Asha Verma', phone: '9988776655' },
    });
    expect(res.body.notice).toMatch(/audit log/);

    const logs = await prisma.accessLog.findMany();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorId: yang.id, action: 'EMERGENCY_CONTACT_VIEW', appointmentId: id });
  });

  it('records every look-up', async () => {
    const { id, yangToken } = await setup();
    await emergency(yangToken, id);
    await emergency(yangToken, id);
    expect(await prisma.accessLog.count()).toBe(2);
  });

  it('answers null for the emergency contact on older appointments that predate the requirement', async () => {
    const yang = await createDoctor();
    const patient = await signupPatient();
    // Booking now always includes a contact, so create an old-style appointment directly
    const old = await prisma.appointment.create({
      data: {
        patientId: patient.id, doctorId: yang.id, appointmentDate: new Date(`${monday}T00:00:00Z`),
        startTime: '10:00', endTime: '10:30', symptoms: 'old booking', status: 'SCHEDULED',
      },
    });
    const id = old.id;
    const res = await emergency(await loginToken(yang.email), id);
    expect(res.status).toBe(200);
    expect(res.body.emergencyContact).toBeNull();
  });

  it('is refused for other doctors, patients and anonymous callers, and leaves no audit entry', async () => {
    const { patient, id, houseToken } = await setup();
    expect((await emergency(houseToken, id)).status).toBe(404);
    expect((await emergency(patient.token, id)).status).toBe(403);
    expect((await api().get(`/api/doctor/appointments/${id}/emergency-contact`)).status).toBe(401);
    expect(await prisma.accessLog.count()).toBe(0);
  });

  it('is refused for cancelled appointments', async () => {
    const { id, yangToken } = await setup();
    await prisma.appointment.update({ where: { id }, data: { status: 'CANCELLED' } });
    expect((await emergency(yangToken, id)).status).toBe(403);
    expect(await prisma.accessLog.count()).toBe(0);
  });

  it('returns 404 for unknown appointments', async () => {
    const { yangToken } = await setup();
    expect((await emergency(yangToken, '00000000-0000-0000-0000-000000000000')).status).toBe(404);
  });
});

describe('audit log for admins', () => {
  it('shows who looked at what, newest first, to admins only', async () => {
    const { yang, id, yangToken, patient } = await setup();
    await emergency(yangToken, id);
    const admin = await createAdmin();
    const adminToken = await loginToken(admin.email);

    const res = await api().get('/api/admin/access-logs').set(auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.logs).toHaveLength(1);
    expect(res.body.logs[0]).toMatchObject({ action: 'EMERGENCY_CONTACT_VIEW', appointmentId: id, actor: { id: yang.id, name: 'Dr. Yang', role: 'DOCTOR' } });

    expect((await api().get('/api/admin/access-logs').set(auth(yangToken))).status).toBe(403);
    expect((await api().get('/api/admin/access-logs').set(auth(patient.token))).status).toBe(403);
  });
});

describe('post-visit summary', () => {
  const NOTES = 'Exertional chest pain, ECG normal. Aspirin 75mg once daily for 30 days.';

  it('completes the visit, stores the AI summary and medication schedule, and the patient can read it', async () => {
    const { patient, id, yangToken } = await setup();
    const res = await postVisit(yangToken, id, NOTES);
    expect(res.status).toBe(200);
    expect(res.body.appointment).toMatchObject({ status: 'COMPLETED', clinicalNotes: NOTES, patientSummary: 'Rest, and take your medicine as prescribed.' });
    expect(res.body.appointment.medicationSchedule[0]).toMatchObject({ medicationName: 'Aspirin' });
    expect(res.body.notifications).toEqual({ patientEmailQueued: true });
    expect(JSON.stringify(res.body)).not.toMatch(/9876543210|9988776655|enc:v1/);

    const mine = (await api().get('/api/patient/appointments').set(auth(patient.token))).body.appointments[0];
    expect(mine).toMatchObject({ status: 'COMPLETED', patientSummary: 'Rest, and take your medicine as prescribed.' });
  });

  it('sends the notes to the AI, and tells the patient by email', async () => {
    const { patient, id, yangToken } = await setup();
    await postVisit(yangToken, id, NOTES);
    expect(summary).toHaveBeenCalledWith(NOTES);
    const mail = await prisma.emailQueue.findFirstOrThrow({ where: { subject: 'Your Visit Summary is Ready' } });
    expect(mail.to).toBe(patient.email);
  });

  it('answers 503 and leaves the visit open when the AI fails (no made-up summary)', async () => {
    const { id, yangToken } = await setup();
    summary.mockRejectedValueOnce(new Error('AI Summary Failed: down'));
    const res = await postVisit(yangToken, id, NOTES);
    expect(res.status).toBe(503);
    const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('SCHEDULED');
    expect(row.patientSummary).toBeNull();
    expect(await prisma.emailQueue.count({ where: { subject: 'Your Visit Summary is Ready' } })).toBe(0);
  });

  it('cannot be completed twice, or by another doctor, and needs notes', async () => {
    const { id, yangToken, houseToken } = await setup();
    expect((await postVisit(houseToken, id, NOTES)).status).toBe(404);
    expect((await postVisit(yangToken, id, '   ')).status).toBe(400);
    expect((await postVisit(yangToken, id, undefined)).status).toBe(400);
    expect((await postVisit(yangToken, id, NOTES)).status).toBe(200);
    expect((await postVisit(yangToken, id, NOTES)).status).toBe(400);
  });
});
