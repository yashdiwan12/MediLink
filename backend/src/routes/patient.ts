import express from 'express';
import { Prisma } from '@prisma/client';
import { authenticate, authorizeRole } from '../middleware/auth';
import { generatePreVisitSummary } from '../services/ai';
import { createCalendarEvent, deleteCalendarEvent } from '../services/calendar';
import { sendEmail } from '../services/email';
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
} from '../services/scheduling';
import { CLINIC_TIMEZONE } from '../config';
import { prisma } from '../db';

const router = express.Router();

router.use(authenticate, authorizeRole(['PATIENT']));

// Error that maps to a client-facing HTTP status (extra fields are merged into the response body).
class BookingError extends Error {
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

const MAX_SYMPTOMS_LENGTH = 2000;

// 1. Search Doctors by Specialization
router.get('/doctors', async (req, res) => {
  const { specialization } = req.query;

  try {
    const doctors = await prisma.doctorProfile.findMany({
      where: specialization ? {
        specialization: {
          contains: String(specialization),
          mode: 'insensitive',
        }
      } : undefined,
      include: {
        // Doctors' email addresses are not exposed to patients
        user: {
          select: { id: true, name: true }
        }
      }
    });

    res.status(200).json({ doctors });
  } catch (error) {
    console.error('Error fetching doctors:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 1b. Free start times on a date: a time is offered only if at least one doctor works then,
//     is not on leave, and has no overlapping appointment. Past times are never offered.
router.get('/availability', async (req, res) => {
  const date = parseDateOnly(req.query.date);
  if (!date) return res.status(400).json({ error: 'date must be a valid date in YYYY-MM-DD format' });

  try {
    const now = clinicNow(CLINIC_TIMEZONE);
    const today = parseDateOnly(now.dateStr)!;
    if (date < today) return res.status(200).json({ date: req.query.date, slots: [] });

    const doctors = await prisma.doctorProfile.findMany({
      where: { leaves: { none: { date } } },
      select: { userId: true, slotDuration: true, workingHours: true },
    });
    const busy = await prisma.appointment.findMany({
      where: { appointmentDate: date, status: 'SCHEDULED', doctorId: { in: doctors.map((d) => d.userId) } },
      select: { doctorId: true, startTime: true, endTime: true },
    });

    const after = date.getTime() === today.getTime() ? now.minutes : -1;
    const slots = unionSorted(doctors.map((d) => freeStartTimes(d, date, busy, after))).map(minutesToTime);
    res.status(200).json({ date: req.query.date, slots });
  } catch (error) {
    console.error('Error computing availability:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 2. Get Patient's Own Appointments
router.get('/appointments', async (req, res) => {
  const patientId = req.user!.id;
  try {
    const appointments = await prisma.appointment.findMany({
      where: { patientId },
      include: {
        doctor: { select: { id: true, name: true } },
      },
      orderBy: { appointmentDate: 'desc' },
      take: 100,
    });
    res.status(200).json({ appointments });
  } catch (error) {
    console.error('Error fetching appointments:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 3. Cancel an Appointment (patient)
router.patch('/appointments/:id/cancel', async (req, res) => {
  const { id } = req.params;
  const patientId = req.user!.id;
  try {
    const appt = await prisma.appointment.findUnique({
      where: { id },
      include: {
        doctor: { select: { id: true, name: true, email: true } },
        patient: { select: { name: true, email: true } }
      }
    });
    if (!appt || appt.patientId !== patientId) return res.status(404).json({ error: 'Not found' });
    if (appt.status !== 'SCHEDULED') return res.status(400).json({ error: 'Only scheduled appointments can be cancelled' });

    const updated = await prisma.appointment.update({ where: { id }, data: { status: 'CANCELLED' } });

    // Remove calendar event
    if (appt.googleEventId) {
      deleteCalendarEvent(appt.doctorId, appt.googleEventId).catch(err => console.error('Failed to delete calendar event', err));
    }

    const dateStr = appt.appointmentDate.toISOString().split('T')[0];

    // Notify doctor and patient
    const [doctorEmailQueued, patientEmailQueued] = await Promise.all([
      sendEmail(
        appt.doctor.email,
        'Appointment Cancelled',
        `Hello Dr. ${appt.doctor.name},\n\nYour appointment with ${appt.patient.name} on ${dateStr} at ${appt.startTime} has been cancelled by the patient.`
      ),
      sendEmail(
        appt.patient.email,
        'Appointment Cancelled',
        `Hello ${appt.patient.name},\n\nYour appointment with Dr. ${appt.doctor.name} on ${dateStr} at ${appt.startTime} has been cancelled.`
      ),
    ]);

    res.status(200).json({ appointment: updated, notifications: { patientEmailQueued, doctorEmailQueued } });
  } catch (error) {
    console.error('Error cancelling appointment:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 4. Book an Appointment (AI triage, auto-assignment, concurrency-safe)
router.post('/appointments', async (req, res) => {
  const { appointmentDate, startTime, symptoms, patientName, patientAge, patientGender, patientPhone } = req.body ?? {};
  const patientId = req.user!.id; // from authenticate middleware

  try {
    // ---- Validate input before spending an AI call ----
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

    if (typeof symptoms !== 'string' || !symptoms.trim()) throw new BookingError('Please describe your symptoms');
    if (symptoms.length > MAX_SYMPTOMS_LENGTH) throw new BookingError(`Symptoms must be at most ${MAX_SYMPTOMS_LENGTH} characters`);

    const age = patientAge === undefined || patientAge === '' || patientAge === null ? null : Number.parseInt(String(patientAge), 10);
    if (age !== null && (Number.isNaN(age) || age < 0 || age > 150)) throw new BookingError('Age must be between 0 and 150');

    // ---- AI triage, before taking any DB locks ----
    let aiSummary;
    try {
      aiSummary = await generatePreVisitSummary(symptoms);
    } catch (aiError: any) {
      console.error('AI triage failed:', aiError.message);
      throw new BookingError('Symptom analysis is temporarily unavailable. Please try again in a moment.', 503);
    }
    const specialization = typeof aiSummary.recommendedSpecialization === 'string' ? aiSummary.recommendedSpecialization.trim() : '';
    if (!specialization) throw new BookingError('Symptom analysis was inconclusive. Please describe your symptoms in more detail.', 503);

    // ---- Concurrency-safe booking ----
    const { newAppointment, assignedDoctor, endTime } = await prisma.$transaction(async (tx) => {
      // 1. All doctors for the AI-recommended specialization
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
          where: { appointmentDate: date, status: 'SCHEDULED', doctorId: { in: doctorsNotOnLeave.map((d) => d.userId) } },
          select: { doctorId: true, startTime: true, endTime: true },
        });
        const after = date.getTime() === today.getTime() ? now.minutes : -1;
        return nearestFreeTimes(unionSorted(doctorsNotOnLeave.map((d) => freeStartTimes(d, date, busyRows, after))), startMin);
      };

      // 3. Keep doctors whose working hours fully contain the slot (slot length = doctor's slotDuration)
      const working = doctorsNotOnLeave
        .map((doc) => ({ doc, endMin: startMin + doc.slotDuration }))
        .filter(({ doc, endMin }) => slotFitsWorkingHours(getRangesForDate(doc.workingHours, date), startMin, endMin));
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

      const endTime = minutesToTime(free.endMin);

      // 8. Create the appointment
      const newAppointment = await tx.appointment.create({
        data: {
          patientId,
          doctorId: free.doc.userId,
          appointmentDate: date,
          startTime,
          endTime,
          symptoms,
          patientName,
          patientAge: age,
          patientGender,
          patientPhone,
          urgencyLevel: aiSummary.urgencyLevel,
          chiefComplaint: aiSummary.chiefComplaint,
          suggestedQuestions: aiSummary.suggestedQuestions,
          status: 'SCHEDULED',
        },
        include: {
          doctor: { select: { id: true, name: true } }
        }
      });

      return { newAppointment, assignedDoctor: free.doc, endTime };
    });

    // Async trigger for Google Calendar Sync
    createCalendarEvent(assignedDoctor.userId, {
      summary: `Medical Appointment with ${patientName || 'Patient'}`,
      // Deliberately no symptoms/urgency here: calendar events are visible to other apps and to the invited attendee.
      description: 'Open MediLink for appointment details.',
      date: appointmentDate,
      startTime,
      endTime,
      attendeeEmail: req.user!.email // the patient's email
    }).then(async (eventId) => {
      if (eventId) {
        await prisma.appointment.update({
          where: { id: newAppointment.id },
          data: { googleEventId: eventId }
        });
      }
    }).catch(err => console.error('Failed to sync calendar or update appointment:', err));

    // Queue confirmation emails
    const [patientEmailQueued, doctorEmailQueued] = await Promise.all([
      sendEmail(
        req.user!.email,
        'Appointment Confirmed',
        `Hello ${patientName || 'Patient'},\n\nYour appointment with Dr. ${assignedDoctor.user.name} is confirmed for ${appointmentDate} from ${startTime} to ${endTime}.\nSpecialization: ${specialization}\n\nPlease arrive on time.`
      ),
      sendEmail(
        assignedDoctor.user.email,
        'New Appointment Booked',
        // Clinical details (complaint, urgency) stay in the app; email is not a private channel.
        `Hello Dr. ${assignedDoctor.user.name},\n\nA new appointment has been booked.\nPatient: ${patientName || 'Patient'}\nDate: ${appointmentDate}\nTime: ${startTime} - ${endTime}\n\nLog in to MediLink to see the details.`
      ),
    ]);

    res.status(201).json({
      message: 'Appointment booked successfully',
      appointment: newAppointment,
      specialization,
      notifications: { patientEmailQueued, doctorEmailQueued },
    });
  } catch (error: any) {
    if (error instanceof BookingError) {
      return res.status(error.status).json({ error: error.message, ...error.extra });
    }
    console.error('Booking Error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
