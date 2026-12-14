import express from 'express';
import { authenticate, authorizeRole } from '../middleware/auth';
import { prisma } from '../db';
import { sendEmail, processEmailQueue } from '../services/email';
import { deleteCalendarEvent } from '../services/calendar';
import { clinicNow, parseDateOnly, validateWorkingHours } from '../services/scheduling';
import { CLINIC_TIMEZONE } from '../config';

const router = express.Router();

// All routes here require ADMIN role
router.use(authenticate, authorizeRole(['ADMIN']));

// 0. List All Doctor Users
router.get('/doctors', async (req, res) => {
  try {
    const doctors = await prisma.user.findMany({
      where: { role: 'DOCTOR' },
      select: {
        id: true, name: true, email: true,
        doctorProfile: { include: { leaves: true } }
      },
      orderBy: { name: 'asc' },
    });
    res.status(200).json({ doctors });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});
// 1. Create or Update Doctor Profile
router.post('/doctors/:userId/profile', async (req, res) => {
  const { userId } = req.params;
  const { specialization, workingHours, slotDuration } = req.body ?? {};

  if (typeof specialization !== 'string' || !specialization.trim()) {
    return res.status(400).json({ error: 'specialization is required' });
  }
  if (!Number.isInteger(slotDuration) || slotDuration < 5 || slotDuration > 240) {
    return res.status(400).json({ error: 'slotDuration must be a whole number of minutes between 5 and 240' });
  }
  const hoursError = validateWorkingHours(workingHours);
  if (hoursError) return res.status(400).json({ error: hoursError });

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.role !== 'DOCTOR') {
      return res.status(404).json({ error: 'Doctor not found or invalid role' });
    }

    const profile = await prisma.doctorProfile.upsert({
      where: { userId },
      update: { specialization: specialization.trim(), workingHours, slotDuration },
      create: { userId, specialization: specialization.trim(), workingHours, slotDuration },
    });

    res.status(200).json({ message: 'Doctor profile updated', profile });
  } catch (error) {
    console.error('Error updating doctor profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 2. Add Leave for a Doctor
router.post('/doctors/:profileId/leaves', async (req, res) => {
  const { profileId } = req.params;
  const { date, reason } = req.body ?? {};

  const leaveDate = parseDateOnly(date);
  if (!leaveDate) return res.status(400).json({ error: 'date must be a valid date in YYYY-MM-DD format' });
  if (leaveDate < parseDateOnly(clinicNow(CLINIC_TIMEZONE).dateStr)!) {
    return res.status(400).json({ error: 'Leave cannot be added for a past date' });
  }

  try {
    const profile = await prisma.doctorProfile.findUnique({ where: { id: profileId } });
    if (!profile) return res.status(404).json({ error: 'Doctor profile not found' });

    const alreadyOnLeave = await prisma.leave.findFirst({ where: { doctorProfileId: profileId, date: leaveDate } });
    if (alreadyOnLeave) return res.status(409).json({ error: 'Doctor is already on leave on this date' });

    // Create leave entry
    const leave = await prisma.leave.create({
      data: {
        doctorProfileId: profileId,
        date: leaveDate,
        reason: typeof reason === 'string' ? reason : undefined,
      },
    });

    // Leave Conflict Resolution Logic
    // Find all appointments for this doctor on this date and mark as cancelled
    // Notify affected patients and remove from Google Calendar
    const affectedAppointments = await prisma.appointment.findMany({
      where: {
        doctor: { doctorProfile: { id: profileId } },
        appointmentDate: leaveDate,
        status: 'SCHEDULED'
      },
      include: {
        patient: { select: { name: true, email: true } },
        doctor: { select: { name: true, email: true } }
      }
    });

    if (affectedAppointments.length > 0) {
      // 1. Mark as cancelled in DB
      await prisma.appointment.updateMany({
        where: {
          id: { in: affectedAppointments.map((a: any) => a.id) }
        },
        data: {
          status: 'CANCELLED'
        }
      });

      // 2. Loop through and process Side-Effects
      for (const appt of affectedAppointments) {
        // Remove from Google Calendar
        if (appt.googleEventId) {
          deleteCalendarEvent(appt.doctorId, appt.googleEventId).catch(err => console.error('Failed to delete calendar event for leave conflict:', err));
        }

        // Notify patient
        sendEmail(
          appt.patient.email,
          'Appointment Cancelled - Doctor on Leave',
          `Hello ${appt.patient.name},\n\nUnfortunately, Dr. ${appt.doctor.name} has taken emergency leave on ${appt.appointmentDate.toISOString().split('T')[0]}. Your appointment at ${appt.startTime} has been cancelled. Please book another slot at your convenience.`
        );
      }

      console.log(`Cancelled ${affectedAppointments.length} appointments due to doctor leave.`);
    }

    res.status(201).json({ message: 'Leave added successfully', leave, cancelledAppointmentsCount: affectedAppointments.length });
  } catch (error) {
    console.error('Error adding leave:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 3. Email delivery visibility: counts per status plus recent problem emails
router.get('/emails', async (req, res) => {
  try {
    const [grouped, problems] = await Promise.all([
      prisma.emailQueue.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.emailQueue.findMany({
        where: { status: { in: ['FAILED', 'PENDING'] }, retries: { gt: 0 } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
        select: { id: true, to: true, subject: true, status: true, retries: true, lastError: true, updatedAt: true },
      }),
    ]);
    const counts: Record<string, number> = { PENDING: 0, SENT: 0, FAILED: 0 };
    for (const g of grouped) counts[g.status] = g._count._all;
    res.status(200).json({ counts, problems });
  } catch (error) {
    console.error('Error fetching email status:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 5. Audit trail: who looked at sensitive patient data (most recent 100)
router.get('/access-logs', async (req, res) => {
  try {
    const logs = await prisma.accessLog.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    const actors = await prisma.user.findMany({
      where: { id: { in: [...new Set(logs.map((l) => l.actorId))] } },
      select: { id: true, name: true, role: true },
    });
    const byId = new Map(actors.map((a) => [a.id, a]));
    res.status(200).json({
      logs: logs.map((l) => ({ ...l, actor: byId.get(l.actorId) ?? null })),
    });
  } catch (error) {
    console.error('Error fetching access logs:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// 4. Re-queue a FAILED email (e.g. after fixing the Resend key or domain)
router.post('/emails/:id/retry', async (req, res) => {
  try {
    const email = await prisma.emailQueue.findUnique({ where: { id: req.params.id } });
    if (!email) return res.status(404).json({ error: 'Email not found' });
    if (email.status !== 'FAILED') return res.status(400).json({ error: 'Only failed emails can be retried' });

    await prisma.emailQueue.update({
      where: { id: email.id },
      data: { status: 'PENDING', retries: 0, lastError: null },
    });
    void processEmailQueue();
    res.status(200).json({ message: 'Email re-queued' });
  } catch (error) {
    console.error('Error retrying email:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
