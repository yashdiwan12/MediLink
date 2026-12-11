import { google } from 'googleapis';

import { prisma } from '../db';
import { CLINIC_TIMEZONE } from '../config';

// Must match an "Authorized redirect URI" in the Google Cloud console and the route in routes/calendar.ts.
export const DEFAULT_REDIRECT_URI = 'http://localhost:5000/api/calendar/callback';

export const getOAuth2Client = () => {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI || DEFAULT_REDIRECT_URI
  );
};

interface CalendarEventDetails {
  summary: string;
  description: string;
  date: string;       // YYYY-MM-DD
  startTime: string;  // HH:MM, clinic-local
  endTime: string;    // HH:MM, clinic-local
  attendeeEmail: string;
}

export const createCalendarEvent = async (doctorId: string, appointmentDetails: CalendarEventDetails) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID) {
      console.log('Skipping Calendar Sync: Missing Google Credentials in env');
      return null;
    }

    const doctorProfile = await prisma.doctorProfile.findUnique({
      where: { userId: doctorId }
    });

    if (!doctorProfile?.googleRefreshToken) {
      console.log(`Skipping Calendar Sync: Doctor ${doctorId} has not connected Google Calendar`);
      return null;
    }

    const oauth2Client = getOAuth2Client();
    oauth2Client.setCredentials({ refresh_token: doctorProfile.googleRefreshToken });
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

    const { summary, description, date, startTime, endTime, attendeeEmail } = appointmentDetails;

    // Local wall-clock time plus an explicit timezone, so the event shows at the booked time.
    const event = {
      summary,
      description,
      start: { dateTime: `${date}T${startTime}:00`, timeZone: CLINIC_TIMEZONE },
      end: { dateTime: `${date}T${endTime}:00`, timeZone: CLINIC_TIMEZONE },
      attendees: [{ email: attendeeEmail }],
    };

    const res = await calendar.events.insert({
      calendarId: 'primary',
      requestBody: event,
    });

    return res.data.id;
  } catch (error) {
    console.error('Calendar Sync Error:', error);
    return null;
  }
};

export const deleteCalendarEvent = async (doctorId: string, eventId: string) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID) {
      console.log('Skipping Calendar Sync: Missing Google Credentials in env');
      return false;
    }

    const doctorProfile = await prisma.doctorProfile.findUnique({
      where: { userId: doctorId }
    });

    if (!doctorProfile?.googleRefreshToken) {
      return false;
    }

    const oauth2Client = getOAuth2Client();
    oauth2Client.setCredentials({ refresh_token: doctorProfile.googleRefreshToken });
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

    await calendar.events.delete({
      calendarId: 'primary',
      eventId,
    });

    return true;
  } catch (error) {
    console.error('Calendar Delete Error:', error);
    return false;
  }
};
