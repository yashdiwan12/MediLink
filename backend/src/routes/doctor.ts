import express from 'express';
import { authenticate, authorizeRole } from '../middleware/auth';
import { generatePostVisitSummary } from '../services/ai';
import { sendEmail } from '../services/email';
import { decryptField } from '../services/crypto';
import { FRONTEND_URL } from '../config';
import { prisma } from '../db';

const router = express.Router();

// All routes here require DOCTOR role
router.use(authenticate, authorizeRole(['DOCTOR']));

// Get Doctor's Appointment Schedule.
// Need-to-know: a doctor sees the clinical context for their own appointments (name, age, gender,
// symptoms) but not the patient's phone or email. Those are only reachable through the logged
// emergency-contact endpoint below.
router.get('/appointments', async (req, res) => {
  const doctorId = req.user!.id;
  try {
    const appointments = await prisma.appointment.findMany({
      where: { doctorId },
      omit: { patientPhone: true, emergencyContactName: true, emergencyContactPhone: true },
      include: { patient: { select: { id: true, name: true } } },
      orderBy: { appointmentDate: 'asc' },
    });
    res.status(200).json({ appointments });
  } catch (error) {
    console.error('Error fetching doctor appointments:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Emergency contact details for a patient. Every successful lookup is written to the audit log
// first, and nothing is returned if the log entry cannot be saved.
router.get('/appointments/:appointmentId/emergency-contact', async (req, res) => {
  const { appointmentId } = req.params;
  const doctorId = req.user!.id;

  try {
    const appointment = await prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: {
        doctorId: true,
        status: true,
        patientName: true,
        patientPhone: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
        patient: { select: { name: true, email: true } },
      },
    });

    if (!appointment || appointment.doctorId !== doctorId) {
      return res.status(404).json({ error: 'Appointment not found or unauthorized' });
    }
    if (appointment.status === 'CANCELLED') {
      return res.status(403).json({ error: 'Contact details are not available for cancelled appointments' });
    }

    await prisma.accessLog.create({
      data: { actorId: doctorId, action: 'EMERGENCY_CONTACT_VIEW', appointmentId },
    });

    res.status(200).json({
      patientName: appointment.patientName || appointment.patient.name,
      phone: decryptField(appointment.patientPhone),
      email: appointment.patient.email,
      emergencyContact: appointment.emergencyContactName && appointment.emergencyContactPhone
        ? { name: appointment.emergencyContactName, phone: decryptField(appointment.emergencyContactPhone) }
        : null,
      notice: 'This access has been recorded in the audit log.',
    });
  } catch (error) {
    console.error('Emergency contact error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Submit clinical notes and generate post-visit summary
router.post('/appointments/:appointmentId/post-visit', async (req, res) => {
  const { appointmentId } = req.params;
  const { clinicalNotes } = req.body ?? {};
  const doctorId = req.user!.id;

  if (typeof clinicalNotes !== 'string' || !clinicalNotes.trim()) {
    return res.status(400).json({ error: 'clinicalNotes is required' });
  }

  try {
    // Verify the appointment belongs to this doctor
    const appointment = await prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: { patient: { select: { name: true, email: true } } }
    });

    if (!appointment || appointment.doctorId !== doctorId) {
      return res.status(404).json({ error: 'Appointment not found or unauthorized' });
    }

    if (appointment.status === 'COMPLETED') {
      return res.status(400).json({ error: 'Appointment is already marked as completed' });
    }

    // Call Groq AI API for Post-visit summary
    const aiSummary = await generatePostVisitSummary(clinicalNotes);

    // Update appointment
    const updatedAppointment = await prisma.appointment.update({
      where: { id: appointmentId },
      omit: { patientPhone: true, emergencyContactName: true, emergencyContactPhone: true },
      data: {
        clinicalNotes,
        patientSummary: aiSummary.patientSummary,
        medicationSchedule: aiSummary.medicationSchedule,
        status: 'COMPLETED'
      }
    });

    // Send email to patient with the summary
    // Email is not a private channel, so it carries no diagnosis or medication details: the
    // patient reads the summary after logging in.
    const emailSubject = `Your Visit Summary is Ready`;
    const emailText = `Hello ${appointment.patient.name},\n\nYour visit summary and medication schedule are ready. For your privacy they are not included in this email.\n\nLog in to MediLink and open My Appointments to read them: ${FRONTEND_URL}/patient/appointments`;

    const patientEmailQueued = await sendEmail(appointment.patient.email, emailSubject, emailText);

    res.status(200).json({
      message: 'Post-visit summary generated and appointment completed',
      appointment: updatedAppointment,
      notifications: { patientEmailQueued },
    });
  } catch (error: any) {
    console.error('Error generating post-visit summary:', error);
    if (typeof error?.message === 'string' && error.message.startsWith('AI Summary Failed')) {
      return res.status(503).json({ error: 'The AI summary service is temporarily unavailable. The visit was not completed; please try again.' });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
