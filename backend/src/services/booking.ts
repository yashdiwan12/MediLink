import { Prisma } from '@prisma/client';
import {
  clinicNow,
  formatWorkingDays,
  freeStartTimes,
  getRangesForDate,
  minutesToTime,
  overlaps,
  parseDateOnly,
  slotFitsWorkingHours,
  timeToMinutes,
  unionSorted,
} from './scheduling';
import { CLINIC_TIMEZONE } from '../config';

// Error that maps to a client-facing HTTP status (extra fields are merged into the response body).
export class BookingError extends Error {
  constructor(message: string, public status = 400, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

// The up-to-4 free start times (HH:MM) closest to the requested time, in clock order.
const nearestFreeTimes = (times: number[], requested: number): string[] =>
  [...times]
    .sort((a, b) => Math.abs(a - requested) - Math.abs(b - requested))
    .slice(0, 4)
    .sort((a, b) => a - b)
    .map(minutesToTime);

const withSuggestions = (message: string, specialization: string, suggestions: string[]): string =>
  suggestions.length
    ? `${message}. Free ${specialization} times that day: ${suggestions.join(', ')}`
    : `${message}. No ${specialization} doctor has a free slot that day`;

export interface RequestedSlot {
  date: Date;
  startMin: number;
  now: { dateStr: string; minutes: number };
  today: Date;
}

// Validates a requested date + start time and rejects anything in the past (in clinic time).
export const parseRequestedSlot = (appointmentDate: unknown, startTime: unknown): RequestedSlot => {
  const date = parseDateOnly(appointmentDate);
  if (!date) throw new BookingError('appointmentDate must be a valid date in YYYY-MM-DD format');
  const now = clinicNow(CLINIC_TIMEZONE);
  const today = parseDateOnly(now.dateStr)!;
  if (date < today) throw new BookingError('Appointments cannot be booked in the past');

  const startMin = timeToMinutes(startTime);
  if (startMin === null) throw new BookingError('startTime must be a valid time in HH:MM (24-hour) format');
  if (date.getTime() === today.getTime() && startMin <= now.minutes) {
    throw new BookingError('That time has already passed today. Please choose a later time');
  }
  return { date, startMin, now, today };
};

interface ReserveOptions extends RequestedSlot {
  tx: Prisma.TransactionClient;
  specialization: string;
  startTime: string;
  patientId: string;
  // When rescheduling: ignore this appointment's own current slot, and try this doctor first.
  excludeAppointmentId?: string;
  preferDoctorUserId?: string;
}

// Finds a doctor of the given specialization who is working, not on leave and free for the slot,
// and locks the candidate doctors until the surrounding transaction commits. Throws BookingError
// (with suggested alternative times) if nobody qualifies.
export const reserveSlot = async (opts: ReserveOptions) => {
  const { tx, specialization, date, today, now, startMin, startTime, patientId, excludeAppointmentId, preferDoctorUserId } = opts;
  const notSelf = excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {};

  // 1. All doctors for the specialization
  const doctors = await tx.doctorProfile.findMany({
    where: { specialization: { contains: specialization, mode: 'insensitive' } },
    include: {
      leaves: { where: { date } },
      user: { select: { id: true, name: true, email: true } },
    },
    orderBy: { id: 'asc' },
  });

  if (doctors.length === 0) {
    throw new BookingError(`No doctors found for this specialization: ${specialization}`);
  }

  // 2. Drop doctors on leave
  const doctorsNotOnLeave = doctors.filter((doc) => doc.leaves.length === 0);
  if (doctorsNotOnLeave.length === 0) {
    throw new BookingError('All doctors in this specialization are on leave on this date');
  }

  // Closest free alternatives for this specialization that day (advisory, used in error messages)
  const suggestAlternatives = async (): Promise<string[]> => {
    const busyRows = await tx.appointment.findMany({
      where: { ...notSelf, appointmentDate: date, status: 'SCHEDULED', doctorId: { in: doctorsNotOnLeave.map((d) => d.userId) } },
      select: { doctorId: true, startTime: true, endTime: true },
    });
    const after = date.getTime() === today.getTime() ? now.minutes : -1;
    return nearestFreeTimes(unionSorted(doctorsNotOnLeave.map((d) => freeStartTimes(d, date, busyRows, after))), startMin);
  };

  // 3. Keep doctors whose working hours fully contain the slot (slot length = doctor's slotDuration);
  //    the preferred doctor (the current one, when rescheduling) is tried first.
  const working = doctorsNotOnLeave
    .map((doc) => ({ doc, endMin: startMin + doc.slotDuration }))
    .filter(({ doc, endMin }) => slotFitsWorkingHours(getRangesForDate(doc.workingHours, date), startMin, endMin))
    .sort((a, b) => Number(b.doc.userId === preferDoctorUserId) - Number(a.doc.userId === preferDoctorUserId));
  if (working.length === 0) {
    const hours = doctorsNotOnLeave.map((d) => formatWorkingDays(d.workingHours)).join(' | ');
    const suggestions = await suggestAlternatives();
    throw new BookingError(
      withSuggestions(`${specialization} doctors are not working at ${startTime} on this date (working hours: ${hours})`, specialization, suggestions),
      400,
      { suggestedTimes: suggestions }
    );
  }

  // 4. Serialise concurrent bookings: lock the candidate doctors' rows until commit so
  //    two requests cannot both see a slot as free. Sorted by id to avoid deadlocks.
  await tx.$queryRaw`SELECT id FROM "DoctorProfile" WHERE id IN (${Prisma.join(working.map(({ doc }) => doc.id))}) ORDER BY id FOR UPDATE`;

  // 5. Existing scheduled appointments that day (read after the lock, so they are current)
  const existing = await tx.appointment.findMany({
    where: {
      ...notSelf,
      appointmentDate: date,
      status: 'SCHEDULED',
      OR: [{ doctorId: { in: working.map(({ doc }) => doc.userId) } }, { patientId }],
    },
    select: { doctorId: true, patientId: true, startTime: true, endTime: true },
  });
  const clashes = (a: { startTime: string; endTime: string }, endMin: number) => {
    const s = timeToMinutes(a.startTime);
    const e = timeToMinutes(a.endTime);
    return s !== null && e !== null && overlaps(startMin, endMin, s, e);
  };

  // 6. First working doctor with no overlapping appointment
  const free = working.find(({ doc, endMin }) =>
    !existing.some((a) => a.doctorId === doc.userId && clashes(a, endMin))
  );
  if (!free) {
    const suggestions = await suggestAlternatives();
    throw new BookingError(
      withSuggestions('No doctors are available for this specialization at the selected time', specialization, suggestions),
      409,
      { suggestedTimes: suggestions }
    );
  }

  // 7. A patient cannot hold two overlapping appointments
  if (existing.some((a) => a.patientId === patientId && clashes(a, free.endMin))) {
    throw new BookingError('You already have an appointment that overlaps this time', 409);
  }

  return { doc: free.doc, endTime: minutesToTime(free.endMin) };
};
