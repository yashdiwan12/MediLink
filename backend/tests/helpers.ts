import bcrypt from 'bcrypt';
import request from 'supertest';
import app from '../src/app';
import { prisma } from '../src/db';

export const PASSWORD = 'Test#12345';
export const TZ = 'Asia/Kolkata';

export const api = () => request(app);
export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// ---- database -------------------------------------------------------------------------------

export const resetDb = async () => {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "AccessLog", "EmailQueue", "Leave", "Appointment", "DoctorProfile", "User" RESTART IDENTITY CASCADE'
  );
};

let counter = 0;
const unique = (prefix: string) => `${prefix}.${Date.now().toString(36)}${(counter++).toString(36)}`;

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
export const hours = (range = '09:00-17:00') => Object.fromEntries(WEEKDAYS.map((d) => [d, [range]]));

export const createDoctor = async (opts: { name?: string; specialization?: string; workingHours?: unknown; slotDuration?: number } = {}) => {
  const name = opts.name ?? 'Dr. Yang';
  const user = await prisma.user.create({
    data: {
      email: `${unique('doc')}@test.local`,
      password: await bcrypt.hash(PASSWORD, 4),
      role: 'DOCTOR',
      name,
      doctorProfile: {
        create: {
          specialization: opts.specialization ?? 'Cardiology',
          workingHours: (opts.workingHours ?? hours()) as object,
          slotDuration: opts.slotDuration ?? 30,
        },
      },
    },
    include: { doctorProfile: true },
  });
  return { id: user.id, email: user.email, name: user.name, profileId: user.doctorProfile!.id };
};

export const createAdmin = async () => {
  const user = await prisma.user.create({
    data: { email: `${unique('admin')}@test.local`, password: await bcrypt.hash(PASSWORD, 4), role: 'ADMIN', name: 'Admin' },
  });
  return { id: user.id, email: user.email };
};

export const loginToken = async (email: string, password = PASSWORD): Promise<string> => {
  const res = await api().post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token;
};

export const signupPatient = async (name = 'Pat Tester') => {
  const email = `${unique('pat')}@test.local`;
  const res = await api().post('/api/auth/signup').send({ email, password: PASSWORD, name, role: 'PATIENT' });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id as string, email, token: res.body.token as string };
};

// ---- clinic-time dates ---------------------------------------------------------------------

const clinicParts = (d: Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
};

export const clinicToday = () => clinicParts(new Date()).date;
export const clinicMinutesNow = () => clinicParts(new Date()).minutes;
/** Clinic-local date and HH:MM for "now + hours". */
export const clinicAt = (hoursFromNow: number) => clinicParts(new Date(Date.now() + hoursFromNow * 3_600_000));

/** The (skip+1)-th upcoming date that falls on this weekday (0 = Sunday ... 6 = Saturday). */
export const futureWeekday = (dow: number, skip = 0): string => {
  const d = new Date(`${clinicToday()}T00:00:00Z`);
  let seen = 0;
  do {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() === dow) seen++;
  } while (seen <= skip);
  return d.toISOString().slice(0, 10);
};
export const MONDAY = 1;
export const SATURDAY = 6;

// ---- bookings --------------------------------------------------------------------------------

export const bookingBody = (overrides: Record<string, unknown> = {}) => ({
  appointmentDate: futureWeekday(MONDAY, 1),
  startTime: '10:00',
  symptoms: 'Chest pain when climbing stairs with shortness of breath',
  patientName: 'Pat Tester',
  patientAge: '34',
  patientGender: 'Male',
  patientPhone: '9876543210',
  allergies: 'N/A',
  medicalHistory: 'N/A',
  emergencyContactName: 'Asha Verma',
  emergencyContactPhone: '9988776655',
  ...overrides,
});

export const book = (token: string, overrides: Record<string, unknown> = {}) =>
  api().post('/api/patient/appointments').set(auth(token)).send(bookingBody(overrides));

/** Moves an appointment in the database (to set up "starts in 5 hours" style scenarios). */
export const moveAppointment = (id: string, to: { date?: string; time?: string; urgency?: string | null }) =>
  prisma.appointment.update({
    where: { id },
    data: {
      ...(to.date ? { appointmentDate: new Date(`${to.date}T00:00:00Z`) } : {}),
      ...(to.time ? { startTime: to.time } : {}),
      ...(to.urgency !== undefined ? { urgencyLevel: to.urgency } : {}),
    },
  });
