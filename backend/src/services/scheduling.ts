// Pure helpers for validating and reasoning about appointment slots.
// Times are clinic-local "HH:MM" strings; dates are "YYYY-MM-DD" and handled as UTC midnight.

export interface TimeRange {
  start: number; // minutes since midnight
  end: number;
}

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const timeToMinutes = (time: unknown): number | null => {
  if (typeof time !== 'string') return null;
  const m = TIME_RE.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export const minutesToTime = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// Parses "YYYY-MM-DD" into a UTC-midnight Date, rejecting impossible dates like 2026-02-31.
export const parseDateOnly = (value: unknown): Date | null => {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
};

export const todayUtc = (): Date => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

const parseRange = (value: unknown): TimeRange | null => {
  if (typeof value !== 'string') return null;
  const [from, to, ...rest] = value.split('-');
  if (rest.length > 0) return null;
  const start = timeToMinutes(from?.trim());
  const end = timeToMinutes(to?.trim());
  return start !== null && end !== null && start < end ? { start, end } : null;
};

// workingHours looks like { monday: ["09:00-12:00", "14:00-17:00"] }; a plain string
// per day ({ monday: "09:00-17:00" }) is accepted too.
const toRangeStrings = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

export const getRangesForDate = (workingHours: unknown, date: Date): TimeRange[] => {
  if (!workingHours || typeof workingHours !== 'object') return [];
  const dayValue = (workingHours as Record<string, unknown>)[DAY_NAMES[date.getUTCDay()]];
  if (dayValue === undefined || dayValue === null) return [];
  return toRangeStrings(dayValue)
    .map(parseRange)
    .filter((r): r is TimeRange => r !== null);
};

export const slotFitsWorkingHours = (ranges: TimeRange[], start: number, end: number): boolean =>
  ranges.some((r) => start >= r.start && end <= r.end);

// Returns an error message if workingHours is malformed, otherwise null.
export const validateWorkingHours = (workingHours: unknown): string | null => {
  if (!workingHours || typeof workingHours !== 'object' || Array.isArray(workingHours)) {
    return 'workingHours must be an object keyed by weekday, e.g. { "monday": ["09:00-17:00"] }';
  }
  for (const [day, value] of Object.entries(workingHours as Record<string, unknown>)) {
    if (!DAY_NAMES.includes(day)) return `Unknown weekday "${day}" in workingHours`;
    const ranges = toRangeStrings(value);
    if (ranges.some((r) => parseRange(r) === null)) {
      return `Invalid time range for ${day}; use "HH:MM-HH:MM" with the start before the end`;
    }
  }
  return null;
};

export const formatWorkingDays = (workingHours: unknown): string => {
  if (!workingHours || typeof workingHours !== 'object') return 'no working hours set';
  const parts = Object.entries(workingHours as Record<string, unknown>).map(
    ([day, v]) => `${day.slice(0, 3)} ${toRangeStrings(v).join(', ')}`
  );
  return parts.length ? parts.join('; ') : 'no working hours set';
};

// Two half-open intervals [aStart, aEnd) and [bStart, bEnd) overlap when each starts before the other ends.
export const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean =>
  aStart < bEnd && bStart < aEnd;

// The current date and minutes-since-midnight in the clinic's timezone, so "is this slot in the
// past?" does not depend on the server's timezone (Render runs in UTC).
export const clinicNow = (timeZone: string): { dateStr: string; minutes: number } => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    dateStr: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
};

export interface SlotDoctor {
  userId: string;
  slotDuration: number;
  workingHours: unknown;
}

export interface BusyInterval {
  doctorId: string;
  startTime: string;
  endTime: string;
}

// Start times (minutes) of this doctor's slots on `date` that are inside working hours, start after
// `afterMinutes`, and do not overlap any of the doctor's scheduled appointments.
export const freeStartTimes = (doctor: SlotDoctor, date: Date, busy: BusyInterval[], afterMinutes = -1): number[] => {
  const duration = doctor.slotDuration;
  if (!(duration > 0)) return [];

  const taken = busy
    .filter((b) => b.doctorId === doctor.userId)
    .map((b) => [timeToMinutes(b.startTime), timeToMinutes(b.endTime)] as const)
    .filter((t): t is readonly [number, number] => t[0] !== null && t[1] !== null);

  const free: number[] = [];
  for (const range of getRangesForDate(doctor.workingHours, date)) {
    for (let start = range.start; start + duration <= range.end; start += duration) {
      if (start > afterMinutes && !taken.some(([s, e]) => overlaps(start, start + duration, s, e))) free.push(start);
    }
  }
  return free;
};

export const unionSorted = (lists: number[][]): number[] =>
  [...new Set(lists.flat())].sort((a, b) => a - b);

// Minutes from clinic "now" until an appointment starts (zero or negative once it has started).
export const minutesUntil = (date: Date, startMin: number, now: { dateStr: string; minutes: number }): number => {
  const days = Math.round((date.getTime() - parseDateOnly(now.dateStr)!.getTime()) / 86_400_000);
  return days * 1440 + startMin - now.minutes;
};

export type ChangeCheck = { ok: true } | { ok: false; status: number; message: string };

// Can the patient still reschedule/cancel? Normal appointments close `cutoffHours` before the start;
// High-urgency (emergency) appointments stay changeable until they actually start.
export const checkCanChange = (
  appt: { status: string; appointmentDate: Date; startTime: string; urgencyLevel: string | null },
  now: { dateStr: string; minutes: number },
  cutoffHours: number
): ChangeCheck => {
  if (appt.status !== 'SCHEDULED') return { ok: false, status: 400, message: 'Only scheduled appointments can be changed' };
  const startMin = timeToMinutes(appt.startTime);
  if (startMin === null) return { ok: false, status: 400, message: 'This appointment has an invalid start time' };
  const until = minutesUntil(appt.appointmentDate, startMin, now);
  if (until <= 0) return { ok: false, status: 400, message: 'This appointment has already started' };
  if (appt.urgencyLevel?.toLowerCase() === 'high') return { ok: true };
  if (until < cutoffHours * 60) {
    return {
      ok: false,
      status: 403,
      message: `Appointments can only be changed up to ${cutoffHours} hours before they start. Please contact the clinic.`,
    };
  }
  return { ok: true };
};
