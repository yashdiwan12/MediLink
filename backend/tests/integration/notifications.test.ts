import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../src/db';
import { createCalendarEvent } from '../../src/services/calendar';
import { sendEmail } from '../../src/services/email';
import { FRONTEND_URL } from '../../src/config';
import {
  MONDAY, api, auth, book, createDoctor, futureWeekday, loginToken, resetDb, signupPatient,
} from '../helpers';

// Capture what would be emailed and put on a doctor's Google Calendar, to check nothing sensitive leaks.
vi.mock('../../src/services/email', () => ({
  sendEmail: vi.fn(async () => true),
  processEmailQueue: vi.fn(async () => undefined),
}));
vi.mock('../../src/services/calendar', () => ({
  createCalendarEvent: vi.fn(async () => null),
  deleteCalendarEvent: vi.fn(async () => true),
  getOAuth2Client: vi.fn(),
}));

const mail = vi.mocked(sendEmail);
const calendar = vi.mocked(createCalendarEvent);
const monday = futureWeekday(MONDAY, 1);
const SECRETS = /chest pain|shortness of breath|Medium|High|Low|9876543210|9988776655|Penicillin|diabetes|Metformin/i;

beforeEach(async () => {
  await resetDb();
  mail.mockClear();
  calendar.mockClear();
});

const bookWithDetails = async () => {
  const doc = await createDoctor({ name: 'Dr. Yang' });
  const patient = await signupPatient('Pat Tester');
  const res = await book(patient.token, {
    appointmentDate: monday, patientPhone: '9876543210', emergencyContactName: 'Asha', emergencyContactPhone: '9988776655',
    allergies: 'Penicillin', medicalHistory: 'Type 2 diabetes', currentMedications: 'Metformin 500mg',
  });
  expect(res.status).toBe(201);
  return { doc, patient, id: res.body.appointment.id as string };
};

describe('emails are not a private channel', () => {
  it('booking emails carry the time and names, but no symptoms, urgency, phone numbers or history', async () => {
    const { doc, patient } = await bookWithDetails();
    expect(mail).toHaveBeenCalledTimes(2);
    const [toPatient, toDoctor] = [mail.mock.calls.find((c) => c[0] === patient.email)!, mail.mock.calls.find((c) => c[0] === doc.email)!];
    expect(toPatient[1]).toBe('Appointment Confirmed');
    expect(toDoctor[1]).toBe('New Appointment Booked');
    expect(toDoctor[2]).toContain(monday);
    expect(toDoctor[2]).toContain('10:00');
    for (const call of mail.mock.calls) expect(call[2]).not.toMatch(SECRETS);
  });

  it('the visit-summary email only says it is ready and links to the app', async () => {
    const { doc, id } = await bookWithDetails();
    mail.mockClear();
    await api().post(`/api/doctor/appointments/${id}/post-visit`).set(auth(await loginToken(doc.email)))
      .send({ clinicalNotes: 'Stable angina. Start Aspirin 75mg daily for 30 days.' });
    expect(mail).toHaveBeenCalledTimes(1);
    const [, subject, body] = mail.mock.calls[0];
    expect(subject).toBe('Your Visit Summary is Ready');
    expect(body).toContain(`${FRONTEND_URL}/patient/appointments`);
    expect(body).not.toMatch(/Aspirin|angina|75mg|Rest, and take/i);
  });

  it('cancellation and reschedule emails do not include clinical details', async () => {
    const { id, patient } = await bookWithDetails();
    mail.mockClear();
    await api().patch(`/api/patient/appointments/${id}/reschedule`).set(auth(patient.token)).send({ appointmentDate: monday, startTime: '14:00' });
    await api().patch(`/api/patient/appointments/${id}/cancel`).set(auth(patient.token));
    expect(mail.mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const call of mail.mock.calls) expect(call[2]).not.toMatch(SECRETS);
  });
});

describe('Google Calendar events', () => {
  it('are created on the doctor\'s calendar with a generic description', async () => {
    const { doc } = await bookWithDetails();
    expect(calendar).toHaveBeenCalledTimes(1);
    const [doctorId, event] = calendar.mock.calls[0];
    expect(doctorId).toBe(doc.id);
    expect(event).toMatchObject({ date: monday, startTime: '10:00', endTime: '10:30', description: 'Open MediLink for appointment details.' });
    expect(JSON.stringify(event)).not.toMatch(/chest pain|shortness|Medium|9876543210|Penicillin/i);
  });

  it('gets the new time when an appointment is rescheduled', async () => {
    const { id, patient } = await bookWithDetails();
    calendar.mockClear();
    await api().patch(`/api/patient/appointments/${id}/reschedule`).set(auth(patient.token)).send({ appointmentDate: monday, startTime: '14:00' });
    await vi.waitFor(() => expect(calendar).toHaveBeenCalledTimes(1));
    expect(calendar.mock.calls[0][1]).toMatchObject({ startTime: '14:00', endTime: '14:30' });
  });

  it('stores the event id on the appointment when Google returns one', async () => {
    calendar.mockResolvedValueOnce('google-event-123');
    const { id } = await bookWithDetails();
    await vi.waitFor(async () => {
      expect((await prisma.appointment.findUniqueOrThrow({ where: { id } })).googleEventId).toBe('google-event-123');
    });
  });
});
