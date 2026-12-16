import express from 'express';
import { authenticate, authorizeRole } from '../middleware/auth';
import { generatePreVisitSummary } from '../services/ai';
import { createCalendarEvent, deleteCalendarEvent } from '../services/calendar';
import { sendEmail } from '../services/email';
import { BookingError, parseRequestedSlot, reserveSlot } from '../services/booking';
import { encryptField } from '../services/crypto';
import {
  checkCanChange,
  clinicNow,
  freeStartTimes,
  minutesToTime,
  parseDateOnly,
  unionSorted,
} from '../services/scheduling';
import { CHANGE_CUTOFF_HOURS, CLINIC_TIMEZONE } from '../config';
import { prisma } from '../db';

const router = express.Router();

router.use(authenticate, authorizeRole(['PATIENT']));

const MAX_SYMPTOMS_LENGTH = 2000;
const MAX_NOTE_LENGTH = 500;

// Patients never get phone numbers back from the API (they are stored encrypted and only the
// audited emergency lookup decrypts them).
const NO_PHONES = { patientPhone: true, emergencyContactPhone: true } as const;

// Optional free-text field: blank -> null, otherwise trimmed and length-limited.
const optionalText = (value: unknown, label: string, max: number): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new BookingError(`${label} must be text`);
  const text = value.trim();
  if (text.length > max) throw new BookingError(`${label} must be at most ${max} characters`);
  return text || null;
};

// Required free-text field: must be present, trimmed and length-limited.
const requiredText = (value: unknown, label: string, max: number): string => {
  const text = optionalText(value, label, max);
  if (text === null) throw new BookingError(`${label} is required`);
  return text;
};

// Allergies and previous medical history must be answered: either text, or "N/A" (not applicable),
// so a doctor can tell "none" apart from "not asked".
const requiredNote = (value: unknown, label: string): string => {
  const text = optionalText(value, label, MAX_NOTE_LENGTH);
  if (text === null) throw new BookingError(`Please tell us your ${label.toLowerCase()}, or choose N/A if it does not apply`);
  return /^n\/?a$/i.test(text) ? 'N/A' : text;
};

const optionalPhone = (value: unknown, label: string): string | null => {
  const phone = optionalText(value, label, 10);
  if (phone !== null && !/^[0-9]{10}$/.test(phone)) throw new BookingError(`${label} must be exactly 10 digits`);
  return phone;
};

const dateString = (d: Date) => d.toISOString().split('T')[0];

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
//     With ?appointmentId= (rescheduling) only that appointment's specialization is considered
//     and the appointment's own current slot counts as free.
router.get('/availability', async (req, res) => {
  const date = parseDateOnly(req.query.date);
  if (!date) return res.status(400).json({ error: 'date must be a valid date in YYYY-MM-DD format' });

  try {
    let specialization: string | undefined;
    let excludeId: string | undefined;
    if (req.query.appointmentId !== undefined) {
      const appt = await prisma.appointment.findUnique({
        where: { id: String(req.query.appointmentId) },
        select: { patientId: true, doctor: { select: { doctorProfile: { select: { specialization: true } } } } },
      });
      if (!appt || appt.patientId !== req.user!.id) return res.status(404).json({ error: 'Not found' });
      specialization = appt.doctor.doctorProfile?.specialization;
      excludeId = String(req.query.appointmentId);
    }

    const now = clinicNow(CLINIC_TIMEZONE);
    const today = parseDateOnly(now.dateStr)!;
    if (date < today) return res.status(200).json({ date: req.query.date, slots: [] });

    const doctors = await prisma.doctorProfile.findMany({
      where: {
        leaves: { none: { date } },
        ...(specialization ? { specialization: { contains: specialization, mode: 'insensitive' as const } } : {}),
      },
      select: { userId: true, slotDuration: true, workingHours: true },
    });
    const busy = await prisma.appointment.findMany({
      where: {
        ...(excludeId ? { id: { not: excludeId } } : {}),
        appointmentDate: date,
        status: 'SCHEDULED',
        doctorId: { in: doctors.map((d) => d.userId) },
      },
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

// 2. Get Patient's Own Appointments (with whether each can still be rescheduled/cancelled)
router.get('/appointments', async (req, res) => {
  const patientId = req.user!.id;
  try {
    const appointments = await prisma.appointment.findMany({
      where: { patientId },
      omit: NO_PHONES,
      include: {
        doctor: { select: { id: true, name: true } },
      },
      orderBy: { appointmentDate: 'desc' },
      take: 100,
    });
    const now = clinicNow(CLINIC_TIMEZONE);
    res.status(200).json({
      appointments: appointments.map((a) => ({ ...a, canModify: checkCanChange(a, now, CHANGE_CUTOFF_HOURS).ok })),
      changeCutoffHours: CHANGE_CUTOFF_HOURS,
    });
  } catch (error) {
    console.error('Error fetching appointments:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 3. Cancel an Appointment (patient). Normal appointments close CHANGE_CUTOFF_HOURS before the start.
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

    const allowed = checkCanChange(appt, clinicNow(CLINIC_TIMEZONE), CHANGE_CUTOFF_HOURS);
    if (!allowed.ok) return res.status(allowed.status).json({ error: allowed.message });

    const updated = await prisma.appointment.update({ where: { id }, omit: NO_PHONES, data: { status: 'CANCELLED' } });

    // Remove calendar event
    if (appt.googleEventId) {
      deleteCalendarEvent(appt.doctorId, appt.googleEventId).catch(err => console.error('Failed to delete calendar event', err));
    }

    const dateStr = dateString(appt.appointmentDate);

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

// 3b. Reschedule an Appointment (patient). Same specialization, same rules as booking; the current
//     doctor is kept when free. Normal appointments close CHANGE_CUTOFF_HOURS before the start,
//     High-urgency ones can be moved at any time until they begin.
router.patch('/appointments/:id/reschedule', async (req, res) => {
  const { id } = req.params;
  const { appointmentDate, startTime } = req.body ?? {};
  const patientId = req.user!.id;

  try {
    const appt = await prisma.appointment.findUnique({
      where: { id },
      include: {
        doctor: { select: { id: true, name: true, email: true, doctorProfile: { select: { specialization: true } } } },
        patient: { select: { name: true, email: true } },
      },
    });
    if (!appt || appt.patientId !== patientId) return res.status(404).json({ error: 'Not found' });

    const allowed = checkCanChange(appt, clinicNow(CLINIC_TIMEZONE), CHANGE_CUTOFF_HOURS);
    if (!allowed.ok) throw new BookingError(allowed.message, allowed.status);

    const slot = parseRequestedSlot(appointmentDate, startTime);
    if (appt.appointmentDate.getTime() === slot.date.getTime() && appt.startTime === startTime) {
      throw new BookingError('That is already your appointment time');
    }
    const specialization = appt.doctor.doctorProfile?.specialization;
    if (!specialization) throw new BookingError('This appointment cannot be rescheduled because its doctor has no profile');

    const { updated, assignedDoctor } = await prisma.$transaction(async (tx) => {
      const free = await reserveSlot({
        ...slot,
        tx,
        specialization,
        startTime,
        patientId,
        excludeAppointmentId: id,
        preferDoctorUserId: appt.doctorId,
      });

      // Guard against the appointment having been cancelled/completed while we were choosing a slot
      const moved = await tx.appointment.updateMany({
        where: { id, patientId, status: 'SCHEDULED' },
        data: { appointmentDate: slot.date, startTime, endTime: free.endTime, doctorId: free.doc.userId, googleEventId: null },
      });
      if (moved.count !== 1) throw new BookingError('This appointment can no longer be rescheduled', 409);

      const updated = await tx.appointment.findUniqueOrThrow({
        where: { id },
        omit: NO_PHONES,
        include: { doctor: { select: { id: true, name: true } } },
      });
      return { updated, assignedDoctor: free.doc };
    });

    // Move the Google Calendar event (it may live on a different doctor's calendar now)
    void (async () => {
      if (appt.googleEventId) await deleteCalendarEvent(appt.doctorId, appt.googleEventId);
      const eventId = await createCalendarEvent(assignedDoctor.userId, {
        summary: `Medical Appointment with ${appt.patientName || 'Patient'}`,
        description: 'Open MediLink for appointment details.',
        date: appointmentDate,
        startTime,
        endTime: updated.endTime,
        attendeeEmail: appt.patient.email,
      });
      if (eventId) await prisma.appointment.update({ where: { id }, data: { googleEventId: eventId } });
    })().catch(err => console.error('Failed to move calendar event:', err));

    const oldWhen = `${dateString(appt.appointmentDate)} at ${appt.startTime}`;
    const newWhen = `${appointmentDate} from ${startTime} to ${updated.endTime}`;
    const doctorChanged = assignedDoctor.userId !== appt.doctorId;

    const [patientEmailQueued, doctorEmailQueued] = await Promise.all([
      sendEmail(
        appt.patient.email,
        'Appointment Rescheduled',
        `Hello ${appt.patient.name},\n\nYour appointment has been moved from ${oldWhen} to ${newWhen}, with Dr. ${assignedDoctor.user.name}.`
      ),
      sendEmail(
        assignedDoctor.user.email,
        'Appointment Rescheduled',
        `Hello Dr. ${assignedDoctor.user.name},\n\nAn appointment with ${appt.patient.name} is now scheduled for ${newWhen}.${doctorChanged ? '' : ` It was previously on ${oldWhen}.`}`
      ),
      doctorChanged
        ? sendEmail(
            appt.doctor.email,
            'Appointment Moved',
            `Hello Dr. ${appt.doctor.name},\n\nYour appointment with ${appt.patient.name} on ${oldWhen} has been rescheduled to another doctor and is no longer on your schedule.`
          )
        : Promise.resolve(true),
    ]);

    res.status(200).json({
      message: 'Appointment rescheduled',
      appointment: updated,
      doctorChanged,
      notifications: { patientEmailQueued, doctorEmailQueued },
    });
  } catch (error: any) {
    if (error instanceof BookingError) {
      return res.status(error.status).json({ error: error.message, ...error.extra });
    }
    console.error('Error rescheduling appointment:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 4. Book an Appointment (AI triage, auto-assignment, concurrency-safe)
router.post('/appointments', async (req, res) => {
  const { appointmentDate, startTime, symptoms, patientName, patientAge, patientGender, patientPhone } = req.body ?? {};
  const { allergies, medicalHistory, currentMedications, emergencyContactName, emergencyContactPhone } = req.body ?? {};
  const patientId = req.user!.id; // from authenticate middleware

  try {
    // ---- Validate input before spending an AI call ----
    const slot = parseRequestedSlot(appointmentDate, startTime);

    if (typeof symptoms !== 'string' || !symptoms.trim()) throw new BookingError('Please describe your symptoms');
    if (symptoms.length > MAX_SYMPTOMS_LENGTH) throw new BookingError(`Symptoms must be at most ${MAX_SYMPTOMS_LENGTH} characters`);

    const age = patientAge === undefined || patientAge === '' || patientAge === null ? null : Number.parseInt(String(patientAge), 10);
    if (age !== null && (Number.isNaN(age) || age < 0 || age > 150)) throw new BookingError('Age must be between 0 and 150');

    const phone = optionalPhone(patientPhone, 'Phone number');
    const allergiesText = requiredNote(allergies, 'Allergies');
    const historyText = requiredNote(medicalHistory, 'Previous medical history');
    const medicationsText = optionalText(currentMedications, 'Current medications', MAX_NOTE_LENGTH);
    // An emergency contact (name and phone) is mandatory, so doctors always have someone to call.
    const contactName = requiredText(emergencyContactName, 'Emergency contact name', 100);
    const contactPhone = requiredText(emergencyContactPhone, 'Emergency contact phone', 10);
    if (!/^[0-9]{10}$/.test(contactPhone)) throw new BookingError('Emergency contact phone must be exactly 10 digits');

    // ---- AI triage, before taking any DB locks ----
    // Only the symptom text and age go to the AI: no name, phone, allergies or contact details.
    let aiSummary;
    try {
      aiSummary = await generatePreVisitSummary(symptoms, age);
    } catch (aiError: any) {
      console.error('AI triage failed:', aiError.message);
      throw new BookingError('Symptom analysis is temporarily unavailable. Please try again in a moment.', 503);
    }
    const specialization = typeof aiSummary.recommendedSpecialization === 'string' ? aiSummary.recommendedSpecialization.trim() : '';
    if (!specialization) throw new BookingError('Symptom analysis was inconclusive. Please describe your symptoms in more detail.', 503);

    // ---- Concurrency-safe booking ----
    const { newAppointment, assignedDoctor, endTime } = await prisma.$transaction(async (tx) => {
      const free = await reserveSlot({ ...slot, tx, specialization, startTime, patientId });

      const newAppointment = await tx.appointment.create({
        data: {
          patientId,
          doctorId: free.doc.userId,
          appointmentDate: slot.date,
          startTime,
          endTime: free.endTime,
          symptoms,
          patientName,
          patientAge: age,
          patientGender,
          patientPhone: encryptField(phone),
          allergies: allergiesText,
          medicalHistory: historyText,
          currentMedications: medicationsText,
          emergencyContactName: contactName,
          emergencyContactPhone: encryptField(contactPhone),
          urgencyLevel: aiSummary.urgencyLevel,
          chiefComplaint: aiSummary.chiefComplaint,
          suggestedQuestions: aiSummary.suggestedQuestions,
          status: 'SCHEDULED',
        },
        omit: NO_PHONES,
        include: {
          doctor: { select: { id: true, name: true } }
        }
      });

      return { newAppointment, assignedDoctor: free.doc, endTime: free.endTime };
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
