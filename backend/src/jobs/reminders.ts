import cron from 'node-cron';
import { Prisma } from '@prisma/client';
import { sendEmail } from '../services/email';
import { prisma } from '../db';

const DAY_MS = 24 * 60 * 60 * 1000;
// Used when the prescribed duration is missing or can't be parsed (e.g. "as needed").
const DEFAULT_DURATION_DAYS = 14;

// Turns free-text durations like "30 days", "2 weeks", "1 month" into days.
export const parseDurationDays = (duration: unknown): number => {
  if (typeof duration !== 'string') return DEFAULT_DURATION_DAYS;
  const m = /(\d+)\s*(day|week|month)s?/i.exec(duration);
  if (!m) return DEFAULT_DURATION_DAYS;
  const unit = m[2].toLowerCase();
  return Number(m[1]) * (unit === 'week' ? 7 : unit === 'month' ? 30 : 1);
};

// This cron job runs every morning at 8:00 AM
export const startMedicationRemindersJob = () => {
  cron.schedule('0 8 * * *', async () => {
    console.log('Running daily medication reminder job...');
    
    try {
      // Find appointments that are COMPLETED and have a medication schedule
      // In a production system, we'd check follow-up duration as well
      const appointments = await prisma.appointment.findMany({
        where: {
          status: 'COMPLETED',
          medicationSchedule: { not: Prisma.DbNull }
        },
        include: { patient: true }
      });

      let emailsSent = 0;

      for (const appointment of appointments) {
        if (!appointment.medicationSchedule) continue;

        // Only remind about medications whose course (counted from the visit) is still running
        const allMeds = appointment.medicationSchedule as any[];
        const elapsedDays = (Date.now() - appointment.updatedAt.getTime()) / DAY_MS;
        const schedule = allMeds.filter((med) => elapsedDays < parseDurationDays(med?.duration));
        if (schedule.length === 0) continue;

        const lines = schedule.map((med) =>
          `- ${med.medicationName ?? 'Medication'}: ${[med.dosage, med.frequency, med.duration && `for ${med.duration}`].filter(Boolean).join(', ')}`
        );
        const emailSubject = 'Your Daily Medication Reminder';
        const emailText = `Hello ${appointment.patient!.name},\n\nThis is a friendly reminder for your medication schedule:\n\n${lines.join('\n')}\n\nPlease ensure you follow the doctor's instructions.`;
        
        const success = await sendEmail(appointment.patient!.email, emailSubject, emailText);
        if (success) emailsSent++;
      }

      console.log(`Successfully sent ${emailsSent} medication reminders.`);
    } catch (error) {
      console.error('Error in medication reminder job:', error);
    }
  });

  console.log('Medication reminders cron job initialized.');
};
